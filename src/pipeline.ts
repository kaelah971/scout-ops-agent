// Incident pipeline: context → Jev → Pinecone → deterministic policy → handler/approval → verify → passport.
import type { ScoutEvent } from "./contracts.ts";
import { type DB, newId, now, sha256, stableStringify, audit } from "./db.ts";
import { evaluate, backoffMs, classifyError, DEFAULT_RULES, POLICY_VERSION, type Decision } from "./policy.ts";
import type { HandlerRegistry, HandlerPayload, RecoveryHandler } from "./handlers.ts";
import type { Adapters } from "./adapters/index.ts";
import type { IncidentContext } from "./adapters/types.ts";
import { redactString } from "./redact.ts";

export const APPROVAL_TTL_MS = 30 * 60 * 1000;

export interface PipelineDeps {
  db: DB;
  registry: HandlerRegistry;
  adapters: Adapters;
  sleep?: (ms: number) => Promise<void>;
  backoffBaseMs?: number;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function setIncident(db: DB, id: string, fields: Record<string, string | null>) {
  const keys = Object.keys(fields);
  db.prepare(`UPDATE incidents SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(
    ...keys.map((k) => fields[k]),
    now(),
    id,
  );
}

export function buildContext(db: DB, incidentId: string): { ctx: IncidentContext; event: ScoutEvent; projectId: string } {
  const inc = db.prepare("SELECT * FROM incidents WHERE id = ?").get(incidentId) as any;
  const ev = db.prepare("SELECT body FROM events WHERE project_id = ? AND event_id = ?").get(inc.project_id, inc.event_id) as {
    body: string;
  };
  const event = JSON.parse(ev.body) as ScoutEvent;
  const steps = db
    .prepare("SELECT sequence, name, status FROM steps WHERE project_id = ? AND run_id = ? ORDER BY sequence LIMIT 25")
    .all(inc.project_id, inc.run_id) as any[];
  const op = event.operation ?? { name: "unknown", idempotent: false, side_effect: "write" as const };
  const ctx: IncidentContext = {
    incident_id: incidentId,
    simulated: !!inc.simulated,
    runtime: event.runtime?.type ?? "other",
    operation: { name: op.name, service: op.service, idempotent: op.idempotent, side_effect: op.side_effect },
    error: {
      class: event.error?.class ?? "unknown",
      code: event.error?.code,
      http_status: event.error?.http_status,
      // Bounded and redacted. This text is DATA for diagnosis only; it never reaches handlers or policy.
      message: event.error?.message ? redactString(event.error.message).slice(0, 500) : undefined,
    },
    prior_steps: steps.map((s) => ({ sequence: s.sequence, name: s.name, status: s.status })),
    error_signature: inc.error_signature,
  };
  return { ctx, event, projectId: inc.project_id };
}

/** Deterministic, facts-vs-hypotheses diagnosis. */
export function diagnose(ctx: IncidentContext) {
  const cls = classifyError(ctx.error.class as any, ctx.error.http_status);
  const facts = [
    `Step "${ctx.operation.name}"${ctx.operation.service ? ` on ${ctx.operation.service}` : ""} failed with ${cls}${
      ctx.error.http_status ? ` (HTTP ${ctx.error.http_status})` : ""
    }${ctx.error.code ? ` code ${ctx.error.code}` : ""}.`,
    `Agent declared the operation ${ctx.operation.idempotent ? "idempotent" : "NOT idempotent"} with side effect "${ctx.operation.side_effect}".`,
    `${ctx.prior_steps.filter((s) => s.status === "completed").length} prior step(s) completed in this run.`,
  ];
  const hyp: Record<string, string> = {
    http_5xx: "Upstream service is temporarily unavailable; a later identical request will likely succeed.",
    timeout: "The request may or may not have been processed before the connection timed out.",
    rate_limit: "Caller exceeded a rate limit; backing off should succeed.",
    permission: "Credentials lack the required scope; retrying will keep failing until access is fixed.",
    not_found: "The target resource does not exist; input or configuration is wrong.",
    validation: "The request was rejected as invalid; the input or code needs a fix.",
    unknown: "Not enough structured evidence to classify this failure.",
  };
  return { error_class: cls, observed_facts: facts, hypotheses: [hyp[cls] ?? hyp.unknown] };
}

export async function processIncident(deps: PipelineDeps, incidentId: string): Promise<void> {
  const { db, registry, adapters } = deps;
  const { ctx, event, projectId } = buildContext(db, incidentId);
  setIncident(db, incidentId, { status: "assessing", diagnosis: JSON.stringify(diagnose(ctx)) });

  // Jev: advisory, typed. Failure => pending/unavailable, never fabricated.
  let assessment;
  try {
    assessment = await adapters.assessor.assess(ctx);
  } catch (err) {
    assessment = { status: "unavailable" as const, provider: adapters.assessor.name, question_set_version: "scout-q1", note: `Provider error: ${String(err)}` };
  }
  db.prepare(
    "INSERT INTO assessments (id, incident_id, provider, question_set_version, status, answers, raw, created_at) VALUES (?,?,?,?,?,?,?,?)",
  ).run(
    newId("asm"),
    incidentId,
    assessment.provider,
    assessment.question_set_version,
    assessment.status,
    JSON.stringify({
      transient: assessment.transient,
      permission_issue: assessment.permission_issue,
      side_effect_possibly_completed: assessment.side_effect_possibly_completed,
      human_review_required: assessment.human_review_required,
      confidence: assessment.confidence,
      note: assessment.note,
    }),
    assessment.raw ? JSON.stringify(assessment.raw).slice(0, 8000) : null,
    now(),
  );
  audit(db, projectId, "scout", "assessment.recorded", incidentId, { provider: assessment.provider, status: assessment.status });

  // Pinecone: advisory evidence. Outage does not block.
  try {
    const mem = await adapters.memory.query(ctx, 3);
    if (mem.status === "unavailable") {
      db.prepare("INSERT INTO memory_refs (id, incident_id, kind, status, detail, created_at) VALUES (?,?,?,?,?,?)").run(
        newId("mem"), incidentId, "query", "unavailable", JSON.stringify({ note: mem.note }), now(),
      );
    }
    for (const h of mem.hits) {
      db.prepare("INSERT INTO memory_refs (id, incident_id, kind, vector_id, status, detail, created_at) VALUES (?,?,?,?,?,?,?)").run(
        newId("mem"), incidentId, "hit", h.id, h.verification_status, JSON.stringify(h), now(),
      );
    }
  } catch (err) {
    db.prepare("INSERT INTO memory_refs (id, incident_id, kind, status, detail, created_at) VALUES (?,?,?,?,?,?)").run(
      newId("mem"), incidentId, "query", "unavailable", JSON.stringify({ note: `Provider error: ${String(err)}` }), now(),
    );
  }

  const handler = registry.forOperation(ctx.operation.name);
  const payload: HandlerPayload = {
    operation: ctx.operation.name,
    idempotency_key: event.operation?.idempotency_key,
    args: (event.evidence?.safe_metadata as HandlerPayload["args"]) ?? {},
  };
  const decision = evaluate({
    operation: { name: ctx.operation.name, idempotent: ctx.operation.idempotent, side_effect: ctx.operation.side_effect as any },
    error: { class: ctx.error.class as any, http_status: ctx.error.http_status },
    handler: handler?.contract ?? null,
    attempts_so_far: 0,
    assessment,
  });
  const proposalId = createProposal(db, incidentId, handler, decision, payload);
  audit(db, projectId, "policy", "policy.decided", incidentId, { outcome: decision.outcome, risk: decision.risk, proposal: proposalId });

  switch (decision.outcome) {
    case "BLOCK":
      db.prepare("UPDATE proposals SET status = 'blocked' WHERE id = ?").run(proposalId);
      setIncident(db, incidentId, { status: "blocked", severity: decision.risk });
      break;
    case "REQUIRE_APPROVAL":
      awaitApproval(db, incidentId, proposalId, decision.risk);
      break;
    case "VERIFY_FIRST":
      await verifyFirst(deps, projectId, incidentId, proposalId, handler!, payload, decision);
      break;
    case "AUTO_RETRY":
      await autoRetry(deps, projectId, incidentId, proposalId, handler!, payload);
      break;
  }
  await remember(deps, incidentId, ctx);
}

function createProposal(db: DB, incidentId: string, handler: RecoveryHandler | null, d: Decision, payload: HandlerPayload) {
  const id = newId("prop");
  const body = { incident_id: incidentId, handler_id: handler?.contract.id ?? null, outcome: d.outcome, payload, policy_version: d.policy_version };
  db.prepare(
    `INSERT INTO proposals (id, incident_id, handler_id, outcome, risk, reasons, payload, payload_hash, policy_version, status, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(id, incidentId, handler?.contract.id ?? null, d.outcome, d.risk, JSON.stringify(d.reasons), stableStringify(body), sha256(stableStringify(body)), d.policy_version, "proposed", now());
  return id;
}

function awaitApproval(db: DB, incidentId: string, proposalId: string, risk: string) {
  db.prepare("UPDATE proposals SET status = 'awaiting_approval', expires_at = ? WHERE id = ?").run(
    new Date(Date.now() + APPROVAL_TTL_MS).toISOString(),
    proposalId,
  );
  setIncident(db, incidentId, { status: "awaiting_approval", severity: risk });
}

async function attempt(db: DB, proposalId: string, actionId: string, h: RecoveryHandler, kind: "execute" | "verify", fn: () => Promise<{ ok?: boolean; state?: string; detail: string; unavailable?: boolean }>) {
  // action_id is UNIQUE: a crashed/replayed worker cannot run the same action twice.
  const id = newId("att");
  const ins = db
    .prepare("INSERT OR IGNORE INTO attempts (id, proposal_id, action_id, handler_id, kind, result, started_at) VALUES (?,?,?,?,?,?,?)")
    .run(id, proposalId, actionId, h.contract.id, kind, "running", now());
  if (ins.changes === 0) return { duplicate: true as const };
  let res;
  try {
    res = await withTimeout(fn(), h.contract.timeout_ms);
  } catch (err) {
    res = { ok: false, state: "unknown", detail: `Handler error/timeout: ${String(err)}` };
  }
  const result = kind === "verify" ? res.state ?? "unknown" : res.unavailable ? "unavailable" : res.ok ? "success" : "failed";
  db.prepare("UPDATE attempts SET result = ?, detail = ?, ended_at = ? WHERE id = ?").run(result, res.detail, now(), id);
  return { duplicate: false as const, result, detail: res.detail };
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout after ${ms}ms`)), ms);
    p.then((v) => (clearTimeout(t), resolve(v)), (e) => (clearTimeout(t), reject(e)));
  });
}

async function runVerify(db: DB, proposalId: string, h: RecoveryHandler, payload: HandlerPayload, tag: string) {
  if (!h.verify) return { result: "unknown", detail: "Handler has no verification contract." };
  const v = await attempt(db, proposalId, `${proposalId}:verify:${tag}`, h, "verify", () => h.verify!(payload));
  return v.duplicate ? { result: "unknown", detail: "duplicate verify suppressed" } : v;
}

async function autoRetry(deps: PipelineDeps, projectId: string, incidentId: string, proposalId: string, h: RecoveryHandler, payload: HandlerPayload) {
  const { db } = deps;
  const sleep = deps.sleep ?? defaultSleep;
  db.prepare("UPDATE proposals SET status = 'executing' WHERE id = ?").run(proposalId);
  setIncident(db, incidentId, { status: "recovering", severity: "low" });
  for (let n = 0; n < DEFAULT_RULES.max_auto_retries; n++) {
    await sleep(backoffMs(n, deps.backoffBaseMs ?? 250));
    const r = await attempt(db, proposalId, `${proposalId}:retry:${n}`, h, "execute", () => h.execute(payload));
    if (r.duplicate) return;
    audit(db, projectId, "scout", "recovery.attempt", incidentId, { n, result: r.result });
    if (r.result === "success") {
      const v = await runVerify(db, proposalId, h, payload, String(n));
      const recovered = v.result === "completed";
      db.prepare("UPDATE proposals SET status = ? WHERE id = ?").run(recovered ? "done" : "unverified", proposalId);
      setIncident(db, incidentId, { status: recovered ? "recovered" : "outcome_unknown" });
      audit(db, projectId, "scout", recovered ? "recovery.verified" : "recovery.unverified", incidentId, { detail: v.detail });
      return;
    }
    if (r.result === "unavailable") break;
  }
  // Budget exhausted: escalate to a human.
  db.prepare("UPDATE proposals SET status = 'exhausted' WHERE id = ?").run(proposalId);
  const d = evaluate({
    operation: { name: payload.operation, idempotent: h.contract.idempotent, side_effect: h.contract.side_effect },
    error: { class: "http_5xx" },
    handler: h.contract,
    attempts_so_far: DEFAULT_RULES.max_auto_retries,
    assessment: null,
  });
  const next = createProposal(db, incidentId, h, d, payload);
  awaitApproval(db, incidentId, next, d.risk);
}

async function verifyFirst(deps: PipelineDeps, projectId: string, incidentId: string, proposalId: string, h: RecoveryHandler, payload: HandlerPayload, d: Decision) {
  const { db } = deps;
  db.prepare("UPDATE proposals SET status = 'verifying' WHERE id = ?").run(proposalId);
  setIncident(db, incidentId, { status: "verifying", severity: d.risk });
  const v = await runVerify(db, proposalId, h, payload, "pre");
  audit(db, projectId, "scout", "verify_first.result", incidentId, { state: v.result, detail: v.detail });
  if (v.result === "completed") {
    // The side effect already happened. Retrying would duplicate it.
    db.prepare("UPDATE proposals SET status = 'done' WHERE id = ?").run(proposalId);
    setIncident(db, incidentId, { status: "resolved_no_retry" });
    audit(db, projectId, "scout", "duplicate_prevented", incidentId, { detail: v.detail });
    return;
  }
  db.prepare("UPDATE proposals SET status = 'superseded' WHERE id = ?").run(proposalId);
  const next = createProposal(db, incidentId, h, { ...d, outcome: "REQUIRE_APPROVAL", reasons: [...d.reasons, `Verification result: ${v.result}. ${v.detail}`] }, payload);
  awaitApproval(db, incidentId, next, d.risk);
}

export type ApprovalResult = { ok: true; status: string } | { ok: false; code: number; error: string };

export async function decideApproval(
  deps: PipelineDeps,
  args: { incidentId: string; proposalId: string; payloadHash: string; approver: string; decision: "approve" | "reject" | "keep_paused"; reason?: string },
): Promise<ApprovalResult> {
  const { db, registry } = deps;
  const p = db.prepare("SELECT * FROM proposals WHERE id = ? AND incident_id = ?").get(args.proposalId, args.incidentId) as any;
  const inc = db.prepare("SELECT project_id FROM incidents WHERE id = ?").get(args.incidentId) as any;
  if (!p || !inc) return { ok: false, code: 404, error: "proposal not found" };
  const reject = (code: number, error: string) => {
    audit(db, inc.project_id, args.approver, "approval.rejected_request", p.id, { error });
    return { ok: false as const, code, error };
  };
  if (p.status !== "awaiting_approval") return reject(409, `proposal is ${p.status}, not awaiting approval`);
  if (p.expires_at && p.expires_at < now()) {
    db.prepare("UPDATE proposals SET status = 'expired' WHERE id = ?").run(p.id);
    return reject(410, "approval window expired; a new proposal is required");
  }
  if (p.policy_version !== POLICY_VERSION) return reject(409, "policy version changed since proposal; re-evaluate");
  if (sha256(p.payload) !== p.payload_hash) return reject(409, "stored payload integrity check failed");
  if (args.payloadHash !== p.payload_hash) return reject(409, "payload hash mismatch: approval is bound to the exact action shown");

  db.prepare("INSERT INTO approvals (id, proposal_id, approver, decision, reason, payload_hash, created_at) VALUES (?,?,?,?,?,?,?)").run(
    newId("apv"), p.id, args.approver, args.decision, args.reason ?? null, p.payload_hash, now(),
  );
  audit(db, inc.project_id, args.approver, `approval.${args.decision}`, p.id, { reason: args.reason ?? null });

  if (args.decision === "keep_paused") return { ok: true, status: "awaiting_approval" };
  if (args.decision === "reject") {
    db.prepare("UPDATE proposals SET status = 'rejected' WHERE id = ?").run(p.id);
    setIncident(db, args.incidentId, { status: "rejected" });
    return { ok: true, status: "rejected" };
  }

  const h = p.handler_id ? registry.byId(p.handler_id) : null;
  if (!h) return reject(409, "no registered handler for this proposal; nothing to execute");
  const payload = (JSON.parse(p.payload) as { payload: HandlerPayload }).payload;
  db.prepare("UPDATE proposals SET status = 'executing' WHERE id = ?").run(p.id);
  setIncident(db, args.incidentId, { status: "recovering" });

  // For side effects with verification: check again right before executing (state may have changed).
  if (h.verify && h.contract.side_effect !== "read" && h.contract.side_effect !== "none") {
    const pre = await runVerify(db, p.id, h, payload, "pre-exec");
    if (pre.result === "completed" && h.contract.side_effect !== "destructive") {
      db.prepare("UPDATE proposals SET status = 'done' WHERE id = ?").run(p.id);
      setIncident(db, args.incidentId, { status: "resolved_no_retry" });
      audit(db, inc.project_id, "scout", "duplicate_prevented", args.incidentId, { detail: pre.detail });
      return { ok: true, status: "resolved_no_retry" };
    }
  }
  const r = await attempt(db, p.id, `${p.id}:approved`, h, "execute", () => h.execute(payload));
  if (r.duplicate) return { ok: true, status: "recovering" };
  if (r.result !== "success") {
    db.prepare("UPDATE proposals SET status = ? WHERE id = ?").run(r.result, p.id);
    setIncident(db, args.incidentId, { status: r.result === "unavailable" ? "recovery_unavailable" : "recovery_failed" });
    return { ok: true, status: r.result === "unavailable" ? "recovery_unavailable" : "recovery_failed" };
  }
  const v = await runVerify(db, p.id, h, payload, "post");
  const recovered = v.result === "completed";
  db.prepare("UPDATE proposals SET status = ? WHERE id = ?").run(recovered ? "done" : "unverified", p.id);
  setIncident(db, args.incidentId, { status: recovered ? "recovered" : "outcome_unknown" });
  return { ok: true, status: recovered ? "recovered" : "outcome_unknown" };
}

async function remember(deps: PipelineDeps, incidentId: string, ctx: IncidentContext) {
  const { db, adapters } = deps;
  const inc = db.prepare("SELECT status FROM incidents WHERE id = ?").get(incidentId) as { status: string };
  const verified = inc.status === "recovered" || inc.status === "resolved_no_retry";
  const p = db.prepare("SELECT outcome FROM proposals WHERE incident_id = ? ORDER BY created_at DESC LIMIT 1").get(incidentId) as any;
  const summary = `${ctx.operation.name} failed with ${ctx.error.class}${ctx.error.http_status ? ` ${ctx.error.http_status}` : ""} (side effect: ${ctx.operation.side_effect}). Policy: ${p?.outcome}. Outcome: ${inc.status}.`;
  try {
    const r = await adapters.memory.upsert({
      id: incidentId,
      summary,
      metadata: {
        error_signature: ctx.error_signature,
        operation: ctx.operation.name,
        runtime: ctx.runtime,
        verification_status: verified ? "verified" : "observed",
        outcome: inc.status,
        simulated: ctx.simulated,
        created_at: now(),
      },
    });
    db.prepare("INSERT INTO memory_refs (id, incident_id, kind, vector_id, status, detail, created_at) VALUES (?,?,?,?,?,?,?)").run(
      newId("mem"), incidentId, "upsert", r.status === "ok" ? incidentId : null, r.status === "ok" ? (verified ? "verified" : "observed") : "unavailable", JSON.stringify({ summary, note: r.note }), now(),
    );
  } catch (err) {
    db.prepare("INSERT INTO memory_refs (id, incident_id, kind, status, detail, created_at) VALUES (?,?,?,?,?,?)").run(
      newId("mem"), incidentId, "upsert", "unavailable", JSON.stringify({ note: `Provider error: ${String(err)}` }), now(),
    );
  }
}
