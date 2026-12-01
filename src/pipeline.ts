// Incident pipeline. Context → assessment → memory → deterministic policy → handler or
// approval → independent verification → incident memory → a ticket when a human is needed.
//
// The ordering is the product: nothing here may execute because a model, a memory hit or an
// error message suggested it. Execution happens only after the policy engine returns an
// outcome that permits it, and only through a handler registered in the registry.
import type { ScoutEvent } from "./contracts.ts";
import type { DB } from "./db/pg.ts";
import { newId, nowIso } from "./domain/ids.ts";
import { sha256, stableStringify, asJson } from "./domain/json.ts";
import { audit } from "./db/audit.ts";
import { evaluate, backoffMs, classifyError, DEFAULT_RULES, POLICY_VERSION, type Decision, type PolicyRules } from "./policy.ts";
import { activePolicy } from "./policy-store.ts";
import type { HandlerRegistry, HandlerPayload, RecoveryHandler } from "./handlers/registry.ts";
import { configuredHandlerFor, configuredHandlerById } from "./handlers/config.ts";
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
  /** Pauses before re-reading a negative verification. Empty in tests. */
  reconcileDelaysMs?: number[];
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function setIncident(db: DB, id: string, fields: Record<string, string | null>) {
  const keys = Object.keys(fields);
  const sets = keys.map((k, i) => `${k} = $${i + 1}`).join(", ");
  await db.query(`update incidents set ${sets}, updated_at = now() where id = $${keys.length + 1}`, [...keys.map((k) => fields[k]), id]);
}

export async function buildContext(db: DB, incidentId: string) {
  const inc = await db.one(
    `select i.*, e.body as event_body from incidents i
     join events e on e.project_id = i.project_id and e.event_id = i.event_id
     where i.id = $1`,
    [incidentId],
  );
  if (!inc) return null;
  const event = asJson<ScoutEvent>(inc.event_body);
  const steps = await db.query<{ sequence: number; name: string; status: string }>(
    "select sequence, name, status from steps where run_id = $1 order by sequence limit 25",
    [inc.run_id],
  );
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
      // Bounded and redacted. This text is DATA: it never reaches handlers, policy or argv.
      message: event.error?.message ? redactString(event.error.message).slice(0, 500) : undefined,
    },
    prior_steps: steps.map((s) => ({ sequence: s.sequence, name: s.name, status: s.status })),
    error_signature: inc.error_signature,
  };
  return { ctx, event, projectId: inc.project_id as string, incident: inc };
}

/** Deterministic, facts-vs-hypotheses diagnosis. No model involved. */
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

/**
 * Take ownership of one open incident for this worker. `for update skip locked` means two
 * workers polling at once can never claim the same row, even without the status check.
 */
export async function claimNextIncident(db: DB, projectId: string): Promise<string | null> {
  const row = await db.one<{ id: string }>(
    `update incidents set status = 'assessing', updated_at = now()
     where id = (
       select id from incidents
       where project_id = $1 and status = 'open'
       order by created_at
       for update skip locked
       limit 1
     ) and status = 'open'
     returning id`,
    [projectId],
  );
  return row?.id ?? null;
}

