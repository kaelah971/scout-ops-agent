// Ticket and notification delivery, shared by the failure path and the settlement path so a
// duplicate charge lands in the same place as a failed retry.
import type { DB } from "./db/pg.ts";
import { audit } from "./db/audit.ts";
import { POLICY_VERSION } from "./policy.ts";
import type { Adapters } from "./adapters/index.ts";
import type { IncidentContext } from "./adapters/types.ts";
import type { RecoveryHandler } from "./handlers/registry.ts";

export interface TicketDecision {
  outcome: string;
  risk: string;
  reasons: string[];
  policy_version?: string;
}

export async function raiseTicketFor(
  deps: { db: DB; adapters: Adapters },
  projectId: string,
  incidentId: string,
  ctx: IncidentContext,
  handler: RecoveryHandler | null,
  d: TicketDecision,
): Promise<{ url?: string } | null> {
  const { db, adapters } = deps;
  const issues = adapters.issues;
  if (!issues?.configured()) return null;

  // One ticket per incident: the failure path and a later settlement check cannot both file.
  const existing = await db.one<{ issue_url: string | null }>("select issue_url from incidents where id = $1", [incidentId]);
  if (existing?.issue_url) return { url: existing.issue_url };

  const base = process.env.SCOUT_PUBLIC_URL?.replace(/\/$/, "");
  const body = [
    `**Incident:** \`${incidentId}\``,
    `**Decision:** ${d.outcome} (risk ${d.risk}, policy ${d.policy_version ?? POLICY_VERSION})`,
    `**Operation:** \`${ctx.operation.name}\` — side effect \`${ctx.operation.side_effect}\`, ${ctx.operation.idempotent ? "idempotent" : "not idempotent"}`,
    `**Error:** ${ctx.error.class}${ctx.error.http_status ? ` (HTTP ${ctx.error.http_status})` : ""}`,
    "",
    "**Why:**",
    ...d.reasons.map((r) => `- ${r}`),
    "",
    base ? `[Open the Evidence Passport](${base}/app/evidence/${incidentId})` : "",
    "",
    "_Filed by SCOUT. The decision came from a deterministic policy; no model output can authorise an action._",
  ].join("\n");

  const r = await issues.file({
    incidentId,
    title: `SCOUT: ${d.outcome} — ${ctx.operation.name} (${ctx.error.class})`,
    body,
    labels: ["scout"],
  });

  // Tell a person where they already watch, not only where the repository is.
  if (adapters.notifier.configured()) {
    const link = base ? ` · <${base}/app/incidents/${incidentId}|open the incident>` : "";
    const n = await adapters.notifier.send({
      incidentId,
      title: `SCOUT: ${d.outcome} · ${ctx.operation.name} · ${ctx.error.class}${ctx.error.http_status ? ` ${ctx.error.http_status}` : ""}`,
      text: `${d.reasons[0] ?? ""}${link}`,
    });
    await audit(db, projectId, "scout", n.ok ? "notify.sent" : "notify.failed", incidentId, { note: n.note ?? adapters.notifier.name });
  }

  await audit(db, projectId, "scout", r.ok ? "ticket.filed" : "ticket.failed", incidentId, { url: r.url, note: r.note });
  if (r.ok && r.url) await db.query("update incidents set issue_url = $1 where id = $2", [r.url, incidentId]);
  return r.ok ? { url: r.url } : null;
}
