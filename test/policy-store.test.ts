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
  const d = diffRules({ max_auto_retries: 3, min_confidence_for_auto: 0.5, high_risk_side_effects: ["payment"] }, { max_auto_retries: 3, min_confidence_for_auto: 0.8, high_risk_side_effects: ["payment", "destructive"] });
  assert.deepEqual(d.map((x) => x.key).sort(), ["high_risk_side_effects", "min_confidence_for_auto"]);
});
