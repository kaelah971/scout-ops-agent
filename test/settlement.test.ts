import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { openDb, type DB } from "../src/db/pg.ts";
import { createApp } from "../src/api/routes.ts";
import { HandlerRegistry } from "../src/handlers/registry.ts";
import { UnavailableAssessor, UnavailableMemory, UnavailableSprite } from "../src/adapters/index.ts";
import type { Adapters } from "../src/adapters/index.ts";
import { hashKey } from "../src/api/auth.ts";
import { newId } from "../src/domain/ids.ts";
import { claimNextSettlement, enqueueSettlement, runSettlement } from "../src/settlement.ts";

const KEY = "sk_settle_project_aaaaaaaa";
let db: DB;
let projectId: string;
let registry: HandlerRegistry;
let tickets: number;

const adapters = (): Adapters => ({
  assessor: new UnavailableAssessor("none", "off"),
  memory: new UnavailableMemory("off"),
  sprite: new UnavailableSprite("off"),
  issues: { name: "fake", configured: () => true, file: async () => { tickets++; return { ok: true, url: `https://example.test/${tickets}` }; } },
  notifier: { name: "none", configured: () => false, send: async () => ({ ok: false }) },
  vault: { name: "none", configured: () => false, upload: async () => ({ ok: false }) },
});

async function seedRun() {
  const agent = await db.one<{ id: string }>("insert into agents (id, project_id, name) values ($1,$2,'a') returning id", [newId("agt"), projectId]);
  const run = await db.one<{ id: string }>(
    "insert into runs (id, project_id, agent_id, external_run_id) values ($1,$2,$3,$4) returning id",
    [newId("run"), projectId, agent!.id, "run-1"],
  );
  await db.query("insert into steps (id, project_id, run_id, external_step_id, sequence, name, status) values ($1,$2,$3,'step-1',1,'payments.charge','completed')", [
    newId("stp"),
    projectId,
    run!.id,
  ]);
  return run!.id;
}

function payHandler(verify: () => Promise<{ state: "completed" | "not_completed" | "unknown"; detail: string; observed_count?: number }>, expectCount = 1) {
  return {
    contract: { id: "h.pay", operation: "payments.charge", idempotent: false, side_effect: "payment" as const, can_verify: true, timeout_ms: 1000, expect_count: expectCount } as any,
    description: "pay",
    execute: async () => ({ ok: true, detail: "" }),
    verify,
  };
}

beforeEach(async () => {
  tickets = 0;
  db = await openDb();
  const ws = newId("ws");
  await db.query("insert into workspaces (id,name,owner_email) values ($1,'w','w@x')", [ws]);
  projectId = newId("prj");
  await db.query("insert into projects (id,workspace_id,name) values ($1,$2,'s')", [projectId, ws]);
  await db.query("insert into project_keys (id,project_id,prefix,key_hash) values ($1,$2,$3,$4)", [newId("key"), projectId, KEY.slice(0, 11), hashKey(KEY)]);
  registry = new HandlerRegistry();
});
afterEach(async () => {
  await db.close();
});

test("settlement: a success whose ledger shows one effect is recorded and nothing else happens", async () => {
  const runId = await seedRun();
  registry.register(payHandler(async () => ({ state: "completed", detail: "one charge", observed_count: 1 })));
  const id = await enqueueSettlement(db, { projectId, runId, stepId: "step-1", operation: "payments.charge", payload: { operation: "payments.charge", idempotency_key: "order-1" } });
  const row = await claimNextSettlement(db, projectId);
  assert.ok(row);
  const r = await runSettlement({ db, registry, adapters: adapters(), reconcileDelaysMs: [] }, row!);
  assert.equal(r.result, "ok");
  assert.equal(r.incidentId, undefined);
  const auditRow = await db.one<any>("select action from audit where action = 'settlement.verified'");
  assert.ok(auditRow);
  assert.equal((await db.one<any>("select status from settlements where id = $1", [id])).status, "done");
});

