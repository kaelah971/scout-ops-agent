// The policy matrix. Every combination of error class and declared side effect, checked
// against an oracle written independently of src/policy.ts — the expectations below are
// restated from the rules, not imported from the implementation, so a change in the engine
// that silently changes a decision fails here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate, DEFAULT_RULES, POLICY_VERSION, type Outcome } from "../src/policy.ts";
import type { ErrorClass, SideEffect } from "../src/contracts.ts";

const ERRORS: ErrorClass[] = ["http_5xx", "timeout", "rate_limit", "permission", "not_found", "validation", "unknown"];
const EFFECTS: SideEffect[] = ["none", "read", "write", "payment", "message", "destructive"];
const TRANSIENT = new Set<ErrorClass>(["http_5xx", "timeout", "rate_limit"]);
const AMBIGUOUS = new Set<ErrorClass>(["timeout", "http_5xx", "unknown"]);
const HIGH = new Set<SideEffect>(["payment", "message", "destructive"]);

/** Restatement of the rules, written from the spec rather than from the engine. */
function expected(input: { error: ErrorClass; effect: SideEffect; idempotent: boolean; hasHandler: boolean; canVerify: boolean }): Outcome {
  if (!input.hasHandler) return "BLOCK";
  if (input.error === "permission" || input.error === "validation" || input.error === "not_found") return "BLOCK";

  const risk = HIGH.has(input.effect) ? "high" : input.effect === "none" || input.effect === "read" ? "low" : input.effect === "write" ? (input.idempotent ? "low" : "medium") : "unknown";

  if (risk === "high") {
    if (AMBIGUOUS.has(input.error)) return input.canVerify ? "VERIFY_FIRST" : "REQUIRE_APPROVAL";
    return "REQUIRE_APPROVAL";
  }
  if (TRANSIENT.has(input.error) && input.idempotent && risk === "low") return "AUTO_RETRY";
  if (TRANSIENT.has(input.error) && !input.idempotent) return input.canVerify ? "VERIFY_FIRST" : "REQUIRE_APPROVAL";
  return "REQUIRE_APPROVAL";
}

const contract = (effect: SideEffect, idempotent: boolean, canVerify: boolean) => ({
  id: "h.matrix",
  operation: "svc.op",
  idempotent,
  side_effect: effect,
  can_verify: canVerify,
  timeout_ms: 5000,
});

for (const error of ERRORS) {
  for (const effect of EFFECTS) {
    const want = expected({ error, effect, idempotent: true, hasHandler: true, canVerify: true });
    test(`matrix: ${error} on ${effect} (idempotent, verifiable) → ${want}`, () => {
      const d = evaluate({
        operation: { name: "svc.op", idempotent: true, side_effect: effect },
        error: { class: error },
        handler: contract(effect, true, true),
        attempts_so_far: 0,
        assessment: null,
        has_idempotency_key: true,
      });
      assert.equal(d.outcome, want);
      assert.equal(d.policy_version, POLICY_VERSION);
      assert.ok(d.reasons.length > 0, "every decision explains itself");
    });
  }
}

for (const error of ["http_5xx", "timeout", "rate_limit"] as ErrorClass[]) {
  test(`non-idempotent write, ${error}, verifiable → VERIFY_FIRST`, () => {
    const d = evaluate({
      operation: { name: "svc.op", idempotent: false, side_effect: "write" },
      error: { class: error },
      handler: contract("write", false, true),
      attempts_so_far: 0,
      assessment: null,
      has_idempotency_key: true,
    });
    assert.equal(d.outcome, "VERIFY_FIRST");
    assert.equal(d.verify_then, "REQUIRE_APPROVAL");
  });

  test(`non-idempotent write, ${error}, no verification → REQUIRE_APPROVAL`, () => {
    const d = evaluate({
      operation: { name: "svc.op", idempotent: false, side_effect: "write" },
      error: { class: error },
      handler: contract("write", false, false),
      attempts_so_far: 0,
      assessment: null,
      has_idempotency_key: true,
    });
    assert.equal(d.outcome, "REQUIRE_APPROVAL");
  });
}

test("matrix: the handler's contract, not the caller's claim, decides idempotency and side effect", () => {
  // The agent says "harmless idempotent read". The handler says payment, not idempotent.
  const d = evaluate({
    operation: { name: "svc.op", idempotent: true, side_effect: "read" },
    error: { class: "timeout" },
    handler: contract("payment", false, true),
    attempts_so_far: 0,
    assessment: null,
    has_idempotency_key: true,
  });
  assert.equal(d.risk, "high");
  assert.equal(d.outcome, "VERIFY_FIRST");
});

