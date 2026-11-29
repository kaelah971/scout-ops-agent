import { serve } from "@hono/node-server";
import { readFileSync } from "node:fs";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb, ensureProject } from "./db.ts";
import { defaultRegistry } from "./handlers.ts";
import { adaptersFromEnv } from "./adapters/index.ts";
import { createApp } from "./app.ts";
import { renderDemoPage } from "./demo-page.ts";
import { POLICY_VERSION } from "./policy.ts";

const env = (k: string, fallback?: string) => {
  const v = process.env[k] ?? fallback;
  if (v === undefined) {
    console.error(`Missing required env var ${k}. See .env.example.`);
    process.exit(1);
  }
  return v;
};

const dbPath = env("SCOUT_DB", "./data/scout.db");
mkdirSync(dirname(dbPath), { recursive: true });
const db = openDb(dbPath);
const projectId = env("SCOUT_PROJECT_ID", "default");
ensureProject(db, projectId, "My agents", env("SCOUT_PROJECT_KEY"));

const adapters = adaptersFromEnv();
const registry = defaultRegistry(adapters.sprite);
const { app } = createApp({ db, registry, adapters }, { adminToken: env("SCOUT_ADMIN_TOKEN"), projectId });

const here = dirname(fileURLToPath(import.meta.url));
const indexHtml = readFileSync(join(here, "..", "public", "index.html"), "utf8");
app.get("/", (c) => c.html(indexHtml));

// Public, read-only view. A judge should not need a token to see that this works.
app.get("/demo", (c) =>
  c.html(
    renderDemoPage(db, projectId, {
      policyVersion: POLICY_VERSION,
      memory: adapters.memory.configured(),
      assessor: adapters.assessor.configured(),
      sprite: adapters.sprite.configured(),
    }),
  ),
);

const port = Number(env("PORT", "8080"));
serve({ fetch: app.fetch, port, hostname: "0.0.0.0" }, () => {
  console.log(
    JSON.stringify({
      msg: "scout.listening",
      port,
      integrations: {
        jev: adapters.assessor.configured(),
        pinecone: adapters.memory.configured(),
        sprite: adapters.sprite.configured(),
      },
    }),
  );
});
