# Demo script (two minutes)

Everything below runs against the deployed build. No fixtures in `src/`; the failures are real HTTP responses.

**0:00 — Public sandbox.** `https://scout-b65pu.sprites.app/start` — press "A permission failure". A real request goes out, the run is recorded, and the page shows `BLOCK` with zero attempts. Then "A transient outage": three real retries, then escalation. No login at any point.

**0:10 — Console.** Sign in with the operator token → overview. Point at the chips in the header: Pinecone `on`, assessment `off`, GitHub `off`. "Off means off — nothing is faked."

**0:25 — A real 403.** On `scout-target`, run `node examples/live-agent.ts`. It calls `https://httpbin.org/status/403` for real. Open the incident: decision `BLOCK`, **zero attempts**, with the reason "retrying cannot fix missing authorization".

**0:45 — A real 503.** Same run, `https://httpbin.org/status/503`. The incident shows three `execute` attempts, each `GET https://httpbin.org/status/503 → HTTP 503`, then escalation to `REQUIRE_APPROVAL` instead of a fourth try. That is bounded retry, not a loop.

**1:05 — Memory, through a connector.** On the incident page: "Memory (evidence, not permission)" lists earlier incidents with scores and provenance (`pinecone:scout-incidents/…`). Note that no Pinecone key exists inside the Sprite; the connector gateway attaches it.

**1:20 — Policy.** `/app/policies`: the four outcomes and the registered handlers. Say the line: an operation without a handler fails closed, and no model, memory or error text can authorise an action.

**1:35 — Evidence.** Open the Evidence Passport for the 503 incident: failure event, timeline, diagnosis, assessment (`unavailable`, honestly), memory, the two proposals, the three attempts, and the limitations section.

**1:50 — Keys.** `/app/keys`: issue a key, show the prefix and that only a hash is stored; revoke it.

**2:00 — Close.** "SCOUT doesn't promise agents that never fail. It's the layer that knows what to do when they do — and keeps the receipt."

## What to say if asked about the gaps

- **No model assessment.** TypeSafe needs paid credits; Fly's managed OpenRouter connector ships with zero prepaid credits. The pipeline records `unavailable` and the policy decides anyway. That is the design: the model is advisory.
- **Approved recovery on the Sprite.** `exec` and `checkpoint` need `SPRITE_TOKEN` in the service environment. Without it, the approval route reports `recovery_unavailable` rather than a fake recovery.
- **Auth.** Single operator token plus per-project keys. The PRD calls for a real auth provider; `src/api/auth.ts` is the seam.
