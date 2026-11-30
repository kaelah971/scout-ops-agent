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

const ADMIN = "op";
const KEY = "sk_group_project_aaaaaaaaaa";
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

async function setup() {
  tickets = 0;
  db = await openDb();
  const ws = newId("ws");
  await db.query("insert into workspaces (id,name,owner_email) values ($1,'w','w@x')", [ws]);
  projectId = newId("prj");
  await db.query("insert into projects (id,workspace_id,name) values ($1,$2,'g')", [projectId, ws]);
  await db.query("insert into project_keys (id,project_id,prefix,key_hash) values ($1,$2,$3,$4)", [newId("key"), projectId, KEY.slice(0, 11), hashKey(KEY)]);
  registry = new HandlerRegistry();
}

const app = () => createApp({ db, registry, adapters: adapters(), adminToken: ADMIN, projectId, sleep: async () => {}, backoffBaseMs: 1 });

const fail = (a: ReturnType<typeof app>, runId: string) =>
  a.app.request("/v1/events", {
    method: "POST",
    headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      schema_version: "1",
      event_id: randomUUID(),
      occurred_at: new Date().toISOString(),
      agent_id: "a",
      run_id: runId,
      event_type: "step_failed",
      step_id: "s",
      sequence: 1,
      operation: { name: "crm.update_contact", idempotent: true, side_effect: "write" },
      error: { class: "permission", http_status: 403 },
    }),
  });

beforeEach(setup);
afterEach(async () => {
  await db.close();
});

test("grouping: ten identical failures become one incident with ten sightings", async () => {
  const a = app();
  const bodies: any[] = [];
  for (let i = 0; i < 10; i++) bodies.push(await (await fail(a, `run-${i}`)).json());
  await a.idle();

  const ids = new Set(bodies.map((b) => b.incident_id));
  assert.equal(ids.size, 1, "every agent gets the same incident id back");
  const head = await db.one<any>("select * from incidents where id = $1", [[...ids][0]]);
  assert.equal(head.occurrences, 10);
  assert.equal(head.status, "blocked");
  assert.ok(head.last_seen_at);

  const sightings = await db.query<any>("select status, group_id from incidents where id <> $1", [head.id]);
  assert.equal(sightings.length, 9);
  assert.ok(sightings.every((s) => s.status === "grouped" && s.group_id === head.id));

  assert.equal(Number((await db.one<{ n: string }>("select count(*) n from proposals"))!.n), 1, "one decision, not ten");
  assert.equal(tickets, 1, "one ticket, not ten");
});

test("grouping: a failure outside the window is a new incident", async () => {
  const a = app();
  const first = await (await fail(a, "run-a")).json();
  await a.idle();
  // Age the head past the grouping window.
  await db.query("update incidents set created_at = now() - interval '30 minutes' where id = $1", [first.incident_id]);
  const second = await (await fail(a, "run-b")).json();
  await a.idle();
  assert.notEqual(second.incident_id, first.incident_id);
  assert.equal(second.grouped_into, undefined);
  assert.equal(Number((await db.one<{ n: string }>("select count(*) n from incidents where status <> 'grouped'"))!.n), 2);
});

test("grouping: a different signature is its own incident", async () => {
  const a = app();
  const one = await (await fail(a, "run-1")).json();
  const other = await a.app.request("/v1/events", {
    method: "POST",
    headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      schema_version: "1", event_id: randomUUID(), occurred_at: new Date().toISOString(),
      agent_id: "a", run_id: "run-2", event_type: "step_failed", step_id: "s", sequence: 1,
      operation: { name: "crm.update_contact", idempotent: true, side_effect: "write" },
      error: { class: "timeout", http_status: 504 },
    }),
  });
  const otherJson = (await other.json()) as any;
  await a.idle();
  assert.notEqual(otherJson.incident_id, one.incident_id);
});
