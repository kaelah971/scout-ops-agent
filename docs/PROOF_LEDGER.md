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
| Real-network recovery (no fixtures) | verified | `examples/live-agent.ts`: a real 403 from httpbin → `BLOCK` with no attempts; a real 503 → three real GETs, then escalation. `simulated: false` on both incidents | Only allowlisted hosts (`api.github.com`, `httpbin.org`); payment/CRM remain fixtures |
| Approval bound to payload hash / single use | implemented, tested | e2e "approval bound to payload hash" | Single admin token, not per-user auth |
| Evidence Passport (JSON + Markdown) | implemented, tested | `/v1/incidents/:id/passport` | — |
| Redaction before storage | implemented, tested | e2e "redaction" | Pattern-based; can miss novel secret formats |
| Fly Sprite adapter | implemented, partially verified | SCOUT runs as a service on the `scout` Sprite and the agent runs on `scout-target`; both scenarios ran over the public URL. Cross-Sprite `exec`/`checkpoint` needs `SPRITE_TOKEN` | Token not yet injected, so recovery reports "Sprite unavailable" instead of pretending |
| Deployed on a Sprite | verified | `https://scout-b65pu.sprites.app/healthz` → `{"ok":true}`; service created with `sprite-env` and `--http-port 8080`, so it wakes on request and restarts after a cold boot | Single Sprite store (SQLite on the Sprite disk); no replication |
| Jev assessment | replaced | TypeSafe requires paid credits, so the same typed question set is asked through any chat model (`OpenRouterAssessor`) and validated against a schema | The managed OpenRouter connector ships with 0 prepaid credits, so it currently returns `unavailable` — shown honestly, never guessed |
| Pinecone memory | demonstrated | Incident memory reached through a **custom API connector** (`/v1/gateway/custom_api/...`): a later incident recalled three earlier ones with scores and provenance, and no key exists inside the Sprite | Namespace is shared per project; no per-agent isolation yet |
| Impact | unverified | — | No user testing yet |

All demo failures come from controlled fixtures in `src/sim.ts` and are labelled **SIMULATED TEST EVENT**.
