# SCOUT

A reliability and recovery layer for AI agents. It records what a run actually did, decides with **deterministic rules** whether recovery is safe, executes only registered handlers, verifies the result independently, and keeps the evidence.

The build specification is in [`docs/`](docs) (`01_SCOUT_Product_Idea.pdf` … `04_SCOUT_Build_Plan.pdf`).

## A success is not proof either

A 200 from the provider is the agent's claim. The provider can still have committed twice — a duplicate submit, an internal retry, a bug — while the agent moves on believing it worked. So for a **payment or message** that reports success, the worker asks the provider how many effects exist for it:

- one, as the contract expects → audit `settlement.verified`, nothing else;
- more than expected → a **blocked** incident: the agent thinks it worked and it did not, once;
- none visible after re-reads → an **approval**: absence is not proof, so nothing is repeated.

Console handlers can name the field that carries the count (`count_field`, e.g. `open_issues_count`); without one, a settlement can still catch "nothing there" but not a silent duplicate. It costs one extra provider call per successful payment.

## A timeout is not proof that nothing happened

A request can time out after the provider committed, with only the answer lost. An independent read is necessary but not sufficient: a lookup can race a slow write, so "not found" right after a timeout is not evidence of absence. SCOUT handles that in three places:

- **A payment or message without a provider idempotency key fails closed** (`BLOCK`) with that reason. The provider has nothing to deduplicate on, so there is no safe repeat.
- **A negative verification for a high-risk side effect is re-read** after pauses before it is believed; a late write is found instead of retried. If it still reads empty, the incident escalates to a human with the reason that absence was not proven.
- **Approval refuses to execute a keyless payment** even with a human's yes.

## What it will not do

- It will not retry a payment that may already have gone through. It checks first.
- It will not execute anything because a model, a memory, or an error message suggested it. Only a registered handler runs, and only after the policy allows it.
- It will not call an incident recovered until an independent verification agrees.
- It will not report an integration as working when it is not. Unconfigured providers show as `off` and store `unavailable`, never a guess.

## How a failure is handled

1. **Record** — the agent posts events over HTTPS. Persisted before acknowledgement, deduplicated by event id, redacted before storage.
2. **Diagnose** — deterministic classification, with observed facts kept separate from hypotheses.
3. **Assess** — an optional typed questionnaire to a model, through a connector. Advisory only.
4. **Recall** — similar past incidents from Pinecone, through a connector. Evidence only, with provenance.
5. **Decide** — `AUTO_RETRY`, `VERIFY_FIRST`, `REQUIRE_APPROVAL` or `BLOCK`, from the handler's declared contract rather than the agent's claim.
6. **Act** — one registered handler, one action id, bounded retries, approval bound to the payload hash.
7. **Verify** — an independent read before the incident closes.
8. **Keep** — an append-only audit log and an Evidence Passport (JSON and Markdown). When a human is needed, a GitHub issue through the connector.

## Stack

- Node 24, TypeScript executed directly (no build step).
- **Postgres** as the system of record. PGlite (Postgres compiled to WASM) by default, so a single Sprite needs no database server; set `DATABASE_URL` to point at a real server instead. Same schema, same queries.
- Hono for HTTP. Server-rendered console, no client framework.
- Sprites connector gateway for every provider credential.

## Connectors

Three are live on the deployed build, all free, all reached from inside the Sprite:

| Connector | What it does | Credential |
|---|---|---|
| **Pinecone** | incident memory: recall similar failures, write the outcome back | brokered by the gateway (custom-API connector), no key in the Sprite |
| **GitHub** | files one issue per incident that needs a human, with the decision and a passport link | brokered by the gateway (OAuth) |
| **Slack** | one alert when a decision needs a human — implemented, not connected (no workspace) | would be gateway-brokered |
| **Box** | files the Evidence Passport as a  when an incident settles | brokered by the gateway (OAuth) |
| **Neon** | Postgres for the system of record | OAuth provisions the project; the runtime connects with `DATABASE_URL`, which does contain the database password — Postgres speaks its own protocol, so the gateway cannot broker it |

OpenRouter is provisioned but unfunded (Fly ships the managed connector with zero prepaid credits), so the assessment reports `unavailable` rather than a guess. TypeSafe requires paid credits. Neither is faked.
## Running it as a service

`SCOUT_ROLE` decides what a process does: `api` writes incidents and serves the console, `worker` claims and decides them, `all` (the default) does both. Two workers can run side by side because the claim is one atomic statement (`for update skip locked`) and an action id can only execute once.

## Access, retention and numbers

- **People** (`/app/users`): one hashed token per person and three roles. `owner` changes who exists and what is deleted, `member` approves and tests handlers, `viewer` reads. The bootstrap admin token maps to an owner, so an upgrade cannot lock you out; a disabled person's token stops resolving immediately, and an approval records their email.
- **Retention** (`/app/retention`): trims events, runs and incidents past a window in one transaction, then asks Pinecone to drop the same vectors. A vector failure is reported, not hidden. Every incident also has **Erase**, which removes the row and its vector and leaves an append-only tombstone with counts.
- **Metrics** (`/v1/metrics`, on the overview): median time to decision, verification coverage, duplicates prevented, approvals and their median wait, grouped sightings — percentiles, not means; incidents, not attempts.

