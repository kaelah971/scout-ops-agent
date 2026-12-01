import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { openDb, type DB } from "../src/db/pg.ts";
import { activePolicy, diffRules, ensurePolicy, policyHistory, publishPolicy, revertPolicy } from "../src/policy-store.ts";
import { DEFAULT_RULES } from "../src/policy.ts";
import { newId } from "../src/domain/ids.ts";

let db: DB;
let projectId: string;

beforeEach(async () => {
  db = await openDb();
  const ws = newId("ws");
  await db.query("insert into workspaces (id,name,owner_email) values ($1,'w','w@x')", [ws]);
  projectId = newId("prj");
  await db.query("insert into projects (id,workspace_id,name) values ($1,$2,'p')", [projectId, ws]);
});
afterEach(async () => {
  await db.close();
});

test("policy: a project always has an active policy, created on first read", async () => {
  const p = await activePolicy(db, projectId);
  assert.deepEqual(p.rules, DEFAULT_RULES);
  assert.equal(Number((await db.one<{ n: string }>("select count(*) n from policies"))!.n), 1);
});

test("policy: publishing versions the change, attributes it, and keeps one active", async () => {
  await ensurePolicy(db, projectId);
  const r = await publishPolicy(db, { projectId, rules: { max_auto_retries: 1 }, note: "tighter", actor: "owner@x.dev" });
  assert.ok(r.version);
  assert.equal(r.version!.rules.max_auto_retries, 1);
  assert.deepEqual(r.diff, [{ key: "max_auto_retries", from: 3, to: 1 }]);

  const active = await activePolicy(db, projectId);
  assert.equal(active.rules.max_auto_retries, 1);
  assert.equal(active.created_by, "owner@x.dev");

  const actives = await db.query<any>("select id from policies where active");
  assert.equal(actives.length, 1, "exactly one active version");
  const auditRow = await db.one<any>("select details from audit where action = 'policy.published'");
  assert.equal(auditRow.details.diff[0].key, "max_auto_retries");
});

test("policy: an identical publish is refused rather than creating noise", async () => {
  await ensurePolicy(db, projectId);
  const r = await publishPolicy(db, { projectId, rules: { max_auto_retries: 3 }, actor: "owner@x.dev" });
  assert.match(r.error ?? "", /no change/);
});

test("policy: validation rejects an impossible budget before anything is written", async () => {
  await ensurePolicy(db, projectId);
  const r = await publishPolicy(db, { projectId, rules: { max_auto_retries: 99 }, actor: "owner@x.dev" });
  assert.match(r.error ?? "", /between 0 and 10/);
  assert.equal(Number((await db.one<{ n: string }>("select count(*) n from policies"))!.n), 1);
});

test("policy: reverting copies the old rules forward as a new version", async () => {
  const first = await ensurePolicy(db, projectId);
  await publishPolicy(db, { projectId, rules: { max_auto_retries: 1 }, actor: "owner@x.dev" });
  const back = await revertPolicy(db, { projectId, version: first.version, actor: "owner@x.dev" });
  assert.ok(back.version);
  const active = await activePolicy(db, projectId);
  assert.deepEqual(active.rules, DEFAULT_RULES);
  const history = await policyHistory(db, projectId);
  assert.equal(history.length, 3, "history stays linear: default, tightened, reverted");
  assert.equal(history[0].active, true);
});

test("policy: diff reports every changed key, not just the first", () => {
  const d = diffRules({ max_auto_retries: 3, min_confidence_for_auto: 0.5, high_risk_side_effects: ["payment"], require_idempotency_key_for: ["payment"] }, { max_auto_retries: 3, min_confidence_for_auto: 0.8, high_risk_side_effects: ["payment", "destructive"], require_idempotency_key_for: ["payment"] });
  assert.deepEqual(d.map((x) => x.key).sort(), ["high_risk_side_effects", "min_confidence_for_auto"]);
});

test("policy: a published change invalidates an approval granted under the old version", async () => {
  const { createApp } = await import("../src/api/routes.ts");
  const { HandlerRegistry } = await import("../src/handlers/registry.ts");
  const { UnavailableAssessor, UnavailableMemory, UnavailableSprite } = await import("../src/adapters/index.ts");
  const { hashKey } = await import("../src/api/auth.ts");
  const KEY = "sk_policy_project_aaaaaaaa";
  await db.query("insert into project_keys (id, project_id, prefix, key_hash) values ($1,$2,$3,$4)", [newId("key"), projectId, KEY.slice(0, 11), hashKey(KEY)]);

  const imports = await import("../src/adapters/index.ts");
  const reg = new HandlerRegistry();
  reg.register({
    contract: { id: "h.clean", operation: "workspace.cleanup", idempotent: true, side_effect: "destructive", can_verify: true, timeout_ms: 1000 },
    description: "cleanup",
    execute: async () => ({ ok: true, detail: "rm" }),
    verify: async () => ({ state: "unknown" as const, detail: "unreadable" }),
  });
  const a = createApp({
    db,
    registry: reg,
    adapters: { assessor: new UnavailableAssessor("none", "off"), memory: new UnavailableMemory("off"), sprite: new UnavailableSprite("off"), issues: { name: "none", configured: () => false, file: async () => ({ ok: false }) }, notifier: { name: "none", configured: () => false, send: async () => ({ ok: false }) }, vault: { name: "none", configured: () => false, upload: async () => ({ ok: false }) } },
    adminToken: "owner-token",
    projectId,
    sleep: async () => {},
    backoffBaseMs: 1,
  });

  const res = await a.app.request("/v1/events", {
    method: "POST",
    headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      schema_version: "1", event_id: newId("ev"), occurred_at: new Date().toISOString(),
      agent_id: "a", run_id: newId("run"), event_type: "step_failed", step_id: "s", sequence: 1,
      operation: { name: "workspace.cleanup", idempotent: true, side_effect: "destructive" },
      error: { class: "http_5xx", http_status: 500 },
    }),
  });
  const { incident_id } = (await res.json()) as any;
  await a.idle();
  const prop = await db.one<any>("select id, payload_hash, policy_version from proposals where incident_id = $1 order by created_at desc limit 1", [incident_id]);

  // A rule change after the approval was requested.
  const published = await publishPolicy(db, { projectId, rules: { max_auto_retries: 2 }, actor: "owner@x.dev" });
  assert.ok(published.version);

  const approve = await a.app.request(`/v1/incidents/${incident_id}/approve`, {
    method: "POST",
    headers: { authorization: "Bearer owner-token", "content-type": "application/json" },
    body: JSON.stringify({ proposal_id: prop.id, payload_hash: prop.payload_hash, decision: "approve" }),
  });
  assert.equal(approve.status, 409);
  assert.match(((await approve.json()) as any).error, /policy moved/);
});
