// Server-rendered console. No build step, no client framework: the product is the record,
// and every page is a view over rows that already exist in Postgres.
const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const CSS = `
:root{--bay:#0f1519;--panel:#161e24;--line:#26323a;--ink:#e8eeee;--soft:#93a3ad;--paper:#f7f4ea;--retry:#b9e0b0;--verify:#f2dea0;--approve:#f5c2b2;--block:#9fb4be;--accent:#8fd0c0}
*{box-sizing:border-box}
body{margin:0;background:var(--bay);color:var(--ink);font:15px/1.55 ui-sans-serif,system-ui,-apple-system,'Segoe UI',sans-serif}
a{color:inherit}
header.top{display:flex;gap:18px;align-items:center;padding:14px 20px;border-bottom:1px solid var(--line);position:sticky;top:0;background:rgba(15,21,25,.94);backdrop-filter:blur(6px);z-index:5}
.brand{font:700 22px/1 'Barlow Condensed',system-ui;letter-spacing:.14em}
nav{display:flex;gap:14px;flex-wrap:wrap;font-size:13px;color:var(--soft)}
nav a{text-decoration:none}nav a:hover{color:var(--ink)}
main{max-width:1000px;margin:0 auto;padding:22px 20px 70px}
h1{font:700 30px/1.15 'Barlow Condensed',system-ui;letter-spacing:.04em;margin:0 0 6px}
h2{font:600 18px/1.3 'Barlow Condensed',system-ui;letter-spacing:.08em;text-transform:uppercase;color:var(--soft);margin:28px 0 10px}
p.lede{color:var(--soft);max-width:60ch;margin:0 0 18px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:18px 0}
.card{background:var(--panel);border:1px solid var(--line);border-radius:4px;padding:12px 14px}
.card b{display:block;font:700 26px/1.1 'Barlow Condensed',system-ui}
.card span{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--soft)}
table{width:100%;border-collapse:collapse;font-size:14px}
th{text-align:left;font:600 11px/1 ui-monospace,monospace;letter-spacing:.08em;text-transform:uppercase;color:var(--soft);padding:8px 10px;border-bottom:1px solid var(--line)}
td{padding:9px 10px;border-bottom:1px solid var(--line);vertical-align:top}
tr:hover td{background:#1a242b}
.mono{font:12px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--soft)}
.pill{display:inline-block;font:11px/1 ui-monospace,monospace;padding:4px 7px;border-radius:99px;border:1px solid var(--line);color:var(--ink);white-space:nowrap}
.s-recovered,.s-resolved_no_retry{background:var(--retry);color:#132}
.s-blocked{background:var(--block);color:#132}
.s-awaiting_approval{background:var(--approve);color:#312}
.s-open,.s-assessing,.s-verifying,.s-recovering{background:var(--verify);color:#312}
.s-failed,.s-recovery_failed{background:#e2a3a3;color:#312}
.s-outcome_unknown,.s-recovery_unavailable{background:#cbd3d8;color:#123}
.strips{display:flex;flex-direction:column;gap:6px}
.strip{display:grid;grid-template-columns:6px 1fr auto;background:var(--paper);color:#16202a;border-radius:3px;overflow:hidden;text-decoration:none}
.strip .bar{background:#c9d1cc}
.strip .bar.AUTO_RETRY{background:#7fc07a}.strip .bar.VERIFY_FIRST{background:#e6c964}
.strip .bar.REQUIRE_APPROVAL{background:#e2957c}.strip .bar.BLOCK{background:#7d97a5}
.strip .body{padding:9px 12px;display:flex;flex-direction:column;gap:2px;min-width:0}
.strip .meta{font:11px/1.5 ui-monospace,monospace;color:#4a5862;text-transform:uppercase;letter-spacing:.04em}
.strip .when{padding:9px 12px;font:11px/1.5 ui-monospace,monospace;color:#4a5862;white-space:nowrap}
pre{background:var(--panel);border:1px solid var(--line);border-radius:4px;padding:14px;overflow:auto;font:12px/1.6 ui-monospace,monospace;color:#d6e2e0}
.kv{display:grid;grid-template-columns:180px 1fr;gap:6px 14px;font-size:14px;margin:6px 0 0}
.kv dt{color:var(--soft);font:11px/1.8 ui-monospace,monospace;text-transform:uppercase;letter-spacing:.06em}
.kv dd{margin:0}
.btn{display:inline-block;background:var(--paper);color:#13202a;border:0;border-radius:3px;padding:9px 14px;font:600 14px/1 inherit;cursor:pointer;text-decoration:none}
.btn.ghost{background:transparent;color:var(--ink);border:1px solid var(--line)}
.btn.warn{background:var(--approve);color:#312}
input[type=password],input[type=text]{width:100%;padding:10px;border:1px solid var(--line);border-radius:3px;background:#0c1216;color:var(--ink);font:13px/1.4 ui-monospace,monospace}
form.inline{display:inline}
.note{border-left:2px solid var(--accent);padding:2px 0 2px 12px;color:var(--soft);margin:14px 0}
.empty{color:var(--soft);border:1px dashed var(--line);border-radius:4px;padding:18px;text-align:center}
`;

