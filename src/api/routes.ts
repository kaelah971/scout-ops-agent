// HTTP surface: agent ingestion, the console API, and the server-rendered console.
import { Hono } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { DB } from "../db/pg.ts";
import { ingest } from "../ingest.ts";
import { processIncident, decideApproval, APPROVAL_TTL_MS } from "../pipeline.ts";
import type { Adapters } from "../adapters/index.ts";
import type { HandlerRegistry } from "../handlers/registry.ts";
import { POLICY_VERSION, DEFAULT_RULES } from "../policy.ts";
import { incidentDetail, passportJson, passportMarkdown } from "../evidence.ts";
import { SESSION_COOKIE, issueSession, verifySession, bearer, projectForKey, issueProjectKey, safeEqual } from "./auth.ts";
import { createHmac, randomUUID } from "node:crypto";
import { isReadAllowed } from "../handlers/registry.ts";
import { handlerFromConfig, safeEndpoint, type HandlerConfigRow } from "../handlers/config.ts";
import { listGatewayConnectors } from "../adapters/gateway.ts";
import { simulatePolicy } from "../policy-sim.ts";
import { asJson } from "../domain/json.ts";
import { planRetention, applyRetention, eraseIncident, DEFAULT_RETENTION_DAYS } from "../retention.ts";
import { computeMetrics } from "../metrics.ts";
import { otlpToEvents } from "../otlp.ts";
import { enqueueSettlement, SETTLE_SIDE_EFFECTS, runSettlement, claimNextSettlement } from "../settlement.ts";
import { configuredHandlerFor } from "../handlers/config.ts";
import { activePolicy, policyHistory, publishPolicy, revertPolicy, validateRules } from "../policy-store.ts";
import { principalForToken, createUser, listUsers, setUserDisabled, roleAtLeast, ROLES, type Principal, type Role } from "./users.ts";
import { audit } from "../db/audit.ts";
import { newId } from "../domain/ids.ts";
import * as ui from "../web/pages.ts";

export interface AppDeps {
  db: DB;
  registry: HandlerRegistry;
  adapters: Adapters;
  adminToken: string;
  projectId: string;
  publicUrl?: string;
  /** Let anyone read the console without signing in. Changes still need a person with a role. Default true. */
  guestConsole?: boolean;
  /** false when a separate worker owns the queue. */
  queueInProcess?: boolean;
  sleep?: (ms: number) => Promise<void>;
  backoffBaseMs?: number;
  reconcileDelaysMs?: number[];
}

type Vars = { projectId: string; principal: Principal };

/** Safely exercise a console handler: verification only. Execute is never called here. */
async function testHandlerVerification(db: DB, row: HandlerConfigRow, actor: string) {
  const h = handlerFromConfig(row);
  if (!h) return { error: "Handler URLs are not valid https endpoints." };
  const started = Date.now();
  const result = h.verify
    ? await h.verify({ operation: row.operation, idempotency_key: `test-${newId("x")}`, args: {} })
    : { state: "unknown" as const, detail: "No verification endpoint configured." };
  const ms = Date.now() - started;
  await audit(db, row.project_id, actor, result.state === "completed" ? "handler.verified" : "handler.verify_failed", row.id, {
    state: result.state,
    detail: result.detail,
    ms,
  });
  return { result: { ...result, ms } };
}

