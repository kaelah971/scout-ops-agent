import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { timingSafeEqual } from "node:crypto";
import { type DB, projectForKey } from "./db.ts";
import { ingest } from "./ingest.ts";
import { processIncident, decideApproval, type PipelineDeps } from "./pipeline.ts";
import { incidentDetail, passport, passportMarkdown } from "./passport.ts";
import { world } from "./sim.ts";
import { POLICY_VERSION, DEFAULT_RULES } from "./policy.ts";

export interface AppConfig {
  adminToken: string;
  projectId: string;
  log?: (msg: string, extra?: unknown) => void;
}

const MAX_BATCH = 50;

function bearer(c: Context): string | null {
  const h = c.req.header("authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : null;
}

function safeEq(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createApp(deps: PipelineDeps, cfg: AppConfig) {
  const { db } = deps;
  const log = cfg.log ?? ((m, e) => console.log(JSON.stringify({ t: new Date().toISOString(), msg: m, ...(e as object) })));
  const app = new Hono<{ Variables: { projectId: string } }>();

  // In-process worker queue: incidents processed one at a time, after ingestion has been acknowledged.
  let queue: Promise<void> = Promise.resolve();
  const enqueue = (incidentId: string) => {
    queue = queue
      .then(() => processIncident(deps, incidentId))
      .catch((err) => log("pipeline.error", { incidentId, error: String(err) }));
  };
  const idle = () => queue;

  // Simple per-key rate limit for ingestion.
  const buckets = new Map<string, { tokens: number; at: number }>();
  const allow = (key: string, perMin = 240) => {
    const b = buckets.get(key) ?? { tokens: perMin, at: Date.now() };
    const refill = ((Date.now() - b.at) / 60000) * perMin;
    b.tokens = Math.min(perMin, b.tokens + refill);
    b.at = Date.now();
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    buckets.set(key, b);
    return true;
  };

  const projectAuth = async (c: Context, next: () => Promise<void>) => {
    if (c.req.query("key") || c.req.query("api_key")) return c.json({ error: "keys are not accepted in the URL" }, 400);
    const key = bearer(c);
    const pid = key ? projectForKey(db, key) : null;
    if (!pid) return c.json({ error: "invalid or missing project key" }, 401);
    if (!allow(pid)) return c.json({ error: "rate limit exceeded" }, 429);
    c.set("projectId", pid);
    await next();
  };
  const adminAuth = async (c: Context, next: () => Promise<void>) => {
    const t = bearer(c);
    if (!t || !safeEq(t, cfg.adminToken)) return c.json({ error: "admin token required" }, 401);
    c.set("projectId", cfg.projectId);
    await next();
  };

  app.get("/healthz", (c) => c.json({ ok: true, policy_version: POLICY_VERSION }));

  // ---- Ingestion (agents) ----
  app.post("/v1/events", bodyLimit({ maxSize: 256 * 1024, onError: (c) => c.json({ error: "payload too large" }, 413) }), projectAuth, async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid JSON" }, 400);
    }
    const items = body && typeof body === "object" && Array.isArray((body as any).events) ? (body as any).events : [body];
    if (items.length > MAX_BATCH) return c.json({ error: `batch exceeds ${MAX_BATCH} events` }, 413);
    const results = items.map((raw: unknown) => {
      const r = ingest(db, c.get("projectId"), raw);
      if (r.ok && !r.duplicate && r.incident_id) enqueue(r.incident_id);
      return r;
    });
    const anyBad = results.some((r: any) => !r.ok);
    return c.json(items.length === 1 ? results[0] : { results }, anyBad ? (items.length === 1 ? 400 : 207) : 202);
  });

  // ---- SIMULATED services the demo agent calls (project-key auth) ----
  const sim = new Hono<{ Variables: { projectId: string } }>();
  sim.use("*", projectAuth);
  sim.post("/arm", async (c) => {
    const { fixture } = (await c.req.json().catch(() => ({}))) as { fixture?: string };
    if (fixture === "weather_503") world.weatherFailuresLeft = 1;
    else if (fixture === "payment_timeout") world.paymentTimeoutAfterCommit = true;
    else return c.json({ error: "unknown fixture" }, 400);
    return c.json({ simulated: true, armed: fixture });
  });
  sim.get("/weather", (c) => {
    const r = world.weather(c.req.query("city") ?? "unknown");
    return c.json(r.body as object, r.status as any);
  });
  sim.post("/payments/charge", async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { idempotency_key?: string; amount_cents?: number };
    if (!b.idempotency_key) return c.json({ error: "idempotency_key required" }, 400);
    const r = world.charge(b.idempotency_key, Number(b.amount_cents ?? 0));
    return c.json(r.body as object, r.status as any);
  });
  sim.post("/crm/contacts", (c) => {
    const r = world.crm();
    return c.json(r.body as object, r.status as any);
  });
  app.route("/sim", sim);

  // ---- What did SCOUT decide? (agents) -------------------------------------------------
  // The agent that failed needs to know whether to carry on, stop, or wait for a human.
  // It gets the verdict and nothing else: no diagnosis, no evidence, no policy internals.
  app.get("/v1/incidents/:id/outcome", projectAuth, (c) => {
    const pid = c.get("projectId") as string;
    const incidentId = c.req.param("id") ?? "";
    const inc = db.prepare("SELECT id, status, severity, run_id FROM incidents WHERE id = ? AND project_id = ?").get(incidentId, pid) as
      | { id: string; status: string; severity: string; run_id: string }
      | undefined;
    if (!inc) return c.json({ error: "not found" }, 404);
    const props = db.prepare("SELECT outcome FROM proposals WHERE incident_id = ? ORDER BY created_at").all(inc.id) as { outcome: string }[];
    const outcome = props.length ? props[props.length - 1].outcome : null;
    // Only terminal states count as settled. Anything else (including a brand-new "open"
    // incident) means SCOUT is still working, and the agent must wait.
    const SETTLED = new Set(["recovered", "resolved_no_retry", "blocked", "awaiting_approval", "outcome_unknown", "failed", "blocked_by_policy"]);
    const settled = SETTLED.has(inc.status);
    return c.json({
      incident_id: inc.id,
      run_id: inc.run_id,
      decision: outcome,
      status: inc.status,
      settled,
      agent_may_continue: inc.status === "recovered" || inc.status === "resolved_no_retry",
    });
  });

  // ---- Dashboard API (admin token) ----
  const api = new Hono<{ Variables: { projectId: string } }>();
  api.use("*", adminAuth);
  api.get("/overview", (c) => {
    const pid = c.get("projectId");
    const count = (sql: string) => (db.prepare(sql).get(pid) as { n: number }).n;
    return c.json({
      agents: count("SELECT COUNT(*) n FROM agents WHERE project_id = ?"),
      runs: count("SELECT COUNT(*) n FROM runs WHERE project_id = ?"),
      active_runs: count("SELECT COUNT(*) n FROM runs WHERE project_id = ? AND status = 'running'"),
      incidents: count("SELECT COUNT(*) n FROM incidents WHERE project_id = ?"),
      awaiting_approval: count("SELECT COUNT(*) n FROM incidents WHERE project_id = ? AND status = 'awaiting_approval'"),
      recovered: count("SELECT COUNT(*) n FROM incidents WHERE project_id = ? AND status IN ('recovered','resolved_no_retry')"),
      blocked: count("SELECT COUNT(*) n FROM incidents WHERE project_id = ? AND status = 'blocked'"),
      sim: { charges: world.charges.size, charge_calls: world.chargeCalls },
    });
  });
  api.get("/agents", (c) => c.json(db.prepare("SELECT * FROM agents WHERE project_id = ? ORDER BY last_seen DESC").all(c.get("projectId"))));
  api.get("/runs", (c) => c.json(db.prepare("SELECT * FROM runs WHERE project_id = ? ORDER BY started_at DESC LIMIT 100").all(c.get("projectId"))));
  api.get("/runs/:id", (c) => {
    const pid = c.get("projectId");
    const run = db.prepare("SELECT * FROM runs WHERE project_id = ? AND id = ?").get(pid, c.req.param("id"));
    if (!run) return c.json({ error: "not found" }, 404);
    const steps = db.prepare("SELECT * FROM steps WHERE project_id = ? AND run_id = ? ORDER BY sequence, started_at").all(pid, c.req.param("id"));
    return c.json({ run, steps });
  });
  api.get("/incidents", (c) =>
    c.json(db.prepare("SELECT id, run_id, step_id, status, severity, error_signature, simulated, created_at, updated_at FROM incidents WHERE project_id = ? ORDER BY created_at DESC LIMIT 100").all(c.get("projectId"))),
  );
  api.get("/incidents/:id", (c) => {
    const d = incidentDetail(db, c.get("projectId"), c.req.param("id"));
    return d ? c.json(d) : c.json({ error: "not found" }, 404);
  });
  api.get("/incidents/:id/passport", (c) => {
    const p = passport(db, c.get("projectId"), c.req.param("id"));
    if (!p) return c.json({ error: "not found" }, 404);
    if (c.req.query("format") === "md") {
      c.header("content-disposition", `attachment; filename="evidence-passport-${p.summary.incident_id}.md"`);
      return c.text(passportMarkdown(p));
    }
    return c.json(p);
  });
  api.post("/incidents/:id/approve", async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as any;
    if (!["approve", "reject", "keep_paused"].includes(b.decision)) return c.json({ error: "decision must be approve|reject|keep_paused" }, 400);
    if (typeof b.proposal_id !== "string" || typeof b.payload_hash !== "string") return c.json({ error: "proposal_id and payload_hash required" }, 400);
    const own = db.prepare("SELECT 1 FROM incidents WHERE id = ? AND project_id = ?").get(c.req.param("id"), c.get("projectId"));
    if (!own) return c.json({ error: "not found" }, 404);
    const r = await decideApproval(deps, {
      incidentId: c.req.param("id"),
      proposalId: b.proposal_id,
      payloadHash: b.payload_hash,
      approver: String(b.approver ?? "owner").slice(0, 60),
      decision: b.decision,
      reason: typeof b.reason === "string" ? b.reason.slice(0, 500) : undefined,
    });
    return r.ok ? c.json(r) : c.json({ error: r.error }, r.code as any);
  });
  api.get("/handlers", (c) => c.json(deps.registry.list()));
  api.get("/policy", (c) => c.json({ version: POLICY_VERSION, rules: DEFAULT_RULES }));
  api.get("/integrations", async (c) =>
    c.json({
      jev: { configured: deps.adapters.assessor.configured() },
      pinecone: { configured: deps.adapters.memory.configured() },
      sprite: { configured: deps.adapters.sprite.configured() },
    }),
  );
  api.post("/integrations/sprite/test", async (c) => {
    const h = await deps.adapters.sprite.health();
    return c.json(h, h.ok ? 200 : 503);
  });
  api.get("/audit", (c) => c.json(db.prepare("SELECT * FROM audit WHERE project_id = ? ORDER BY seq DESC LIMIT 200").all(c.get("projectId"))));
  app.route("/v1", api);

  return { app, idle };
}