const INTEGRATION_LABEL: Record<string, string> = { assessor: "assessment", memory: "Pinecone memory", sprite: "Sprite actions", issues: "GitHub tickets", notifier: "Slack alerts", vault: "Box export" };

export interface Chrome {
  email: string;
  integrations: Record<string, boolean>;
}

function shell(title: string, body: string, c?: Chrome) {
  const chips = c
    ? Object.entries(c.integrations)
        .map(([k, on]) => `<span class="pill" style="${on ? "border-color:#3f6b5c;color:var(--accent)" : "opacity:.6"}">${esc(INTEGRATION_LABEL[k] ?? k)} ${on ? "on" : "off"}</span>`)
        .join(" ")
    : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · SCOUT</title>
<link href="https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@600;700&display=swap" rel="stylesheet">
<style>${CSS}</style></head><body>
${c ? `<header class="top"><span class="brand">SCOUT</span><nav>
<a href="/app">Overview</a><a href="/app/agents">Agents</a><a href="/app/incidents">Incidents</a><a href="/app/handlers">Handlers</a><a href="/app/connectors">Connectors</a><a href="/app/policies">Policy</a><a href="/app/keys">Keys</a>
</nav><span style="margin-left:auto;display:flex;gap:8px;align-items:center;flex-wrap:wrap">${chips}
<a href="/logout" class="mono" style="text-decoration:none">sign out</a></span></header>` : ""}
<main>${body}</main></body></html>`;
}

const pill = (s: string) => `<span class="pill s-${esc(s)}">${esc(String(s).replace(/_/g, " "))}</span>`;
const when = (t: unknown) => (t ? new Date(String(t)).toISOString().slice(5, 16).replace("T", " ") : "—");

export function landingPage(opts: { incidents: number; recovered: number; blocked: number; waiting: number; agents: number }) {
  return shell(
    "Reliability for agents",
    `<h1>SCOUT</h1>
<p class="lede">A reliability layer for AI agents. It records what a run actually did, decides whether recovery is safe with deterministic rules, executes only registered handlers, verifies the result, and keeps the evidence.</p>
<div class="grid">
  <div class="card"><b>${opts.agents}</b><span>agents</span></div>
  <div class="card"><b>${opts.incidents}</b><span>incidents</span></div>
  <div class="card"><b>${opts.recovered}</b><span>resolved safely</span></div>
  <div class="card"><b>${opts.blocked}</b><span>blocked</span></div>
  <div class="card"><b>${opts.waiting}</b><span>awaiting you</span></div>
</div>
<p style="margin:22px 0"><a class="btn" href="/start">Watch a real request</a> <a class="btn ghost" href="/app">Open the console</a> <a class="btn ghost" href="https://github.com/kaelah971/scout-ops-agent">Source</a></p>
<div class="note">The console needs the operator token. Agents talk to <code>POST /v1/events</code> with a project key.</div>
<h2>What it will not do</h2>
<ul style="color:var(--soft);max-width:60ch">
<li>It will not retry a payment that may already have gone through. It checks first.</li>
<li>It will not execute a command because an error message, a model or a memory suggested it.</li>
<li>It will not call an incident recovered until an independent verification agrees.</li>
<li>It will not claim an integration works when it does not; unconfigured providers show as <code>off</code>.</li>
</ul>`,
  );
}

export function loginPage(msg?: string) {
  return shell(
    "Sign in",
    `<h1>Operator sign-in</h1><p class="lede">Paste the operator token. It is in the service environment as <code>SCOUT_ADMIN_TOKEN</code>.</p>
<form method="post" action="/login"><input type="password" name="token" placeholder="operator token" autocomplete="off" autocapitalize="off" spellcheck="false" required>
<p style="margin:12px 0 0"><button class="btn" type="submit">Sign in</button></p></form>
${msg ? `<p class="note" style="border-color:#e2957c;color:#f5c2b2">${esc(msg)}</p>` : ""}`,
  );
}

export function overviewPage(c: Chrome, d: { counts: Record<string, number>; incidents: any[] }) {
  const strips = d.incidents
    .map(
      (i) => `<a class="strip" href="/app/incidents/${esc(i.id)}">
      <span class="bar ${esc(i.decision ?? "NONE")}"></span>
      <span class="body"><b>${esc(i.operation ?? i.error_signature)}</b><span class="meta">${esc(i.decision ?? "pending")} · ${esc(String(i.status).replace(/_/g, " "))} · ${esc(i.agent_name ?? "")}</span></span>
      <span class="when">${when(i.created_at)}</span></a>`,
    )
    .join("");
  return shell(
    "Overview",
    `<h1>Overview</h1><p class="lede">Agents report over HTTPS. Every failure becomes an incident with a decision and a receipt.</p>
<div class="grid">
  <div class="card"><b>${d.counts.agents}</b><span>agents</span></div>
  <div class="card"><b>${d.counts.runs}</b><span>runs</span></div>
  <div class="card"><b>${d.counts.active}</b><span>active</span></div>
  <div class="card"><b>${d.counts.incidents}</b><span>incidents</span></div>
  <div class="card"><b>${d.counts.waiting}</b><span>awaiting you</span></div>
</div>
<h2>Recent incidents</h2>
${strips ? `<div class="strips">${strips}</div>` : `<div class="empty">No incidents yet. Send an event with the SDK, or read <a href="/app/agents">Agents</a> to connect one.</div>`}`,
    c,
  );
}

export function agentsPage(c: Chrome, agents: any[], baseUrl: string) {
  const rows = agents
    .map(
      (a) => `<tr><td><a href="/app/agents/${esc(a.id)}"><b>${esc(a.name)}</b></a><div class="mono">${esc(a.id)}</div></td>
<td>${esc(a.runtime_type)}${a.runtime_ref ? `<div class="mono">${esc(a.runtime_ref)}</div>` : ""}</td>
<td>${pill(a.status)}</td><td>${when(a.last_seen_at)}</td>
<td class="mono">${a.runs ?? 0} runs · ${a.incidents ?? 0} incidents</td></tr>`,
    )
    .join("");
  return shell(
    "Agents",
    `<h1>Agents</h1><p class="lede">Any runtime can report: a Sprite, a VPS, a laptop, another cloud. The agent needs no inbound port.</p>
${agents.length ? `<table><thead><tr><th>Agent</th><th>Runtime</th><th>Status</th><th>Last seen</th><th>Activity</th></tr></thead><tbody>${rows}</tbody></table>` : `<div class="empty">No agents have reported yet.</div>`}
<h2>Connect one</h2>
<pre>import { Scout } from "scout-sdk";

const scout = new Scout({
  baseUrl: "${esc(baseUrl)}",
  projectKey: process.env.SCOUT_PROJECT_KEY!,
  agentId: "my-agent",
  runtime: { type: "local" },
});

const run = scout.startRun();
await run.step("charge", { name: "payments.charge", side_effect: "payment", idempotent: false }, () => charge());</pre>
<div class="note">Create a project key under <a href="/app/keys">Keys</a>. The hash is stored; the plaintext is shown once.</div>`,
    c,
  );
}

export function agentPage(c: Chrome, agent: any, runs: any[], incidents: any[]) {
  const runRows = runs.map((r) => `<tr><td><a href="/app/runs/${esc(r.id)}">${esc(r.external_run_id)}</a></td><td>${pill(r.status)}</td><td>${when(r.started_at)}</td><td class="mono">${r.steps ?? 0} steps</td></tr>`).join("");
  const incRows = incidents.map((i) => `<tr><td><a href="/app/incidents/${esc(i.id)}">${esc(String(i.error_signature).split(":")[0])}</a></td><td>${esc(i.decision ?? "—")}</td><td>${pill(i.status)}</td><td>${when(i.created_at)}</td></tr>`).join("");
  return shell(
    agent.name,
    `<h1>${esc(agent.name)}</h1>
<dl class="kv"><dt>Agent id</dt><dd class="mono">${esc(agent.id)}</dd>
<dt>Runtime</dt><dd>${esc(agent.runtime_type)}${agent.runtime_ref ? ` · <span class="mono">${esc(agent.runtime_ref)}</span>` : ""}</dd>
<dt>Status</dt><dd>${pill(agent.status)}</dd><dt>Last seen</dt><dd>${when(agent.last_seen_at)}</dd></dl>
<h2>Runs</h2>${runs.length ? `<table><thead><tr><th>Run</th><th>Status</th><th>Started</th><th></th></tr></thead><tbody>${runRows}</tbody></table>` : `<div class="empty">No runs yet.</div>`}
<h2>Incidents</h2>${incidents.length ? `<table><thead><tr><th>Operation</th><th>Decision</th><th>Status</th><th>Opened</th></tr></thead><tbody>${incRows}</tbody></table>` : `<div class="empty">Nothing has failed for this agent. That is allowed.</div>`}`,
    c,
  );
}

export function connectorsPage(c: Chrome, rows: any[], note?: string) {
  const body = rows
    .map((r) => `<tr><td><b>${esc(r.provider)}</b></td><td>${r.connected ? pill("recovered") : `<span class="pill">not connected</span>`}</td><td class="mono">${esc(r.account ?? "—")}</td><td>${esc(r.usedFor ?? "—")}</td></tr>`)
    .join("");
  return shell(
    "Connectors",
    `<h1>Connectors</h1>
<p class="lede">Credentials live in the connector, not in this process. This page reads the gateway itself, so it cannot claim a connector that is not there.</p>
${note ? `<p class="note">${esc(note)}</p>` : ""}
${rows.length ? `<table><thead><tr><th>Provider</th><th>State</th><th>Account</th><th>Used for</th></tr></thead><tbody>${body}</tbody></table>` : `<div class="empty">The gateway returned nothing.</div>`}
<div class="note">SCOUT uses: <b>Pinecone</b> for incident memory, <b>GitHub</b> for tickets, <b>Neon</b> for the system of record, and <b>Slack</b> for alerts when it is connected. Anything else is available but unused, and says so.</div>`,
    c,
  );
}

export function incidentsPage(c: Chrome, incidents: any[], filter?: string) {
  const rows = incidents
    .map(
      (i) => `<tr><td><a href="/app/incidents/${esc(i.id)}">${esc(i.operation ?? i.error_signature)}</a><div class="mono">${esc(i.error_signature)}</div></td>
<td>${esc(i.decision ?? "—")}</td><td>${pill(i.status)}</td><td>${esc(i.agent_name ?? "")}</td><td>${when(i.created_at)}</td></tr>`,
    )
    .join("");
  const tabs = ["all", "awaiting_approval", "blocked", "recovered", "resolved_no_retry"]
    .map((f) => `<a class="pill" href="/app/incidents?status=${f}" style="${filter === f ? "border-color:var(--accent)" : ""}">${f.replace(/_/g, " ")}</a>`)
    .join(" ");
  return shell(
    "Incidents",
    `<h1>Incidents</h1><p class="lede">One row per failure that reached a policy decision.</p>
<p style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:14px">${tabs}</p>
${incidents.length ? `<table><thead><tr><th>Operation</th><th>Decision</th><th>Status</th><th>Agent</th><th>Opened</th></tr></thead><tbody>${rows}</tbody></table>` : `<div class="empty">Nothing here.</div>`}`,
    c,
  );
}

export function runPage(c: Chrome, run: any, steps: any[]) {
  const rows = steps
    .map((s) => `<tr><td class="mono">${s.sequence}</td><td><b>${esc(s.name)}</b></td><td>${pill(s.status)}</td><td>${when(s.started_at)}</td><td class="mono">${esc(s.tool ?? "")}</td></tr>`)
    .join("");
  return shell(
    `Run ${run.external_run_id}`,
    `<h1>Run <span class="mono">${esc(run.external_run_id)}</span></h1>
<dl class="kv"><dt>Agent</dt><dd>${esc(run.agent_name)}</dd><dt>Status</dt><dd>${pill(run.status)}</dd><dt>Started</dt><dd>${when(run.started_at)}</dd><dt>Ended</dt><dd>${when(run.ended_at)}</dd></dl>
<h2>Steps</h2><table><thead><tr><th>#</th><th>Step</th><th>Status</th><th>Started</th><th>Tool</th></tr></thead><tbody>${rows}</tbody></table>`,
    c,
  );
}