export function createApp(deps: AppDeps) {
  const { db, registry, adapters, adminToken, projectId } = deps;
  const pipeline = { db, registry, adapters, sleep: deps.sleep, backoffBaseMs: deps.backoffBaseMs, reconcileDelaysMs: deps.reconcileDelaysMs };

  // Incidents are processed one at a time, after the event has been acknowledged.
  let chain: Promise<unknown> = Promise.resolve();
  const queueInProcess = deps.queueInProcess !== false;
  const enqueue = (incidentId: string) => {
    if (!queueInProcess) return Promise.resolve(); // a worker will claim it
    chain = chain.then(() => processIncident(pipeline, incidentId)).catch((err) => {
      console.error(JSON.stringify({ msg: "pipeline.error", incidentId, error: String(err) }));
    });
    return chain;
  };
  const idle = () => chain;

  /** Wait until SCOUT has reached a terminal status, whether it processed in-process or in a worker. */
  const settled = async (incidentId: string, timeoutMs = 25_000) => {
    const terminal = new Set(["recovered", "resolved_no_retry", "blocked", "awaiting_approval", "outcome_unknown", "failed", "rejected", "recovery_unavailable", "recovery_failed"]);
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const row = await db.one<{ status: string }>("select status from incidents where id = $1", [incidentId]);
      if (!row || terminal.has(row.status)) return row?.status ?? null;
      await new Promise((r) => setTimeout(r, 250));
    }
    return null;
  };

  // Public sandbox: anyone can watch one real request. Rate limited, and the result is
  // reachable only through a signed link for that run.
  const recent = new Map<string, number[]>();
  const rateLimited = (ip: string) => {
    const now = Date.now();
    const keep = (recent.get(ip) ?? []).filter((t) => now - t < 60 * 60 * 1000);
    if (keep.length >= 12) return true;
    keep.push(now);
    recent.set(ip, keep);
    return false;
  };
  const signRun = (runId: string) => `${runId}.${createHmac("sha256", adminToken).update(`run:${runId}`).digest("base64url")}`;
  const readRunToken = (token: string) => {
    const i = token.lastIndexOf(".");
    if (i < 1) return null;
    const runId = token.slice(0, i);
    const sig = token.slice(i + 1);
    const expect = createHmac("sha256", adminToken).update(`run:${runId}`).digest("base64url");
    return safeEqual(sig, expect) ? runId : null;
  };

  const addHandlerRow = async (b: Record<string, string>) => {
    const executeUrl = safeEndpoint(String(b.execute_url ?? ""));
    if (!executeUrl) return { error: "execute URL must be https to a public host" };
    if (!/^[a-z0-9][a-z0-9_.-]{1,60}$/i.test(String(b.operation ?? ""))) return { error: "operation must look like service.action" };
    const verifyUrl = b.verify_url ? safeEndpoint(String(b.verify_url)) : null;
    if (b.verify_url && !verifyUrl) return { error: "verify URL must be https to a public host" };
    let expect: unknown = { status: [200] };
    try {
      expect = b.verify_expect ? JSON.parse(String(b.verify_expect)) : expect;
    } catch {
      return { error: 'verification expectation must be JSON, e.g. {"status":[200]}' };
    }
    if (registry.has(String(b.operation))) return { error: `a built-in handler already owns ${b.operation}` };
    const id = newId("hcfg");
    await db.query(
      `insert into handler_configs (id, project_id, operation, side_effect, idempotent, timeout_ms, execute_url, execute_method, verify_url, verify_expect, description)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [id, projectId, b.operation, b.side_effect ?? "write", b.idempotent === "true", Number(b.timeout_ms ?? 8000), executeUrl, b.execute_method ?? "POST", verifyUrl, JSON.stringify(expect), b.description ?? null],
    );
    const row = await db.one<HandlerConfigRow>("select * from handler_configs where id = $1", [id]);
    const h = row ? handlerFromConfig(row) : null;
    if (h) registry.set(h);
    return { id };
  };

  const app = new Hono<{ Variables: Vars }>();
  const integrations = () => ({
    assessor: adapters.assessor.configured(),
    memory: adapters.memory.configured(),
    sprite: adapters.sprite.configured(),
    issues: adapters.issues.configured(),
    notifier: adapters.notifier.configured(),
    vault: adapters.vault.configured(),
  });
  const guestConsole = deps.guestConsole ?? true;
  const chrome = async (c: any): Promise<ui.Chrome> => {
    const ws = await db.one<{ owner_email: string }>("select owner_email from workspaces order by created_at limit 1");
    const p = await principalOf(c);
    return { email: p?.email ?? ws?.owner_email ?? "operator", integrations: integrations(), guest: !p };
  };

  // ---------- auth ----------
  // Two ways to be a person: a per-user token (hashed at rest) or a signed session cookie.
  // The bootstrap admin token always maps to an owner, so an upgrade never locks anyone out.
  const BOOTSTRAP: Principal = { id: "bootstrap", email: "operator@bootstrap", role: "owner", name: "Owner" };
  const sessionValue = (userId: string) => {
    const exp = Date.now() + 12 * 60 * 60 * 1000;
    return `${userId}.${exp}.${createHmac("sha256", adminToken).update(`u:${userId}:${exp}`).digest("base64url")}`;
  };
  const sessionUser = (value: string | undefined): string | null => {
    if (!value) return null;
    const parts = value.split(".");
    if (parts.length !== 3) return null;
    const [id, exp, sig] = parts;
    if (Number(exp) < Date.now()) return null;
    const expected = createHmac("sha256", adminToken).update(`u:${id}:${exp}`).digest("base64url");
    return safeEqual(sig, expected) ? id : null;
  };
  const principalOf = async (c: any): Promise<Principal | null> => {
    const token = bearer(c.req.header("authorization"));
    if (token) {
      if (safeEqual(token, adminToken)) return BOOTSTRAP;
      return principalForToken(db, token);
    }
    const id = sessionUser(getCookie(c, SESSION_COOKIE) ?? undefined);
    if (!id) return null;
    if (id === "bootstrap") return BOOTSTRAP;
    const row = await db.one<Principal & { disabled: boolean }>("select id, email, role, name, disabled from users where id = $1", [id]);
    return row && !row.disabled ? { id: row.id, email: row.email, role: row.role, name: row.name } : null;
  };
  const projectAuth = async (c: any, next: any) => {
    if (c.req.query("key") || c.req.query("api_key")) return c.json({ error: "keys are not accepted in the URL" }, 400);
    const key = bearer(c.req.header("authorization"));
    const pid = key ? await projectForKey(db, key) : null;
    if (!pid) return c.json({ error: "invalid or missing project key" }, 401);
    c.set("projectId", pid);
    await next();
  };
  const operator = async (c: any, next: any) => {
    const p = await principalOf(c);
    if (!p) return c.json({ error: "operator token required" }, 401);
    c.set("principal", p);
    await next();
  };
  const requireRole = (min: Role) => async (c: any, next: any) => {
    const p = await principalOf(c);
    if (!p) return c.json({ error: "operator token required" }, 401);
    if (!roleAtLeast(p.role, min)) return c.json({ error: `${min} role required` }, 403);
    c.set("principal", p);
    await next();
  };
  const isOperator = async (c: any) => (await principalOf(c)) !== null;
  const actor = async (c: any) => (await principalOf(c))?.email ?? "operator";
  const pageRole = async (c: any, min: Role) => {
    const p = await principalOf(c);
    return p && roleAtLeast(p.role, min) ? p : null;
  };

  app.get("/healthz", (c) => c.json({ ok: true, policy_version: POLICY_VERSION, engine: db.engine() }));

  // ---------- agent ingestion ----------
  app.post("/v1/events", projectAuth, async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid JSON" }, 400);
    }
    const r = await ingest(db, c.get("projectId"), body);
    if (!r.ok) return c.json({ error: r.error }, 400);
    // A grouped sighting does not get its own decision: the head already has one.
    if (r.incident_id && !r.duplicate && !r.grouped_into) void enqueue(r.incident_id);

    // A success on a payment or message is the agent's claim, not proof. Queue a settlement
    // check so a silent duplicate is caught by the provider's own ledger.
    let settlement: string | undefined;
    if (r.ok && !r.duplicate) {
      const body = await db.one<{ body: any }>("select body from events where project_id = $1 and event_id = $2", [c.get("projectId"), r.event_id]);
      const event = asJson<any>(body?.body);
      if (event?.event_type === "step_completed") {
        const handler = (await configuredHandlerFor(db, c.get("projectId"), event.operation?.name)) ?? registry.forOperation(event.operation?.name);
        if (handler?.verify && (SETTLE_SIDE_EFFECTS as readonly string[]).includes(handler.contract.side_effect)) {
          settlement = await enqueueSettlement(db, {
            projectId: c.get("projectId"),
            runId: event.run_id,
            stepId: event.step_id,
            operation: event.operation.name,
            payload: { operation: event.operation.name, idempotency_key: event.operation?.idempotency_key, args: event.evidence?.safe_metadata ?? {} },
          });
        }
      }
    }
    return c.json({ ok: true, duplicate: r.duplicate, event_id: r.event_id, incident_id: r.incident_id, settlement });
  });

  // OpenTelemetry ingress: the same pipeline, without asking anyone to adopt our SDK.
  app.post("/v1/otlp", projectAuth, async (c) => {
    let payload: unknown;
    try {
      payload = await c.req.json();
    } catch {
      return c.json({ error: "invalid JSON" }, 400);
    }
    const mapped = otlpToEvents(payload);
    if (mapped.accepted === 0) return c.json({ accepted: 0, dropped: mapped.dropped, errors: mapped.errors }, 400);

    let duplicates = 0;
    const incidents: string[] = [];
    for (const event of mapped.events) {
      const r = await ingest(db, c.get("projectId"), event);
      if (!r.ok) {
        mapped.errors.push(r.error);
        continue;
      }
      if (r.duplicate) duplicates++;
      if (r.incident_id) incidents.push(r.incident_id);
      if (r.incident_id && !r.duplicate && !r.grouped_into) void enqueue(r.incident_id);
    }
    return c.json({ accepted: mapped.accepted, duplicates, incidents: [...new Set(incidents)], dropped: mapped.dropped, errors: mapped.errors });
  });

  // The agent's own view of the verdict: no diagnosis, no evidence, no policy internals.
  app.get("/v1/incidents/:id/outcome", projectAuth, async (c) => {
    const pid = c.get("projectId");
    const inc = await db.one("select id, status, run_id from incidents where id = $1 and project_id = $2", [c.req.param("id"), pid]);
    if (!inc) return c.json({ error: "not found" }, 404);
    const props = await db.query<{ outcome: string }>("select outcome from proposals where incident_id = $1 order by created_at", [inc.id]);
    const settled = new Set(["recovered", "resolved_no_retry", "blocked", "awaiting_approval", "outcome_unknown", "failed", "rejected", "recovery_unavailable", "recovery_failed"]);
    return c.json({
      incident_id: inc.id,
      run_id: inc.run_id,
      decision: props.length ? props[props.length - 1].outcome : null,
      status: inc.status,
      settled: settled.has(inc.status),
      agent_may_continue: inc.status === "recovered" || inc.status === "resolved_no_retry",
    });
  });

  // ---------- console JSON API ----------
  const api = new Hono<{ Variables: Vars }>();
  api.use("*", operator);

  api.get("/overview", async (c) => {
    const count = async (sql: string, ...p: unknown[]) => Number((await db.one<{ n: string }>(sql, p))?.n ?? 0);
    return c.json({
      agents: await count("select count(*) n from agents where project_id = $1", projectId),
      runs: await count("select count(*) n from runs where project_id = $1", projectId),
      active_runs: await count("select count(*) n from runs where project_id = $1 and status = 'running'", projectId),
      incidents: await count("select count(*) n from incidents where project_id = $1", projectId),
      awaiting_approval: await count("select count(*) n from incidents where project_id = $1 and status = 'awaiting_approval'", projectId),
      recovered: await count("select count(*) n from incidents where project_id = $1 and status in ('recovered','resolved_no_retry')", projectId),
      blocked: await count("select count(*) n from incidents where project_id = $1 and status = 'blocked'", projectId),
      integrations: integrations(),
    });
  });
  api.get("/agents", async (c) =>
    c.json(
      await db.query(
        `select a.*, (select count(*) from runs r where r.agent_id = a.id) as runs,
                (select count(*) from incidents i join runs r on r.id = i.run_id where r.agent_id = a.id) as incidents
         from agents a where a.project_id = $1 order by a.last_seen_at desc nulls last`,
        [projectId],
      ),
    ),
  );
  api.get("/runs/:id", async (c) => {
    const run = await db.one("select r.*, a.name as agent_name from runs r join agents a on a.id=r.agent_id where r.id = $1 and r.project_id = $2", [c.req.param("id"), projectId]);
    if (!run) return c.json({ error: "not found" }, 404);
    return c.json({ run, steps: await db.query("select * from steps where run_id = $1 order by sequence", [run.id]) });
  });
  api.get("/incidents", async (c) => {
    const status = c.req.query("status");
    const rows = await db.query(
      `select i.*, (select p.outcome from proposals p where p.incident_id = i.id order by p.created_at desc limit 1) as decision,
              a.name as agent_name
       from incidents i join runs r on r.id = i.run_id join agents a on a.id = r.agent_id
       where i.project_id = $1 and ($2::text is null or i.status = $2)
       order by i.created_at desc limit 200`,
      [projectId, status && status !== "all" ? status : null],
    );
    return c.json(rows);
  });
  api.get("/incidents/:id", async (c) => {
    const d = await incidentDetail(db, projectId, c.req.param("id"));
    return d ? c.json(passportJson(d)) : c.json({ error: "not found" }, 404);
  });
  api.get("/incidents/:id/passport", async (c) => {
    const d = await incidentDetail(db, projectId, c.req.param("id"));
    if (!d) return c.json({ error: "not found" }, 404);
    return c.req.query("format") === "md" ? c.text(passportMarkdown(d)) : c.json(passportJson(d));
  });
  api.post("/incidents/:id/approve", requireRole("member"), async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as any;
    if (!["approve", "reject", "keep_paused"].includes(b.decision)) return c.json({ error: "decision must be approve|reject|keep_paused" }, 400);
    if (typeof b.payload_hash !== "string" || typeof b.proposal_id !== "string") return c.json({ error: "proposal_id and payload_hash required" }, 400);
    const r = await decideApproval(pipeline, {
      incidentId: c.req.param("id"),
      proposalId: b.proposal_id,
      payloadHash: b.payload_hash,
      approver: String((await actor(c)) ?? b.approver ?? "operator").slice(0, 60),
      decision: b.decision,
      reason: typeof b.reason === "string" ? b.reason.slice(0, 500) : undefined,
    });
    return r.ok ? c.json(r) : c.json({ error: r.error }, r.code as any);
  });
  api.get("/handlers", (c) => c.json(registry.list()));
  api.get("/handlers/config", async (c) => c.json(await db.query("select * from handler_configs where project_id = $1 order by created_at desc", [projectId])));
  api.post("/handlers/config", requireRole("owner"), async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as Record<string, string>;
    const r = await addHandlerRow(b);
    if (r.error) return c.json({ error: r.error }, 400);
    return c.json({ ok: true, id: r.id }, 201);
  });
  api.post("/handlers/:id/test", async (c) => {
    const row = await db.one<HandlerConfigRow>("select * from handler_configs where id = $1 and project_id = $2", [c.req.param("id"), projectId]);
    if (!row) return c.json({ error: "not found" }, 404);
    const t = await testHandlerVerification(db, row, "operator");
    return t.error ? c.json({ error: t.error }, 400) : c.json(t.result);
  });
  api.delete("/handlers/config/:id", requireRole("owner"), async (c) => {
    const row = await db.one<HandlerConfigRow>("select * from handler_configs where id = $1 and project_id = $2", [c.req.param("id"), projectId]);
    if (!row) return c.json({ error: "not found" }, 404);
    await db.query("delete from handler_configs where id = $1", [row.id]);
    if (registry.forOperation(row.operation)?.contract.id === `cfg:${row.id}`) registry.remove(row.operation);
    return c.json({ ok: true });
  });
  api.get("/users", async (c) => c.json(await listUsers(db, (await db.one<{ workspace_id: string }>("select workspace_id from projects where id = $1", [projectId]))!.workspace_id)));
  api.post("/users", requireRole("owner"), async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { email?: string; role?: string; name?: string };
    const email = String(b.email ?? "").trim().toLowerCase();
    const role = String(b.role ?? "member") as Role;
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return c.json({ error: "a valid email is required" }, 400);
    if (!ROLES.includes(role)) return c.json({ error: "role must be owner, member or viewer" }, 400);
    const ws = await db.one<{ workspace_id: string }>("select workspace_id from projects where id = $1", [projectId]);
    const { user, token } = await createUser(db, { workspaceId: ws!.workspace_id, email, role, name: b.name });
    await audit(db, projectId, await actor(c), "user.created", user.id, { email, role });
    return c.json({ user, token, note: "shown once" }, 201);
  });
  api.delete("/users/:id", requireRole("owner"), async (c) => {
    const ws = await db.one<{ workspace_id: string }>("select workspace_id from projects where id = $1", [projectId]);
    await setUserDisabled(db, ws!.workspace_id, c.req.param("id"), true);
    await audit(db, projectId, await actor(c), "user.disabled", c.req.param("id"), {});
    return c.json({ ok: true });
  });
  api.get("/metrics", async (c) => c.json(await computeMetrics(db, projectId, Number(c.req.query("days") ?? 7))));
  api.get("/retention", async (c) => c.json(await planRetention(db, projectId, Number(c.req.query("days") ?? DEFAULT_RETENTION_DAYS))));
  api.post("/retention", requireRole("owner"), async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { days?: number; dry_run?: boolean };
    const days = Number(b.days ?? DEFAULT_RETENTION_DAYS);
    if (!Number.isFinite(days) || days < 1 || days > 3650) return c.json({ error: "days must be between 1 and 3650" }, 400);
    return c.json(await applyRetention(db, adapters.memory, { projectId, days, dryRun: b.dry_run !== false, actor: "operator" }));
  });
  api.delete("/incidents/:id", requireRole("owner"), async (c) => {
    const r = await eraseIncident(db, adapters.memory, { projectId, incidentId: c.req.param("id"), actor: "operator" });
    return r.ok ? c.json({ ok: true, memory: r.memory }) : c.json({ error: r.error }, 404);
  });
  api.post("/policy/simulate", async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { rules?: Record<string, unknown>; limit?: number };
    const bad = validateRules(b.rules);
    if (bad) return c.json({ error: bad }, 400);
    return c.json(await simulatePolicy(db, registry, { rules: b.rules as any, limit: b.limit }));
  });
  api.get("/policies", async (c) => {
    const active = await activePolicy(db, projectId);
    return c.json({ active, history: await policyHistory(db, projectId), approval_ttl_ms: APPROVAL_TTL_MS });
  });
  api.post("/policies", requireRole("owner"), async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { rules?: Record<string, unknown>; note?: string };
    const r = await publishPolicy(db, { projectId, rules: (b.rules ?? {}) as any, note: b.note, actor: await actor(c) });
    if (r.error) return c.json({ error: r.error }, 400);
    return c.json({ ok: true, version: r.version, diff: r.diff }, 201);
  });
  api.post("/policies/:version/activate", requireRole("owner"), async (c) => {
    const r = await revertPolicy(db, { projectId, version: c.req.param("version"), actor: await actor(c) });
    return r.error ? c.json({ error: r.error }, 400) : c.json({ ok: true, version: r.version });
  });
  api.get("/integrations", (c) => c.json(integrations()));
  api.get("/keys", async (c) => c.json(await db.query("select id, prefix, label, created_at, revoked_at from project_keys where project_id = $1 order by created_at desc", [projectId])));
  api.post("/keys", requireRole("owner"), async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as any;
    const key = await issueProjectKey(db, projectId, String(b.label ?? "api").slice(0, 60));
    return c.json({ key, note: "shown once" }, 201);
  });
  api.delete("/keys/:id", requireRole("owner"), async (c) => {
    await db.query("update project_keys set revoked_at = now() where id = $1 and project_id = $2 and revoked_at is null", [c.req.param("id"), projectId]);
    return c.json({ ok: true });
  });
  app.route("/v1", api);

  // ---------- public sandbox ----------
  const TARGETS = [
    { url: "https://api.github.com/zen", label: "A healthy endpoint", why: "200" },
    { url: "https://httpbin.org/status/403", label: "A permission failure", why: "403" },
    { url: "https://httpbin.org/status/503", label: "A transient outage", why: "503" },
  ];
  app.get("/start", (c) => c.html(ui.startPage({ targets: TARGETS })));

  app.post("/start/try", async (c) => {
    const ip = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? "anon";
    if (rateLimited(ip)) return c.html(ui.startPage({ targets: TARGETS, error: "That is 12 checks in an hour. Give it a minute." }), 429);
    const form = await c.req.parseBody();
    const raw = String(form.url ?? "").trim();
    if (!/^https:\/\//i.test(raw)) return c.html(ui.startPage({ targets: TARGETS, error: "Only https URLs." }), 400);

    const runId = `run_sbx_${randomUUID().slice(0, 8)}`;
    const stamp = () => new Date().toISOString();
    const agentId = "sandbox-visitor";
    const host = new URL(raw).host;
    const op = { name: "http.read", service: host, idempotent: true, side_effect: "read" as const };
    const common = { agent_id: agentId, run_id: runId, runtime: { type: "other" as const, ref: "public-sandbox" }, simulated: false };

    await ingest(db, projectId, { schema_version: "1", event_id: randomUUID(), occurred_at: stamp(), event_type: "run_started", ...common });
    await ingest(db, projectId, { schema_version: "1", event_id: randomUUID(), occurred_at: stamp(), event_type: "step_started", step_id: "check", sequence: 1, operation: op, ...common });

    let status = 0;
    let detail = "";
    try {
      const res = await fetch(raw, { redirect: "manual", signal: AbortSignal.timeout(12_000) });
      status = res.status;
      detail = `HTTP ${status}`;
    } catch (err) {
      detail = String((err as Error).message ?? err).slice(0, 200);
    }

    if (status >= 200 && status < 300) {
      await ingest(db, projectId, { schema_version: "1", event_id: randomUUID(), occurred_at: stamp(), event_type: "step_completed", step_id: "check", sequence: 1, operation: op, ...common });
      await ingest(db, projectId, { schema_version: "1", event_id: randomUUID(), occurred_at: stamp(), event_type: "run_completed", ...common });
    } else {
      const cls = status === 0 ? "timeout" : status === 403 || status === 401 ? "permission" : status === 404 ? "not_found" : status >= 500 ? "http_5xx" : "validation";
      const r = await ingest(db, projectId, {
        schema_version: "1",
        event_id: randomUUID(),
        occurred_at: stamp(),
        event_type: "step_failed",
        step_id: "check",
        sequence: 1,
        operation: op,
        error: { class: cls, http_status: status || undefined, message: `${detail} from ${raw}` },
        evidence: { safe_metadata: { url: raw } },
        ...common,
      });
      await ingest(db, projectId, { schema_version: "1", event_id: randomUUID(), occurred_at: stamp(), event_type: "run_failed", ...common });
      if (r.ok && r.incident_id) {
        await enqueue(r.incident_id);
        await settled(r.incident_id);
      }
    }
    return c.redirect(`/r/${signRun(runId)}`);
  });

  app.get("/r/:token", async (c) => {
    const runId = readRunToken(c.req.param("token"));
    if (!runId) return c.html(ui.startPage({ targets: TARGETS, error: "That link is not valid." }), 404);
    const run = await db.one("select * from runs where project_id = $1 and external_run_id = $2", [projectId, runId]);
    if (!run) return c.html(ui.startPage({ targets: TARGETS, error: "That run no longer exists." }), 404);
    const steps = await db.query("select * from steps where run_id = $1 order by sequence", [run.id]);
    const incident = await db.one("select * from incidents where run_id = $1 order by created_at desc limit 1", [run.id]);
    const proposal = incident ? await db.one("select * from proposals where incident_id = $1 order by created_at desc limit 1", [incident.id]) : null;
    const attempts = proposal ? await db.query("select * from attempts where proposal_id = $1 order by started_at", [proposal.id]) : [];
    return c.html(ui.sharedRunPage({ run, steps, incident, proposal, attempts, guestConsole }));
  });

  // ---------- console pages ----------
  app.get("/login", (c) => c.html(ui.loginPage(undefined, guestConsole)));
  app.post("/login", async (c) => {
    const form = await c.req.parseBody();
    const token = String(form.token ?? "");
    const userId = safeEqual(token, adminToken) ? "bootstrap" : (await principalForToken(db, token))?.id;
    if (!userId) return c.html(ui.loginPage("That access key was not accepted. Check for a missing character, or ask the owner for a new one.", guestConsole), 401);
    setCookie(c, SESSION_COOKIE, sessionValue(userId), { httpOnly: true, sameSite: "Lax", path: "/", secure: c.req.url.startsWith("https") });
    return c.redirect("/app");
  });
  app.get("/logout", (c) => {
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.redirect("/");
  });

  // Read-only pages: open to guests when guestConsole is on. Every POST still checks for a person.
  const page = async (c: any, render: () => Promise<string>) => {
    if (!guestConsole && !(await isOperator(c))) return c.redirect("/login");
    return c.html(await render());
  };
  // Pages that show credentials or account details: always need a person.
  const privatePage = async (c: any, render: () => Promise<string>) => {
    if (!(await isOperator(c))) return c.redirect("/login?next=" + encodeURIComponent(new URL(c.req.url).pathname));
    return c.html(await render());
  };

  app.get("/", async (c) => {
    const count = async (sql: string) => Number((await db.one<{ n: string }>(sql, [projectId]))?.n ?? 0);
    return c.html(
      ui.landingPage({
        agents: await count("select count(*) n from agents where project_id = $1"),
        incidents: await count("select count(*) n from incidents where project_id = $1"),
        recovered: await count("select count(*) n from incidents where project_id = $1 and status in ('recovered','resolved_no_retry')"),
        blocked: await count("select count(*) n from incidents where project_id = $1 and status = 'blocked'"),
        waiting: await count("select count(*) n from incidents where project_id = $1 and status = 'awaiting_approval'"),
        targets: TARGETS,
        latestIncidentId:
          (await db.one<{ id: string }>("select id from incidents where project_id = $1 and status <> 'grouped' order by created_at desc limit 1", [projectId]))?.id ?? null,
        guestConsole,
      }),
    );
  });

  app.get("/app", (c) =>
    page(c, async () => {
      const count = async (sql: string) => Number((await db.one<{ n: string }>(sql, [projectId]))?.n ?? 0);
      const incidents = await db.query(
        `select i.*, (select p.outcome from proposals p where p.incident_id = i.id order by p.created_at desc limit 1) as decision, a.name as agent_name
         from incidents i join runs r on r.id=i.run_id join agents a on a.id=r.agent_id
         where i.project_id = $1 order by i.created_at desc limit 8`,
        [projectId],
      );
      const metrics = await computeMetrics(db, projectId, 7);
      return ui.overviewPage(await chrome(c), {
        metrics,
        counts: {
          agents: await count("select count(*) n from agents where project_id = $1"),
          runs: await count("select count(*) n from runs where project_id = $1"),
          active: await count("select count(*) n from runs where project_id = $1 and status='running'"),
          incidents: await count("select count(*) n from incidents where project_id = $1"),
          waiting: await count("select count(*) n from incidents where project_id = $1 and status='awaiting_approval'"),
        },
        incidents: incidents.map((i: any) => ({ ...i, operation: String(i.error_signature).split(":")[0] })),
      });
    }),
  );

  app.get("/app/agents", (c) =>
    page(c, async () => {
      const agents = await db.query(
        `select a.*, (select count(*) from runs r where r.agent_id=a.id) as runs,
                (select count(*) from incidents i join runs r on r.id=i.run_id where r.agent_id=a.id) as incidents
         from agents a where a.project_id = $1 order by a.last_seen_at desc nulls last`,
        [projectId],
      );
      return ui.agentsPage(await chrome(c), agents, deps.publicUrl ?? "http://localhost:8080");
    }),
  );

  app.get("/app/connectors", (c) =>
    privatePage(c, async () => {
      const seen = await listGatewayConnectors();
      const used: Record<string, string> = {
        custom_api: adapters.memory.configured() ? "incident memory (Pinecone)" : "",
        github: adapters.issues.configured() ? "tickets" : "",
        neon: process.env.DATABASE_URL ? "system of record" : "",
        slack: adapters.notifier.configured() ? "alerts" : "",
        slack_bot: adapters.notifier.configured() ? "alerts" : "",
        openrouter: adapters.assessor.configured() ? "assessment" : "",
        box: adapters.vault.configured() ? "evidence export" : "",
      };
      return ui.connectorsPage(
        await chrome(c),
        seen.connectors.map((k) => ({ provider: k.provider, connected: true, account: k.account, usedFor: used[k.provider] || "available, unused" })),
        seen.ok ? undefined : `Could not read the gateway list: ${seen.note}`
      );
    }),
  );

  app.get("/app/handlers", (c) =>
    page(c, async () =>
      ui.handlersPage(
        await chrome(c),
        await db.query("select * from handler_configs where project_id = $1 order by created_at desc", [projectId]),
        registry.list().filter((h) => !String(h.id).startsWith("cfg:")),
      ),
    ),
  );

  app.post("/app/handlers", async (c) => {
    if (!(await isOperator(c))) return c.redirect("/login");
    const form = await c.req.parseBody();
    const r = await addHandlerRow(Object.fromEntries(Object.entries(form).map(([k, v]) => [k, String(v)])));
    const configured = await db.query("select * from handler_configs where project_id = $1 order by created_at desc", [projectId]);
    const builtins = registry.list().filter((h) => !String(h.id).startsWith("cfg:"));
    if (r.error) return c.html(ui.handlersPage(await chrome(c), configured, builtins, r.error), 400);
    return c.redirect("/app/handlers");
  });

  app.post("/app/handlers/:id/test", async (c) => {
    if (!(await isOperator(c))) return c.redirect("/login");
    const row = await db.one<HandlerConfigRow>("select * from handler_configs where id = $1 and project_id = $2", [c.req.param("id"), projectId]);
    if (!row) return c.redirect("/app/handlers");
    const t = await testHandlerVerification(db, row, "operator");
    const configured = await db.query("select * from handler_configs where project_id = $1 order by created_at desc", [projectId]);
    const builtins = registry.list().filter((h) => !String(h.id).startsWith("cfg:"));
    return c.html(ui.handlersPage(await chrome(c), configured, builtins, undefined, { id: row.id, ...(t as any) }));
  });

  app.post("/app/handlers/:id/delete", async (c) => {
    if (!(await isOperator(c))) return c.redirect("/login");
    const row = await db.one<HandlerConfigRow>("select * from handler_configs where id = $1 and project_id = $2", [c.req.param("id"), projectId]);
    if (row) {
      await db.query("delete from handler_configs where id = $1", [row.id]);
      if (registry.forOperation(row.operation)?.contract.id === `cfg:${row.id}`) registry.remove(row.operation);
    }
    return c.redirect("/app/handlers");
  });

  app.get("/app/agents/:id", (c) =>
    page(c, async () => {
      const agent = await db.one("select * from agents where id = $1 and project_id = $2", [c.req.param("id"), projectId]);
      if (!agent) return ui.overviewPage(await chrome(c), { counts: {}, incidents: [] });
      const runs = await db.query(
        "select r.*, (select count(*) from steps s where s.run_id = r.id) as steps from runs r where r.agent_id = $1 order by r.started_at desc limit 25",
        [agent.id],
      );
      const incidents = await db.query(
        `select i.*, (select p.outcome from proposals p where p.incident_id = i.id order by p.created_at desc limit 1) as decision
         from incidents i join runs r on r.id = i.run_id where r.agent_id = $1 order by i.created_at desc limit 25`,
        [agent.id],
      );
      return ui.agentPage(await chrome(c), agent, runs, incidents);
    }),
  );

  app.get("/app/users", async (c) => {
    const me = await pageRole(c, "owner");
    if (!me) return c.redirect("/app");
    return c.html(await (async () => {
      const ws = await db.one<{ workspace_id: string }>("select workspace_id from projects where id = $1", [projectId]);
      return ui.usersPage(await chrome(c), await listUsers(db, ws!.workspace_id), me, String(c.req.query("fresh") ?? "") || undefined, String(c.req.query("error") ?? "") || undefined);
    })());
  });

  app.post("/app/users", async (c) => {
    const me = await pageRole(c, "owner");
    if (!me) return c.redirect("/app");
    const form = await c.req.parseBody();
    const email = String(form.email ?? "").trim().toLowerCase();
    const role = String(form.role ?? "member") as Role;
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return c.redirect("/app/users?error=that%20email%20does%20not%20look%20valid");
    if (!ROLES.includes(role)) return c.redirect("/app/users?error=unknown%20role");
    const ws = await db.one<{ workspace_id: string }>("select workspace_id from projects where id = $1", [projectId]);
    const { token, user } = await createUser(db, { workspaceId: ws!.workspace_id, email, role, name: String(form.name ?? "") || undefined });
    await audit(db, projectId, me.email, "user.created", user.id, { email, role });
    return c.redirect(`/app/users?fresh=${encodeURIComponent(token)}`);
  });

  app.post("/app/users/:id/disable", async (c) => {
    const me = await pageRole(c, "owner");
    if (!me) return c.redirect("/app");
    const ws = await db.one<{ workspace_id: string }>("select workspace_id from projects where id = $1", [projectId]);
    await setUserDisabled(db, ws!.workspace_id, c.req.param("id"), true);
    await audit(db, projectId, me.email, "user.disabled", c.req.param("id"), {});
    return c.redirect("/app/users");
  });

  app.post("/app/policies/publish", async (c) => {
    const me = await pageRole(c, "owner");
    if (!me) return c.redirect("/app/policies");
    const form = await c.req.parseBody();
    let rules: Record<string, unknown>;
    try {
      rules = JSON.parse(String(form.rules ?? "{}"));
    } catch {
      return c.redirect("/app/policies?error=that%20is%20not%20valid%20JSON");
    }
    const r = await publishPolicy(db, { projectId, rules: rules as any, note: String(form.note ?? "") || undefined, actor: me.email });
    return c.redirect(r.error ? `/app/policies?error=${encodeURIComponent(r.error)}` : "/app/policies?published=1");
  });

  app.post("/app/policies/:version/activate", async (c) => {
    const me = await pageRole(c, "owner");
    if (!me) return c.redirect("/app/policies");
    const r = await revertPolicy(db, { projectId, version: c.req.param("version"), actor: me.email });
    return c.redirect(r.error ? `/app/policies?error=${encodeURIComponent(r.error)}` : "/app/policies?published=1");
  });

  app.get("/app/retention", (c) =>
    privatePage(c, async () => {
      const days = Number(c.req.query("days") ?? DEFAULT_RETENTION_DAYS);
      const plan = await planRetention(db, projectId, Number.isFinite(days) ? days : DEFAULT_RETENTION_DAYS);
      return ui.retentionPage(await chrome(c), plan, (c.req.query("result") ?? null) as any, c.req.query("error") ?? undefined);
    }),
  );

  app.post("/app/retention", async (c) => {
    if (!(await isOperator(c))) return c.redirect("/login");
    const form = await c.req.parseBody();
    const days = Number(form.days ?? DEFAULT_RETENTION_DAYS);
    const mode = String(form.mode ?? "dry");
    if (!Number.isFinite(days) || days < 1 || days > 3650) return c.redirect("/app/retention?error=days%20must%20be%20between%201%20and%203650");
    const result = await applyRetention(db, adapters.memory, { projectId, days, dryRun: mode !== "apply", actor: "operator" });
    const q = new URLSearchParams({ days: String(days), result: JSON.stringify({ applied: result.applied, deleted: result.deleted, memory: result.memory, cutoff: result.cutoff }) });
    return c.redirect(`/app/retention?${q.toString()}`);
  });

  app.post("/app/incidents/:id/erase", async (c) => {
    if (!(await isOperator(c))) return c.redirect("/login");
    const r = await eraseIncident(db, adapters.memory, { projectId, incidentId: c.req.param("id"), actor: "operator" });
    return c.redirect(r.ok ? "/app/incidents" : `/app/incidents/${c.req.param("id")}`);
  });

  app.get("/app/incidents", (c) =>
    page(c, async () => {
      const status = c.req.query("status") ?? "all";
      const rows = await db.query(
        `select i.*, (select p.outcome from proposals p where p.incident_id = i.id order by p.created_at desc limit 1) as decision, a.name as agent_name
         from incidents i join runs r on r.id=i.run_id join agents a on a.id=r.agent_id
         where i.project_id = $1 and i.status <> 'grouped' and ($2::text is null or i.status = $2) order by i.created_at desc limit 200`,
        [projectId, status === "all" ? null : status],
      );
      return ui.incidentsPage(await chrome(c), rows.map((i: any) => ({ ...i, operation: String(i.error_signature).split(":")[0] })), status);
    }),
  );

  app.get("/app/incidents/:id", (c) =>
    page(c, async () => {
      const d = await incidentDetail(db, projectId, c.req.param("id"));
      if (!d) return ui.overviewPage(await chrome(c), { counts: {}, incidents: [] });
      return ui.incidentPage(await chrome(c), d, registry.list());
    }),
  );

  app.post("/app/incidents/:id/approve", async (c) => {
    if (!(await isOperator(c))) return c.redirect("/login");
    const form = await c.req.parseBody();
    const decision = String(form.decision ?? "") as "approve" | "reject" | "keep_paused";
    if (["approve", "reject", "keep_paused"].includes(decision)) {
      await decideApproval(pipeline, {
        incidentId: c.req.param("id"),
        proposalId: String(form.proposal_id ?? ""),
        payloadHash: String(form.payload_hash ?? ""),
        approver: "operator",
        decision,
        reason: String(form.reason ?? "").slice(0, 500) || undefined,
      });
    }
    return c.redirect(`/app/incidents/${c.req.param("id")}`);
  });

  app.get("/app/runs/:id", (c) =>
    page(c, async () => {
      const run = await db.one("select r.*, a.name as agent_name from runs r join agents a on a.id=r.agent_id where r.id=$1 and r.project_id=$2", [c.req.param("id"), projectId]);
      if (!run) return ui.overviewPage(await chrome(c), { counts: {}, incidents: [] });
      return ui.runPage(await chrome(c), run, await db.query("select * from steps where run_id=$1 order by sequence", [run.id]));
    }),
  );

  app.get("/app/policies", (c) =>
    page(c, async () => {
      const active = await activePolicy(db, projectId);
      const history = await policyHistory(db, projectId);
      return ui.policiesPage(await chrome(c), active.rules, active.version, registry.list(), undefined, JSON.stringify(active.rules, null, 2), history, await pageRole(c, "owner"));
    }),
  );

  app.post("/app/policies/simulate", async (c) => {
    if (!(await isOperator(c))) return c.redirect("/login");
    const form = await c.req.parseBody();
    const draft = String(form.rules ?? "");
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(draft);
    } catch {
      return c.html(ui.policiesPage(await chrome(c), DEFAULT_RULES, POLICY_VERSION, registry.list(), { error: "That is not valid JSON." }, draft), 400);
    }
    const bad = validateRules(parsed);
    if (bad) return c.html(ui.policiesPage(await chrome(c), DEFAULT_RULES, POLICY_VERSION, registry.list(), { error: bad }, draft), 400);
    const sim = await simulatePolicy(db, registry, { rules: parsed as any });
    const active = await activePolicy(db, projectId);
    return c.html(ui.policiesPage(await chrome(c), active.rules, active.version, registry.list(), { result: sim }, draft, await policyHistory(db, projectId), await pageRole(c, "owner")));
  });

  app.get("/app/keys", (c) =>
    privatePage(c, async () => ui.keysPage(await chrome(c), await db.query("select id, prefix, label, created_at, revoked_at from project_keys where project_id=$1 order by created_at desc", [projectId]))),
  );

  app.post("/app/keys", async (c) => {
    if (!(await isOperator(c))) return c.redirect("/login");
    const form = await c.req.parseBody();
    const key = await issueProjectKey(db, projectId, String(form.label ?? "console").slice(0, 60));
    const keys = await db.query("select id, prefix, label, created_at, revoked_at from project_keys where project_id=$1 order by created_at desc", [projectId]);
    return c.html(ui.keysPage(await chrome(c), keys, key));
  });

  app.post("/app/keys/:id/revoke", async (c) => {
    if (!(await isOperator(c))) return c.redirect("/login");
    await db.query("update project_keys set revoked_at = now() where id=$1 and project_id=$2", [c.req.param("id"), projectId]);
    return c.redirect("/app/keys");
  });

  app.get("/app/evidence/:id", (c) =>
    page(c, async () => {
      const d = await incidentDetail(db, projectId, c.req.param("id").replace(/\.md$/, ""));
      if (!d) return ui.overviewPage(await chrome(c), { counts: {}, incidents: [] });
      return ui.evidencePage(await chrome(c), passportMarkdown(d), d.incident.id);
    }),
  );
  // A real file download, so an Evidence Passport does not need a third-party account.
  app.get("/app/evidence/:id/download", async (c) => {
    if (!guestConsole && !(await isOperator(c))) return c.redirect("/login");
    const id = (c.req.param("id") ?? "").replace(/\.md$/, "");
    const d = await incidentDetail(db, projectId, id);
    if (!d) return c.text("not found", 404);
    c.header("content-type", "text/markdown; charset=utf-8");
    c.header("content-disposition", `attachment; filename="scout-evidence-${id}.md"`);
    return c.body(passportMarkdown(d));
  });

  return { app, enqueue, idle };
}

export type App = ReturnType<typeof createApp>;
