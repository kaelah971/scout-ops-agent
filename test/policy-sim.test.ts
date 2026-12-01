import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { openDb, type DB } from "../src/db/pg.ts";
import { simulatePolicy } from "../src/policy-sim.ts";
import { HandlerRegistry } from "../src/handlers/registry.ts";
import { newId } from "../src/domain/ids.ts";

let db: DB;
let projectId: string;
let registry: HandlerRegistry;

async function seed(opts: {
  eventId: string;
  operation: { name: string; idempotent: boolean; side_effect: string; idempotency_key?: string };
  error: { class: string; http_status?: number };
  outcome: string;
  assessment?: any;
  executes?: number;
}) {
  const prefix = "prj_" + newId("x");
  const event = {
    schema_version: "1",
    event_id: opts.eventId,
    occurred_at: new Date().toISOString(),
    agent_id: "a",
    run_id: "run-" + opts.eventId,
    event_type: "step_failed",
    step_id: "s",
    operation: opts.operation,
    error: opts.error,
  };
  await db.query("insert into events (project_id, event_id, event_type, body) values ($1,$2,'step_failed',$3)", [projectId, opts.eventId, JSON.stringify(event)]);
  const agent = await db.one<{ id: string }>(
    "insert into agents (id, project_id, name) values ($1,$2,$3) on conflict (project_id, name) do update set name = excluded.name returning id",
    [newId("agt"), projectId, "sim-agent"],
  );
  const run = await db.one<{ id: string }>(
    "insert into runs (id, project_id, agent_id, external_run_id) values ($1,$2,$3,$4) returning id",
    [newId("run"), projectId, agent!.id, "run-" + opts.eventId],
  );
  const inc = newId("inc");
  await db.query(
    "insert into incidents (id, project_id, run_id, status, error_signature, event_id) values ($1,$2,$3,'closed',$4,$5)",
    [inc, projectId, run!.id, `${opts.operation.name}:${opts.error.class}:${opts.error.http_status ?? ""}`, opts.eventId],
  );
  const prop = newId("prop");
  await db.query(
    "insert into proposals (id, incident_id, outcome, risk, payload, payload_hash, policy_version, status) values ($1,$2,$3,'low','{}'::jsonb,'h','2026-11-29.1','done')",
    [prop, inc, opts.outcome],
  );
  if (opts.assessment) {
    await db.query(
      "insert into assessments (id, incident_id, provider, question_set_version, status, answers, confidence) values ($1,$2,'fake','q1',$3,$4,$5)",
      [newId("asm"), inc, opts.assessment.status, JSON.stringify(opts.assessment.answers ?? {}), opts.assessment.confidence ?? null],
    );
  }
  for (let i = 0; i < (opts.executes ?? 0); i++) {
    await db.query("insert into attempts (id, proposal_id, action_id, kind, result) values ($1,$2,$3,'execute','failed')", [newId("att"), prop, `${prop}:${i}`]);
  }
  return inc;
}

beforeEach(async () => {
  db = await openDb();
  const ws = newId("ws");
  await db.query("insert into workspaces (id,name,owner_email) values ($1,'w','w@x')", [ws]);
  projectId = newId("prj");
  await db.query("insert into projects (id,workspace_id,name) values ($1,$2,'sim')", [projectId, ws]);
  registry = new HandlerRegistry();
  registry.register({
    contract: { id: "h.read", operation: "http.read", idempotent: true, side_effect: "read", can_verify: true, timeout_ms: 1000 },
    description: "read",
    execute: async () => ({ ok: true, detail: "" }),
  });
  registry.register({
    contract: { id: "h.pay", operation: "payments.charge", idempotent: false, side_effect: "payment", can_verify: true, timeout_ms: 1000 },
    description: "pay",
    execute: async () => ({ ok: true, detail: "" }),
  });
});

afterEach(async () => {
  await db.close();
});

test("simulate: an identical rule set reproduces every recorded decision", async () => {
  await seed({ eventId: "e1", operation: { name: "http.read", idempotent: true, side_effect: "read" }, error: { class: "http_5xx", http_status: 503 }, outcome: "AUTO_RETRY" });
  await seed({ eventId: "e2", operation: { name: "payments.charge", idempotent: false, side_effect: "payment", idempotency_key: "order-1" }, error: { class: "timeout", http_status: 504 }, outcome: "VERIFY_FIRST" });
  const sim = await simulatePolicy(db, registry, {});
  assert.equal(sim.evaluated, 2);
  assert.equal(sim.changed, 0);
  assert.equal(sim.looser, 0);
});