export function incidentPage(c: Chrome, d: any, handlers: any[]) {
  const i = d.incident;
  const ev = d.failure_event?.body ?? {};
  const last = d.proposals[d.proposals.length - 1];
  const reasons = (last?.reasons ?? []).map((r: string) => `<li>${esc(r)}</li>`).join("");
  const mem = (d.memory as any[])
    .filter((m) => m.vector_id)
    .map((m) => `<li><span class="mono">${Number(m.score ?? 0).toFixed(2)}</span> ${esc(m.provenance)} — ${esc(m.verification_status)}</li>`)
    .join("");
  const assess = (d.assessments as any[]).map((a) => `<li>${esc(a.provider)}: ${esc(a.status)}${a.confidence != null ? ` · confidence ${a.confidence}` : ""}${a.note ? ` — ${esc(a.note)}` : ""}</li>`).join("");
  const attempts = (d.attempts as any[]).map((a) => `<li><span class="mono">${esc(a.kind)}</span> → ${esc(a.result)}${a.detail ? ` — ${esc(a.detail)}` : ""}</li>`).join("");
  const canApprove = last && last.status === "awaiting_approval";
  return shell(
    `Incident ${i.id}`,
    `<h1>${esc(ev.operation?.name ?? i.error_signature)}</h1>
<dl class="kv">
  <dt>Status</dt><dd>${pill(i.status)}</dd>
  <dt>Decision</dt><dd>${esc(last?.outcome ?? "—")} · risk ${esc(last?.risk ?? "—")}</dd>
  <dt>Agent</dt><dd>${esc(i.agent_name)} · <a href="/app/runs/${esc(i.run_id)}">run ${esc(i.external_run_id)}</a></dd>
  <dt>Error</dt><dd>${esc(ev.error?.class ?? "unknown")}${ev.error?.http_status ? ` (HTTP ${ev.error.http_status})` : ""}</dd>
  <dt>Side effect</dt><dd>${esc(ev.operation?.side_effect ?? "?")} · ${ev.operation?.idempotent ? "idempotent" : "not idempotent"}</dd>
  <dt>Opened</dt><dd>${when(i.created_at)}</dd>
  ${i.issue_url ? `<dt>Ticket</dt><dd><a href="${esc(i.issue_url)}">${esc(i.issue_url)}</a></dd>` : ""}
</dl>
${i.diagnosis ? `<h2>Diagnosis</h2><ul>${(i.diagnosis.observed_facts ?? []).map((f: string) => `<li>Observed: ${esc(f)}</li>`).join("")}
${(i.diagnosis.hypotheses ?? []).map((h: string) => `<li style="color:var(--soft)">Hypothesis: ${esc(h)}</li>`).join("")}</ul>` : ""}
<h2>Policy</h2>${reasons ? `<ul>${reasons}</ul>` : `<p class="lede">No proposal yet.</p>`}
<h2>Assessment (advisory)</h2>${assess ? `<ul>${assess}</ul>` : `<p class="lede">None.</p>`}
<h2>Memory (evidence, not permission)</h2>${mem ? `<ul>${mem}</ul>` : `<p class="lede">No similar incidents retrieved.</p>`}
<h2>Attempts</h2>${attempts ? `<ul>${attempts}</ul>` : `<p class="lede">Nothing executed.</p>`}
${canApprove ? approvalForm(i.id, last) : ""}
<p style="margin-top:26px"><a class="btn ghost" href="/app/evidence/${esc(i.id)}">Evidence Passport</a></p>`,
    c,
  );
}

