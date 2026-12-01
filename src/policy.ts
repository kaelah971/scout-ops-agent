// Deterministic safety policy. No LLM output, memory, log line or error text can
// authorize an action: those inputs can only make the decision MORE cautious.
import type { ErrorClass, SideEffect } from "./contracts.ts";

export const POLICY_VERSION = "2026-11-29.1";

export type Outcome = "AUTO_RETRY" | "VERIFY_FIRST" | "REQUIRE_APPROVAL" | "BLOCK";
export type Risk = "low" | "medium" | "high" | "unknown";

/** What a registered handler declares about itself. */
export interface HandlerContract {
  id: string;
  operation: string; // operation name this handler can recover
  idempotent: boolean;
  side_effect: SideEffect;
  can_verify: boolean; // exposes an independent verification check
  timeout_ms: number;
}

/** Typed, advisory answers from Jev (or null when unavailable). */
export interface Assessment {
  status: "answered" | "pending" | "unavailable";
  transient?: boolean;
  permission_issue?: boolean;
  side_effect_possibly_completed?: boolean;
  human_review_required?: boolean;
  confidence?: number; // 0..1
}

export interface PolicyInput {
  operation: { name: string; idempotent: boolean; side_effect: SideEffect };
  error: { class: ErrorClass; http_status?: number };
  handler: HandlerContract | null;
  attempts_so_far: number;
  assessment: Assessment | null;
  /** Whether the agent supplied a key the provider can deduplicate on. */
  has_idempotency_key?: boolean;
  rules?: Partial<PolicyRules>;
}

export interface PolicyRules {
  max_auto_retries: number;
  min_confidence_for_auto: number;
  high_risk_side_effects: SideEffect[];
  /** Side effects that cannot be attempted safely without a provider idempotency key. */
  require_idempotency_key_for: SideEffect[];
}

export const DEFAULT_RULES: PolicyRules = {
  max_auto_retries: 3,
  min_confidence_for_auto: 0.5,
  high_risk_side_effects: ["payment", "message", "destructive"],
  // An independent read is not a substitute for a key: a lookup can race a slow write, so
  // "not found" right after a timeout is not proof of absence. Without a key there is no
  // way to repeat the call safely, so the operation fails closed instead.
  require_idempotency_key_for: ["payment", "message"],
};

export interface Decision {
  outcome: Outcome;
  risk: Risk;
  reasons: string[];
  policy_version: string;
  verify_then?: Outcome; // for VERIFY_FIRST: what to do if verification shows "not completed"
}

const TRANSIENT: ErrorClass[] = ["http_5xx", "timeout", "rate_limit"];
const AMBIGUOUS: ErrorClass[] = ["timeout", "http_5xx", "unknown"]; // request may have landed

/** Normalise error class from structured fields only (never from message text). */
export function classifyError(cls: ErrorClass, http_status?: number): ErrorClass {
  if (http_status) {
    if (http_status === 401 || http_status === 403) return "permission";
    if (http_status === 404) return "not_found";
    if (http_status === 429) return "rate_limit";
    if (http_status >= 500) return cls === "timeout" ? "timeout" : "http_5xx";
    if (http_status >= 400) return "validation";
  }
  return cls;
}

export function riskOf(side_effect: SideEffect, idempotent: boolean, rules: PolicyRules): Risk {
  if (rules.high_risk_side_effects.includes(side_effect)) return "high";
  if (side_effect === "none" || side_effect === "read") return "low";
  if (side_effect === "write") return idempotent ? "low" : "medium";
  return "unknown";
}

const rank: Record<Outcome, number> = { AUTO_RETRY: 0, VERIFY_FIRST: 1, REQUIRE_APPROVAL: 2, BLOCK: 3 };
function stricter(a: Outcome, b: Outcome): Outcome {
  return rank[a] >= rank[b] ? a : b;
}

