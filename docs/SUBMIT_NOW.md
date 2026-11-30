# Submit now — copy and paste

Everything below is verified on the deployed build. Two blocks: the post, then the form.

## Post (X, Bluesky, LinkedIn or Reddit) — tag @flydotio

> I built SCOUT for @flydotio Hacksgiving: a reliability layer for AI agents that live on Fly Sprites.
>
> Agents fail halfway through things. The error rarely says what already happened, and a blind retry can charge someone twice. SCOUT records every run, decides whether recovery is safe with deterministic rules, executes only registered handlers, then verifies independently and keeps the receipt.
>
> What that looks like in production, not in a fixture: a real 403 gets BLOCKED with zero retries. A real 503 is retried three times against the real endpoint, then escalated to a human instead of looping. A destructive cleanup waits for my approval, takes a Sprite checkpoint first, runs one fixed command, and refuses to call itself recovered until an independent read agrees.
>
> No model output, memory hit or error message can authorise an action. They can only make it more cautious.
>
> Three Sprites connectors, all free: Pinecone for incident memory (it recalled three earlier incidents with scores and provenance), GitHub for tickets, Neon for Postgres. No provider key inside the Sprite.
>
> Try it without signing up — paste any URL and watch it decide: https://scout-b65pu.sprites.app/start
> Code: https://github.com/kaelah971/scout-ops-agent

## Form

https://docs.google.com/forms/d/e/1FAIpQLSfZ_xearoDOSRXI3VjAbM4BJlObUdxSFO0SDwyZ8G6M2lapRQ/viewform

**Code link**
```
https://github.com/kaelah971/scout-ops-agent
```

**Demo / live link**
```
https://scout-b65pu.sprites.app/start
```

**What it does**
```
SCOUT is a reliability and recovery layer for AI agents. It runs on a Fly Sprite beside the agent it watches, records every run and step, and when a step fails it decides with deterministic rules whether recovery is safe: auto-retry, verify first, require approval, or block. It executes only registered handlers, verifies the result independently, writes an Evidence Passport, and files a ticket when a human is needed. Model output, memory and error text are advisory and can never authorise an action. Verified on the live deployment: a real 403 blocked with zero retries, a real 503 retried three times then escalated, an approved destructive cleanup checkpointed the target Sprite and was only marked recovered after an independent read.
```

**If the form asks about connectors**
```
Three, in use: Pinecone (incident memory, recalled three prior incidents through the connector gateway), GitHub (one issue per incident that needs a human), Neon (Postgres system of record). Credentials are brokered by the Sprites gateway, so none of them lives inside the Sprite.
```

**If it asks for a video**
```
No video. The live demo is interactive and takes ten seconds: https://scout-b65pu.sprites.app/start — press "A permission failure" and it performs a real request and shows the decision.
```

## If someone asks the hard questions

- **"Is any of it simulated?"** No simulated services exist in `src/` any more. The failing requests in the demo are real HTTP responses from httpbin and GitHub. Payment and CRM scenarios were removed rather than kept as theatre.
- **"Where's the model?"** It's optional and currently off. TypeSafe requires paid credits; Fly's managed OpenRouter connector ships with zero prepaid credits. The pipeline records `unavailable` and the deterministic policy decides anyway — that is the design, not a gap.
- **"Auth?"** One operator token plus per-project keys with rotation and revocation. The PRD wants a multi-user provider; `src/api/auth.ts` is the seam, and `docs/SECURITY.md` says so in writing.
- **"Slack?"** Implemented and tested, not connected: there's no Slack workspace on this account, and creating one needs a human. It reports `off` rather than pretending.