function approvalForm(incidentId: string, proposal: any) {
  return `<h2>Awaiting your decision</h2>
<div class="card"><p style="margin:0 0 10px">The exact action is bound to hash <span class="mono">${esc(String(proposal.payload_hash).slice(0, 20))}…</span>. A changed action needs a new approval.</p>
<form class="inline" method="post" action="/app/incidents/${esc(incidentId)}/approve">
  <input type="hidden" name="proposal_id" value="${esc(proposal.id)}"><input type="hidden" name="payload_hash" value="${esc(proposal.payload_hash)}">
  <button class="btn warn" name="decision" value="approve">Approve</button>
  <button class="btn ghost" name="decision" value="reject">Reject</button>
  <button class="btn ghost" name="decision" value="keep_paused">Keep paused</button>
</form></div>`;
}

export function policiesPage(c: Chrome, rules: any, version: string, handlers: any[]) {
  const rows = handlers
    .map((h) => `<tr><td><b>${esc(h.operation)}</b><div class="mono">${esc(h.id)}</div></td><td>${esc(h.side_effect)}</td><td>${h.idempotent ? "yes" : "no"}</td><td>${h.can_verify ? "yes" : "no"}</td><td class="mono">${esc(h.timeout_ms)}ms</td></tr>`)
    .join("");
  return shell(
    "Policy",
    `<h1>Policy</h1><p class="lede">Version <span class="mono">${esc(version)}</span>. Deterministic and hand-written. Changing it invalidates outstanding approvals.</p>
<pre>${esc(JSON.stringify(rules, null, 2))}</pre>
<h2>Registered handlers</h2>
<table><thead><tr><th>Operation</th><th>Side effect</th><th>Idempotent</th><th>Can verify</th><th>Timeout</th></tr></thead><tbody>${rows}</tbody></table>
<div class="note">Only these can execute. An operation without a handler fails closed.</div>`,
    c,
  );
}

