import { serve } from "@hono/node-server";
import { mkdirSync } from "node:fs";
import { openDb } from "./db/pg.ts";
import { adaptersFromEnv } from "./adapters/index.ts";
import { defaultRegistry } from "./handlers/registry.ts";
import { configuredHandlers } from "./handlers/config.ts";
import { createApp } from "./api/routes.ts";
import { newId } from "./domain/ids.ts";
import { issueProjectKey } from "./api/auth.ts";
import { ensureOwner } from "./api/users.ts";
import { POLICY_VERSION } from "./policy.ts";
import { runWorker } from "./worker.ts";

const need = (k: string, fallback?: string) => {
  const v = process.env[k] ?? fallback;
  if (v === undefined) {
    console.error(`Missing required env var ${k}. See .env.example.`);
    process.exit(1);
  }
  return v;
};

const dataDir = process.env.SCOUT_DATA_DIR ?? "./data/pg";
mkdirSync(dataDir, { recursive: true });

const db = await openDb({ dir: process.env.DATABASE_URL ? undefined : dataDir, url: process.env.DATABASE_URL });

// One workspace, one project: this deployment is a single operator's control room. The
// schema already carries workspace_id and per-project keys so a real multi-tenant signup
// can be layered on without a migration.
let project = await db.one<{ id: string; workspace_id: string }>("select id, workspace_id from projects order by created_at limit 1");
if (!project) {
  const workspaceId = newId("ws");
  await db.query("insert into workspaces (id, name, owner_email) values ($1,$2,$3)", [
    workspaceId,
    process.env.SCOUT_WORKSPACE_NAME ?? "Personal",
    process.env.SCOUT_OWNER_EMAIL ?? "operator@localhost",
  ]);
  const projectId = newId("prj");
  await db.query("insert into projects (id, workspace_id, name) values ($1,$2,$3)", [projectId, workspaceId, process.env.SCOUT_PROJECT_NAME ?? "My agents"]);
  const seeded = process.env.SCOUT_PROJECT_KEY;
  if (seeded) {
    const { hashKey } = await import("./api/auth.ts");
    await db.query("insert into project_keys (id, project_id, prefix, key_hash, label) values ($1,$2,$3,$4,$5)", [
      newId("key"),
      projectId,
      seeded.slice(0, 11),
      hashKey(seeded),
      "seeded from environment",
    ]);
    console.log(JSON.stringify({ msg: "project.created", project_id: projectId, key: "from SCOUT_PROJECT_KEY" }));
  } else {
    const key = await issueProjectKey(db, projectId, "first key");
    console.log(JSON.stringify({ msg: "project.created", project_id: projectId, project_key: key, note: "shown once; set SCOUT_PROJECT_KEY on the agent side" }));
  }
  project = { id: projectId, workspace_id: workspaceId };
}

// The bootstrap admin token belongs to an owner row, so approvals have a person on them and
// more users can be added without a migration.
await ensureOwner(db, project.workspace_id, process.env.SCOUT_OWNER_EMAIL ?? "operator@localhost", need("SCOUT_ADMIN_TOKEN"));

const adapters = adaptersFromEnv();
const registry = defaultRegistry({ sprite: adapters.sprite });
// Handlers declared in the console are part of the registry from boot, not a demo switch.
for (const h of await configuredHandlers(db, project.id)) if (!registry.has(h.contract.operation)) registry.set(h);
const publicUrl = process.env.SCOUT_PUBLIC_URL;

const role = (process.env.SCOUT_ROLE ?? "all").toLowerCase();
const { app } = createApp({
  db,
  registry,
  adapters,
  adminToken: need("SCOUT_ADMIN_TOKEN"),
  projectId: project.id,
  publicUrl,
  // Anyone can read the console unless SCOUT_GUEST_CONSOLE=0. Changes always need a signed-in person.
  guestConsole: process.env.SCOUT_GUEST_CONSOLE !== "0",
  // With a dedicated worker, the API must not process incidents itself.
  queueInProcess: role === "all",
});

const port = Number(process.env.PORT ?? "8080");
if (role === "worker") {
  console.log(JSON.stringify({ msg: "worker.starting", project_id: project.id, engine: db.engine() }));
  await runWorker({ db, deps: { db, registry, adapters }, projectId: project.id });
  console.log(JSON.stringify({ msg: "worker.stopped" }));
  process.exit(0);
}

serve({ fetch: app.fetch, port, hostname: "0.0.0.0" }, () => {
  console.log(
    JSON.stringify({
      msg: "scout.listening",
      port,
      role,
      engine: db.engine(),
      policy_version: POLICY_VERSION,
      project_id: project.id,
      public_url: publicUrl ?? null,
      integrations: {
        assessor: adapters.assessor.name,
        assessor_configured: adapters.assessor.configured(),
        memory: adapters.memory.configured(),
        sprite: adapters.sprite.configured(),
        issues: adapters.issues.configured(),
      },
    }),
  );
});
