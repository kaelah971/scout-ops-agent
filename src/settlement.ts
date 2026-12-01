// Post-success settlement. A 200 from the provider is the agent's claim, not proof: the
// provider can commit twice (duplicate submit, an internal retry, a bug) while the agent sees
// success. So for a high-risk step that reported success, ask the provider how many effects
// exist for it, and open an incident when the answer is not what the contract expects.
import type { DB } from "./db/pg.ts";
import { newId } from "./domain/ids.ts";
import { sha256, stableStringify, asJson } from "./domain/json.ts";
import { audit } from "./db/audit.ts";
import { activePolicy } from "./policy-store.ts";
import type { HandlerPayload, HandlerRegistry, RecoveryHandler } from "./handlers/registry.ts";
import { configuredHandlerFor } from "./handlers/config.ts";
import type { Adapters } from "./adapters/index.ts";
import type { IncidentContext } from "./adapters/types.ts";
import { raiseTicketFor } from "./tickets.ts";

export const SETTLEMENT_CHANNEL = "scout_settlements";

/** Side effects worth checking after a success. A read has nothing to settle. */
export const SETTLE_SIDE_EFFECTS = ["payment", "message"] as const;

export interface SettlementRow {
  id: string;
  project_id: string;
  run_id: string;
  step_id: string;
  operation: string;
  payload: unknown;
}

export async function enqueueSettlement(
  db: DB,
  opts: { projectId: string; runId: string; stepId: string; operation: string; payload: HandlerPayload },
): Promise<string> {
  const id = newId("stl");
  await db.query("insert into settlements (id, project_id, run_id, step_id, operation, payload) values ($1,$2,$3,$4,$5,$6)", [
    id,
    opts.projectId,
    opts.runId,
    opts.stepId,
    opts.operation,
    JSON.stringify(opts.payload),
  ]);
  await db.notify?.(SETTLEMENT_CHANNEL, id);
  return id;
}

export async function claimNextSettlement(db: DB, projectId: string): Promise<SettlementRow | null> {
  return db.one<SettlementRow>(
    `update settlements set status = 'running', claimed_at = now()
     where id = (
       select id from settlements
       where project_id = $1 and status = 'pending'
       order by created_at
       for update skip locked
       limit 1
     ) and status = 'pending'
     returning id, project_id, run_id, step_id, operation, payload`,
    [projectId],
  );
}

