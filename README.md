# SCOUT

An AI agent is doing a job — charging a customer, sending an invoice, updating a record. The call times out. The agent doesn't know whether the charge went through. So it tries again. Now the customer has been charged twice.

Nothing in the error message told it not to. That's not a rare bug; it's the default behaviour of anything that retries when it's unsure.

**SCOUT sits next to your agent and handles the moment after something fails.** It records what happened, decides whether trying again is safe, and only acts if the answer is yes. Then it keeps the receipt.

Live: **https://scout-b65pu.sprites.app**

**Try it in 30 seconds:** open [/start](https://scout-b65pu.sprites.app/start), press *"A permission failure"*, and read the verdict. No account, no token — it makes a real request and shows you the decision.

---


## By the numbers

| | |
|---|---|
| **156** tests, all passing | policy matrix, adversarial cases, settlement, retention, roles, worker |
| **4** partner integrations live | Pinecone, GitHub, Neon, Box — plus the Sprites API itself, all through the connector gateway |
| **22** tickets filed | by the running service, not by hand |
| **5** real bugs found by running it | listed at the bottom, because they matter more than the feature list |
| **0** invented results | an unavailable provider says `unavailable`; nothing is filled in |

## What it refuses to do

Most of the value is here, not in what it does.

- **It won't retry a payment until it has asked the provider whether the charge already landed.** A timeout means the answer was lost, not that the request didn't happen.
- **It won't retry at all without an idempotency key** on a payment or message. No key means the provider can't recognise a repeat, so there is no safe repeat.
- **It won't repeat anything destructive without a person saying yes** to that exact action — bound to a hash, valid once, expiring.
- **And it doesn't take success at its word.** If the agent reports that a payment worked, SCOUT asks the provider how many charges exist for it. Two charges where there should be one becomes an incident, even though the agent saw a 200.

Everything it decides is written down with the reasons, in a report you could hand to a colleague or a customer.

It runs on its own small computer (a Fly Sprite) next to the agent's, so the thing doing the repair is never the thing being repaired.

## Who it's for

Solo developers and small teams running agents that touch money, customers, or production systems. Not weekend demos — people for whom the agent doing something twice actually costs them something.

## What it isn't

Not a chatbot. Not a coding agent. Not a dashboard that tells you things went wrong — you already knew that. It doesn't stop agents failing. **It makes failing survivable.**

---

## How it decides

Four outcomes, fixed rules, no model in the loop:

| Outcome | When | What happens |
|---|---|---|
| `AUTO_RETRY` | transient, idempotent, registered handler | retried a bounded number of times, then verified |
| `VERIFY_FIRST` | the effect may already have landed | checked before anything is repeated |
| `REQUIRE_APPROVAL` | destructive, ambiguous, or unverifiable | waits for a person, bound to the payload hash |
| `BLOCK` | permission error, no handler, no idempotency key | nothing runs, and it says why |

A model answer, a memory hit, a log line or an error message can make that decision **more cautious**. None of them can authorise an action.

---


---

## Why Fly

The product could be described without mentioning Fly. It couldn't be *built* this way without it.

**Every agent gets its own computer, not a shared container.** A Sprite is a hardware-isolated Linux VM with a filesystem that survives. That matters because SCOUT's job is to repair a *machine* — so "snapshot the filesystem" and "run this command over there" are primitives, not things we built.

**Checkpointing is one call.** Before an approved destructive action, SCOUT takes a checkpoint of the target Sprite, runs one fixed command, and reads back to verify. On a normal VM that's LVM or EBS snapshots plus orchestration plus a rollback story. Here it's `createCheckpoint`, and the checkpoint is visible in `sprite checkpoint list` afterwards — ours is `v9`, labelled with the reason it was taken.

**Idle costs nothing and waking is fast.** A Sprite sleeps when nothing is using it and wakes on a request. The console, the API and the worker are all just services on Sprites, so the whole product has no idle bill and no server to patch.

**Services supervise themselves.** `sprite-env services create … --http-port 8080` means the runtime restarts the process after a crash or a cold boot. The agent that repairs other agents is itself supervised, which felt like the right place to draw the line.

**Credentials don't enter the machine.** The connector gateway attaches the provider credential per call and checks a policy about *which* Sprites may use it. That's why there is no Pinecone, GitHub or Box key inside the Sprite — the same property a security reviewer would otherwise have to take on trust.

**Two machines, not two processes.** SCOUT runs on `scout`; the agent it watches runs on `scout-target`. The thing doing the repair is never the thing being repaired. On one box that's a comment in a design doc; here it's two VMs.

## What is running right now

- Two Fly Sprites: `scout` (the product) and `scout-target` (the agent being watched).
- Postgres on Neon as the system of record; append-only audit enforced by a database trigger.
- An API process and a worker process. The API writes incidents and returns; the worker claims and decides them, woken by `LISTEN/NOTIFY`.
- Connectors through the Sprites gateway, so no provider key lives inside the Sprite — the table below lists every one, including the ones that are not connected.

---


## The integrations, and why each one

Four partner integrations are live, plus the Sprites API itself. Each is reached from inside the Sprite through the connector gateway, so the credential is attached per call and never stored in the machine. The last three rows are honest about being off.

| Integration | What it does in the flow | Why this one | If it were missing |
|---|---|---|---|
| **Pinecone** | recalls similar past incidents before the decision, and writes the outcome back | a retry decision is better with history — "this exact 503 recovered twice last week" | decision falls back to current evidence only; recorded as `unavailable`, never invented |
| **GitHub** | files one issue per incident that needs a human, with the decision and a passport link | it's where a small team already looks, and the issue is an audit trail outside our database | ticket step is skipped; the incident is still in the console |
| **Box** | files the Evidence Passport as a Markdown file | evidence has to leave the system to be useful — to a customer, an auditor, or a future you | passport is still downloadable from the console as `.md` and JSON |
| **Neon** | Postgres: incidents, approvals, audit, policy versions | the record must outlive the machine, and the append-only audit is enforced by a database trigger | falls back to embedded Postgres (PGlite) on the Sprite disk, single node |
| **Sprites API** | `exec` and `checkpoint` on the watched machine | it's the only integration that gives SCOUT hands | SCOUT can still decide and verify, but cannot act on the machine |
| **OpenRouter** | asks a model the fixed question set, as advice only | an extra signal that can only make the decision more cautious | provisioned but unfunded (0 credits) → `unavailable` |
| **TypeSafe / Jev** | same slot, typed answers with confidence | the original design's assessor | needs paid credits; not connected |
| **Slack** | one message when a decision needs a person | a human should hear about a blocked payment where they already are | built and tested, no workspace on this account → `off` |

Nothing here is decorative: each row either changes a decision, files something a human reads, or holds the record. The ones that are not connected say so on the console, on the `/app/connectors` page, and in `docs/PROOF_LEDGER.md`.

## What this would be without Fly

Strip out Sprites and the product is still real, but it loses its hands.

**What survives untouched** — this is the portable core, and it has no Fly import anywhere in it:

- the versioned event contract, the SDK, and OpenTelemetry ingestion
- the deterministic policy, with versions, diffs and a dry-run against history
- the handler registry with declared contracts, and hash-bound single-use approvals
- verify-first, the reconcile re-read, and the settlement check after a success
- the Evidence Passport, metrics, retention and erasure, per-person access and audit

**What goes away with Sprites:**

- **acting on the watched machine.** No `exec`, no checkpoint, no restore. SCOUT could tell you a retry is safe but not do it.
- **the two-machine separation.** You'd run both on one host and lose the property that the repairer is not the repair target.
- **filesystem snapshots as a primitive.** You'd be building volume snapshots, or accepting that a destructive action is irreversible.
- **credential brokerage.** You'd be injecting provider keys into the agent's environment and rotating them yourself.
- **the economics.** A VM per agent that sleeps when idle is not something you get for free anywhere else.

So: without Fly this is a reliability *brain* that can decide, verify and produce evidence, but needs somebody else's infrastructure to act. With Fly it is a brain with hands, on a machine that isn't the one it's repairing. That is the whole reason the build is on Sprites rather than on a VPS.

## The evidence

### Tests — 156, all passing

```
npm test          → 156 pass, 0 fail
npm run typecheck → clean
```

They are not one flat pile:

| Suite | Count | What it pins down |
|---|---|---|
| `policy-matrix` | 56 | every error class × every side effect, against an oracle written from the rules rather than imported from the engine |
| `e2e` | 19 | replay ×20, out-of-order steps, redaction, verify-first, approval binding, the sandbox, the reconcile re-read |
| `policy` | 14 | the four outcomes and the escalation rules |
| `adversarial` | 10 | tampered payloads, expired approvals, handler substitution, action replay, URLs injected through error text, oversized events, audit immutability |
| `adapters` | 8 | Jev/OpenRouter parsing, Pinecone documents API, Box upload path, connector precedence |
| `policy-sim` | 7 | replaying history reproduces it exactly; budget and side-effect changes are reported with direction |
| `policy-store` | 7 | one active version, refusal of a no-op publish, linear history, approvals invalidated by a rule change |
| `worker` | 6 | exclusive claiming, notify-driven wake, handler declared after boot, no double claim |
| `otlp` | 5 | span → step, trace → run, failure from status code, redaction, replay dedupe |
| `settlement` | 5 | one effect, two effects, none visible, a late write, and which successes get queued |
| `users` | 5 | roles, session cookies, disabled tokens, approval identity |
| `metrics` | 4 | percentiles not means, coverage by incident, approvals wait |
| `retention` | 4 | dry run deletes nothing, apply trims only old rows, vectors go with them, erasure tombstone |
| `handlers` | 3 | the read allowlist refuses lookalike hosts, `file://`, and plain http |
| `grouping` | 3 | ten failures → one incident, window expiry, different signature |

### Proved on the deployed instance, not in a fixture

| What | Result |
|---|---|
| A real 403 from the internet | `BLOCK`, **zero attempts** — retrying cannot fix permissions |
| A real 503 | three real GETs, three real 503s, then escalation instead of a fourth try |
| Approved destructive cleanup | `Checkpoint v9` on `scout-target`, fixed command, independent read → `recovered` |
| Payment, no idempotency key | `BLOCK` with the reason; nothing attempted |
| Payment, with a key | `VERIFY_FIRST` → the charge was found → `resolved_no_retry`, **no execute at all** |
| Agent reports success, provider can't see the charge | settlement check raises an incident (GitHub #22), `awaiting_approval` |
| Duplicate side effect (2 where 1 expected) | blocked incident — proven by test; no live provider here reports a count |
| Memory | three earlier incidents recalled with scores `0.56 / 0.54 / 0.54` and provenance |
| Tickets | one issue per incident that needs a human, #1 through #22 |
| Evidence passports | filed to Box as Markdown, and read back through the gateway |
| OpenTelemetry | a real span in → agent, run and error mapped out → `BLOCK` |
| Policy change | published with a diff, attributed; a pending approval under the old rules returns `409 policy moved` |
| Grouping | ten identical failures in ten minutes → one incident with ten sightings, one ticket |

Every claim above has a line in [docs/PROOF_LEDGER.md](docs/PROOF_LEDGER.md) with the receipt and the limit.

### Bugs the live instance found that tests didn't

Worth listing, because they're the difference between a demo and a product:

- the retry loop read a compiled constant while the decision read the policy — a published budget of 1 still ran three retries;
- three worker lanes deadlocked a five-client pool, leaving incidents stuck in `assessing`;
- console handlers were resolved from a boot-time registry, so a handler declared after the worker started was invisible;
- settlements carried the agent's run id where incidents need ours (foreign-key error);
- the Evidence Passport "download" link redirected to the HTML page, so no file could be exported.

---

## Honest limits

- **One region, one worker pool, one database.** No multi-region, no per-agent quotas.
- **The model step is off.** TypeSafe needs paid credits and Fly's managed OpenRouter connector ships with zero; the pipeline records `unavailable` and the rules decide anyway.
- **Silent-duplicate detection needs a provider that reports a count.** Without one, a settlement can catch "nothing there" but not "there twice".
- **Auth is per-person tokens and three roles**, not an identity provider. [docs/SECURITY.md](docs/SECURITY.md) lists seven such gaps by name.
- **Traces only** for OTLP; no metrics or logs.

## Run it

```bash
npm install
SCOUT_ADMIN_TOKEN=dev-token SCOUT_PROJECT_KEY=sk_dev_key npm start
# http://localhost:8080 — sign in with the operator token
```

```bash
SCOUT_URL=http://localhost:8080 SCOUT_PROJECT_KEY=sk_dev_key node examples/live-agent.ts
```

The SDK is **one file with no dependencies** (`sdk/index.ts`) — copy it into your project. If you'd rather not, post events over HTTP, or point an existing OpenTelemetry exporter at `/v1/otlp`.

That second command makes real HTTPS calls to `api.github.com` and `httpbin.org`: a real 403 must block with no attempts, a real 503 is retried for real and then escalated.

## Where things live

```
src/policy.ts        the four outcomes, as a pure function
src/pipeline.ts      record → diagnose → decide → act → verify → remember
src/settlement.ts    a reported success is checked against the provider
src/handlers/        the only things SCOUT can execute, with declared contracts
src/adapters/        Pinecone, GitHub, Box, Neon, Sprites, OpenRouter
src/db/              Postgres schema, migrations, append-only audit
src/api/, src/web/   HTTP routes and the server-rendered console
sdk/                 TypeScript SDK for agents
```

- [docs/DEPLOY.md](docs/DEPLOY.md) — the runbook that was actually executed
- [docs/PROOF_LEDGER.md](docs/PROOF_LEDGER.md) — every claim, its receipt and its limit
- [docs/SECURITY.md](docs/SECURITY.md) — threat model and stated weaknesses
- [docs/SUBMISSION.md](docs/SUBMISSION.md) — what this is, for judges
- [AGENTS.md](AGENTS.md) — the rules the coding agent worked under
