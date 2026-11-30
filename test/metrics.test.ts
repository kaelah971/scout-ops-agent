import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { openDb, type DB } from "../src/db/pg.ts";
import { computeMetrics } from "../src/metrics.ts";
import { newId } from "../src/domain/ids.ts";

let db: DB;
let projectId: string;

async function seedIncident(opts: { status: string; outcome: string; decisionDelayMs: number; executed?: boolean; verified?: boolean; approval?: { decision: string; waitMs: number } }) {
  // One fixed base timestamp for every row in this incident: without it, two `now()` calls
  // a few milliseconds apart make an exact duration assertion impossible.
  const base = new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString();
  const agent = await db.one<{ id: string }>("insert into agents (id, project_id, name) values ($1,$2,$3) returning id", [newId("agt"), projectId, newId("n")]);
  const run = await db.one<{ id: string }>(
    "insert into runs (id, project_id, agent_id, external_run_id, started_at) values ($1,$2,$3,$4,$5) returning id",
    [newId("run"), projectId, agent!.id, newId("r"), base],
  );
  const inc = newId("inc");
  await db.query(
    "insert into incidents (id, project_id, run_id, status, error_signature, created_at) values ($1,$2,$3,$4,'sig:x:1',$5)",
    [inc, projectId, run!.id, opts.status, base],
  );
  const prop = newId("prop");
  await db.query(
    `insert into proposals (id, incident_id, outcome, risk, payload, payload_hash, policy_version, created_at)
     values ($1,$2,$3,'low','{}'::jsonb,'h','v',$5::timestamptz + ($4 || ' milliseconds')::interval)`,
    [prop, inc, opts.outcome, String(opts.decisionDelayMs), base],
  );
  if (opts.executed) await db.query("insert into attempts (id, proposal_id, action_id, kind, result) values ($1,$2,'a1','execute','success')", [newId("att"), prop]);
  if (opts.verified) await db.query("insert into attempts (id, proposal_id, action_id, kind, result) values ($1,$2,'a2','verify','completed')", [newId("att"), prop]);
  if (opts.approval) {
    await db.query(
      `insert into approvals (id, proposal_id, approver, decision, payload_hash, created_at)
       values ($1,$2,'op',$3,'h',$5::timestamptz + ($4 || ' milliseconds')::interval)`,
      [newId("apv"), prop, opts.approval.decision, String(opts.decisionDelayMs + opts.approval.waitMs), base],
    );
  }
}

beforeEach(async () => {
  db = await openDb();
  const ws = newId("ws");
  await db.query("insert into workspaces (id,name,owner_email) values ($1,'w','w@x')", [ws]);
  projectId = newId("prj");
  await db.query("insert into projects (id,workspace_id,name) values ($1,$2,'m')", [projectId, ws]);
});

afterEach(async () => {
  await db.close();
});

test("metrics: median time to decision, not mean", async () => {
  await seedIncident({ status: "recovered", outcome: "AUTO_RETRY", decisionDelayMs: 100 });
  await seedIncident({ status: "recovered", outcome: "AUTO_RETRY", decisionDelayMs: 300 });
  await seedIncident({ status: "blocked", outcome: "BLOCK", decisionDelayMs: 9000 });
  const m = await computeMetrics(db, projectId, 7);
  assert.equal(m.incidents, 3);
  assert.equal(m.median_time_to_decision_ms, 300);
});

test("metrics: verification coverage counts incidents, not attempts", async () => {
  await seedIncident({ status: "recovered", outcome: "AUTO_RETRY", decisionDelayMs: 10, executed: true, verified: true });
  await seedIncident({ status: "outcome_unknown", outcome: "AUTO_RETRY", decisionDelayMs: 10, executed: true });
  await seedIncident({ status: "blocked", outcome: "BLOCK", decisionDelayMs: 10 });
  const m = await computeMetrics(db, projectId, 7);
  assert.equal(m.verification_coverage, 50, "one of the two incidents that ran was verified");
  assert.equal(m.blocked, 1);
});

test("metrics: approvals and their median wait", async () => {
  await seedIncident({ status: "recovered", outcome: "REQUIRE_APPROVAL", decisionDelayMs: 10, executed: true, verified: true, approval: { decision: "approve", waitMs: 1200 } });
  await seedIncident({ status: "rejected", outcome: "REQUIRE_APPROVAL", decisionDelayMs: 10, approval: { decision: "reject", waitMs: 2400 } });
  const m = await computeMetrics(db, projectId, 7);
  assert.equal(m.approvals.requested, 2);
  assert.equal(m.approvals.approved, 1);
  assert.equal(m.approvals.rejected, 1);
  assert.equal(m.approvals.median_wait_ms, 1800);
});

test("metrics: duplicates prevented and grouped sightings are reported separately", async () => {
  await seedIncident({ status: "resolved_no_retry", outcome: "VERIFY_FIRST", decisionDelayMs: 10 });
  await db.query("insert into incidents (id, project_id, run_id, status, error_signature) select $1, $2, id, 'grouped', 'sig:x:1' from runs limit 1", [newId("inc"), projectId]);
  const m = await computeMetrics(db, projectId, 7);
  assert.equal(m.duplicates_prevented, 1);
  assert.equal(m.sightings, 1);
  assert.equal(m.incidents, 1, "sightings are not incidents");
});
