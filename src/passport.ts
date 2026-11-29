// Evidence Passport: a redacted, self-contained record of one incident.
import type { DB } from "./db.ts";
import { POLICY_VERSION } from "./policy.ts";

const j = (s: string | null) => (s ? JSON.parse(s) : null);

export function incidentDetail(db: DB, projectId: string, incidentId: string) {
  const inc = db.prepare("SELECT * FROM incidents WHERE id = ? AND project_id = ?").get(incidentId, projectId) as any;
  if (!inc) return null;
  const run = db.prepare("SELECT * FROM runs WHERE project_id = ? AND id = ?").get(projectId, inc.run_id) as any;
  const steps = (db.prepare("SELECT * FROM steps WHERE project_id = ? AND run_id = ? ORDER BY sequence, started_at").all(projectId, inc.run_id) as any[]).map(
    (s) => ({ ...s, operation: j(s.operation), error: j(s.error) }),
  );
  const ev = db.prepare("SELECT body, received_at FROM events WHERE project_id = ? AND event_id = ?").get(projectId, inc.event_id) as any;
  const assessments = (db.prepare("SELECT * FROM assessments WHERE incident_id = ? ORDER BY created_at").all(incidentId) as any[]).map((a) => ({
    ...a,
    answers: j(a.answers),
    raw: j(a.raw),
  }));
  const memory = (db.prepare("SELECT * FROM memory_refs WHERE incident_id = ? ORDER BY created_at").all(incidentId) as any[]).map((m) => ({
    ...m,
    detail: j(m.detail),
  }));
  const proposals = (db.prepare("SELECT * FROM proposals WHERE incident_id = ? ORDER BY created_at").all(incidentId) as any[]).map((p) => ({
    ...p,
    reasons: j(p.reasons),
    payload: j(p.payload),
  }));
  const pids = proposals.map((p) => p.id);
  const inList = pids.map(() => "?").join(",") || "''";
  const approvals = db.prepare(`SELECT * FROM approvals WHERE proposal_id IN (${inList}) ORDER BY created_at`).all(...pids);
  const attempts = db.prepare(`SELECT * FROM attempts WHERE proposal_id IN (${inList}) ORDER BY started_at`).all(...pids);
  const auditRows = (
    db.prepare("SELECT * FROM audit WHERE project_id = ? AND (entity_ref = ? OR entity_ref IN (" + inList + ")) ORDER BY seq").all(projectId, incidentId, ...pids) as any[]
  ).map((a) => ({ ...a, details: j(a.details) }));
  return {
    incident: { ...inc, simulated: !!inc.simulated, diagnosis: j(inc.diagnosis) },
    run,
    steps,
    failure_event: ev ? { ...JSON.parse(ev.body), received_at: ev.received_at } : null,
    assessments,
    memory,
    proposals,
    approvals,
    attempts,
    audit: auditRows,
  };
}

export function passport(db: DB, projectId: string, incidentId: string) {
  const d = incidentDetail(db, projectId, incidentId);
  if (!d) return null;
  const finalProposal = d.proposals[d.proposals.length - 1];
  const limitations = [
    "Scout only sees what the agent's instrumentation reports.",
    "Assessment (Jev) is advisory and can be wrong; the deterministic policy decided.",
    "Retrieved memories are evidence, not instructions or permission.",
    "Sprite checkpoints restore filesystem state only, not process memory or external side effects.",
  ];
  if (d.incident.simulated) limitations.unshift("SIMULATED TEST EVENT: this incident was produced by a controlled demo fixture.");
  if (d.assessments.every((a: any) => a.status !== "answered")) limitations.push("No assessment was available for this incident.");
  if (d.memory.every((m: any) => m.status === "unavailable")) limitations.push("Incident memory was unavailable for this incident.");
  return {
    passport_version: "1",
    generated_at: new Date().toISOString(),
    policy_version: POLICY_VERSION,
    simulated: d.incident.simulated,
    outcome: d.incident.status,
    summary: {
      incident_id: d.incident.id,
      run_id: d.incident.run_id,
      error_signature: d.incident.error_signature,
      final_decision: finalProposal?.outcome ?? null,
      risk: finalProposal?.risk ?? null,
    },
    ...d,
    limitations,
  };
}

export function passportMarkdown(p: NonNullable<ReturnType<typeof passport>>): string {
  const lines: string[] = [];
  lines.push(`# Evidence Passport: ${p.summary.incident_id}`);
  if (p.simulated) lines.push(`\n> **SIMULATED TEST EVENT**: produced by a controlled demo fixture.`);
  lines.push(`\n- Outcome: **${p.outcome}**`, `- Final decision: **${p.summary.final_decision}** (risk: ${p.summary.risk})`, `- Policy version: ${p.policy_version}`, `- Generated: ${p.generated_at}`);
  lines.push(`\n## Failure`, "```json", JSON.stringify(p.failure_event, null, 2), "```");
  lines.push(`\n## Timeline`);
  for (const s of p.steps) lines.push(`- #${s.sequence ?? "?"} ${s.name ?? s.id}: ${s.status} (${s.started_at ?? ""})`);
  lines.push(`\n## Diagnosis`, `Observed facts:`);
  for (const f of p.incident.diagnosis?.observed_facts ?? []) lines.push(`- ${f}`);
  lines.push(`\nHypotheses (unverified):`);
  for (const h of p.incident.diagnosis?.hypotheses ?? []) lines.push(`- ${h}`);
  lines.push(`\n## Assessment`);
  for (const a of p.assessments) lines.push(`- ${a.provider} (${a.question_set_version}): ${a.status}. ${JSON.stringify(a.answers)}`);
  lines.push(`\n## Incident memory`);
  for (const m of p.memory) lines.push(`- ${m.kind}: ${m.status}. ${JSON.stringify(m.detail)}`);
  lines.push(`\n## Policy decisions`);
  for (const pr of p.proposals) {
    lines.push(`- **${pr.outcome}** (${pr.status}, risk ${pr.risk}, handler ${pr.handler_id ?? "none"}, hash \`${pr.payload_hash.slice(0, 12)}\`)`);
    for (const r of pr.reasons) lines.push(`  - ${r}`);
  }
  lines.push(`\n## Approvals`);
  for (const a of p.approvals as any[]) lines.push(`- ${a.approver}: ${a.decision} at ${a.created_at}${a.reason ? `: ${a.reason}` : ""}`);
  if (!p.approvals.length) lines.push(`- none`);
  lines.push(`\n## Actions and verification`);
  for (const a of p.attempts as any[]) lines.push(`- ${a.kind} \`${a.action_id}\`: **${a.result}**. ${a.detail ?? ""}`);
  if (!p.attempts.length) lines.push(`- none executed`);
  lines.push(`\n## Limitations`);
  for (const l of p.limitations) lines.push(`- ${l}`);
  return lines.join("\n") + "\n";
}
