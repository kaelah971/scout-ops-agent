# What ran, on the deployed build

Captured 2026-11-29/30 against the v2 build on Fly Sprites. Everything below is output from the running service.

## Boot

```
GET https://scout-b65pu.sprites.app/healthz
{"ok":true,"policy_version":"2026-11-29.1","engine":"pglite"}
```

`engine: pglite` is Postgres 19 compiled to WASM, running on the Sprite with no database server. `DATABASE_URL` switches it to a server-backed Postgres without touching a query.

## Live traffic from the second Sprite

`sprite exec -s scout-target ... node examples/live-agent.ts` — no fixtures anywhere in `src/`:

```
▶ baseline: a real 200 from GitHub  https://api.github.com/zen
   agent saw HTTP 200 (26 bytes)
   ✓ run completed; nothing for SCOUT to repair

▶ real 403: permission error at httpbin  https://httpbin.org/status/403
   agent saw HTTP 403 (0 bytes)
   ✗ the step failed (that is the point) → incident inc_OoYtPK-oY5aq
   → SCOUT: policy BLOCK · blocked (do not continue)

▶ real 503: transient failure at httpbin  https://httpbin.org/status/503
   agent saw HTTP 503 (0 bytes)
   ✗ the step failed (that is the point) → incident inc_GJ23cta0aL6o
   → SCOUT: policy REQUIRE_APPROVAL · awaiting approval (do not continue)
```

## The record behind that 503

```
status: awaiting_approval | simulated: False
proposals: [('AUTO_RETRY', 'exhausted'), ('REQUIRE_APPROVAL', 'awaiting_approval')]
attempts:  [('execute', 'failed'), ('execute', 'failed'), ('execute', 'failed')]
memory:    pinecone:scout-incidents/inc_fd2fecef421… observed 0.56
           pinecone:scout-incidents/inc_db968da2ec5… verified 0.54
           pinecone:scout-incidents/inc_3c4b61b9104… verified 0.54
           pinecone:upsert                          observed
```

Three real GETs, three real 503s, then escalation rather than a fourth attempt. The 403 has **no attempts at all** — the policy refuses to retry a permission error.

Memory is reached through the Sprites connector gateway (a custom-API connector pinned to sprites whose name starts with `scout`), so no Pinecone key exists inside the Sprite.

## Console

```
POST /login            → 302 (session cookie)
GET  /app              → 200
GET  /app/agents       → 200
GET  /app/incidents    → 200
GET  /app/policies     → 200
GET  /app/keys         → 200
GET  /v1/overview      → {"agents":1,"runs":3,"active_runs":0,"incidents":2,
                         "awaiting_approval":1,"recovered":0,"blocked":1,
                         "integrations":{"assessor":false,"memory":true,
                                         "sprite":false,"issues":false}}
```

## Tests

```
npm test          → 37 pass, 0 fail
npm run typecheck → clean
```

Covered: replay/dedupe (×20), out-of-order steps, redaction before storage, every policy branch, verify-first duplicate prevention, approval binding and single use, audit immutability (database trigger), tenant isolation, handler allowlisting, the agent-facing outcome endpoint, and incident memory with provenance.

## Not verified

- Cross-Sprite `exec` / `checkpoint` (needs `SPRITE_TOKEN` in the service environment).
- GitHub tickets (connector not authorised in this org yet).
- Model assessment (no funded connector: TypeSafe needs paid credits; Fly's managed OpenRouter arrives with zero prepaid credits).
- Behaviour with more than one worker process.
