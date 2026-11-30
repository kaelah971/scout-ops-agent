import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { openDb, type DB } from "../src/db/pg.ts";
import { planRetention, applyRetention, eraseIncident } from "../src/retention.ts";
import type { MemoryStore } from "../src/adapters/types.ts";
import { newId } from "../src/domain/ids.ts";

let db: DB;
let projectId: string;
let deletedVectors: string[][];

const memory = (): MemoryStore => ({
  name: "fake",
  configured: () => true,
  query: async () => ({ status: "ok" as const, hits: [] }),
  upsert: async () => ({ status: "ok" as const }),
  delete: async (ids: string[]) => {
    deletedVectors.push(ids);
    return { status: "ok" as const };
  },
});

async function seedEvent(ageDays: number) {
  const old = new Date(Date.now() - ageDays * 24 * 3600 * 1000).toISOString();
  const eventId = newId("ev");
  await db.query("insert into events (project_id, event_id, event_type, body, received_at) values ($1,$2,'step_failed','{}'::jsonb,$3)", [projectId, eventId, old]);
  const agent = await db.one<{ id: string }>(
    "insert into agents (id, project_id, name) values ($1,$2,$3) returning id",
    [newId("agt"), projectId, "r-" + eventId],
  );
  const run = await db.one<{ id: string }>(
    "insert into runs (id, project_id, agent_id, external_run_id, started_at) values ($1,$2,$3,$4,$5) returning id",
    [newId("run"), projectId, agent!.id, "run-" + eventId, old],
  );
  const inc = newId("inc");
  await db.query("insert into incidents (id, project_id, run_id, status, error_signature, event_id, created_at) values ($1,$2,$3,'blocked','x:y:1',$4,$5)", [
    inc, projectId, run!.id, eventId, old,
  ]);
  const prop = newId("prop");
  await db.query("insert into proposals (id, incident_id, outcome, risk, payload, payload_hash, policy_version) values ($1,$2,'BLOCK','low','{}'::jsonb,'h','v')", [prop, inc]);
  await db.query("insert into attempts (id, proposal_id, action_id, kind, result) values ($1,$2,'a1','execute','failed')", [newId("att"), prop]);
  return inc;
}

beforeEach(async () => {
  deletedVectors = [];
  db = await openDb();
  const ws = newId("ws");
  await db.query("insert into workspaces (id,name,owner_email) values ($1,'w','w@x')", [ws]);
  projectId = newId("prj");
  await db.query("insert into projects (id,workspace_id,name) values ($1,$2,'r')", [projectId, ws]);
});

afterEach(async () => {
  await db.close();
});

test("retention: a dry run counts without deleting", async () => {
  await seedEvent(40);
  await seedEvent(2);
  const plan = await planRetention(db, projectId, 30);
  assert.equal(plan.incidents, 1);
  assert.equal(plan.runs, 1);
  const r = await applyRetention(db, memory(), { projectId, days: 30, dryRun: true });
  assert.equal(r.applied, false);
  assert.equal(Number((await db.one<{ n: string }>("select count(*) n from incidents"))!.n), 2);
});

test("retention: apply removes only what is older than the window, and the vectors with it", async () => {
  const oldInc = await seedEvent(40);
  const newInc = await seedEvent(2);
  const r = await applyRetention(db, memory(), { projectId, days: 30 });
  assert.equal(r.applied, true);
  assert.equal(r.deleted.incidents, 1);
  const left = await db.query<{ id: string }>("select id from incidents");
  assert.deepEqual(left.map((x) => x.id), [newInc]);
  assert.deepEqual(deletedVectors, [[oldInc]], "the vector is deleted for the same incident");
  const tomb = await db.one<any>("select action from audit where action = 'retention.applied'");
  assert.ok(tomb);
});

test("retention: a failing vector store does not silently pass", async () => {
  await seedEvent(40);
  const broken: MemoryStore = { ...memory(), delete: async () => ({ status: "unavailable" as const, note: "403" }) };
  const r = await applyRetention(db, broken, { projectId, days: 30 });
  assert.equal(r.applied, true);
  assert.equal(r.memory.status, "unavailable");
});

test("erasure: one incident, its children and its vector are gone; the audit keeps counts", async () => {
  const inc = await seedEvent(1);
  const r = await eraseIncident(db, memory(), { projectId, incidentId: inc, actor: "owner" });
  assert.equal(r.ok, true);
  assert.equal(await db.one("select 1 from incidents where id = $1", [inc]), null);
  assert.equal(Number((await db.one<{ n: string }>("select count(*) n from proposals"))!.n), 0);
  assert.equal(Number((await db.one<{ n: string }>("select count(*) n from attempts"))!.n), 0);
  assert.deepEqual(deletedVectors, [[inc]]);
  const tomb = await db.one<any>("select details from audit where action = 'incident.erased'");
  assert.equal(tomb.details.removed.proposals, 1);
  assert.equal(JSON.stringify(tomb.details).includes("x:y:1"), true, "the signature may remain as a tombstone");
  assert.equal(JSON.stringify(tomb.details).includes("payload"), false, "no content survives");
});
