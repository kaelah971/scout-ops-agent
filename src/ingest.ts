// Event ingestion: validate → redact → dedupe → persist (before ack) → update run/step state.
// The write is acknowledged only after the event row and any incident row are committed,
// so a downstream outage cannot lose an incident that the agent was told we accepted.
import { parseEvent, type ScoutEvent } from "./contracts.ts";
import { redact } from "./redact.ts";
import type { DB } from "./db/pg.ts";
import { newId } from "./domain/ids.ts";
import { audit } from "./db/audit.ts";

export type IngestResult =
  | { ok: true; duplicate: boolean; event_id: string; incident_id?: string; grouped_into?: string; occurrences?: number }
  | { ok: false; error: string };

const TERMINAL = new Set(["completed", "failed"]);

/**
 * Alert storm control: the same operation failing the same way within this window becomes one
 * incident with a count, not N incidents with N tickets and N notifications. The second agent
 * still gets an answer — it polls the head incident's verdict.
 */
export const GROUP_WINDOW_MS = 10 * 60 * 1000;

export async function ingest(db: DB, projectId: string, raw: unknown): Promise<IngestResult> {
  const parsed = parseEvent(raw);
  if (!parsed.ok) return parsed;
  const e: ScoutEvent = redact(parsed.event);

  return db.tx(async (tx) => {
    const inserted = await tx.query(
      `insert into events (project_id, event_id, event_type, body)
       values ($1,$2,$3,$4) on conflict (project_id, event_id) do nothing
       returning event_id`,
      [projectId, e.event_id, e.event_type, JSON.stringify(e)],
    );
    if (inserted.length === 0) {
      const prev = await tx.one<{ id: string }>("select id from incidents where project_id = $1 and event_id = $2", [projectId, e.event_id]);
      return { ok: true as const, duplicate: true, event_id: e.event_id, incident_id: prev?.id };
    }

    const agent = await tx.one<{ id: string }>(
      `insert into agents (id, project_id, name, runtime_type, runtime_ref, last_seen_at)
       values ($1,$2,$3,$4,$5, now())
       on conflict (project_id, name) do update
         set last_seen_at = now(),
             runtime_type = coalesce(excluded.runtime_type, agents.runtime_type),
             runtime_ref  = coalesce(excluded.runtime_ref, agents.runtime_ref)
       returning id`,
      [newId("agt"), projectId, e.agent_id, e.runtime?.type ?? "other", e.runtime?.ref ?? null],
    );
    const agentId = agent!.id;

    // The run row exists even if events arrive out of order.
    const run = await tx.one<{ id: string; started_at: string; status: string }>(
      `insert into runs (id, project_id, agent_id, external_run_id, status, simulated, started_at)
       values ($1,$2,$3,$4,'running',$5,$6)
       on conflict (project_id, external_run_id) do update set project_id = excluded.project_id
       returning id, status, started_at`,
      [newId("run"), projectId, agentId, e.run_id, !!e.simulated, e.occurred_at],
    );
    const runId = run!.id;

    if (e.event_type === "run_started" && e.occurred_at < String(run!.started_at)) {
      await tx.query("update runs set started_at = $1 where id = $2", [e.occurred_at, runId]);
    } else if (e.event_type === "run_completed" || e.event_type === "run_failed") {
      await tx.query("update runs set status = $1, ended_at = $2 where id = $3", [
        e.event_type === "run_completed" ? "completed" : "failed",
        e.occurred_at,
        runId,
      ]);
    } else if (e.step_id) {
      await upsertStep(tx, projectId, runId, e);
    }

    let incidentId: string | undefined;
    let groupedInto: string | undefined;
    let occurrences = 1;
    if (e.event_type === "step_failed") {
      const sig = `${e.operation?.name ?? "unknown"}:${e.error?.class ?? "unknown"}:${e.error?.http_status ?? e.error?.code ?? ""}`;
      const since = new Date(Date.now() - GROUP_WINDOW_MS).toISOString();
      const head = await tx.one<{ id: string; occurrences: number }>(
        `select id, occurrences from incidents
         where project_id = $1 and error_signature = $2 and group_id is null and created_at >= $3
         order by created_at desc limit 1`,
        [projectId, sig, since],
      );

      incidentId = newId("inc");
      await tx.query(
        `insert into incidents (id, project_id, run_id, failed_step_id, status, error_signature, event_id, simulated, group_id, last_seen_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())`,
        [incidentId, projectId, runId, e.step_id ?? null, head ? "grouped" : "open", sig, e.event_id, !!e.simulated, head?.id ?? null],
      );

      if (head) {
        groupedInto = head.id;
        occurrences = Number(head.occurrences ?? 1) + 1;
        await tx.query("update incidents set occurrences = $1, last_seen_at = now(), updated_at = now() where id = $2", [occurrences, head.id]);
        await audit(tx, projectId, "scout", "incident.grouped", incidentId, { head: head.id, occurrences, signature: sig });
        // The new incident is a sighting, not a new decision. Its own record stays; the
        // pipeline runs for the head only, so tickets and alerts stay at one.
        return { ok: true as const, duplicate: false, event_id: e.event_id, incident_id: head.id, grouped_into: head.id, occurrences };
      }

      // Wake a worker instead of making it poll. The notification is part of the same
      // transaction, so it cannot fire for an incident that was rolled back.
      await tx.query("select pg_notify('scout_incidents', $1)", [incidentId]);
      await audit(tx, projectId, "scout", "incident.created", incidentId, { event_id: e.event_id, signature: sig });
    }
    return { ok: true as const, duplicate: false, event_id: e.event_id, incident_id: incidentId, occurrences };
  });
}

async function upsertStep(tx: DB, projectId: string, runId: string, e: ScoutEvent) {
  const status = e.event_type === "step_started" ? "running" : e.event_type === "step_completed" ? "completed" : "failed";
  const existing = await tx.one<{ status: string }>("select status from steps where run_id = $1 and external_step_id = $2", [runId, e.step_id]);
  const evidence = JSON.stringify({ operation: e.operation ?? null, error: e.error ?? null });

  if (!existing) {
    await tx.query(
      `insert into steps (id, project_id, run_id, external_step_id, sequence, name, tool, status, started_at, ended_at, evidence)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        newId("stp"),
        projectId,
        runId,
        e.step_id,
        e.sequence ?? 0,
        e.operation?.name ?? "unknown",
        e.operation?.service ?? null,
        status,
        e.occurred_at,
        status === "running" ? null : e.occurred_at,
        evidence,
      ],
    );
    return;
  }
  // A late step_started must never overwrite a terminal status.
  if (TERMINAL.has(existing.status) && status === "running") return;
  await tx.query(
    `update steps set status = $1, ended_at = coalesce($2, ended_at), sequence = greatest(sequence, $3),
       name = coalesce($4, name), tool = coalesce($5, tool), evidence = $6
     where run_id = $7 and external_step_id = $8`,
    [status, status === "running" ? null : e.occurred_at, e.sequence ?? 0, e.operation?.name ?? null, e.operation?.service ?? null, evidence, runId, e.step_id],
  );
}
