// Recovery metrics. These answer the questions a person asks after the demo: is it working,
// is it safe, and is it fast enough to keep.
import type { DB } from "./db/pg.ts";

export interface Metrics {
  window_days: number;
  incidents: number;
  sightings: number;
  by_status: Record<string, number>;
  decisions: Record<string, number>;
  median_time_to_decision_ms: number | null;
  verification_coverage: number | null;
  duplicates_prevented: number;
  blocked: number;
  approvals: { requested: number; approved: number; rejected: number; median_wait_ms: number | null };
  handlers: number;
}

export async function computeMetrics(db: DB, projectId: string, windowDays = 7): Promise<Metrics> {
  const days = Math.min(Math.max(windowDays, 1), 365);
  const since = new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();

  const statusRows = await db.query<{ status: string; n: string }>(
    "select status, count(*)::text as n from incidents where project_id = $1 and created_at >= $2 group by status",
    [projectId, since],
  );
  const by_status: Record<string, number> = {};
  for (const r of statusRows) by_status[r.status] = Number(r.n);

  const decisionRows = await db.query<{ outcome: string; n: string }>(
    `select outcome, count(*)::text as n from (
       select distinct on (i.id) i.id, p.outcome
       from incidents i
       join proposals p on p.incident_id = i.id
       where i.project_id = $1 and i.created_at >= $2 and i.status <> 'grouped'
       order by i.id, p.created_at asc
     ) first_decisions group by outcome`,
    [projectId, since],
  );
  const decisions: Record<string, number> = {};
  for (const r of decisionRows) decisions[r.outcome] = Number(r.n);

  const timing = await db.one<{ ms: string | null }>(
    `select percentile_cont(0.5) within group (
        order by extract(epoch from (first_proposal.created_at - i.created_at)) * 1000
     )::text as ms
     from incidents i
     join lateral (
       select p.created_at from proposals p where p.incident_id = i.id order by p.created_at asc limit 1
     ) first_proposal on true
     where i.project_id = $1 and i.created_at >= $2 and i.status <> 'grouped'`,
    [projectId, since],
  );

  // Coverage: of the incidents where something actually ran, how many were verified after?
  const coverage = await db.one<{ executed: string; verified: string }>(
    `select
       count(distinct i.id) filter (where at.kind = 'execute')::text as executed,
       count(distinct i.id) filter (where at.kind = 'verify')::text as verified
     from incidents i
     join proposals p on p.incident_id = i.id
     join attempts at on at.proposal_id = p.id
     where i.project_id = $1 and i.created_at >= $2 and i.status <> 'grouped'`,
    [projectId, since],
  );
  const executed = Number(coverage?.executed ?? 0);
  const verified = Number(coverage?.verified ?? 0);

  const approvalRows = await db.query<{ decision: string; n: string }>(
    `select ap.decision, count(*)::text as n
     from approvals ap join proposals p on p.id = ap.proposal_id join incidents i on i.id = p.incident_id
     where i.project_id = $1 and ap.created_at >= $2 group by ap.decision`,
    [projectId, since],
  );
  const approvalsBy = Object.fromEntries(approvalRows.map((r) => [r.decision, Number(r.n)]));

  const wait = await db.one<{ ms: string | null }>(
    `select percentile_cont(0.5) within group (
        order by extract(epoch from (ap.created_at - p.created_at)) * 1000
     )::text as ms
     from approvals ap join proposals p on p.id = ap.proposal_id join incidents i on i.id = p.incident_id
     where i.project_id = $1 and ap.created_at >= $2`,
    [projectId, since],
  );

  const handlers = await db.one<{ n: string }>("select count(*)::text as n from handler_configs where project_id = $1 and disabled = false", [projectId]);

  return {
    window_days: days,
    incidents: Object.entries(by_status).filter(([s]) => s !== "grouped").reduce((n, [, v]) => n + v, 0),
    sightings: by_status.grouped ?? 0,
    by_status,
    decisions,
    median_time_to_decision_ms: timing?.ms ? Math.round(Number(timing.ms)) : null,
    verification_coverage: executed > 0 ? Math.round((verified / executed) * 100) : null,
    duplicates_prevented: by_status.resolved_no_retry ?? 0,
    blocked: by_status.blocked ?? 0,
    approvals: {
      requested: (approvalsBy.approve ?? 0) + (approvalsBy.reject ?? 0) + (approvalsBy.keep_paused ?? 0),
      approved: approvalsBy.approve ?? 0,
      rejected: approvalsBy.reject ?? 0,
      median_wait_ms: wait?.ms ? Math.round(Number(wait.ms)) : null,
    },
    handlers: Number(handlers?.n ?? 0) + 0,
  };
}

export const humanMs = (ms: number | null) => {
  if (ms === null) return "—";
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m`;
  return `${(ms / 3_600_000).toFixed(1)}h`;
};