export async function processIncident(deps: PipelineDeps, incidentId: string, opts: { claimed?: boolean } = {}): Promise<void> {
  const { db, registry, adapters } = deps;
  // Claim the incident atomically. A duplicate enqueue (retry, two workers, a replayed
  // batch) must not process the same incident twice: the policy would act twice.
  if (!opts.claimed) {
    const claimed = await db.query(
      "update incidents set status = 'assessing', updated_at = now() where id = $1 and status = 'open' returning id",
      [incidentId],
    );
    if (claimed.length === 0) return;
  }

  const built = await buildContext(db, incidentId);
  if (!built) return;
  const { ctx, event, projectId } = built;

  await setIncident(db, incidentId, { status: "assessing", diagnosis: JSON.stringify(diagnose(ctx)) });

  // 1. Typed assessment. Advisory. An outage is recorded as unavailable, never invented.
  let assessment;
  try {
    assessment = await adapters.assessor.assess(ctx);
  } catch (err) {
    assessment = { status: "unavailable" as const, provider: adapters.assessor.name, question_set_version: "scout-q1", note: `Provider error: ${String(err)}` };
  }
  await db.query(
    `insert into assessments (id, incident_id, provider, question_set_version, status, answers, confidence, note, raw)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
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
      }),
      assessment.confidence ?? null,
      assessment.note ?? null,
      assessment.raw ? JSON.stringify(assessment.raw).slice(0, 8000) : null,
    ],
  );
  await audit(db, projectId, "scout", "assessment.recorded", incidentId, { provider: assessment.provider, status: assessment.status });

  // 2. Incident memory. Advisory evidence; an outage must not block the incident.
  try {
    const mem = await adapters.memory.query(ctx, 3);
    if (mem.status === "unavailable") {
      await db.query(
        "insert into memory_refs (id, incident_id, provenance, verification_status, detail) values ($1,$2,$3,'unavailable',$4)",
        [newId("mem"), incidentId, "pinecone:query", JSON.stringify({ note: mem.note })],
      );
    }
    for (const h of mem.hits) {
      await db.query(
        `insert into memory_refs (id, incident_id, vector_id, provenance, verification_status, score, detail)
         values ($1,$2,$3,$4,$5,$6,$7)`,
        [newId("mem"), incidentId, h.id, h.provenance, h.verification_status, h.score, JSON.stringify(h)],
      );
    }
  } catch (err) {
    await db.query(
      "insert into memory_refs (id, incident_id, provenance, verification_status, detail) values ($1,$2,'pinecone:query','unavailable',$3)",
      [newId("mem"), incidentId, JSON.stringify({ note: `Provider error: ${String(err)}` })],
    );
  }

  // 3. Deterministic policy. The handler's contract decides the risk, not the agent's claim.
  // Console handlers live in the database, and the worker is a separate process: read the
  // declaration fresh rather than relying on what this process loaded at boot.
  const handler = (await configuredHandlerFor(db, projectId, ctx.operation.name)) ?? registry.forOperation(ctx.operation.name);
  const payload: HandlerPayload = {
    operation: ctx.operation.name,
    idempotency_key: event.operation?.idempotency_key,
    args: (event.evidence?.safe_metadata as HandlerPayload["args"]) ?? {},
  };
  // The rules that are live now, not the ones compiled in. Every proposal records which.
  const policy = await activePolicy(db, projectId);
  const decision = evaluate({
    operation: { name: ctx.operation.name, idempotent: ctx.operation.idempotent, side_effect: ctx.operation.side_effect as any },
    error: { class: ctx.error.class as any, http_status: ctx.error.http_status },
    handler: handler?.contract ?? null,
    attempts_so_far: 0,
    assessment,
    has_idempotency_key: !!payload.idempotency_key,
    rules: policy.rules,
  });
  decision.policy_version = policy.version;
  const proposalId = await createProposal(db, incidentId, handler, decision, payload);
  await audit(db, projectId, "policy", "policy.decided", incidentId, { outcome: decision.outcome, risk: decision.risk, proposal: proposalId });

  switch (decision.outcome) {
    case "BLOCK":
      await db.query("update proposals set status = 'blocked' where id = $1", [proposalId]);
      await setIncident(db, incidentId, { status: "blocked", severity: decision.risk });
      await raiseTicket(deps, projectId, incidentId, ctx, handler, decision);
      break;
    case "REQUIRE_APPROVAL":
      await awaitApproval(db, incidentId, proposalId, decision.risk);
      await raiseTicket(deps, projectId, incidentId, ctx, handler, decision);
      break;
    case "VERIFY_FIRST":
      await verifyFirst(deps, projectId, incidentId, proposalId, handler!, payload, decision);
      break;
    case "AUTO_RETRY":
      await autoRetry(deps, projectId, incidentId, proposalId, handler!, payload);
      break;
  }
  await remember(deps, incidentId, ctx);
  await exportToVault(deps, projectId, incidentId);
}

/** File the Evidence Passport where the team keeps documents. Best-effort and audited. */
async function exportToVault(deps: PipelineDeps, projectId: string, incidentId: string) {
  const vault = deps.adapters.vault;
  if (!vault?.configured()) return;
  const { incidentDetail, passportMarkdown } = await import("./evidence.ts");
  const d = await incidentDetail(deps.db, projectId, incidentId);
  if (!d) return;
  const r = await vault.upload({ name: `scout-evidence-${incidentId}.md`, content: passportMarkdown(d) });
  await audit(deps.db, projectId, "scout", r.ok ? "box.exported" : "box.failed", incidentId, { id: r.id, note: r.note });
}

async function createProposal(db: DB, incidentId: string, handler: RecoveryHandler | null, d: Decision | Decision & { outcome: string }, payload: HandlerPayload) {
  const id = newId("prop");
  const bound = { incident_id: incidentId, handler_id: handler?.contract.id ?? null, outcome: d.outcome, payload, policy_version: d.policy_version };
  const body = stableStringify(bound);
  await db.query(
    `insert into proposals (id, incident_id, handler_id, outcome, risk, reasons, payload, payload_hash, policy_version, status)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'proposed')`,
    [id, incidentId, handler?.contract.id ?? null, d.outcome, d.risk, JSON.stringify(d.reasons), body, sha256(body), d.policy_version],
  );
  return id;
}

async function awaitApproval(db: DB, incidentId: string, proposalId: string, risk: string) {
  await db.query("update proposals set status = 'awaiting_approval', expires_at = $1 where id = $2", [
    new Date(Date.now() + APPROVAL_TTL_MS).toISOString(),
    proposalId,
  ]);
  await setIncident(db, incidentId, { status: "awaiting_approval", severity: risk });
}

async function attempt(
  db: DB,
  proposalId: string,
  actionId: string,
  h: RecoveryHandler,
  kind: "execute" | "verify",
  fn: () => Promise<{ ok?: boolean; state?: string; detail: string; unavailable?: boolean }>,
) {
  // action_id is unique per proposal: a crashed or replayed worker cannot run it twice.
  const id = newId("att");
  const claimed = await db.query(
    `insert into attempts (id, proposal_id, action_id, handler_id, kind, result)
     values ($1,$2,$3,$4,$5,'running') on conflict (proposal_id, action_id) do nothing returning id`,
    [id, proposalId, actionId, h.contract.id, kind],
  );
  if (claimed.length === 0) return { duplicate: true as const };

  let res;
  try {
    res = await withTimeout(fn(), h.contract.timeout_ms);
  } catch (err) {
    res = { ok: false, state: "unknown", detail: `Handler error/timeout: ${String(err)}` };
  }
  const result = kind === "verify" ? res.state ?? "unknown" : res.unavailable ? "unavailable" : res.ok ? "success" : "failed";
  await db.query("update attempts set result = $1, detail = $2, ended_at = now() where id = $3", [result, res.detail, id]);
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
  await db.query("update proposals set status = 'executing' where id = $1", [proposalId]);
  await setIncident(db, incidentId, { status: "recovering", severity: "low" });

  // The budget is policy, not a constant: a tighter rule stops the loop sooner.
  const livePolicy = await activePolicy(db, projectId);
  for (let n = 0; n < livePolicy.rules.max_auto_retries; n++) {
    await sleep(backoffMs(n, deps.backoffBaseMs ?? 250));
    const r = await attempt(db, proposalId, `${proposalId}:retry:${n}`, h, "execute", () => h.execute(payload));
    if (r.duplicate) return;
    await audit(db, projectId, "scout", "recovery.attempt", incidentId, { n, result: r.result });
    if (r.result === "success") {
      const v = await runVerify(db, proposalId, h, payload, String(n));
      const recovered = v.result === "completed";
      await db.query("update proposals set status = $1 where id = $2", [recovered ? "done" : "unverified", proposalId]);
      await setIncident(db, incidentId, { status: recovered ? "recovered" : "outcome_unknown" });
      await audit(db, projectId, "scout", recovered ? "recovery.verified" : "recovery.unverified", incidentId, { detail: v.detail });
      if (deps.adapters.notifier.configured()) {
        const link = process.env.SCOUT_PUBLIC_URL ? ` · <${process.env.SCOUT_PUBLIC_URL.replace(/\/$/, "")}/app/incidents/${incidentId}|open the incident>` : "";
        await deps.adapters.notifier.send({
          incidentId,
          title: `SCOUT: ${recovered ? "recovered" : "outcome unknown"} · ${payload.operation}`,
          text: `${v.detail}${link}`,
        });
      }
      return;
    }
    if (r.result === "unavailable") break;
  }

  // Budget exhausted: escalate to a human instead of looping.
  await db.query("update proposals set status = 'exhausted' where id = $1", [proposalId]);
  const next = evaluate({
    operation: { name: payload.operation, idempotent: h.contract.idempotent, side_effect: h.contract.side_effect },
    error: { class: "http_5xx" },
    handler: h.contract,
    attempts_so_far: livePolicy.rules.max_auto_retries,
    assessment: null,
    has_idempotency_key: !!payload.idempotency_key,
    rules: livePolicy.rules,
  });
  next.policy_version = livePolicy.version;
  const nextId = await createProposal(db, incidentId, h, next, payload);
  await awaitApproval(db, incidentId, nextId, next.risk);
  const built = await buildContext(db, incidentId);
  if (built) await raiseTicket(deps, projectId, incidentId, built.ctx, h, next);
}

async function verifyFirst(deps: PipelineDeps, projectId: string, incidentId: string, proposalId: string, h: RecoveryHandler, payload: HandlerPayload, d: Decision) {
  const { db } = deps;
  await db.query("update proposals set status = 'verifying' where id = $1", [proposalId]);
  await setIncident(db, incidentId, { status: "verifying", severity: d.risk });
  let v = await runVerify(db, proposalId, h, payload, "pre");
  await audit(db, projectId, "scout", "verify_first.result", incidentId, { state: v.result, detail: v.detail });

  // A lookup can race a slow write: "not found" right after a timeout is not proof that
  // nothing happened. For a high-risk side effect, read again after a pause before deciding.
  if (v.result !== "completed" && d.risk === "high") {
    const delays = deps.reconcileDelaysMs ?? [1500, 3000];
    for (const [i, delay] of delays.entries()) {
      await (deps.sleep ?? defaultSleep)(delay);
      v = await runVerify(db, proposalId, h, payload, `recheck-${i}`);
      await audit(db, projectId, "scout", "verify.recheck", incidentId, { attempt: i + 1, state: v.result, detail: v.detail });
      if (v.result === "completed") break;
    }
  }

  if (v.result === "completed") {
    await db.query("update proposals set status = 'done' where id = $1", [proposalId]);
    await setIncident(db, incidentId, { status: "resolved_no_retry" });
    await audit(db, projectId, "scout", "duplicate_prevented", incidentId, { detail: v.detail });
    return;
  }
  await db.query("update proposals set status = 'superseded' where id = $1", [proposalId]);
  const note =
    v.result === "not_completed"
      ? `Verification saw no record (${v.detail}) after re-reading. Absence right after a timeout is not proof, so this needs a human and an idempotency key before anything is repeated.`
      : `Verification result: ${v.result}. ${v.detail}`;
  const next = await createProposal(db, incidentId, h, { ...d, outcome: "REQUIRE_APPROVAL", reasons: [...d.reasons, note] }, payload);
  await awaitApproval(db, incidentId, next, d.risk);
  const built = await buildContext(db, incidentId);
  if (built) await raiseTicket(deps, projectId, incidentId, built.ctx, h, d);
}

/** One ticket per incident, only when a human is actually needed. */
async function raiseTicket(deps: PipelineDeps, projectId: string, incidentId: string, ctx: IncidentContext, handler: RecoveryHandler | null, d: Decision) {
  const { db, adapters } = deps;
  const issues = adapters.issues;
  if (!issues?.configured()) return;
  const existing = await db.one<{ issue_url: string | null }>("select issue_url from incidents where id = $1", [incidentId]);
  if (existing?.issue_url) return;

  const base = process.env.SCOUT_PUBLIC_URL?.replace(/\/$/, "");
  const body = [
    `**Incident:** \`${incidentId}\``,
    `**Decision:** ${d.outcome} (risk ${d.risk}, policy ${POLICY_VERSION})`,
    `**Operation:** \`${ctx.operation.name}\` — side effect \`${ctx.operation.side_effect}\`, ${ctx.operation.idempotent ? "idempotent" : "not idempotent"}`,
    `**Error:** ${ctx.error.class}${ctx.error.http_status ? ` (HTTP ${ctx.error.http_status})` : ""}`,
    "",
    "**Why:**",
    ...d.reasons.map((r) => `- ${r}`),
    "",
    base ? `[Open the Evidence Passport](${base}/app/evidence/${incidentId})` : "",
    "",
    "_Filed by SCOUT. The decision came from a deterministic policy; no model output can authorise an action._",
  ].join("\n");

  const r = await issues.file({ incidentId, title: `SCOUT: ${d.outcome} — ${ctx.operation.name} (${ctx.error.class})`, body, labels: ["scout"] });

  // Tell a person where they already watch, not only where the repository is.
  if (deps.adapters.notifier.configured()) {
    const link = base ? ` · <${base}/app/incidents/${incidentId}|open the incident>` : "";
    const n = await deps.adapters.notifier.send({
      incidentId,
      title: `SCOUT: ${d.outcome} · ${ctx.operation.name} · ${ctx.error.class}${ctx.error.http_status ? ` ${ctx.error.http_status}` : ""}`,
      text: `${d.reasons[0] ?? ""}${link}`,
    });
    await audit(db, projectId, "scout", n.ok ? "notify.sent" : "notify.failed", incidentId, { note: n.note ?? deps.adapters.notifier.name });
  }
  await audit(db, projectId, "scout", r.ok ? "ticket.filed" : "ticket.failed", incidentId, { url: r.url, note: r.note });
  if (r.ok && r.url) await db.query("update incidents set issue_url = $1 where id = $2", [r.url, incidentId]);
}

