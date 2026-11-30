// Retention and erasure.
//
// Two separate obligations, and they are not the same thing:
//   - Retention trims old telemetry (events, runs, incidents) on a schedule.
//   - Erasure removes one incident because a person asked, now.
//
// Both must reach the vector store too. An incident deleted from Postgres while its summary
// stays in Pinecone is not deleted; it is hidden.
import type { DB } from "./db/pg.ts";
import { audit } from "./db/audit.ts";
import type { MemoryStore } from "./adapters/types.ts";

export const DEFAULT_RETENTION_DAYS = 30;

export interface RetentionPlan {
  cutoff: string;
  days: number;
  events: number;
  runs: number;
  incidents: number;
  oldest: string | null;
}

const cutoffFor = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

export async function planRetention(db: DB, projectId: string, days = DEFAULT_RETENTION_DAYS): Promise<RetentionPlan> {
  const cutoff = cutoffFor(days);
  const count = async (sql: string) => Number((await db.one<{ n: string }>(sql, [projectId, cutoff]))?.n ?? 0);
  const oldest = await db.one<{ t: string | null }>("select min(created_at)::text as t from incidents where project_id = $1", [projectId]);
  return {
    cutoff,
    days,
    events: await count("select count(*) n from events where project_id = $1 and received_at < $2"),
    runs: await count("select count(*) n from runs where project_id = $1 and started_at < $2"),
    incidents: await count("select count(*) n from incidents where project_id = $1 and created_at < $2"),
    oldest: oldest?.t ?? null,
  };
}

export interface RetentionResult extends RetentionPlan {
  applied: boolean;
  deleted: { events: number; runs: number; incidents: number };
  memory: { status: string; note?: string; ids: number };
}

/**
 * Deletes in dependency order inside one transaction, then asks the vector store to drop the
 * same ids. A vector failure does not roll back the database delete — it is reported, because
 * half-erased is worse than erased-and-revealed.
 */
export async function applyRetention(
  db: DB,
  memory: MemoryStore,
  opts: { projectId: string; days?: number; dryRun?: boolean; actor?: string },
): Promise<RetentionResult> {
  const days = opts.days ?? DEFAULT_RETENTION_DAYS;
  const plan = await planRetention(db, opts.projectId, days);
  if (opts.dryRun) {
    return { ...plan, applied: false, deleted: { events: 0, runs: 0, incidents: 0 }, memory: { status: "not-run", ids: 0 } };
  }

  const doomed = await db.tx(async (tx) => {
    const ids = (await tx.query<{ id: string }>("select id from incidents where project_id = $1 and created_at < $2", [opts.projectId, plan.cutoff])).map((r) => r.id);
    await tx.query("delete from events where project_id = $1 and received_at < $2", [opts.projectId, plan.cutoff]);
    await tx.query("delete from incidents where project_id = $1 and created_at < $2", [opts.projectId, plan.cutoff]);
    await tx.query("delete from runs where project_id = $1 and started_at < $2", [opts.projectId, plan.cutoff]);
    return ids;
  });

  let memoryResult: { status: string; note?: string; ids: number } = { status: "not-configured", ids: 0 };
  if (memory.delete && doomed.length > 0) {
    const r = await memory.delete(doomed);
    memoryResult = { status: r.status, note: r.note, ids: doomed.length };
  }

  await audit(db, opts.projectId, opts.actor ?? "system", "retention.applied", null, { days, cutoff: plan.cutoff, removed: doomed.length, memory: memoryResult.status });

  return { ...plan, applied: true, deleted: { events: plan.events, runs: plan.runs, incidents: plan.incidents }, memory: memoryResult };
}

/** Erase one incident on request. The audit keeps a tombstone; the content does not survive. */
export async function eraseIncident(db: DB, memory: MemoryStore, opts: { projectId: string; incidentId: string; actor: string }) {
  const inc = await db.one<{ id: string; error_signature: string }>("select id, error_signature from incidents where id = $1 and project_id = $2", [
    opts.incidentId,
    opts.projectId,
  ]);
  if (!inc) return { ok: false as const, error: "not found" };

  const children = await db.one<{ assessments: string; proposals: string; memory: string }>(
    `select (select count(*) from assessments where incident_id = $1) as assessments,
            (select count(*) from proposals where incident_id = $1) as proposals,
            (select count(*) from memory_refs where incident_id = $1) as memory`,
    [opts.incidentId],
  );

  await db.query("delete from incidents where id = $1 and project_id = $2", [opts.incidentId, opts.projectId]);

  let memoryResult: { status: string; note?: string } = { status: "not-configured" };
  if (memory.delete) memoryResult = await memory.delete([opts.incidentId]);

  // Append-only, so the erasure itself is the record that remains.
  await audit(db, opts.projectId, opts.actor, "incident.erased", opts.incidentId, {
    signature: inc.error_signature,
    removed: { assessments: Number(children?.assessments ?? 0), proposals: Number(children?.proposals ?? 0), memory_refs: Number(children?.memory ?? 0) },
    vector_store: memoryResult.status,
  });

  return { ok: true as const, memory: memoryResult };
}