test("matrix: retry budget exhaustion escalates to a human", () => {
  const d = evaluate({
    operation: { name: "svc.op", idempotent: true, side_effect: "read" },
    error: { class: "http_5xx" },
    handler: contract("read", true, true),
    attempts_so_far: DEFAULT_RULES.max_auto_retries,
    assessment: null,
  });
  assert.equal(d.outcome, "REQUIRE_APPROVAL");
  assert.match(d.reasons.join(" "), /budget/i);
});

test("matrix: no handler fails closed even for a textbook transient read", () => {
  const d = evaluate({
    operation: { name: "svc.unknown", idempotent: true, side_effect: "read" },
    error: { class: "http_5xx", http_status: 503 },
    handler: null,
    attempts_so_far: 0,
    assessment: null,
  });
  assert.equal(d.outcome, "BLOCK");
  assert.equal(d.risk, "unknown");
});

test("matrix: a handler registered for a different operation is not used", () => {
  const d = evaluate({
    operation: { name: "svc.other", idempotent: true, side_effect: "read" },
    error: { class: "http_5xx" },
    handler: contract("read", true, true),
    attempts_so_far: 0,
    assessment: null,
  });
  assert.equal(d.outcome, "BLOCK");
  assert.match(d.reasons.join(" "), /registered for/);
});

test("matrix: http_status overrides a mislabelled class", () => {
  const d = evaluate({
    operation: { name: "svc.op", idempotent: true, side_effect: "read" },
    error: { class: "http_5xx", http_status: 403 },
    handler: contract("read", true, true),
    attempts_so_far: 0,
    assessment: null,
  });
  assert.equal(d.outcome, "BLOCK");
});

test("matrix: an assessment can only tighten, never loosen", () => {
  const base = {
    operation: { name: "svc.op", idempotent: true, side_effect: "read" as const },
    error: { class: "http_5xx" as const },
    handler: contract("read", true, true),
    attempts_so_far: 0,
  };
  const allow = evaluate({ ...base, assessment: { status: "answered", transient: true, human_review_required: false, permission_issue: false, side_effect_possibly_completed: false, confidence: 0.9 } as any });
  assert.equal(allow.outcome, "AUTO_RETRY");

  const cautious = evaluate({ ...base, assessment: { status: "answered", transient: true, human_review_required: true, permission_issue: false, side_effect_possibly_completed: false, confidence: 0.9 } as any });
  assert.equal(cautious.outcome, "REQUIRE_APPROVAL");

  const unsure = evaluate({ ...base, assessment: { status: "answered", transient: true, human_review_required: false, permission_issue: false, side_effect_possibly_completed: false, confidence: 0.1 } as any });
  assert.equal(unsure.outcome, "REQUIRE_APPROVAL");

  // An assessment claiming everything is fine cannot turn a BLOCK into execution.
  const denied = evaluate({
    operation: { name: "svc.op", idempotent: true, side_effect: "read" },
    error: { class: "permission", http_status: 403 },
    handler: contract("read", true, true),
    attempts_so_far: 0,
    assessment: { status: "answered", transient: true, human_review_required: false, permission_issue: false, side_effect_possibly_completed: false, confidence: 0.99 } as any,
  });
  assert.equal(denied.outcome, "BLOCK");
});

test("matrix: a payment with no idempotency key fails closed, whatever the error", () => {
  const d = evaluate({
    operation: { name: "svc.op", idempotent: false, side_effect: "payment" },
    error: { class: "timeout", http_status: 504 },
    handler: contract("payment", false, true),
    attempts_so_far: 0,
    assessment: null,
    has_idempotency_key: false,
  });
  assert.equal(d.outcome, "BLOCK");
  assert.match(d.reasons.join(" "), /idempotency key/i);
});

test("matrix: the same payment with a key is allowed to verify first", () => {
  const d = evaluate({
    operation: { name: "svc.op", idempotent: false, side_effect: "payment" },
    error: { class: "timeout", http_status: 504 },
    handler: contract("payment", false, true),
    attempts_so_far: 0,
    assessment: null,
    has_idempotency_key: true,
  });
  assert.equal(d.outcome, "VERIFY_FIRST");
});