export type ApprovalResult = { ok: true; status: string } | { ok: false; code: number; error: string };

export async function decideApproval(
  deps: PipelineDeps,
  args: { incidentId: string; proposalId: string; payloadHash: string; approver: string; decision: "approve" | "reject" | "keep_paused"; reason?: string },
): Promise<ApprovalResult> {
  const { db, registry } = deps;
  const p = await db.one("select * from proposals where id = $1 and incident_id = $2", [args.proposalId, args.incidentId]);
  const inc = await db.one("select project_id from incidents where id = $1", [args.incidentId]);
  if (!p || !inc) return { ok: false, code: 404, error: "proposal not found" };

  const reject = async (code: number, error: string) => {
    await audit(db, inc.project_id, args.approver, "approval.rejected_request", p.id, { error });
    return { ok: false as const, code, error };
  };
  if (p.status !== "awaiting_approval") return reject(409, `proposal is ${p.status}, not awaiting approval`);
  if (p.expires_at && new Date(p.expires_at) < new Date()) {
    await db.query("update proposals set status = 'expired' where id = $1", [p.id]);
    return reject(410, "approval window expired; a new proposal is required");
  }
  const policy = await activePolicy(db, inc.project_id);
  if (p.policy_version !== policy.version) return reject(409, `policy moved to ${policy.version} since this proposal; re-evaluate`);
  // jsonb normalises key order, so re-hash the canonical form rather than the raw column.
  if (sha256(stableStringify(asJson(p.payload))) !== p.payload_hash) return reject(409, "stored payload integrity check failed");
  if (args.payloadHash !== p.payload_hash) return reject(409, "payload hash mismatch: approval is bound to the exact action shown");

  await db.query("insert into approvals (id, proposal_id, approver, decision, reason, payload_hash) values ($1,$2,$3,$4,$5,$6)", [
    newId("apv"),
    p.id,
    args.approver,
    args.decision,
    args.reason ?? null,
    p.payload_hash,
  ]);
  await audit(db, inc.project_id, args.approver, `approval.${args.decision}`, p.id, { reason: args.reason ?? null });

  if (args.decision === "keep_paused") return { ok: true, status: "awaiting_approval" };
  if (args.decision === "reject") {
    await db.query("update proposals set status = 'rejected' where id = $1", [p.id]);
    await setIncident(db, args.incidentId, { status: "rejected" });
    return { ok: true, status: "rejected" };
  }

  const h = p.handler_id
    ? (p.handler_id.startsWith("cfg:") ? await configuredHandlerById(db, inc.project_id, p.handler_id) : registry.byId(p.handler_id))
    : null;
  if (!h) return reject(409, "no registered handler for this proposal; nothing to execute");
  const payload = asJson<{ payload: HandlerPayload }>(p.payload).payload;

  // Belt and braces: even with a human's yes, a payment with no key cannot be repeated
  // safely, because the provider has nothing to deduplicate on.
  if (policy.rules.require_idempotency_key_for.includes(h.contract.side_effect) && !payload.idempotency_key) {
    return reject(409, `no idempotency key for a ${h.contract.side_effect} operation; the provider cannot deduplicate a repeat`);
  }

  await db.query("update proposals set status = 'executing' where id = $1", [p.id]);
  await setIncident(db, args.incidentId, { status: "recovering" });

  // For a side effect that can be checked, look again right before acting: state may have moved.
  if (h.verify && h.contract.side_effect !== "read" && h.contract.side_effect !== "none") {
    const pre = await runVerify(db, p.id, h, payload, "pre-exec");
    if (pre.result === "completed" && h.contract.side_effect !== "destructive") {
      await db.query("update proposals set status = 'done' where id = $1", [p.id]);
      await setIncident(db, args.incidentId, { status: "resolved_no_retry" });
      await audit(db, inc.project_id, "scout", "duplicate_prevented", args.incidentId, { detail: pre.detail });
      return { ok: true, status: "resolved_no_retry" };
    }
  }

  const r = await attempt(db, p.id, `${p.id}:approved`, h, "execute", () => h.execute(payload));
  if (r.duplicate) return { ok: true, status: "recovering" };
  if (r.result !== "success") {
    await db.query("update proposals set status = $1 where id = $2", [r.result, p.id]);
    const status = r.result === "unavailable" ? "recovery_unavailable" : "recovery_failed";
    await setIncident(db, args.incidentId, { status });
    return { ok: true, status };
  }
  const v = await runVerify(db, p.id, h, payload, "post");
  const recovered = v.result === "completed";
  await db.query("update proposals set status = $1 where id = $2", [recovered ? "done" : "unverified", p.id]);
  await setIncident(db, args.incidentId, { status: recovered ? "recovered" : "outcome_unknown" });
  return { ok: true, status: recovered ? "recovered" : "outcome_unknown" };
}