test("settlement: two charges for one action is an incident, not a log line", async () => {
  const runId = await seedRun();
  registry.register(payHandler(async () => ({ state: "completed", detail: "two charges", observed_count: 2 })));
  const id = await enqueueSettlement(db, { projectId, runId, stepId: "step-1", operation: "payments.charge", payload: { operation: "payments.charge", idempotency_key: "order-2" } });
  const row = await claimNextSettlement(db, projectId);
  const r = await runSettlement({ db, registry, adapters: adapters(), reconcileDelaysMs: [] }, row!);
  assert.equal(r.result, "duplicate");
  const inc = await db.one<any>("select * from incidents where id = $1", [r.incidentId]);
  assert.equal(inc.status, "blocked");
  assert.equal(inc.severity, "high");
  assert.match(inc.error_signature, /settle:payments\.charge:duplicate/);
  const prop = await db.one<any>("select outcome, reasons from proposals where incident_id = $1", [r.incidentId]);
  assert.equal(prop.outcome, "BLOCK");
  assert.match(JSON.stringify(prop.reasons), /2 for 1 expected/);
  assert.equal(tickets, 1, "the duplicate is filed where a human will see it");
  assert.equal((await db.one<any>("select result from settlements where id = $1", [id])).result, "duplicate");
});

test("settlement: a success with nothing visible escalates after re-reading", async () => {
  const runId = await seedRun();
  let reads = 0;
  registry.register(payHandler(async () => { reads++; return { state: "not_completed" as const, detail: `read ${reads}: no charge` }; }));
  await enqueueSettlement(db, { projectId, runId, stepId: "step-1", operation: "payments.charge", payload: { operation: "payments.charge", idempotency_key: "order-3" } });
  const row = await claimNextSettlement(db, projectId);
  const r = await runSettlement({ db, registry, adapters: adapters(), reconcileDelaysMs: [1, 1] }, row!);
  assert.equal(r.result, "not-visible");
  const inc = await db.one<any>("select status from incidents where id = $1", [r.incidentId]);
  assert.equal(inc.status, "awaiting_approval");
  assert.equal(reads, 3, "one read plus two re-reads");
  const rechecks = await db.query<any>("select action from audit where action = 'settlement.recheck'");
  assert.equal(rechecks.length, 2);
});

test("settlement: a late write found on re-read clears the check", async () => {
  const runId = await seedRun();
  let reads = 0;
  registry.register(payHandler(async () => { reads++; return reads >= 2 ? { state: "completed" as const, detail: "charge appeared", observed_count: 1 } : { state: "not_completed" as const, detail: "not yet" }; }));
  await enqueueSettlement(db, { projectId, runId, stepId: "step-1", operation: "payments.charge", payload: { operation: "payments.charge", idempotency_key: "order-4" } });
  const row = await claimNextSettlement(db, projectId);
  const r = await runSettlement({ db, registry, adapters: adapters(), reconcileDelaysMs: [1, 1] }, row!);
  assert.equal(r.result, "ok");
  assert.equal(r.incidentId, undefined);
});

test("settlement: a completed payment queues a check, and a read-only success does not", async () => {
  const runId = await seedRun();
  registry.register(payHandler(async () => ({ state: "completed", detail: "ok", observed_count: 1 })));
  registry.register({
    contract: { id: "h.read", operation: "http.read", idempotent: true, side_effect: "read", can_verify: true, timeout_ms: 1000 },
    description: "read",
    execute: async () => ({ ok: true, detail: "" }),
    verify: async () => ({ state: "completed" as const, detail: "ok" }),
  });
  const a = createApp({ db, registry, adapters: adapters(), adminToken: "op", projectId, sleep: async () => {} });
  const send = (op: string, side: string) =>
    a.app.request("/v1/events", {
      method: "POST",
      headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
      body: JSON.stringify({
        schema_version: "1", event_id: randomUUID(), occurred_at: new Date().toISOString(),
        agent_id: "a", run_id: runId, event_type: "step_completed", step_id: randomUUID(), sequence: 1,
        operation: { name: op, idempotent: false, side_effect: side, idempotency_key: "order-5" },
      }),
    });
  const paid = (await (await send("payments.charge", "payment")).json()) as any;
  const read = (await (await send("http.read", "read")).json()) as any;
  assert.ok(paid.settlement, "a successful payment is queued for settlement");
  assert.equal(read.settlement, undefined, "a read has nothing to settle");
  assert.equal(Number((await db.one<{ n: string }>("select count(*) n from settlements"))!.n), 1);
});
