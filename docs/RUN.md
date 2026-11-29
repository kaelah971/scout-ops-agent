# What ran, on the real deployment

Captured 2026-11-29 evening. Everything below is output from the deployed Sprites, not a local fixture run.

## The two Sprites

```
sprite list
scout
scout-target

sprite exec -s scout -- sprite-env services get scout
{"name":"scout","cmd":"node","args":["src/server.ts"],"http_port":8080,
 "state":{"status":"running","pid":1393,...}}
```

`scout-target` is a separate Sprite. The demo agent runs there and talks to SCOUT over HTTPS.

## The demo, driven from `scout-target`

```
sprite exec -s scout-target --dir /home/sprite/scout \
  --env SCOUT_URL=https://scout-b65pu.sprites.app,SCOUT_PROJECT_KEY=…,SPRITE_NAME=scout-target \
  -- node examples/demo-agent.ts all

✗ weather 503: the step failed (that is the test) → incident inc_db968da2ec5a4ac8
   → SCOUT: policy AUTO_RETRY · recovered (safe to continue)
✗ payment timeout: the step failed (that is the test) → incident inc_9e99a8b669844bd6
   → SCOUT: policy VERIFY_FIRST · resolved no retry (safe to continue)
✗ crm 403: the step failed (that is the test) → incident inc_b874b24e98e44aff
   → SCOUT: policy BLOCK · blocked (do not continue)
✗ malicious payload: the step failed (that is the test) → incident inc_19d71f317a26476f
   → SCOUT: policy REQUIRE_APPROVAL · awaiting approval (do not continue)
```

## 16 incidents, no duplicate charge

```
GET /v1/overview
{"agents":1,"runs":16,"active_runs":0,"incidents":16,"awaiting_approval":3,
 "recovered":8,"blocked":4,"sim":{"charges":1,"charge_calls":1}}
```

`charges:1, charge_calls:1` is the whole argument for `VERIFY_FIRST`: the payment provider was called once and charged once, even though the call reported a timeout.

## Memory recalled through the connector

For the CRM incident, SCOUT searched Pinecone through the custom-API connector gateway and got three earlier incidents back:

```
memory: verified  inc_3c4b61b9104c4fbf  score 0.33  "weather.fetch failed with http_5xx 503 … AUTO_RETRY … recovered"
        verified  inc_38dbf241fa4e4fb2  score 0.27  "payments.charge failed with timeout 504 … VERIFY_FIRST … resolved_no_retry"
        observed  inc_6b6e04bb6b0d4de8  score 0.22  "crm.update_contact failed with permission 403 … BLOCK … blocked"
```

Provenance is recorded per hit (`pinecone:scout-incidents/<id> at <time>`), and no Pinecone key exists inside the Sprite — the gateway attaches it, scoped to sprites whose name starts with `scout`.

## Approval, bound and single-use

```
POST /v1/incidents/inc_19d71f317a26476f/approve
{"decision":"approve","proposal_id":"prop_9a26b6772eec4e4c","payload_hash":"120d034f…"}
→ 200 {"ok":true,"status":"recovery_unavailable"}

attempts:  [("verify","unknown"), ("verify","unknown"), ("execute","unavailable")]
approvals: [("approve","owner")]
```

The approval was accepted, bound to that exact payload hash, and the execution was attempted. It came back `unavailable` because `SPRITE_TOKEN` is not in the environment, so SCOUT could not checkpoint `scout-target`. It says so instead of reporting a recovery it did not perform.

## Assessment

`assessments: [("unavailable","jev")]` — honest. TypeSafe requires paid credits, the managed OpenRouter connector ships with zero prepaid credits (`403 credits_exhausted`), and the code refuses to invent an answer. The policy still reached the right decision without it, which is the design: model output can only add caution.

## Live traffic, no fixtures

The four scenarios above drive **fixtures** for the failing services (`src/sim.ts`) so the demo is reproducible. To check that SCOUT is not just a fixture player, `examples/live-agent.ts` calls real public endpoints:

```
▶ baseline: a real 200 from GitHub  https://api.github.com/zen
   agent saw HTTP 200 (43 bytes)
   ✓ run completed; nothing for SCOUT to repair

▶ real 403: permission error at httpbin  https://httpbin.org/status/403
   agent saw HTTP 403 (0 bytes)
   ✗ the step failed → incident inc_98573e21a58e4fc7
   → SCOUT: policy BLOCK · blocked (do not continue)

▶ real 503: transient failure at httpbin  https://httpbin.org/status/503
   agent saw HTTP 503 (0 bytes)
   ✗ the step failed → incident inc_fd2fecef4217407c
   → SCOUT: policy REQUIRE_APPROVAL · awaiting approval (do not continue)
```

And the record shows the retries were real HTTP requests, not a loop over a fake:

```
inc_fd2fecef4217407c  simulated: false  decision: AUTO_RETRY → REQUIRE_APPROVAL
  execute | failed | GET https://httpbin.org/status/503 → HTTP 503
  execute | failed | GET https://httpbin.org/status/503 → HTTP 503
  execute | failed | GET https://httpbin.org/status/503 → HTTP 503

inc_98573e21a58e4fc7  simulated: false  decision: BLOCK
  attempts: none — a 403 cannot be fixed by trying again
```

The handler behind it (`http.read`) refuses anything that is not `https` on an allowlisted host (`api.github.com`, `httpbin.org`), takes the URL from the operation's declared args rather than from error text, and does not follow redirects. `test/handlers.test.ts` covers the refusals.

What is still a fixture, and why: the payment provider and the CRM in the four demo scenarios. A real charge needs a real merchant account, and a real CRM 403 needs a real tenant. Those two prove policy behaviour, not integration — which is why the live run above exists.

## Not verified

- Cross-Sprite `exec` / `checkpoint` against `scout-target` (needs `SPRITE_TOKEN`).
- Behaviour under two Sprites waking at once.
- Long-run memory growth in the Pinecone namespace.
