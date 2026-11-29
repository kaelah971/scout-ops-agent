import type { DB } from "./pg.ts";

/**
 * Append-only audit. The table has a trigger that raises on UPDATE/DELETE, so this is a
 * write-only path by construction rather than by convention.
 */
export async function audit(db: DB, projectId: string, actor: string, action: string, entityRef: string | null, details: Record<string, unknown> = {}) {
  await db.query("insert into audit (project_id, actor, action, entity_ref, details) values ($1,$2,$3,$4,$5)", [
    projectId,
    actor,
    action,
    entityRef,
    JSON.stringify(details),
  ]);
}
