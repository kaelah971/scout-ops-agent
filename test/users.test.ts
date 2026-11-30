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
import { createUser, principalForToken } from "../src/api/users.ts";

const ADMIN = "bootstrap-owner-token";
const KEY = "sk_users_project_aaaaaaaaa";
let db: DB;
let projectId: string;
let workspaceId: string;

const adapters = (): Adapters => ({
  assessor: new UnavailableAssessor("none", "off"),
  memory: new UnavailableMemory("off"),
  sprite: new UnavailableSprite("off"),
  issues: { name: "none", configured: () => false, file: async () => ({ ok: false }) },
  notifier: { name: "none", configured: () => false, send: async () => ({ ok: false }) },
  vault: { name: "none", configured: () => false, upload: async () => ({ ok: false }) },
});
const registry = () => {
  const r = new HandlerRegistry();
  r.register({
    contract: { id: "h.clean", operation: "workspace.cleanup", idempotent: true, side_effect: "destructive", can_verify: true, timeout_ms: 1000 },
    description: "cleanup",
    execute: async () => ({ ok: true, detail: "rm" }),
    verify: async () => ({ state: "unknown" as const, detail: "remote state unreadable" }),
  });
  return r;
};
const app = () => createApp({ db, registry: registry(), adapters: adapters(), adminToken: ADMIN, projectId, sleep: async () => {} });

async function signIn(a: ReturnType<typeof app>, token: string) {
  const res = await a.app.request("/login", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token }) });
  return res.headers.get("set-cookie")?.split(";")[0] ?? "";
}

async function awaitingIncident(a: ReturnType<typeof app>) {
  const res = await a.app.request("/v1/events", {
    method: "POST",
    headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      schema_version: "1", event_id: randomUUID(), occurred_at: new Date().toISOString(),
      agent_id: "a", run_id: randomUUID(), event_type: "step_failed", step_id: "s", sequence: 1,
      operation: { name: "workspace.cleanup", idempotent: true, side_effect: "destructive" },
      error: { class: "http_5xx", http_status: 500 },
    }),
  });
  const { incident_id } = (await res.json()) as any;
  await a.idle();
  const prop = await db.one<any>("select id, payload_hash from proposals where incident_id = $1 order by created_at desc limit 1", [incident_id]);
  return { incident_id, prop };
}

beforeEach(async () => {
  db = await openDb();
  const ws = newId("ws");
  workspaceId = ws;
  await db.query("insert into workspaces (id,name,owner_email) values ($1,'w','owner@x.dev')", [ws]);
  projectId = newId("prj");
  await db.query("insert into projects (id,workspace_id,name) values ($1,$2,'p')", [projectId, ws]);
  await db.query("insert into project_keys (id,project_id,prefix,key_hash) values ($1,$2,$3,$4)", [newId("key"), projectId, KEY.slice(0, 11), hashKey(KEY)]);
});
afterEach(async () => {
  await db.close();
});

test("users: the bootstrap token is an owner; a member cannot create people or keys", async () => {
  const a = app();
  const { token } = await createUser(db, { workspaceId, email: "member@x.dev", role: "member" });
  const asMember = { authorization: `Bearer ${token}` };

  const created = await a.app.request("/v1/users", { method: "POST", headers: { ...asMember, "content-type": "application/json" }, body: JSON.stringify({ email: "new@x.dev", role: "member" }) });
  assert.equal(created.status, 403);

  const keys = await a.app.request("/v1/keys", { method: "POST", headers: { ...asMember, "content-type": "application/json" }, body: JSON.stringify({ label: "x" }) });
  assert.equal(keys.status, 403);

  const asOwner = { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" };
  const ok = await a.app.request("/v1/users", { method: "POST", headers: asOwner, body: JSON.stringify({ email: "new@x.dev", role: "viewer" }) });
  assert.equal(ok.status, 201);
  const body = (await ok.json()) as any;
  assert.match(body.token, /^sk_user_/);
});

test("users: a viewer can read but cannot approve", async () => {
  const a = app();
  const { token } = await createUser(db, { workspaceId, email: "viewer@x.dev", role: "viewer" });
  const { incident_id, prop } = await awaitingIncident(a);

  const read = await a.app.request(`/v1/incidents/${incident_id}`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(read.status, 200);

  const approve = await a.app.request(`/v1/incidents/${incident_id}/approve`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ proposal_id: prop.id, payload_hash: prop.payload_hash, decision: "approve" }),
  });
  assert.equal(approve.status, 403);
});

test("users: a member can approve, and the approval records their email", async () => {
  const a = app();
  const { token } = await createUser(db, { workspaceId, email: "rous@x.dev", role: "member" });
  const { incident_id, prop } = await awaitingIncident(a);

  const approve = await a.app.request(`/v1/incidents/${incident_id}/approve`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ proposal_id: prop.id, payload_hash: prop.payload_hash, decision: "reject" }),
  });
  assert.equal(approve.status, 200);
  const row = await db.one<any>("select approver from approvals order by created_at desc limit 1");
  assert.equal(row.approver, "rous@x.dev");
});

test("users: a session cookie signs someone in, and a disabled person is locked out", async () => {
  const a = app();
  const { token, user } = await createUser(db, { workspaceId, email: "sess@x.dev", role: "member" });
  const cookie = await signIn(a, token);
  assert.match(cookie, /^scout_session=/);
  const me = await a.app.request("/v1/users", { headers: { cookie } });
  assert.equal(me.status, 200);

  await db.query("update users set disabled = true where id = $1", [user.id]);
  assert.equal(await principalForToken(db, token), null);
  const after = await a.app.request("/v1/users", { headers: { cookie } });
  assert.equal(after.status, 401);
});

test("users: a bad token does not sign anyone in", async () => {
  const a = app();
  const res = await a.app.request("/login", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: "nope" }) });
  assert.equal(res.status, 401);
});
