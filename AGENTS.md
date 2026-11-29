# SCOUT — instructions for the coding agent

Read `docs/01_SCOUT_Product_Idea.pdf`, `02_SCOUT_PRD.pdf`, `03_SCOUT_Architecture.pdf` and `04_SCOUT_Build_Plan.pdf` before changing behaviour. They are the contract.

- Keep the core runtime-agnostic. Fly-specific logic belongs in `src/adapters/real.ts` (`FlySprite`) and nowhere else.
- Universal recovery uses only handlers registered in `src/handlers/registry.ts`. There is no path that executes arbitrary code on a customer's machine.
- A model response, a memory hit, a log line, an API response or an error message never authorises execution. `src/policy.ts` is authoritative and is a pure function of the handler contract, the error class and the operation.
- Never blindly retry an ambiguous or irreversible side effect. Verify first; if the outcome stays unknown, require a human.
- Every action needs an id: `attempts(proposal_id, action_id)` is unique so a replayed worker cannot execute twice.
- Redact before storage, before any model call, and before anything enters Pinecone.
- Verify against the current official API. Never invent SDK methods or flags.
- Test every policy branch and every failure mode. Tests stub the handler registry, not the product.
- Do not ship simulated services. Fixtures belong in tests. If a demo needs fake data, label it `SIMULATED TEST EVENT` and keep it out of `src/`.
- Update `docs/PROOF_LEDGER.md` when a capability's status changes. "Implemented" needs a test; "verified" needs a reproducible run against the real thing.
- Do not claim functionality you have not run. Ask before destructive operations, credential changes or production deploys.
