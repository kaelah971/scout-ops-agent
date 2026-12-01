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
import { claimNextIncident } from "../src/pipeline.ts";
import { runWorker } from "../src/worker.ts";

const ADMIN = "op";
const KEY = "sk_worker_project_aaaaaaaa";
let db: DB;
let projectId: string;
let registry: HandlerRegistry;

const adapters = (): Adapters => ({
  assessor: new UnavailableAssessor("none", "off"),
  memory: new UnavailableMemory("off"),
  sprite: new UnavailableSprite("off"),
  issues: { name: "none", configured: () => false, file: async () => ({ ok: false }) },
  notifier: { name: "none", configured: () => false, send: async () => ({ ok: false }) },
  vault: { name: "none", configured: () => false, upload: async () => ({ ok: false }) },
});

async function setup() {
  db = await openDb();
  const ws = newId("ws");
  await db.query("insert into workspaces (id,name,owner_email) values ($1,'w','w@x')", [ws]);
  projectId = newId("prj");
  await db.query("insert into projects (id,workspace_id,name) values ($1,$2,'w')", [projectId, ws]);
  await db.query("insert into project_keys (id,project_id,prefix,key_hash) values ($1,$2,$3,$4)", [newId("key"), projectId, KEY.slice(0, 11), hashKey(KEY)]);
  registry = new HandlerRegistry();
}

const failEvent = (runId: string, operation = "crm.update_contact") => ({
  schema_version: "1",
  event_id: randomUUID(),
  occurred_at: new Date().toISOString(),
  agent_id: "a",
  run_id: runId,
  event_type: "step_failed",
  step_id: "s",
  sequence: 1,
  operation: { name: operation, idempotent: true, side_effect: "write" },
  error: { class: "permission", http_status: 403 },
});

beforeEach(setup);
afterEach(async () => {
  await db.close();
});

test("worker: the API leaves the incident open and the worker decides it", async () => {
  const api = createApp({ db, registry, adapters: adapters(), adminToken: ADMIN, projectId, queueInProcess: false });
  const res = await api.app.request("/v1/events", {
    method: "POST",
    headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
    body: JSON.stringify(failEvent("r1")),
  });
  const { incident_id } = (await res.json()) as any;
  assert.equal((await db.one<any>("select status from incidents where id = $1", [incident_id])).status, "open");

  const logs: any[] = [];
  await runWorker({ db, deps: { db, registry, adapters: adapters() }, projectId, once: true, onLog: (l) => logs.push(l) });
  assert.equal((await db.one<any>("select status from incidents where id = $1", [incident_id])).status, "blocked");
  assert.ok(logs.some((l) => l.msg === "worker.processed"));
});

test("worker: claiming is exclusive, so two workers never take the same incident", async () => {
  const api = createApp({ db, registry, adapters: adapters(), adminToken: ADMIN, projectId, queueInProcess: false });
  // Different operations, so grouping does not fold them into one incident.
  await api.app.request("/v1/events", { method: "POST", headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" }, body: JSON.stringify(failEvent("a", "crm.update_contact")) });
  await api.app.request("/v1/events", { method: "POST", headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" }, body: JSON.stringify(failEvent("b", "crm.delete_contact")) });
  const first = await claimNextIncident(db, projectId);
  const second = await claimNextIncident(db, projectId);
  const third = await claimNextIncident(db, projectId);
  assert.ok(first && second && first !== second);
  assert.equal(third, null);
});

test("worker: a processed incident is not claimed again", async () => {
  const api = createApp({ db, registry, adapters: adapters(), adminToken: ADMIN, projectId, queueInProcess: false });
  await api.app.request("/v1/events", { method: "POST", headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" }, body: JSON.stringify(failEvent("r3")) });
  await runWorker({ db, deps: { db, registry, adapters: adapters() }, projectId, once: true, onLog: () => {} });
  assert.equal(await claimNextIncident(db, projectId), null);
});

test("worker: a notification wakes it instead of waiting for the poll", async () => {
  const { createWake } = await import("../src/worker.ts");
  const wake = createWake();
  const started = Date.now();
  setTimeout(() => wake.ping(), 40);
  const how = await wake.wait(30_000);
  assert.equal(how, "notified");
  assert.ok(Date.now() - started < 2000, "woke on the ping, not the timeout");
});

test("worker: a missed notification still times out and polls again", async () => {
  const { createWake } = await import("../src/worker.ts");
  const wake = createWake();
  const how = await wake.wait(60);
  assert.equal(how, "timeout");
});

test("worker: a handler declared after the worker started is picked up", async () => {
  const api = createApp({ db, registry, adapters: adapters(), adminToken: ADMIN, projectId, queueInProcess: false });
  // Declared through the API, exactly like the console does — the worker never reloads its registry.
  const created = await api.app.request("/v1/handlers/config", {
    method: "POST",
    headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" },
    body: JSON.stringify({
      operation: "crm.update_contact",
      side_effect: "write",
      idempotent: "true",
      execute_url: "https://httpbin.org/status/200",
      verify_url: "https://httpbin.org/status/200",
      verify_expect: '{"status":[200]}',
    }),
  });
  assert.equal(created.status, 201);

  await api.app.request("/v1/events", { method: "POST", headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" }, body: JSON.stringify(failEvent("r-late")) });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response("ok", { status: 200 })) as typeof fetch;
  try {
    await runWorker({ db, deps: { db, registry, adapters: adapters() }, projectId, once: true, onLog: () => {} });
  } finally {
    globalThis.fetch = realFetch;
  }
  // 403 → BLOCK regardless; the point is the handler was found, so the incident is not
  // "no registered handler". Check the proposal names the configured handler.
  const prop = await db.one<any>("select handler_id, outcome from proposals order by created_at desc limit 1");
  assert.equal(prop.outcome, "BLOCK");
  assert.ok(prop.handler_id?.startsWith("cfg:"), `expected the console handler, got ${prop.handler_id}`);
});
