// Event ingestion: validate → redact → dedupe → persist (before ack) → update run/step state.
import { parseEvent, type ScoutEvent } from "./contracts.ts";
import { redact } from "./redact.ts";
import { type DB, newId, now, audit } from "./db.ts";

export type IngestResult =
  | { ok: true; duplicate: boolean; event_id: string; incident_id?: string }
  | { ok: false; error: string };

const TERMINAL = new Set(["completed", "failed"]);

export function ingest(db: DB, projectId: string, raw: unknown): IngestResult {
  const parsed = parseEvent(raw);
  if (!parsed.ok) return parsed;
  const e: ScoutEvent = redact(parsed.event);

  db.exec("BEGIN IMMEDIATE");
  try {
    const ins = db
      .prepare(
        "INSERT OR IGNORE INTO events (event_id, project_id, run_id, event_type, occurred_at, received_at, simulated, body) VALUES (?,?,?,?,?,?,?,?)",
      )
      .run(e.event_id, projectId, e.run_id, e.event_type, e.occurred_at, now(), e.simulated ? 1 : 0, JSON.stringify(e));
    if (ins.changes === 0) {
      db.exec("COMMIT");
      const inc = db.prepare("SELECT id FROM incidents WHERE project_id = ? AND event_id = ?").get(projectId, e.event_id) as
        | { id: string }
        | undefined;
      return { ok: true, duplicate: true, event_id: e.event_id, incident_id: inc?.id };
    }

    db.prepare(
      `INSERT INTO agents (id, project_id, runtime_type, runtime_ref, last_seen) VALUES (?,?,?,?,?)
       ON CONFLICT(project_id, id) DO UPDATE SET last_seen = excluded.last_seen,
         runtime_type = COALESCE(excluded.runtime_type, agents.runtime_type),
         runtime_ref = COALESCE(excluded.runtime_ref, agents.runtime_ref)`,
    ).run(e.agent_id, projectId, e.runtime?.type ?? null, e.runtime?.ref ?? null, now());

    // Run row exists even if events arrive out of order.
    db.prepare(
      `INSERT INTO runs (project_id, id, agent_id, status, started_at, runtime_type, simulated) VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(project_id, id) DO NOTHING`,
    ).run(projectId, e.run_id, e.agent_id, "running", e.occurred_at, e.runtime?.type ?? null, e.simulated ? 1 : 0);

    const run = db.prepare("SELECT status, started_at FROM runs WHERE project_id = ? AND id = ?").get(projectId, e.run_id) as {
      status: string;
      started_at: string;
    };

    if (e.event_type === "run_started") {
      if (e.occurred_at < run.started_at)
        db.prepare("UPDATE runs SET started_at = ? WHERE project_id = ? AND id = ?").run(e.occurred_at, projectId, e.run_id);
    } else if (e.event_type === "run_completed" || e.event_type === "run_failed") {
      db.prepare("UPDATE runs SET status = ?, ended_at = ? WHERE project_id = ? AND id = ?").run(
        e.event_type === "run_completed" ? "completed" : "failed",
        e.occurred_at,
        projectId,
        e.run_id,
      );
    } else if (e.step_id) {
      upsertStep(db, projectId, e);
    }

    let incidentId: string | undefined;
    if (e.event_type === "step_failed") {
      incidentId = newId("inc");
      const sig = `${e.operation?.name ?? "unknown"}:${e.error?.class ?? "unknown"}:${e.error?.http_status ?? e.error?.code ?? ""}`;
      db.prepare(
        `INSERT INTO incidents (id, project_id, run_id, step_id, event_id, status, error_signature, simulated, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
      ).run(incidentId, projectId, e.run_id, e.step_id!, e.event_id, "open", sig, e.simulated ? 1 : 0, now(), now());
      audit(db, projectId, "scout", "incident.created", incidentId, { event_id: e.event_id, signature: sig });
    }
    db.exec("COMMIT");
    return { ok: true, duplicate: false, event_id: e.event_id, incident_id: incidentId };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

function upsertStep(db: DB, projectId: string, e: ScoutEvent) {
  const status = e.event_type === "step_started" ? "running" : e.event_type === "step_completed" ? "completed" : "failed";
  const existing = db
    .prepare("SELECT status FROM steps WHERE project_id = ? AND run_id = ? AND id = ?")
    .get(projectId, e.run_id, e.step_id!) as { status: string } | undefined;
  const op = e.operation ? JSON.stringify(e.operation) : null;
  const err = e.error ? JSON.stringify(e.error) : null;
  if (!existing) {
    db.prepare(
      `INSERT INTO steps (project_id, run_id, id, sequence, name, service, status, started_at, ended_at, operation, error)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      projectId,
      e.run_id,
      e.step_id!,
      e.sequence ?? null,
      e.operation?.name ?? null,
      e.operation?.service ?? null,
      status,
      e.occurred_at,
      status === "running" ? null : e.occurred_at,
      op,
      err,
    );
    return;
  }
  // Late step_started must not overwrite a terminal status.
  if (TERMINAL.has(existing.status) && status === "running") return;
  db.prepare(
    `UPDATE steps SET status = ?, ended_at = COALESCE(?, ended_at), sequence = COALESCE(sequence, ?),
       name = COALESCE(name, ?), service = COALESCE(service, ?), operation = COALESCE(?, operation), error = COALESCE(?, error)
     WHERE project_id = ? AND run_id = ? AND id = ?`,
  ).run(
    status,
    status === "running" ? null : e.occurred_at,
    e.sequence ?? null,
    e.operation?.name ?? null,
    e.operation?.service ?? null,
    op,
    err,
    projectId,
    e.run_id,
    e.step_id!,
  );
}