export function keysPage(c: Chrome, keys: any[], freshKey?: string) {
  const rows = keys
    .map((k) => `<tr><td class="mono">${esc(k.prefix)}…</td><td>${esc(k.label ?? "")}</td><td>${when(k.created_at)}</td><td>${k.revoked_at ? pill("blocked") : pill("recovered")}</td>
<td>${k.revoked_at ? "" : `<form class="inline" method="post" action="/app/keys/${esc(k.id)}/revoke"><button class="btn ghost" type="submit">Revoke</button></form>`}</td></tr>`)
    .join("");
  return shell(
    "Keys",
    `<h1>Project keys</h1><p class="lede">Agents authenticate with these. Only a hash is stored, so a key cannot be recovered — issue a new one and revoke the old.</p>
${freshKey ? `<div class="card" style="border-color:var(--accent)"><b style="font-family:monospace;font-size:14px">${esc(freshKey)}</b><span>copy it now — shown once</span></div>` : ""}
<form method="post" action="/app/keys" style="margin:16px 0"><input type="text" name="label" placeholder="label, e.g. laptop-agent" style="max-width:320px">
<button class="btn" type="submit" style="margin-left:8px">Issue key</button></form>
<table><thead><tr><th>Prefix</th><th>Label</th><th>Created</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table>`,
    c,
  );
}

