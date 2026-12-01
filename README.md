# SCOUT

An AI agent is doing a job — charging a customer, sending an invoice, updating a record. The call times out. The agent doesn't know whether the charge went through. So it tries again. Now the customer has been charged twice.

Nothing in the error message told it not to. That's not a rare bug; it's the default behaviour of anything that retries when it's unsure.

**SCOUT sits next to your agent and handles the moment after something fails.** It records what happened, decides whether trying again is safe, and only acts if the answer is yes. Then it keeps the receipt.

Live: **https://scout-b65pu.sprites.app** — the sandbox at [/start](https://scout-b65pu.sprites.app/start) needs no account: paste a URL, watch it decide.

---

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

## What is running right now

- Two Fly Sprites: `scout` (the product) and `scout-target` (the agent being watched).
- Postgres on Neon as the system of record; append-only audit enforced by a database trigger.
- An API process and a worker process. The API writes incidents and returns; the worker claims and decides them, woken by `LISTEN/NOTIFY`.
- Connectors through the Sprites gateway, so no provider key lives inside the Sprite: **Pinecone** (incident memory), **GitHub** (tickets), **Box** (evidence passports), **Neon** (database). Slack is built but has no workspace, so it reports `off`.

---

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
