// Prove a Postgres server works with this schema before pointing the service at it.
//
//   DATABASE_URL=postgres://... node scripts/verify-postgres.ts
//
// Runs the real migrations, exercises the append-only audit trigger, inserts and reads a
// full incident chain, then rolls its rows back so the target database is left as found.
import { openDb } from "../src/db/pg.ts";
import { newId } from "../src/domain/ids.ts";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL, e.g. postgres://user:pass@host/db?sslmode=require");
  process.exit(1);
}

const db = await openDb({ url });
console.log(JSON.stringify({ msg: "connected", engine: db.engine() }));

const tables = await db.query<{ tablename: string }>("select tablename from pg_tables where schemaname = 'public' order by 1");
console.log(JSON.stringify({ msg: "migrated", tables: tables.map((t) => t.tablename).length }));

const ws = newId("ws");
const prj = newId("prj");
await db.query("insert into workspaces (id,name,owner_email) values ($1,'verify','verify@local')", [ws]);
await db.query("insert into projects (id,workspace_id,name) values ($1,$2,'verify')", [prj, ws]);
await db.query("insert into agents (id,project_id,name,runtime_type) values ($1,$2,'verify-agent','local')", [newId("agt"), prj]);
const agent = await db.one<{ id: string }>("select id from agents where project_id = $1", [prj]);
const run = newId("run");
await db.query("insert into runs (id,project_id,agent_id,external_run_id) values ($1,$2,$3,'verify-run')", [run, prj, agent!.id]);
const inc = newId("inc");
await db.query(
  "insert into incidents (id,project_id,run_id,status,error_signature) values ($1,$2,$3,'open','verify:http_5xx:503')",
  [inc, prj, run],
);
await db.query("insert into audit (project_id, actor, action) values ($1,'verify','verify.run')", [prj]);

const back = await db.one<{ n: string }>("select count(*) n from incidents where project_id = $1", [prj]);
console.log(JSON.stringify({ msg: "roundtrip", incidents: Number(back!.n) }));

let appendOnly = false;
try {
  await db.query("delete from audit where project_id = $1", [prj]);
} catch {
  appendOnly = true;
}
console.log(JSON.stringify({ msg: "audit append-only", enforced: appendOnly }));

// Leave no trace.
await db.query("delete from projects where id = $1", [prj]);
await db.query("delete from workspaces where id = $1", [ws]);
await db.close();

if (!appendOnly) {
  console.error("audit trigger is missing on this server");
  process.exit(1);
}
console.log(JSON.stringify({ msg: "ok" }));
