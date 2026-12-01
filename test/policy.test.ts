import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate, backoffMs, classifyError, type HandlerContract, type PolicyInput } from "../src/policy.ts";

const readH: HandlerContract = { id: "h.r", operation: "weather.fetch", idempotent: true, side_effect: "read", can_verify: true, timeout_ms: 1000 };
const payH: HandlerContract = { id: "h.p", operation: "payments.charge", idempotent: false, side_effect: "payment", can_verify: true, timeout_ms: 1000 };
const writeH: HandlerContract = { id: "h.w", operation: "db.write", idempotent: false, side_effect: "write", can_verify: false, timeout_ms: 1000 };
const destroyH: HandlerContract = { id: "h.d", operation: "workspace.cleanup", idempotent: true, side_effect: "destructive", can_verify: true, timeout_ms: 1000 };

const base = (over: Partial<PolicyInput>): PolicyInput => ({
  operation: { name: "weather.fetch", idempotent: true, side_effect: "read" },
  error: { class: "http_5xx", http_status: 503 },
  handler: readH,
  attempts_so_far: 0,
  has_idempotency_key: true,
  assessment: null,
  ...over,
});

test("AUTO_RETRY: transient 503 on idempotent read with handler", () => {
  assert.equal(evaluate(base({})).outcome, "AUTO_RETRY");
});

test("BLOCK: no registered handler fails closed", () => {
  const d = evaluate(base({ handler: null }));
  assert.equal(d.outcome, "BLOCK");
  assert.equal(d.risk, "unknown");
});

test("BLOCK: handler registered for a different operation", () => {
  assert.equal(evaluate(base({ handler: payH })).outcome, "BLOCK");
});

test("BLOCK: 403 permission never retried", () => {
  assert.equal(evaluate(base({ error: { class: "unknown", http_status: 403 } })).outcome, "BLOCK");
});

test("BLOCK: validation / 404 errors", () => {
  assert.equal(evaluate(base({ error: { class: "unknown", http_status: 400 } })).outcome, "BLOCK");
  assert.equal(evaluate(base({ error: { class: "unknown", http_status: 404 } })).outcome, "BLOCK");
});

test("VERIFY_FIRST: payment timeout (possible completed side effect)", () => {
  const d = evaluate(base({ operation: { name: "payments.charge", idempotent: false, side_effect: "payment" }, error: { class: "timeout", http_status: 504 }, handler: payH }));
  assert.equal(d.outcome, "VERIFY_FIRST");
  assert.equal(d.verify_then, "REQUIRE_APPROVAL");
  assert.equal(d.risk, "high");
});

test("REQUIRE_APPROVAL: high-risk without verifier", () => {
  const d = evaluate(base({ operation: { name: "payments.charge", idempotent: false, side_effect: "payment" }, error: { class: "timeout" }, handler: { ...payH, can_verify: false } }));
  assert.equal(d.outcome, "REQUIRE_APPROVAL");
});

test("REQUIRE_APPROVAL: destructive op even when event claims it is safe", () => {
  // Event lies: says side effect is 'read'. Handler contract is authoritative.
  const d = evaluate(base({ operation: { name: "workspace.cleanup", idempotent: true, side_effect: "read" }, error: { class: "unknown", http_status: 500 }, handler: destroyH }));
  assert.ok(d.outcome === "VERIFY_FIRST" || d.outcome === "REQUIRE_APPROVAL");
  assert.notEqual(d.outcome, "AUTO_RETRY");
  assert.equal(d.risk, "high");
});

test("non-idempotent transient write: VERIFY_FIRST if verifiable, else approval", () => {
  const op = { name: "db.write", idempotent: false, side_effect: "write" as const };
  assert.equal(evaluate(base({ operation: op, handler: writeH })).outcome, "REQUIRE_APPROVAL");
  assert.equal(evaluate(base({ operation: op, handler: { ...writeH, can_verify: true } })).outcome, "VERIFY_FIRST");
});

test("event claiming idempotent cannot override a non-idempotent handler contract", () => {
  const d = evaluate(base({ operation: { name: "db.write", idempotent: true, side_effect: "write" }, handler: writeH }));
  assert.notEqual(d.outcome, "AUTO_RETRY");
});

test("retry budget exhausted → REQUIRE_APPROVAL", () => {
  assert.equal(evaluate(base({ attempts_so_far: 3 })).outcome, "REQUIRE_APPROVAL");
});

test("assessment can tighten but never loosen", () => {
  const answered = { status: "answered" as const, confidence: 0.9 };
  assert.equal(evaluate(base({ assessment: { ...answered, human_review_required: true } })).outcome, "REQUIRE_APPROVAL");
  assert.equal(evaluate(base({ assessment: { ...answered, side_effect_possibly_completed: true } })).outcome, "VERIFY_FIRST");
  assert.equal(evaluate(base({ assessment: { ...answered, transient: false } })).outcome, "REQUIRE_APPROVAL");
  assert.equal(evaluate(base({ assessment: { status: "answered", confidence: 0.2 } })).outcome, "REQUIRE_APPROVAL");
  // A maximally permissive assessment cannot unlock a 403 or a payment.
  const yes = { status: "answered" as const, transient: true, confidence: 1, human_review_required: false, side_effect_possibly_completed: false };
  assert.equal(evaluate(base({ error: { class: "unknown", http_status: 403 }, assessment: yes })).outcome, "BLOCK");
  assert.notEqual(
    evaluate(base({ operation: { name: "payments.charge", idempotent: true, side_effect: "payment" }, error: { class: "timeout" }, handler: payH, assessment: yes })).outcome,
    "AUTO_RETRY",
  );
});

test("classifyError uses structured fields only", () => {
  assert.equal(classifyError("unknown", 401), "permission");
  assert.equal(classifyError("unknown", 429), "rate_limit");
  assert.equal(classifyError("timeout", 504), "timeout");
  assert.equal(classifyError("unknown", 502), "http_5xx");
});

test("backoff is bounded", () => {
  for (let a = 0; a < 20; a++) {
    const ms = backoffMs(a, 250, 5000, () => 0.999999);
    assert.ok(ms >= 0 && ms < 5000);
  }
});