export interface SettlementDeps {
  db: DB;
  registry: HandlerRegistry;
  adapters: Adapters;
  sleep?: (ms: number) => Promise<void>;
  reconcileDelaysMs?: number[];
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Returns what happened, so the worker can log it and tests can assert on it. */
export async function runSettlement(deps: SettlementDeps, row: SettlementRow): Promise<{ result: string; incidentId?: string }> {
  const { db } = deps;
  const payload = asJson<HandlerPayload>(row.payload);
  const handler = (await configuredHandlerFor(db, row.project_id, row.operation)) ?? deps.registry.forOperation(row.operation);

  if (!handler?.verify) {
    await db.query("update settlements set status = 'done', result = 'no-verifier', done_at = now() where id = $1", [row.id]);
    await audit(db, row.project_id, "scout", "settlement.skipped", row.id, { reason: "handler has no verification contract" });
    return { result: "no-verifier" };
  }

  let v = await handler.verify(payload);
  const expected = (handler.contract as any).expect_count ?? 1;

  // A negative read is re-read before it is believed, exactly as on the failure path.
  if (v.state !== "completed") {
    for (const [i, delay] of (deps.reconcileDelaysMs ?? [1500, 3000]).entries()) {
      await (deps.sleep ?? defaultSleep)(delay);
      v = await handler.verify(payload);
      await audit(db, row.project_id, "scout", "settlement.recheck", row.id, { attempt: i + 1, state: v.state, detail: v.detail });
      if (v.state === "completed") break;
    }
  }

  const observed = v.observed_count;
  const duplicate = v.state === "completed" && typeof observed === "number" && observed > expected;
  const missing = v.state !== "completed";
  const kind: "duplicate" | "not-visible" | null = duplicate ? "duplicate" : missing ? "not-visible" : null;
  const result = kind ?? "ok";

  await audit(db, row.project_id, "scout", duplicate ? "settlement.duplicate" : missing ? "settlement.missing" : "settlement.verified", row.id, {
    state: v.state,
    observed,
    expected,
    detail: v.detail,
  });

  let incidentId: string | undefined;
  if (kind) incidentId = await raiseSettlementIncident(deps, row, handler, v.state, observed, expected, kind, v.detail);

  await db.query("update settlements set status = 'done', result = $2, done_at = now() where id = $1", [row.id, result]);
  return { result, incidentId };
}

async function raiseSettlementIncident(
  deps: SettlementDeps,
  row: SettlementRow,
  handler: RecoveryHandler,
  state: string,
  observed: number | undefined,
  expected: number,
  kind: "duplicate" | "not-visible",
  detail: string,
) {
  const { db } = deps;
  const policy = await activePolicy(db, row.project_id);
  // Settlements carry the agent's run id; incidents and steps are keyed by the internal one.
  const run = await db.one<{ id: string }>("select id from runs where project_id = $1 and external_run_id = $2", [row.project_id, row.run_id]);
  if (!run) {
    await audit(db, row.project_id, "scout", "settlement.no_run", row.id, { run: row.run_id });
    return undefined;
  }
  const step = await db.one<any>("select run_id from steps where run_id = $1 and external_step_id = $2", [run.id, row.step_id]);
  const incidentId = newId("inc");
  const signature = `settle:${row.operation}:${kind}`;
  const facts =
    kind === "duplicate"
      ? [
          `The agent reported success for "${row.operation}", but the provider ledger shows ${observed} effects where the contract expects ${expected}.`,
          `Verification: ${detail}`,
        ]
      : [
          `The agent reported success for "${row.operation}", but verification found no matching effect after re-reading.`,
          `Verification: ${detail}`,
        ];

  await db.query(
    `insert into incidents (id, project_id, run_id, failed_step_id, status, severity, error_signature, simulated, last_seen_at, diagnosis)
     values ($1,$2,$3,$4,$5,'high',$6,false,now(),$7)`,
    [incidentId, row.project_id, run.id, row.step_id, kind === "duplicate" ? "blocked" : "awaiting_approval", signature, JSON.stringify({ error_class: kind, observed_facts: facts, hypotheses: [] })],
  );

  const bound = { incident_id: incidentId, handler_id: handler.contract.id, outcome: kind === "duplicate" ? "BLOCK" : "REQUIRE_APPROVAL", payload: {}, policy_version: policy.version };
  const body = stableStringify(bound);
  await db.query(
    `insert into proposals (id, incident_id, handler_id, outcome, risk, reasons, payload, payload_hash, policy_version, status)
     values ($1,$2,$3,$4,'high',$5,$6,$7,$8,$9)`,
    [
      newId("prop"),
      incidentId,
      handler.contract.id,
      kind === "duplicate" ? "BLOCK" : "REQUIRE_APPROVAL",
      JSON.stringify([
        kind === "duplicate"
          ? `Duplicate side effect detected after a reported success: ${observed} for ${expected} expected. Nothing is retried; the duplicate needs a human and a provider-side reversal.`
          : "Success was reported but the effect is not visible. That is not proof it did not happen, so nothing is repeated without a human and an idempotency key.",
      ]),
      body,
      sha256(body),
      policy.version,
      kind === "duplicate" ? "blocked" : "awaiting_approval",
    ],
  );

  await audit(db, row.project_id, "scout", "settlement.incident", incidentId, { kind, observed, expected, settlement: row.id });

  const base = process.env.SCOUT_PUBLIC_URL?.replace(/\/$/, "");
  const ctx: IncidentContext = {
    incident_id: incidentId,
    simulated: false,
    runtime: "other",
    operation: { name: row.operation, idempotent: handler.contract.idempotent, side_effect: handler.contract.side_effect },
    error: { class: "unknown" },
    prior_steps: step ? [] : [],
    error_signature: signature,
  };
  await raiseTicketFor(deps, row.project_id, incidentId, ctx, handler, {
    outcome: kind === "duplicate" ? "BLOCK" : "REQUIRE_APPROVAL",
    risk: "high",
    reasons: [facts.join(" ")],
    policy_version: policy.version,
  });
  return incidentId;
}