async function remember(deps: PipelineDeps, incidentId: string, ctx: IncidentContext) {
  const { db, adapters } = deps;
  const inc = await db.one<{ status: string; project_id: string }>("select status, project_id from incidents where id = $1", [incidentId]);
  if (!inc) return;
  const verified = inc.status === "recovered" || inc.status === "resolved_no_retry";
  const p = await db.one<{ outcome: string }>("select outcome from proposals where incident_id = $1 order by created_at desc limit 1", [incidentId]);
  const summary = `${ctx.operation.name} failed with ${ctx.error.class}${ctx.error.http_status ? ` ${ctx.error.http_status}` : ""} (side effect: ${ctx.operation.side_effect}). Policy: ${p?.outcome}. Outcome: ${inc.status}.`;
  const status = verified ? "verified" : "observed";

  try {
    const r = await adapters.memory.upsert({
      id: incidentId,
      summary,
      metadata: {
        error_signature: ctx.error_signature,
        operation: ctx.operation.name,
        runtime: ctx.runtime,
        verification_status: status,
        outcome: inc.status,
        created_at: nowIso(),
      },
    });
    await db.query(
      `insert into memory_refs (id, incident_id, vector_id, provenance, verification_status, detail)
       values ($1,$2,$3,$4,$5,$6)`,
      [newId("mem"), incidentId, r.status === "ok" ? incidentId : null, "pinecone:upsert", r.status === "ok" ? status : "unavailable", JSON.stringify({ summary, note: r.note })],
    );
  } catch (err) {
    await db.query(
      "insert into memory_refs (id, incident_id, provenance, verification_status, detail) values ($1,$2,'pinecone:upsert','unavailable',$3)",
      [newId("mem"), incidentId, JSON.stringify({ note: `Provider error: ${String(err)}` })],
    );
  }
}
