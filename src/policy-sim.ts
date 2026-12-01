// Policy dry-run: replay every recorded incident through a candidate rule set and show
// what would change. The policy is deterministic, so this is a real answer, not a sample.
//
// Why it matters: editing a rule is the one action an operator can take that changes what
// SCOUT is allowed to do. Doing that blind is how a safety tool quietly becomes unsafe.
import type { DB } from "./db/pg.ts";
import { evaluate, type Outcome, type PolicyRules, type Decision } from "./policy.ts";
import type { HandlerRegistry } from "./handlers/registry.ts";
import { asJson } from "./domain/json.ts";

export interface SimulatedIncident {
  incident_id: string;
  operation: string;
  recorded: Outcome | null;
  simulated: Outcome;
  direction: "looser" | "stricter" | "same";
  record: string;
  why: string;
}

export interface SimulationResult {
  evaluated: number;
  changed: number;
  looser: number;
  stricter: number;
  skipped_missing_handler: number;
  distribution: Record<string, number>;
  changes: SimulatedIncident[];
}

const RANK: Record<Outcome, number> = { AUTO_RETRY: 0, VERIFY_FIRST: 1, REQUIRE_APPROVAL: 2, BLOCK: 3 };

export async function simulatePolicy(
  db: DB,
  registry: HandlerRegistry,
  opts: { rules?: Partial<PolicyRules>; limit?: number } = {},
): Promise<SimulationResult> {
  const limit = Math.min(Math.max(opts.limit ?? 300, 1), 2000);

  const rows = await db.query<any>(
    `select i.id, i.error_signature, i.project_id, i.status,
            (select p.outcome from proposals p where p.incident_id = i.id order by p.created_at asc limit 1) as recorded,
            (select a.status from assessments a where a.incident_id = i.id order by a.created_at desc limit 1) as a_status,
            (select a.answers from assessments a where a.incident_id = i.id order by a.created_at desc limit 1) as a_answers,
            (select a.confidence from assessments a where a.incident_id = i.id order by a.created_at desc limit 1) as a_conf,
            (select count(*) from attempts at join proposals p2 on p2.id = at.proposal_id
               where p2.incident_id = i.id and at.kind = 'execute' and at.result <> 'running') as executes,
            e.body as event_body
     from incidents i
     join events e on e.project_id = i.project_id and e.event_id = i.event_id
     order by i.created_at desc limit $1`,
    [limit],
  );

  const distribution: Record<string, number> = { AUTO_RETRY: 0, VERIFY_FIRST: 0, REQUIRE_APPROVAL: 0, BLOCK: 0 };
  const changes: SimulatedIncident[] = [];
  let evaluated = 0;
  let looser = 0;
  let stricter = 0;
  let skipped = 0;

  for (const row of rows) {
    const event = asJson<any>(row.event_body);
    const op = event.operation ?? { name: "unknown", idempotent: false, side_effect: "write" };
    const handler = registry.forOperation(op.name);
    // Without the handler we cannot know the contract the policy would have read. Say so
    // instead of assuming one.
    if (!handler) {
      skipped++;
      continue;
    }

    const answers = asJson<any>(row.a_answers);
    const assessment =
      row.a_status === "answered"
        ? {
            status: "answered" as const,
            transient: answers.transient ?? undefined,
            permission_issue: answers.permission_issue ?? undefined,
            side_effect_possibly_completed: answers.side_effect_possibly_completed ?? undefined,
            human_review_required: answers.human_review_required ?? undefined,
            confidence: row.a_conf ?? undefined,
          }
        : null;

    const decision: Decision = evaluate({
      operation: { name: op.name, idempotent: !!op.idempotent, side_effect: op.side_effect ?? "write" },
      error: { class: event.error?.class ?? "unknown", http_status: event.error?.http_status },
      handler: handler.contract,
      // A replay reconstructs the FIRST decision, when no attempt had run yet. Using the
      // current attempt count would make every incident whose retries already happened look
      // like it had exhausted its budget, which is a false positive.
      attempts_so_far: 0,
      has_idempotency_key: !!event.operation?.idempotency_key,
      assessment,
      rules: opts.rules,
    });

    evaluated++;
    distribution[decision.outcome] = (distribution[decision.outcome] ?? 0) + 1;

    // Compare with the FIRST proposal: that is the policy's initial decision, which is what
    // evaluate() reproduces. Later proposals are escalations caused by verification or a
    // spent retry budget, and counting those as "changed" would be a false positive.
    const recorded = (row.recorded ?? null) as Outcome | null;
    const direction = recorded === null ? "same" : RANK[decision.outcome] > RANK[recorded] ? "stricter" : RANK[decision.outcome] < RANK[recorded] ? "looser" : "same";
    if (direction === "looser") looser++;
    if (direction === "stricter") stricter++;
    if (direction !== "same") {
      changes.push({
        incident_id: row.id,
        operation: op.name,
        recorded,
        simulated: decision.outcome,
        direction,
        record: String(row.error_signature ?? ""),
        why: decision.reasons[0] ?? "",
      });
    }
  }

  // Loosest first: that is where a rule change would let SCOUT do more on its own.
  changes.sort((a, b) => RANK[a.simulated] - RANK[b.simulated]);

  return {
    evaluated,
    changed: changes.length,
    looser,
    stricter,
    skipped_missing_handler: skipped,
    distribution,
    changes: changes.slice(0, 200),
  };
}