export function evidencePage(c: Chrome, markdown: string, id: string) {
  return shell(
    `Evidence ${id}`,
    `<h1>Evidence Passport</h1><p class="lede">Generated from stored rows. <a href="/app/evidence/${esc(id)}/download">Download Markdown</a> · <a href="/v1/incidents/${esc(id)}/passport">JSON</a></p>
<pre>${esc(markdown)}</pre>`,
    c,
  );
}

export function startPage(opts: { targets: { url: string; label: string; why: string }[]; error?: string; result?: { runToken: string; status: string; decision: string | null } }) {
  const buttons = opts.targets
    .map(
      (t) => `<form method="post" action="/start/try" style="margin:0">
      <input type="hidden" name="url" value="${esc(t.url)}">
      <button class="btn" type="submit" style="width:100%;text-align:left">
        <b>${esc(t.label)}</b><br><span class="mono">${esc(t.url)}</span>
      </button></form>`,
    )
    .join("");
  return shell(
    "Watch a real request",
    `<h1>Watch SCOUT handle a real request</h1>
<p class="lede">Paste a URL or pick one below. SCOUT performs a real HTTPS request, records the run, and when it fails, decides whether recovery is safe. No signup, no token.</p>
<div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(230px,1fr))">${buttons}</div>
<form method="post" action="/start/try" style="margin:18px 0">
  <input type="text" name="url" placeholder="https://your-api.example/health" autocapitalize="off" spellcheck="false">
  <button class="btn ghost" type="submit" style="margin-top:10px">Check this URL</button>
</form>
${opts.error ? `<p class="note" style="border-color:#e2957c;color:#f5c2b2">${esc(opts.error)}</p>` : ""}
<div class="note">Only allowlisted hosts can be re-requested during recovery (<code>SCOUT_READ_HOSTS</code>). A URL outside it is checked once and then refused — visibly, not silently.</div>
<h2>What happens next</h2>
<ul style="color:var(--soft);max-width:62ch">
<li>A 200 completes the run and records it; nothing to repair.</li>
<li>A 403 is <b>blocked</b>: retrying cannot fix permissions.</li>
<li>A 503 is retried with backoff, then escalated to a human instead of looping.</li>
<li>Every outcome gets an Evidence Passport you can read.</li>
</ul>`,
  );
}

