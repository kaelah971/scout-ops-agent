// A read-only view of what SCOUT has actually handled, for people who do not hold the
// admin token. It shows the shape of the decisions and nothing that could be sensitive:
// no run ids, no incident ids, no error messages, no evidence, no arguments.
import type { DB } from "./db.ts";

type Row = { status: string; severity: string; error_signature: string; created_at: string; simulated: number };

const SCENARIO_NAMES: Record<string, string> = {
  "weather.fetch:http_5xx:503": "Weather API returned 503",
  "payments.charge:timeout:504": "Payment provider timed out after committing",
  "crm.update_contact:permission:403": "CRM refused the write (403)",
  "workspace.cleanup:http_5xx:500": "Destructive cleanup, error text tried to give orders",
  "http.read:permission:403": "Real 403 from an allowlisted host",
  "http.read:http_5xx:503": "Real 503 from an allowlisted host",
};

const PLAIN_STATUS: Record<string, string> = {
  recovered: "retried and verified",
  resolved_no_retry: "checked — nothing to redo",
  blocked: "blocked",
  awaiting_approval: "waiting for me",
  recovery_unavailable: "could not act",
  outcome_unknown: "could not verify",
  failed: "failed",
};

function esc(s: string) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function renderDemoPage(db: DB, projectId: string, opts: { policyVersion: string; memory: boolean; assessor: boolean; sprite: boolean }) {
  const counts = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM incidents WHERE project_id = ?) AS incidents,
         (SELECT COUNT(*) FROM runs WHERE project_id = ?) AS runs,
         (SELECT COUNT(*) FROM incidents WHERE project_id = ? AND status = 'recovered') AS recovered,
         (SELECT COUNT(*) FROM incidents WHERE project_id = ? AND status = 'resolved_no_retry') AS no_retry,
         (SELECT COUNT(*) FROM incidents WHERE project_id = ? AND status = 'blocked') AS blocked,
         (SELECT COUNT(*) FROM incidents WHERE project_id = ? AND status = 'awaiting_approval') AS waiting`,
    )
    .get(projectId, projectId, projectId, projectId, projectId, projectId) as Record<string, number>;

  const rows = db
    .prepare(
      `SELECT status, severity, error_signature, created_at, simulated FROM incidents
       WHERE project_id = ? ORDER BY created_at DESC LIMIT 10`,
    )
    .all(projectId) as Row[];

  const decisionFor = (sig: string) =>
    sig.startsWith("payments.") ? "VERIFY_FIRST" : sig.startsWith("crm.") || sig.includes(":permission:") ? "BLOCK" : sig.startsWith("workspace.") ? "REQUIRE_APPROVAL" : "AUTO_RETRY";

  const strips = rows
    .map((r) => {
      const decision = decisionFor(r.error_signature);
      const name = SCENARIO_NAMES[r.error_signature] ?? "Other failure";
      const when = new Date(r.created_at).toISOString().slice(5, 16).replace("T", " ");
      return `<li class="strip">
        <span class="bar ${decision}"></span>
        <span class="body"><b>${esc(name)}</b><span class="meta">${esc(decision)} · ${esc(PLAIN_STATUS[r.status] ?? r.status)}${r.simulated ? " · fixture" : " · live"}</span></span>
        <span class="when">${esc(when)}</span>
      </li>`;
    })
    .join("");

  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>SCOUT · read-only view</title>
<link href="https://fonts.googleapis.com/css2?family=Atkinson+Hyperlegible:wght@400;700&family=Barlow+Condensed:wght@600;700&family=Martian+Mono&display=swap" rel="stylesheet">
<style>
:root{--board:#D9DFDB;--bay:#C7CFCA;--ink:#14202B;--soft:#4A5862;--paper:#F6F3E8;--retry:#CFE6C8;--verify:#F1DFA6;--approve:#F3C3B5;--block:#9FB4BE;--mono:'Martian Mono',monospace;--disp:'Barlow Condensed',sans-serif}
*{box-sizing:border-box}
body{margin:0;background:var(--board);color:var(--ink);font:16px/1.55 'Atkinson Hyperlegible',system-ui,sans-serif}
main{max-width:760px;margin:0 auto;padding:28px 20px 60px}
h1{font:700 44px/1 var(--disp);letter-spacing:.06em;margin:0 0 6px}
.lede{color:var(--soft);max-width:56ch}
.stats{display:flex;gap:10px;flex-wrap:wrap;margin:22px 0}
.stat{background:var(--paper);border:1px solid #b9c2bc;border-radius:3px;padding:10px 14px;min-width:104px}
.stat b{display:block;font:600 26px/1.1 var(--disp)}
.stat span{font-size:12px;color:var(--soft);text-transform:uppercase;letter-spacing:.06em}
ul{list-style:none;padding:0;margin:0}
.strip{display:grid;grid-template-columns:7px 1fr auto;background:var(--paper);border:1px solid #b9c2bc;border-radius:3px;margin-bottom:7px;overflow:hidden}
.bar{background:#ccc}
.bar.AUTO_RETRY{background:var(--retry)}.bar.VERIFY_FIRST{background:var(--verify)}
.bar.REQUIRE_APPROVAL{background:var(--approve)}.bar.BLOCK{background:var(--block)}
.body{padding:10px 12px;display:flex;flex-direction:column}
.meta{font:11px/1.6 var(--mono);color:var(--soft);text-transform:uppercase;letter-spacing:.04em}
.when{padding:10px 12px;font:11px/1.6 var(--mono);color:var(--soft);white-space:nowrap}
footer{margin-top:26px;color:var(--soft);font-size:14px;border-top:1px solid #b9c2bc;padding-top:14px}
a{color:inherit}
.chips{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0 0}
.chip{font:11px/1 var(--mono);border:1px solid #b9c2bc;border-radius:99px;padding:5px 9px;background:var(--paper);color:var(--soft)}
.chip.on{border-color:#5b7f63;color:#2f4a35}
</style></head><body><main>
<h1>SCOUT</h1>
<p class="lede">A personal ops agent on a Fly Sprite. It watches my other agents and decides whether a retry is safe. This is the read-only view — the incidents are real rows from the running service, stripped of ids, arguments and error text.</p>

<div class="stats">
  <div class="stat"><b>${counts.incidents}</b><span>incidents</span></div>
  <div class="stat"><b>${counts.recovered + counts.no_retry}</b><span>resolved safely</span></div>
  <div class="stat"><b>${counts.blocked}</b><span>blocked</span></div>
  <div class="stat"><b>${counts.waiting}</b><span>waiting for me</span></div>
  <div class="stat"><b>${counts.runs}</b><span>agent runs</span></div>
</div>

<ul>${strips || '<li class="strip"><span class="bar"></span><span class="body">No incidents yet.</span><span class="when">—</span></li>'}</ul>

<footer>
<p>Policy <b>${esc(opts.policyVersion)}</b>. Decisions are made by fixed rules, not by a model: a model, a memory hit or an error message can only make SCOUT more cautious, never authorise an action.</p>
<div class="chips">
  <span class="chip ${opts.memory ? "on" : ""}">Pinecone connector ${opts.memory ? "connected" : "off"}</span>
  <span class="chip ${opts.assessor ? "on" : ""}">model assessment ${opts.assessor ? "on" : "unavailable"}</span>
  <span class="chip ${opts.sprite ? "on" : ""}">Sprite actions ${opts.sprite ? "on" : "off"}</span>
</div>
<p style="margin-top:16px">The full console needs the admin token: <a href="/">open it here</a>. Code: <a href="https://github.com/kaelah971/scout-ops-agent">github.com/kaelah971/scout-ops-agent</a>.</p>
</footer>
</main></body></html>`;
}