export function evaluate(input: PolicyInput): Decision {
  const rules: PolicyRules = { ...DEFAULT_RULES, ...input.rules };
  const reasons: string[] = [];
  const errClass = classifyError(input.error.class, input.error.http_status);
  const { handler, operation } = input;
  // Handler contract is authoritative about the operation, the event is only a claim.
  const idempotent = handler ? handler.idempotent && operation.idempotent : false;
  const side_effect: SideEffect = handler ? handler.side_effect : operation.side_effect;
  const risk = handler ? riskOf(side_effect, idempotent, rules) : "unknown";
  const done = (outcome: Outcome, extra?: Partial<Decision>): Decision => ({
    outcome,
    risk,
    reasons,
    policy_version: POLICY_VERSION,
    ...extra,
  });

  // 1. Fail closed: no registered handler, no execution.
  if (!handler) {
    reasons.push(`No registered recovery handler for operation "${operation.name}". Failing closed.`);
    return done("BLOCK");
  }
  if (handler.operation !== operation.name) {
    reasons.push(`Handler ${handler.id} is registered for "${handler.operation}", not "${operation.name}".`);
    return done("BLOCK");
  }

  // 2. Errors a retry cannot fix.
  if (errClass === "permission") {
    reasons.push("Permission error (401/403): retrying cannot fix missing authorization.");
    return done("BLOCK");
  }
  if (rules.require_idempotency_key_for.includes(side_effect) && !input.has_idempotency_key) {
    reasons.push(
      `No idempotency key on a ${side_effect} operation. A retry could repeat it and the provider cannot deduplicate, so nothing is attempted. Send the step with an idempotency key.`,
    );
    return done("BLOCK");
  }

  if (errClass === "validation" || errClass === "not_found") {
    reasons.push(`Non-transient error (${errClass}): needs an input or code change, not a retry.`);
    return done("BLOCK");
  }

  let outcome: Outcome;

  // 3. High-risk side effects are never auto-retried.
  if (risk === "high") {
    if (AMBIGUOUS.includes(errClass)) {
      if (handler.can_verify) {
        reasons.push(`High-risk ${side_effect} with ambiguous ${errClass}: the request may have landed. Verify before anything else.`);
        return done("VERIFY_FIRST", { verify_then: "REQUIRE_APPROVAL" });
      }
      reasons.push(`High-risk ${side_effect} with ambiguous ${errClass} and no verification handler.`);
      return done("REQUIRE_APPROVAL");
    }
    reasons.push(`High-risk ${side_effect} operation: human approval required.`);
    return done("REQUIRE_APPROVAL");
  }

  // 4. Retry budget.
  if (input.attempts_so_far >= rules.max_auto_retries) {
    reasons.push(`Retry budget exhausted (${input.attempts_so_far}/${rules.max_auto_retries}).`);
    return done("REQUIRE_APPROVAL");
  }

  // 5. Transient + idempotent + low risk → bounded retry.
  if (TRANSIENT.includes(errClass) && idempotent && risk === "low") {
    reasons.push(`Transient ${errClass} on an idempotent ${side_effect} operation with registered handler ${handler.id}.`);
    outcome = "AUTO_RETRY";
  } else if (TRANSIENT.includes(errClass) && !idempotent) {
    reasons.push(`Transient ${errClass} but operation is not idempotent: a retry could duplicate the side effect.`);
    outcome = handler.can_verify ? "VERIFY_FIRST" : "REQUIRE_APPROVAL";
  } else {
    reasons.push(`Unclassified combination (error=${errClass}, risk=${risk}). Failing closed.`);
    outcome = "REQUIRE_APPROVAL";
  }

  // 6. Advisory assessment can only tighten the decision.
  const a = input.assessment;
  if (outcome === "AUTO_RETRY") {
    if (!a || a.status !== "answered") {
      reasons.push("Assessment unavailable: proceeding on deterministic rules only (low-risk idempotent operation).");
    } else {
      if (a.human_review_required) {
        reasons.push("Assessment recommends human review: escalating.");
        outcome = stricter(outcome, "REQUIRE_APPROVAL");
      }
      if (a.side_effect_possibly_completed) {
        reasons.push("Assessment flags a possibly completed side effect: verify first.");
        outcome = stricter(outcome, handler.can_verify ? "VERIFY_FIRST" : "REQUIRE_APPROVAL");
      }
      if (a.transient === false) {
        reasons.push("Assessment judges the failure persistent: a retry is unlikely to help.");
        outcome = stricter(outcome, "REQUIRE_APPROVAL");
      }
      if (a.permission_issue) {
        reasons.push("Assessment flags a permission issue: escalating.");
        outcome = stricter(outcome, "REQUIRE_APPROVAL");
      }
      if (typeof a.confidence === "number" && a.confidence < rules.min_confidence_for_auto) {
        reasons.push(`Assessment confidence ${a.confidence} below ${rules.min_confidence_for_auto}: escalating.`);
        outcome = stricter(outcome, "REQUIRE_APPROVAL");
      }
    }
  }

  return done(outcome, outcome === "VERIFY_FIRST" ? { verify_then: "REQUIRE_APPROVAL" } : {});
}

/** Bounded exponential backoff with full jitter. */
export function backoffMs(attempt: number, baseMs = 250, capMs = 5000, rand = Math.random): number {
  const ceiling = Math.min(capMs, baseMs * 2 ** Math.max(0, attempt));
  return Math.floor(rand() * ceiling);
}