export function sharedRunPage(d: { run: any; steps: any[]; incident: any; proposal: any; attempts: any[] }) {
  const rows = d.steps
    .map((s) => `<tr><td class="mono">${s.sequence}</td><td><b>${esc(s.name)}</b></td><td>${pill(s.status)}</td><td class="mono">${esc(String(s.tool ?? ""))}</td></tr>`)
    .join("");
  const attempts = d.attempts.map((a: any) => `<li><span class="mono">${esc(a.kind)}</span> → ${esc(a.result)}${a.detail ? ` — ${esc(a.detail)}` : ""}</li>`).join("");
  return shell(
    "Run result",
    `<h1>Run result</h1>
<dl class="kv">
  <dt>Status</dt><dd>${pill(d.run.status)}</dd>
  <dt>URL</dt><dd class="mono">${esc(d.steps[0]?.evidence?.operation?.service ?? "")}</dd>
  <dt>Started</dt><dd>${when(d.run.started_at)}</dd>
  ${d.incident ? `<dt>Decision</dt><dd>${esc(d.proposal?.outcome ?? "pending")} · ${esc(String(d.incident.status).replace(/_/g, " "))}</dd>` : ""}
</dl>
${d.incident && d.proposal ? `<h2>Why</h2><ul>${(d.proposal.reasons ?? []).map((r: string) => `<li>${esc(r)}</li>`).join("")}</ul>` : `<p class="note">Nothing failed, so there was nothing to recover.</p>`}
<h2>Attempts</h2>${attempts ? `<ul>${attempts}</ul>` : `<p class="lede">No recovery was attempted.</p>`}
<h2>Steps</h2><table><thead><tr><th>#</th><th>Step</th><th>Status</th><th>Service</th></tr></thead><tbody>${rows}</tbody></table>
<div class="note">This page is public and tied to this run only. The full console, other runs and every credential stay behind the operator token.</div>`,
  );
}

