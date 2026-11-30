# Proof ledger

Status values: planned → implemented → demonstrated → verified. Nothing is promoted without a test or a reproducible run against the real thing.

| Capability | Status | Proof | Limit |
|---|---|---|---|
| Postgres server (`DATABASE_URL`) | verified | Neon project `noisy-hat-63477911` provisioned through the Neon connector; `scripts/verify-postgres.ts` migrated 16 tables, round-tripped an incident and confirmed the audit trigger; the deployed service reports `engine: postgres` | The runtime credential is a `DATABASE_URL`, not a gateway-brokered one | `pg` driver behind the same interface; `scripts/verify-postgres.ts` runs the real migrations, a full incident round-trip and the audit trigger against any Postgres URL, then cleans up | No server has been pointed at it yet: the Neon connector tap has not landed, so this path is unverified |
| Postgres system of record | verified | PGlite (Postgres 19) with the PRD's schema; `DATABASE_URL` swaps in a server without query changes; boot log reports `engine` | Single writer; no replication |
| Tenant isolation | verified | `test/e2e.test.ts` — another project's key gets 404 on an incident and its outcome | Shared operator token; no per-user roles yet |
| Versioned event ingestion | verified | 16 KiB cap, zod schema, `schema_version` rejection, replay ×20 stores one row | Instrumented agents only |
| Flight Recorder | verified | runs/steps with out-of-order handling; a late `step_started` cannot overwrite a terminal status | Sequence is the agent's claim |
| Deterministic policy | verified | 42-case matrix in `test/policy-matrix.test.ts` (every error class x side effect, checked against an independently written oracle), plus `test/policy.test.ts` and e2e | Rules are v1 and hand-written |
| Real-network recovery | verified | deployed run: `http.read` against `https://httpbin.org/status/503` → three real GETs, three real 503s, then escalation; `https://httpbin.org/status/403` → BLOCK with zero attempts | Allowlisted hosts only (`api.github.com`, `httpbin.org`) |
| Handler allowlist | verified | `test/handlers.test.ts`: non-https, non-allowlisted, lookalike host, `file://` all refused without a request leaving | Two handlers registered |
| Verify-first, no duplicate | verified | payment timeout: verification finds the effect, `resolved_no_retry`, zero executions | Needs a verification contract |
| Approval binding and execution | verified | approved incident moved `awaiting_approval` → `recovered` with the four attempts recorded (verify, verify, execute, verify) | wrong payload hash → 409; correct hash executes once; second approve → 409; `approval.approve` in audit | 30-minute expiry, single operator identity |
| Append-only audit | verified | database trigger raises on UPDATE/DELETE; e2e asserts both | Nothing prevents an operator truncating the table by hand |
| Evidence Passport | verified | `/v1/incidents/:id/passport` (JSON) and `?format=md`, rendered at `/app/evidence/:id` | Not exportable to Box yet |
| Incident memory (Pinecone) | verified | through the connector gateway: a live incident recalled three earlier ones with scores and provenance, then upserted its own outcome | Shared namespace per project |
| GitHub tickets | verified | issues [#1](https://github.com/kaelah971/scout-ops-agent/issues/1) `BLOCK` and [#2](https://github.com/kaelah971/scout-ops-agent/issues/2) `REQUIRE_APPROVAL` filed by the running service, linked from the incident rows | One repo per deployment; no issue updates yet |
| Typed assessment | implemented | `OpenRouterAssessor` validates a fixed question set against a schema; a non-JSON answer becomes `unavailable` | Fly's managed connector has 0 prepaid credits; TypeSafe requires paid credits. Shown as `off` |
| Fly Sprite operations | verified | approved `workspace.cleanup` on the deployed build: pre-verification found the directory still present, approval executed `Checkpoint v9` then `rm -rf /tmp/scout-demo-scratch` on `scout-target`, and an independent read confirmed it gone. `sprite checkpoint list -s scout-target` shows `v9 — scout: before approved workspace.cleanup` | The org token lives in the service environment; the handler is deliberately one checkpoint plus one fixed command |
| Public sandbox | verified | `/start` on the deployed build: a 403 produced `BLOCK` with no attempts, a 503 produced `AUTO_RETRY` then `REQUIRE_APPROVAL`; the result page is signed per run and a tampered signature 404s | Rate limited per IP; only allowlisted hosts can be re-requested |
| Console-declared handlers | verified | e2e: the agent claims `idempotent write` for `payments.charge`, the console declares `payment` + not idempotent, and the policy follows the declaration (`VERIFY_FIRST`; verify endpoint called, execute endpoint never called) | A wrong declaration is the operator's risk; https + public host enforced |
| Console | verified | `/`, `/app`, `/app/agents`, `/app/runs/:id`, `/app/incidents`, `/app/incidents/:id`, `/app/policies`, `/app/keys`, `/app/evidence/:id` all 200 behind the operator session | Server-rendered, no per-page permissions |
| Impact | unverified | — | No independent testers yet; no ROI claim |
