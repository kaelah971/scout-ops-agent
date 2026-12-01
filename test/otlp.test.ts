import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { openDb, type DB } from "../src/db/pg.ts";
import { createApp } from "../src/api/routes.ts";
import { HandlerRegistry } from "../src/handlers/registry.ts";
import { UnavailableAssessor, UnavailableMemory, UnavailableSprite } from "../src/adapters/index.ts";
import type { Adapters } from "../src/adapters/index.ts";
import { hashKey } from "../src/api/auth.ts";
import { newId } from "../src/domain/ids.ts";
import { otlpToEvents } from "../src/otlp.ts";

const KEY = "sk_otlp_project_aaaaaaaaaa";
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
const app = () => createApp({ db, registry, adapters: adapters(), adminToken: "op", projectId, sleep: async () => {}, backoffBaseMs: 1 });

const span = (over: Record<string, unknown> = {}) => ({
  traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
  spanId: "00f067aa0ba902b7",
  name: "crm.update_contact",
  startTimeUnixNano: String(Date.now() * 1_000_000),
  endTimeUnixNano: String((Date.now() + 40) * 1_000_000),
  status: { code: 2, message: "403 Forbidden api_key=sk-live-SHOULDNOTSURVIVE" },
  attributes: [
    { key: "http.status_code", value: { intValue: 403 } },
    { key: "scout.side_effect", value: { stringValue: "write" } },
  ],
  ...over,
});

const payload = (spans: any[]) => ({
  resourceSpans: [
    {
      resource: { attributes: [{ key: "service.name", value: { stringValue: "checkout-agent" } }] },
      scopeSpans: [{ spans }],
    },
  ],
});

beforeEach(async () => {
  db = await openDb();
  const ws = newId("ws");
  await db.query("insert into workspaces (id,name,owner_email) values ($1,'w','w@x')", [ws]);
  projectId = newId("prj");
  await db.query("insert into projects (id,workspace_id,name) values ($1,$2,'o')", [projectId, ws]);
  await db.query("insert into project_keys (id,project_id,prefix,key_hash) values ($1,$2,$3,$4)", [newId("key"), projectId, KEY.slice(0, 11), hashKey(KEY)]);
  registry = new HandlerRegistry();
});
afterEach(async () => {
  await db.close();
});

test("otlp: a failed span becomes a step_failed with a classified error", () => {
  const r = otlpToEvents(payload([span()]));
  assert.equal(r.accepted, 1);
  const e = r.events[0];
  assert.equal(e.event_type, "step_failed");
  assert.equal(e.agent_id, "checkout-agent");
  assert.equal(e.run_id, "4bf92f3577b34da6a3ce929d0e0e4736");
  assert.equal(e.step_id, "00f067aa0ba902b7");
  assert.equal(e.error?.class, "permission");
  assert.equal(e.error?.http_status, 403);
  assert.ok(!String(e.error?.message ?? "").includes("SHOULDNOTSURVIVE"), "the message is redacted");
});

test("otlp: a healthy span is a completed step, not an incident", async () => {
  const a = app();
  const res = await a.app.request("/v1/otlp", {
    method: "POST",
    headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
    body: JSON.stringify(payload([span({ status: { code: 0 }, attributes: [{ key: "http.status_code", value: { intValue: 200 } }] })])),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as any;
  assert.equal(body.accepted, 1);
  assert.deepEqual(body.incidents, []);
  await a.idle();
  assert.equal(Number((await db.one<{ n: string }>("select count(*) n from incidents"))!.n), 0);
  assert.equal((await db.one<any>("select status from steps limit 1")).status, "completed");
});

test("otlp: a failed span creates one incident, deduplicated on replay", async () => {
  const a = app();
  const send = () =>
    a.app.request("/v1/otlp", {
      method: "POST",
      headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
      body: JSON.stringify(payload([span()])),
    });
  const first = (await (await send()).json()) as any;
  await a.idle();
  const second = (await (await send()).json()) as any;
  assert.equal(first.accepted, 1);
  assert.equal(first.incidents.length, 1);
  assert.equal(second.duplicates, 1, "the same span id is not a second incident");
  assert.equal(Number((await db.one<{ n: string }>("select count(*) n from incidents"))!.n), 1);
});

test("otlp: a trace with several spans stays one run, and sequence follows time", async () => {
  const base = Date.now() * 1_000_000;
  const spans = [
    span({ spanId: "aaaa", name: "cart.build", status: { code: 0 }, startTimeUnixNano: String(base), attributes: [] }),
    span({ spanId: "bbbb", name: "payments.charge", startTimeUnixNano: String(base + 5_000_000), attributes: [{ key: "http.status_code", value: { intValue: 504 } }, { key: "scout.side_effect", value: { stringValue: "payment" } }] }),
  ];
  const a = app();
  const res = await a.app.request("/v1/otlp", {
    method: "POST",
    headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
    body: JSON.stringify(payload(spans)),
  });
  const body = (await res.json()) as any;
  await a.idle();
  assert.equal(body.accepted, 2);
  assert.equal(Number((await db.one<{ n: string }>("select count(*) n from runs"))!.n), 1);
  assert.equal(Number((await db.one<{ n: string }>("select count(*) n from steps"))!.n), 2);
  assert.equal(Number((await db.one<{ n: string }>("select count(*) n from incidents"))!.n), 1);
});

test("otlp: malformed payloads are refused with a reason", async () => {
  const a = app();
  const res = await a.app.request("/v1/otlp", {
    method: "POST",
    headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ nothing: true }),
  });
  assert.equal(res.status, 400);
  const body = (await res.json()) as any;
  assert.match(body.errors[0], /resourceSpans/);
});