export function handlersPage(c: Chrome, configured: any[], builtins: any[], error?: string) {
  const rows = configured
    .map(
      (h) => `<tr><td><b>${esc(h.operation)}</b><div class="mono">${esc(h.description ?? "")}</div></td>
<td>${esc(h.side_effect)} · ${h.idempotent ? "idempotent" : "not idempotent"}</td>
<td class="mono">${esc(new URL(h.execute_url).host)}${esc(new URL(h.execute_url).pathname)}</td>
<td class="mono">${h.verify_url ? `${esc(new URL(h.verify_url).host)}${esc(new URL(h.verify_url).pathname)}` : "—"}</td>
<td><form class="inline" method="post" action="/app/handlers/${esc(h.id)}/delete"><button class="btn ghost" type="submit">Remove</button></form></td></tr>`,
    )
    .join("");
  const built = builtins
    .map((h) => `<tr><td><b>${esc(h.operation)}</b><div class="mono">${esc(h.id)}</div></td><td>${esc(h.side_effect)} · ${h.idempotent ? "idempotent" : "not idempotent"}</td><td class="mono">built in</td><td class="mono">${h.has_verification ? "yes" : "no"}</td><td></td></tr>`)
    .join("");
  return shell(
    "Handlers",
    `<h1>Recovery handlers</h1><p class="lede">SCOUT can only execute what is declared here. That declaration is what the policy engine trusts — not the agent's claim.</p>
${error ? `<p class="note" style="border-color:#e2957c;color:#f5c2b2">${esc(error)}</p>` : ""}
${configured.length ? `<table><thead><tr><th>Operation</th><th>Contract</th><th>Execute</th><th>Verify</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : `<div class="empty">No console handlers yet. Add one below and SCOUT can recover your own operations.</div>`}
<h2>Add a handler</h2>
<form method="post" action="/app/handlers">
  <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(220px,1fr))">
    <label class="mono">operation<br><input type="text" name="operation" placeholder="payments.charge" required autocapitalize="off" spellcheck="false"></label>
    <label class="mono">side effect<br>
      <select name="side_effect" style="width:100%;padding:10px;background:#0c1216;color:var(--ink);border:1px solid var(--line);border-radius:3px">
        <option value="read">read</option><option value="write">write</option><option value="payment">payment</option>
        <option value="message">message</option><option value="destructive">destructive</option><option value="none">none</option>
      </select></label>
    <label class="mono">idempotent<br><select name="idempotent" style="width:100%;padding:10px;background:#0c1216;color:var(--ink);border:1px solid var(--line);border-radius:3px"><option value="false">no</option><option value="true">yes</option></select></label>
  </div>
  <p style="margin:14px 0 4px" class="mono">execute URL (called to perform recovery)</p>
  <input type="text" name="execute_url" placeholder="https://api.example.com/recover" required autocapitalize="off" spellcheck="false">
  <p style="margin:14px 0 4px" class="mono">verify URL (called to check the state — leave empty if it cannot be checked)</p>
  <input type="text" name="verify_url" placeholder="https://api.example.com/charges/{idempotency_key}" autocapitalize="off" spellcheck="false">
  <p style="margin:14px 0 4px" class="mono">verification expects</p>
  <input type="text" name="verify_expect" value='{"status":[200]}' autocapitalize="off" spellcheck="false">
  <p style="margin:14px 0 4px" class="mono">description</p>
  <input type="text" name="description" placeholder="Charge lookup by idempotency key" autocapitalize="off" spellcheck="false">
  <p style="margin:16px 0 0"><button class="btn" type="submit">Add handler</button></p>
</form>
<h2>Built in</h2><table><thead><tr><th>Operation</th><th>Contract</th><th>Source</th><th>Verify</th><th></th></tr></thead><tbody>${built}</tbody></table>
<div class="note">Only <code>https</code> to a public host. Loopback and link-local addresses are refused, and a handler without a verification endpoint can never be auto-retried.</div>`,
    c,
  );
}
