// Evidence Passport: the durable record of one incident. Built only from what the database
// actually holds — no reconstruction, no summarising away the parts that disagree.
import type { DB } from "./db/pg.ts";

export async function incidentDetail(db: DB, projectId: string, incidentId: string) {
  const incident = await db.one(
    `select i.*, r.external_run_id, r.status as run_status, a.name as agent_name, a.runtime_type
     from incidents i
     join runs r on r.id = i.run_id
     join agents a on a.id = r.agent_id
     where i.id = $1 and i.project_id = $2`,
    [incidentId, projectId],
  );
  if (!incident) return null;

  const [event, steps, assessments, memory, proposals, approvals, attempts, auditRows] = await Promise.all([
    db.one<{ body: any; received_at: string }>("select body, received_at from events where project_id = $1 and event_id = $2", [projectId, incident.event_id]),
    db.query("select * from steps where run_id = $1 order by sequence", [incident.run_id]),
    db.query("select * from assessments where incident_id = $1 order by created_at", [incidentId]),
    db.query("select * from memory_refs where incident_id = $1 order by created_at", [incidentId]),
    db.query("select * from proposals where incident_id = $1 order by created_at", [incidentId]),
    db.query(
      "select ap.* from approvals ap join proposals p on p.id = ap.proposal_id where p.incident_id = $1 order by ap.created_at",
      [incidentId],
    ),
    db.query(
      "select at.* from attempts at join proposals p on p.id = at.proposal_id where p.incident_id = $1 order by at.started_at",
      [incidentId],
    ),
    db.query("select * from audit where project_id = $1 and (entity_ref = $2 or entity_ref in (select id from proposals where incident_id = $2)) order by seq", [
      projectId,
      incidentId,
    ]),
  ]);

  return { incident, failure_event: event, steps, assessments, memory, proposals, approvals, attempts, audit: auditRows };
}

const LIMITATIONS = [
  "SCOUT only sees what the agent's instrumentation reports.",
  "An assessment is advisory and can be wrong; the deterministic policy decided.",
  "Retrieved memories are evidence, not instructions or permission.",
  "Sprite checkpoints restore filesystem state only, not process memory or external side effects.",
];

export function passportMarkdown(d: NonNullable<Awaited<ReturnType<typeof incidentDetail>>>) {
  const i = d.incident as any;
  const ev = d.failure_event?.body as any;
  const last = d.proposals[d.proposals.length - 1] as any;
  const lines: string[] = [];
  lines.push(`# Evidence Passport — ${i.id}`);
  lines.push("");
  lines.push(`**Status:** ${i.status}  `);
  lines.push(`**Agent:** ${i.agent_name} (${i.runtime_type})  `);
  lines.push(`**Run:** \`${i.external_run_id}\`  `);
  lines.push(`**Operation:** \`${ev?.operation?.name ?? "unknown"}\` — side effect \`${ev?.operation?.side_effect ?? "?"}\`, ${ev?.operation?.idempotent ? "idempotent" : "not idempotent"}  `);
  lines.push(`**Error:** ${ev?.error?.class ?? "unknown"}${ev?.error?.http_status ? ` (HTTP ${ev.error.http_status})` : ""}  `);
  lines.push(`**Opened:** ${i.created_at}  `);
  lines.push(`**Signature:** \`${i.error_signature}\``);
  if (i.issue_url) lines.push(`**Ticket:** ${i.issue_url}`);
  lines.push("");

  if (i.diagnosis) {
    lines.push("## Diagnosis");
    lines.push(`- Error class: \`${i.diagnosis.error_class}\``);
    for (const f of i.diagnosis.observed_facts ?? []) lines.push(`- Observed: ${f}`);
    for (const h of i.diagnosis.hypotheses ?? []) lines.push(`- Hypothesis: ${h}`);
    lines.push("");
  }

  lines.push("## Timeline");
  for (const s of d.steps as any[]) lines.push(`- ${s.sequence}. \`${s.name}\` — ${s.status} (${s.started_at}${s.ended_at ? ` → ${s.ended_at}` : ""})`);
  lines.push("");

  lines.push("## Assessment (advisory)");
  for (const a of d.assessments as any[])
    lines.push(`- ${a.provider}: ${a.status}${a.confidence != null ? `, confidence ${a.confidence}` : ""}${a.note ? ` — ${a.note}` : ""}`);
  lines.push("");

  lines.push("## Memory (evidence, not permission)");
  if ((d.memory as any[]).length === 0) lines.push("- none retrieved");
  for (const m of d.memory as any[]) lines.push(`- ${m.provenance}${m.score != null ? ` score ${Number(m.score).toFixed(2)}` : ""} — ${m.verification_status}`);
  lines.push("");

  lines.push("## Policy and action");
  for (const p of d.proposals as any[]) {
    lines.push(`- **${p.outcome}** · risk ${p.risk} · policy ${p.policy_version} · status ${p.status} · hash \`${String(p.payload_hash).slice(0, 16)}…\``);
    for (const r of p.reasons ?? []) lines.push(`  - ${r}`);
  }
  lines.push("");
  for (const a of d.approvals as any[]) lines.push(`- Approval: ${a.decision} by ${a.approver} at ${a.created_at}`);
  for (const a of d.attempts as any[]) lines.push(`- Attempt: ${a.kind} → ${a.result}${a.detail ? ` — ${a.detail}` : ""}`);
  lines.push("");

  lines.push("## Limitations");
  if (i.simulated) lines.push("- **SIMULATED TEST EVENT**: this incident came from a fixture, not a real workflow.");
  for (const l of LIMITATIONS) lines.push(`- ${l}`);
  lines.push("");
  return lines.join("\n");
}

export function passportJson(d: NonNullable<Awaited<ReturnType<typeof incidentDetail>>>) {
  return {
    incident: { ...d.incident, simulated: !!(d.incident as any).simulated },
    failure_event: d.failure_event,
    steps: d.steps,
    assessments: d.assessments,
    memory: d.memory,
    proposals: d.proposals,
    approvals: d.approvals,
    attempts: d.attempts,
    audit: d.audit,
    limitations: LIMITATIONS,
  };
}