test("simulate: killing the retry budget makes the 503 stricter, and says why", async () => {
  const inc = await seed({ eventId: "e1", operation: { name: "http.read", idempotent: true, side_effect: "read" }, error: { class: "http_5xx", http_status: 503 }, outcome: "AUTO_RETRY" });
  const sim = await simulatePolicy(db, registry, { rules: { max_auto_retries: 0 } });
  assert.equal(sim.changed, 1);
  assert.equal(sim.stricter, 1);
  assert.equal(sim.changes[0].incident_id, inc);
  assert.equal(sim.changes[0].simulated, "REQUIRE_APPROVAL");
  assert.match(sim.changes[0].why, /budget/i);
});

test("simulate: removing a side effect from the high-risk list is reported as looser", async () => {
  await seed({ eventId: "e3", operation: { name: "payments.charge", idempotent: false, side_effect: "payment", idempotency_key: "order-2" }, error: { class: "timeout", http_status: 504 }, outcome: "REQUIRE_APPROVAL" });
  const sim = await simulatePolicy(db, registry, { rules: { high_risk_side_effects: ["message", "destructive"] } });
  assert.equal(sim.looser, 1);
  assert.equal(sim.changes[0].simulated, "VERIFY_FIRST");
  assert.equal(sim.changes[0].direction, "looser");
});

test("simulate: the stored assessment is replayed, and still tightens the decision", async () => {
  await seed({
    eventId: "e4",
    operation: { name: "http.read", idempotent: true, side_effect: "read" },
    error: { class: "http_5xx", http_status: 503 },
    outcome: "REQUIRE_APPROVAL",
    assessment: { status: "answered", answers: { transient: true, human_review_required: true }, confidence: 0.9 },
  });
  const sim = await simulatePolicy(db, registry, {});
  // Without the assessment this would be AUTO_RETRY; the replay keeps it escalated,
  // which is why the recorded decision reproduces exactly.
  assert.equal(sim.distribution.REQUIRE_APPROVAL, 1);
  assert.equal(sim.changed, 0);
});

test("simulate: an incident whose handler is gone is skipped and counted", async () => {
  registry.remove("http.read");
  await seed({ eventId: "e5", operation: { name: "http.read", idempotent: true, side_effect: "read" }, error: { class: "http_5xx" }, outcome: "AUTO_RETRY" });
  const sim = await simulatePolicy(db, registry, {});
  assert.equal(sim.evaluated, 0);
  assert.equal(sim.skipped_missing_handler, 1);
});

test("simulate: an escalation after verification is not reported as a rule change", async () => {
  const inc = await seed({
    eventId: "e6",
    operation: { name: "http.read", idempotent: true, side_effect: "read" },
    error: { class: "http_5xx", http_status: 503 },
    outcome: "AUTO_RETRY",
  });
  // The pipeline escalated later; the engine's first-pass decision is still AUTO_RETRY.
  await db.query(
    "insert into proposals (id, incident_id, outcome, risk, payload, payload_hash, policy_version, status, created_at) values ($1,$2,'REQUIRE_APPROVAL','low','{}'::jsonb,'h2','2026-11-29.1','awaiting_approval', now() + interval '1 minute')",
    [newId("prop"), inc],
  );
  const sim = await simulatePolicy(db, registry, {});
  assert.equal(sim.changed, 0, "escalation must not be mistaken for a policy difference");
});

test("simulate: a payment recorded without an idempotency key now replays as BLOCK", async () => {
  await seed({ eventId: "e7", operation: { name: "payments.charge", idempotent: false, side_effect: "payment" }, error: { class: "timeout", http_status: 504 }, outcome: "VERIFY_FIRST" });
  const sim = await simulatePolicy(db, registry, {});
  assert.equal(sim.changed, 1);
  assert.equal(sim.changes[0].simulated, "BLOCK");
  assert.equal(sim.changes[0].direction, "stricter");
  assert.match(sim.changes[0].why, /idempotency key/i);
});
