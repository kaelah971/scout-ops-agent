# Security notes

## Principals and credentials

| Principal | Mechanism | Stored as |
|---|---|---|
| Operator | `SCOUT_ADMIN_TOKEN` → signed HttpOnly session cookie; also accepted as a bearer token for automation | environment variable |
| Agent | project key (`sk_…`) presented as a bearer token | SHA-256 hash plus a public prefix; plaintext shown once |
| Providers | Pinecone, GitHub: Sprites connector gateway; Neon: `DATABASE_URL` | gateway-brokered, except the Postgres URI |
| Sprite operations | `SPRITE_TOKEN` | environment variable; org-wide, the broadest credential here |

## What an attacker in each position gets

- **Controls an agent's events.** Can create incidents, choose operation names and arguments, and put arbitrary text in error messages. Cannot execute anything: every execution passes the policy engine and a handler registry, and the handler's declared contract overrides the agent's claims about idempotency and side effects. Cannot read other tenants (every query is scoped by `project_id`), cannot read the console API without the operator token.
- **Reads the database.** Sees incidents, evidence and audit. Cannot rewrite history: `audit` has a trigger that raises on `UPDATE` and `DELETE`. Cannot forge an approval: the approval hash is recomputed from the stored payload and compared, so editing the payload invalidates it.
- **Holds a project key.** Can send events for that project only. Revocation is immediate (`revoked_at`), and keys are listed by prefix so an operator can tell which one leaked.

## Known weaknesses, stated

1. **One operator, one token.** No per-user accounts, no roles, no approval rights split. The PRD asks for a mature provider; `src/api/auth.ts` is the seam, and until it is replaced a shared token is the whole authorisation model.
2. **`SPRITE_TOKEN` is org-wide.** It can do more than SCOUT uses. The mitigation is deliberately narrow handlers, not a narrower token.
3. **The Postgres URI carries its password.** The Neon connector provisions the project, but the runtime speaks Postgres directly, so the gateway cannot broker that credential.
4. **Recovery endpoints are operator-declared.** https, public host and no redirects are enforced, and loopback/link-local/private ranges are refused, but a wrong declaration is the operator's risk. Guidance: declare the smallest contract you can — if the effect cannot be verified, leave the verify URL empty and the operation will never auto-retry.
5. **No retention or deletion policy yet.** Events and evidence stay until the database is dropped.
6. **In-process queue.** One worker, serial. `attempts(proposal_id, action_id)` is unique so a second worker cannot double-execute, but a real queue is the next step.
7. **Redaction is pattern-based.** It catches API keys, bearer tokens, card numbers and emails by shape; a novel secret format can slip through.

## Reporting

This is a hackathon build with no security contact. Treat every credential in it as disposable.
