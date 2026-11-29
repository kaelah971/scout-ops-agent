# Proof ledger

Status values: planned → implemented → demonstrated → verified. Nothing is promoted without a test or a reproducible run.

| Capability | Status | Proof | Limit |
|---|---|---|---|
| Universal ingestion (SDK + HTTPS) | implemented, tested | `test/e2e.test.ts` (auth, validation, replay x20, out-of-order) and `examples/demo-agent.ts` | Only instrumented agents |
| Deterministic policy (4 outcomes) | implemented, tested | `test/policy.test.ts` (every branch; assessment can only tighten) | Rules are v1, hand-written |
| Safe auto-retry + verify (503) | demonstrated | e2e "scenario 503"; demo run → `recovered` | Registered idempotent handler only |
| Payment timeout, no duplicate | demonstrated | e2e "payment timeout"; demo: 1 charge, 1 provider call | Needs a verification handler |
| 403 blocked | demonstrated | e2e "scenario 403" | — |
| Malicious payload treated as data | demonstrated | e2e "malicious payload": 0 executions | — |
| Approval bound to payload hash / single use | implemented, tested | e2e "approval bound to payload hash" | Single admin token, not per-user auth |
| Evidence Passport (JSON + Markdown) | implemented, tested | `/v1/incidents/:id/passport` | — |
| Redaction before storage | implemented, tested | e2e "redaction" | Pattern-based; can miss novel secret formats |
| Fly Sprite adapter | planned | — | Waiting on Sprites API verification + token |
| Jev assessment | planned | Shows "unavailable" honestly today | Waiting on TypeSafe access |
| Pinecone memory | planned | Shows "unavailable" honestly today | Waiting on API key |
| Impact | unverified | — | No user testing yet |

All demo failures come from controlled fixtures in `src/sim.ts` and are labelled **SIMULATED TEST EVENT**.