## Fewer alerts, safer configuration

Ten identical failures inside ten minutes become **one incident with ten sightings**: one decision, one ticket, one notification, and every agent that polls still gets the same verdict. Sightings are kept as rows with status `grouped` so nothing is hidden.

On `/app/handlers`, **Test verify** calls a declared verification URL with a synthetic idempotency key and reports the real response. It never calls the execute URL — recovery requests are previewed, not fired.

## Change a rule without guessing, and without losing the old one

Rules are versioned per project. Publishing writes a new version with a diff, attributes it to a person, and invalidates any approval granted under the old rules — an approval is bound to the version that produced the proposal, so a rule change cannot be smuggled past a pending decision. Restoring copies an old rule set forward as a new version, so history stays linear and nothing is rewritten. The retry budget itself comes from the active version, not from a constant.



The policy is a pure function, so a proposed rule set can be replayed against every incident on record: `POST /v1/policy/simulate {"rules":{…}}`, or the form on `/app/policies`. It reports how many decisions would change, in which direction, and why — and skips incidents whose handler no longer exists rather than assuming a contract.

## Try it without an account

`https://scout-b65pu.sprites.app/start` — pick an endpoint or paste one. SCOUT performs a **real** HTTPS request, records the run, and when it fails, shows the decision on a page scoped to that run by a signed link. Twelve checks an hour per IP; no token, no signup.

## Recovery handlers without writing code

`/app/handlers` — declare an operation, its side-effect class, whether it is idempotent, a URL to call for recovery, and a URL plus expected response to verify it. That declaration is what the policy engine trusts, so an agent claiming `idempotent write` cannot downgrade a payment. Only `https` to a public host is accepted; loopback, link-local and private ranges are refused, and a handler with no verification endpoint can never be auto-retried.

## Run it

```bash
npm install
SCOUT_ADMIN_TOKEN=dev-token SCOUT_PROJECT_KEY=sk_dev_key npm start
```

Open `http://localhost:8080`, sign in with the operator token, and create an agent key under **Keys**.

```bash
SCOUT_URL=http://localhost:8080 SCOUT_PROJECT_KEY=sk_dev_key node examples/live-agent.ts
```

`examples/live-agent.ts` makes **real HTTPS calls** to `api.github.com` and `httpbin.org`: a real 403 must block with no attempts, a real 503 is retried for real and then escalated.

## Tests

```bash
npm test && npm run typecheck     # 103 tests
```

The suite has three layers: a 42-case policy matrix (`test/policy-matrix.test.ts`) whose expectations are restated from the rules instead of imported from the engine; adversarial cases (`test/adversarial.test.ts`) for tampered payloads, expired approvals, handler substitution, action replay, URLs injected through error text and oversized events; and the end-to-end lifecycle (replay/dedupe, out-of-order steps, redaction, verify-first, approval binding, tenancy, audit immutability, the public sandbox, the outcome endpoint). Handlers are stubbed at the registry boundary so the policy is under test rather than the network; `test/handlers.test.ts` exercises the real `http.read` handler against a stubbed `fetch`.

## Layout

```
src/contracts.ts     versioned event schema (zod)
src/policy.ts        deterministic policy engine (pure)
src/ingest.ts        validate → redact → dedupe → persist → run/step state
src/pipeline.ts      incident lifecycle: assess → recall → decide → act → verify → remember
src/handlers/        the only things SCOUT can execute, with declared contracts
src/evidence.ts      Evidence Passport (JSON + Markdown)
src/db/              Postgres schema, migrations, append-only audit
src/adapters/        connectors: Pinecone, GitHub, OpenRouter/Jev, Fly Sprites
src/api/, src/web/   HTTP routes and the server-rendered console
sdk/                 TypeScript SDK for agents
```

## Deploy

[docs/DEPLOY.md](docs/DEPLOY.md) is the runbook that was actually executed: CLI install, login, two Sprites, service creation, connectors, verification.

## What the build pack asked for, and where it stands

`docs/PROOF_LEDGER.md` is the authoritative list. Summarised: every must-build item from the product spec is implemented except the Jev assessment (TypeSafe requires paid credits; the assessor interface is in place and reports `unavailable`), Box export, sign-up/onboarding and the multi-user auth provider. The safety core — deterministic policy, handler registry, verify-first, hash-bound approvals, append-only audit, Evidence Passport — is implemented and verified on the deployed Sprites. `docs/SECURITY.md` states the weaknesses rather than implying there are none.

## Limits, stated on purpose

- Single-operator auth: one operator token plus per-project keys with rotation and revocation. The PRD asks for a mature auth provider with workspaces, roles and per-user approval rights; `src/api/auth.ts` is the seam for it.
- One process owns the queue. Incidents are processed serially in-process; a second instance would need a real queue (the action-id uniqueness already makes execution safe to retry).
- Sprite exec/checkpoint uses `SPRITE_TOKEN` from the service environment. That is the broadest credential in the system, which is why the only registered destructive handler is a checkpoint plus one fixed command.
- Model assessment is advisory and currently unavailable unless an OpenRouter or Jev connector with credit is configured. The policy still decides without it.
- Universal support means event ingestion plus registered handlers. It is not arbitrary control over a customer's host.
