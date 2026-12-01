// Server-rendered console. One visual language: warm paper canvas, soft cards, a floating
// black pill for navigation, big tight headlines with a serif italic accent.
const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Inter+Tight:wght@400;500;600;700&family=Instrument+Serif:ital@0;1&family=JetBrains+Mono:wght@400;500&display=swap');
:root{
  --canvas:#F2F1ED; --surface:#FBFAF7; --sunken:#E9E8E3; --line:#E1E0DA;
  --ink:#141414; --muted:#6E6E67; --faint:#9A9A92;
  --ok:#DDEBD7; --ok-ink:#2C4A2B; --warn:#F6E7C6; --warn-ink:#6B4B12;
  --hold:#F8D6C6; --hold-ink:#6C2F1C; --stop:#DBE3E8; --stop-ink:#2B3C46;
  --sans:'Inter Tight',system-ui,-apple-system,sans-serif; --serif:'Instrument Serif',Georgia,serif;
  --mono:'JetBrains Mono',ui-monospace,monospace; --r:26px; --r-sm:16px;
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--canvas);color:var(--ink);font:16px/1.6 var(--sans);letter-spacing:-.01em}
a{color:inherit;text-decoration:none}
a:hover{opacity:.7}
.wrap{max-width:960px;margin:0 auto;padding:0 22px 90px}

/* nav: floating black pill */
.nav{position:sticky;top:14px;z-index:20;display:flex;justify-content:center;margin:14px 0 8px}
.nav-in{display:flex;align-items:center;gap:6px;background:#111;color:#F6F5F1;border-radius:999px;padding:7px 7px 7px 18px;max-width:min(960px,calc(100vw - 28px));overflow-x:auto;scrollbar-width:none}
.nav-in::-webkit-scrollbar{display:none}
.brand{font-weight:700;letter-spacing:.16em;font-size:13px;white-space:nowrap;margin-right:10px}
.nav a.link{font-size:13.5px;color:#C9C8C2;padding:7px 10px;border-radius:999px;white-space:nowrap}
.nav a.link:hover{color:#fff;opacity:1;background:#1D1D1D}
.nav .spacer{flex:1}
.nav a.cta{background:#F6F5F1;color:#111;border-radius:999px;padding:9px 16px;font-size:13px;font-weight:600;white-space:nowrap}
.nav a.cta:hover{opacity:1;background:#fff}
.subnav{display:flex;gap:7px;flex-wrap:wrap;justify-content:center;margin:12px 0 0}
.subnav .chip{background:var(--surface);color:var(--muted)}
.subnav .chip.on{color:var(--ink);box-shadow:inset 0 0 0 1px #D6D5CE}

/* type */
h1{font-size:clamp(40px,7vw,66px);line-height:.98;letter-spacing:-.035em;font-weight:600;margin:0 0 14px}
h1 .serif{font-family:var(--serif);font-style:italic;font-weight:400;letter-spacing:-.01em}
h2{font-size:clamp(22px,3vw,30px);line-height:1.15;letter-spacing:-.02em;font-weight:600;margin:44px 0 6px}
h2 .serif{font-family:var(--serif);font-style:italic;font-weight:400}
h3{font-size:17px;font-weight:600;letter-spacing:-.01em;margin:0 0 6px}
p{margin:0 0 12px}
.lede{color:var(--muted);font-size:17px;max-width:60ch}
.kicker{font:500 11px/1 var(--mono);letter-spacing:.14em;text-transform:uppercase;color:var(--faint);margin:0 0 14px}
.sectionnote{color:var(--muted);font-size:14px;max-width:58ch;margin:0 0 18px}
.serif-i{font-family:var(--serif);font-style:italic}

/* chips + pills */
.chip{display:inline-flex;align-items:center;gap:7px;background:#fff;border-radius:999px;padding:6px 12px;font-size:12.5px;color:var(--muted);box-shadow:0 1px 0 rgba(0,0,0,.03)}
.chip .dot{width:7px;height:7px;border-radius:50%;background:#7BB661}
.chip.off .dot{background:#C9C8C2}
.pill{display:inline-block;font:500 11px/1 var(--mono);letter-spacing:.06em;text-transform:uppercase;padding:6px 10px;border-radius:999px;background:var(--sunken);color:var(--muted);white-space:nowrap}
.s-recovered,.s-resolved_no_retry{background:var(--ok);color:var(--ok-ink)}
.s-blocked{background:var(--stop);color:var(--stop-ink)}
.s-awaiting_approval{background:var(--hold);color:var(--hold-ink)}
.s-open,.s-assessing,.s-verifying,.s-recovering{background:var(--warn);color:var(--warn-ink)}
.s-failed,.s-recovery_failed{background:#F3D2D2;color:#6B2020}
.s-grouped{background:var(--sunken);color:var(--muted)}
.d-AUTO_RETRY{background:var(--ok);color:var(--ok-ink)}
.d-VERIFY_FIRST{background:var(--warn);color:var(--warn-ink)}
.d-REQUIRE_APPROVAL{background:var(--hold);color:var(--hold-ink)}
.d-BLOCK{background:var(--stop);color:var(--stop-ink)}

/* cards */
.card{background:var(--surface);border-radius:var(--r);padding:26px 26px}
.card + .card{margin-top:12px}
.card.sunken{background:var(--sunken)}
.grid{display:grid;gap:12px}
.g2{grid-template-columns:repeat(auto-fit,minmax(230px,1fr))}
.g3{grid-template-columns:repeat(auto-fit,minmax(190px,1fr))}
.g4{grid-template-columns:repeat(auto-fit,minmax(150px,1fr))}
.stat{background:var(--surface);border-radius:var(--r-sm);padding:18px 18px 16px}
.stat b{display:block;font-size:30px;line-height:1;font-weight:600;letter-spacing:-.03em}
.stat span{display:block;margin-top:8px;font:500 10.5px/1 var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--faint)}

/* steps */
.step{display:grid;grid-template-columns:auto 1fr;gap:18px;background:var(--surface);border-radius:var(--r);padding:26px}
.step .num{width:34px;height:34px;border-radius:50%;background:var(--sunken);display:flex;align-items:center;justify-content:center;font:500 13px/1 var(--mono);color:var(--muted)}

/* buttons */
.btn{display:inline-flex;align-items:center;gap:8px;background:#111;color:#F7F6F2;border:0;border-radius:999px;padding:13px 22px;font:600 14px/1 var(--sans);cursor:pointer}
.btn:hover{opacity:.88}
.btn.ghost{background:transparent;color:var(--ink);box-shadow:inset 0 0 0 1px #D8D7D0}
.btn.ghost:hover{background:#fff;opacity:1}
.btn.hold{background:var(--hold);color:var(--hold-ink)}
.btn.small{padding:9px 14px;font-size:13px}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}

/* tables */
.tablewrap{overflow-x:auto;background:var(--surface);border-radius:var(--r);padding:6px 6px}
table{width:100%;border-collapse:collapse;font-size:14.5px}
th{text-align:left;font:500 10.5px/1 var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--faint);padding:14px 14px;border-bottom:1px solid var(--line);white-space:nowrap}
td{padding:14px 14px;border-bottom:1px solid var(--line);vertical-align:top}
tr:last-child td{border-bottom:0}
td b{font-weight:600}
.mono{font:12px/1.65 var(--mono);color:var(--muted);letter-spacing:0}

/* incident strips */
.strips{display:flex;flex-direction:column;gap:8px}
.strip{display:grid;grid-template-columns:4px 1fr auto;gap:0;background:var(--surface);border-radius:var(--r-sm);overflow:hidden}
.strip:hover{opacity:1;background:#fff}
.strip .bar{background:#D8D7D0}
.strip .bar.AUTO_RETRY{background:#9FCB8C}.strip .bar.VERIFY_FIRST{background:#E8CE7A}
.strip .bar.REQUIRE_APPROVAL{background:#E8A98C}.strip .bar.BLOCK{background:#A9BCC8}
.strip .body{padding:14px 16px;display:flex;flex-direction:column;gap:3px;min-width:0}
.strip .when{padding:14px 16px;font:11px/1.7 var(--mono);color:var(--faint);white-space:nowrap}

/* keys / definitions */
.kv{display:grid;grid-template-columns:190px 1fr;gap:10px 18px;margin:0}
.kv dt{font:500 10.5px/1.9 var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--faint)}
.kv dd{margin:0}

/* forms */
label.f{display:block;margin:0 0 4px;font:500 10.5px/1.8 var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--faint)}
input[type=text],input[type=password],select{width:100%;padding:13px 14px;border:0;border-radius:14px;background:#fff;color:var(--ink);font:14px/1.4 var(--sans);box-shadow:inset 0 0 0 1px var(--line)}
input:focus,select:focus{outline:2px solid #111;outline-offset:1px}
form.stack{display:grid;gap:14px}

/* content blocks */
pre{margin:0;background:var(--sunken);border-radius:var(--r-sm);padding:20px;overflow:auto;font:12px/1.7 var(--mono);color:#2C2C28}
.note{background:var(--sunken);border-radius:var(--r-sm);padding:16px 18px;color:var(--muted);font-size:14px}
.note.err{background:#F7DEDC;color:#6B2020}
.empty{background:var(--surface);border-radius:var(--r);padding:40px 26px;text-align:center;color:var(--muted)}
ul.plain{margin:0;padding-left:18px;color:var(--muted)}
ul.plain li{margin:6px 0}
ul.plain li b{color:var(--ink);font-weight:600}
footer.foot{margin-top:56px;padding-top:22px;border-top:1px solid var(--line);color:var(--faint);font-size:13px;display:flex;gap:14px;flex-wrap:wrap}
.hero{padding:54px 0 10px}
.hero .lede{font-size:18px}
.hero-cta{margin:26px 0 6px}
@media (max-width:640px){
  .wrap{padding:0 16px 70px}
  .nav{top:8px;margin:8px 0 4px}
  .nav-in{padding:6px 6px 6px 14px;gap:2px}
  .nav a.link.opt{display:none}
  .nav a.link{padding:8px 8px;font-size:13px}
  .brand{font-size:12px;margin-right:6px}
  h1{font-size:clamp(34px,9.5vw,46px)}
  h2{font-size:24px;margin-top:34px}
  .card{padding:20px 18px;border-radius:20px}
  .step{padding:20px 18px;gap:14px;border-radius:20px}
  .kv{grid-template-columns:1fr;gap:2px 0}
  .kv dt{margin-top:10px}
  .stat{padding:14px 14px 12px}
  .stat b{font-size:26px}
  .hero{padding:30px 0 6px}
  .strip .when{display:none}
  .g3,.g4{grid-template-columns:repeat(auto-fit,minmax(140px,1fr))}
}
`;

const INTEGRATION_LABEL: Record<string, string> = {
  assessor: "assessment",
  memory: "Pinecone",
  sprite: "Sprite ops",
  issues: "GitHub",
  notifier: "Slack",
  vault: "Box",
};

export interface Chrome {
  email: string;
  integrations: Record<string, boolean>;
}

function nav(c?: Chrome) {
  if (!c) {
    return `<div class="nav"><div class="nav-in">
      <span class="brand">SCOUT</span>
      <a class="link" href="/start">Try it</a>
      <a class="link opt" href="/#how">How it works</a>
      <a class="link opt" href="https://github.com/kaelah971/scout-ops-agent">Source</a>
      <span class="spacer"></span>
      <a class="cta" href="/app">Open console</a>
    </div></div>`;
  }
  return `<div class="nav"><div class="nav-in">
    <span class="brand">SCOUT</span>
    <a class="link" href="/app">Overview</a>
    <a class="link" href="/app/agents">Agents</a>
    <a class="link" href="/app/incidents">Incidents</a>
    <a class="link opt" href="/app/handlers">Handlers</a>
    <a class="link opt" href="/app/connectors">Connectors</a>
    <a class="link opt" href="/app/policies">Policy</a>
    <a class="link opt" href="/app/keys">Keys</a><a class="link opt" href="/app/retention">Retention</a><a class="link opt" href="/app/users">People</a>
    <span class="spacer"></span>
    <a class="cta" href="/logout">Sign out</a>
  </div></div>`;
}

function shell(title: string, body: string, c?: Chrome) {
  const chips = c
    ? `<div class="subnav">${Object.entries(c.integrations)
        .map(([k, on]) => `<span class="chip ${on ? "" : "off"}"><span class="dot"></span>${esc(INTEGRATION_LABEL[k] ?? k)}</span>`)
        .join("")}</div>`
    : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · SCOUT</title>
<meta name="description" content="SCOUT is a reliability layer for AI agents: it decides whether a retry is safe, acts only through registered handlers, and keeps the evidence.">
<style>${CSS}</style></head><body>
${nav(c)}
${chips}
<div class="wrap">${body}</div></body></html>`;
}

const fmt = (ms: number | null) => {
  if (ms === null || ms === undefined) return "—";
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m`;
  return `${(ms / 3_600_000).toFixed(1)}h`;
};

const when = (t: unknown) => (t ? new Date(String(t)).toISOString().slice(5, 16).replace("T", " ") : "—");
const pill = (s: string) => `<span class="pill s-${esc(s)}">${esc(String(s).replace(/_/g, " "))}</span>`;

export function landingPage(opts: { incidents: number; recovered: number; blocked: number; waiting: number; agents: number }) {
  const step = (n: number, t: string, d: string) =>
    `<div class="step"><div class="num">${n}</div><div><h3>${t}</h3><p class="sectionnote" style="margin:0">${d}</p></div></div>`;
  return shell(
    "Reliability for agents",
    `<section class="hero">
  <span class="chip"><span class="dot"></span>Live on a Fly Sprite</span>
  <h1 style="margin-top:18px">SCOUT decides<br>whether a retry is <span class="serif">safe</span>.</h1>
  <p class="lede">A reliability layer that sits beside your agents on <b>Fly Sprites</b>. When a step fails it records what happened, decides with deterministic rules, executes only registered handlers, verifies the result, and keeps the evidence.</p>
  <div class="row hero-cta">
    <a class="btn" href="/start">Watch a real request</a>
    <a class="btn ghost" href="/app">Open the console</a>
  </div>
</section>

<div class="grid g4" style="margin:34px 0 0">
  <div class="stat"><b>${opts.agents}</b><span>agents</span></div>
  <div class="stat"><b>${opts.incidents}</b><span>incidents</span></div>
  <div class="stat"><b>${opts.recovered}</b><span>resolved safely</span></div>
  <div class="stat"><b>${opts.waiting}</b><span>awaiting you</span></div>
</div>

<h2 id="how">How it <span class="serif">works</span></h2>
<p class="sectionnote">Eight steps, one order. Nothing skips the policy.</p>
<div class="grid" style="gap:10px">
  ${step(1, "Record", "Every run and step, persisted before we acknowledge it, deduplicated, secrets redacted.")}
  ${step(2, "Diagnose", "Observed facts kept separate from hypotheses. Fixed rules, no model guessing.")}
  ${step(3, "Decide", "AUTO_RETRY, VERIFY_FIRST, REQUIRE_APPROVAL or BLOCK — from the handler's contract, not the agent's claim.")}
  ${step(4, "Act and verify", "One registered handler, one action id. An independent read decides whether it counts as recovered.")}
</div>

<h2>What it will <span class="serif">not</span> do</h2>
<div class="card" style="margin-top:14px">
  <ul class="plain">
    <li><b>Retry a payment that may already have landed.</b> It checks the ledger first, and does not repeat the charge.</li>
    <li><b>Execute on a model's advice.</b> A model answer, a memory hit, a log line or an error message can only make it more cautious.</li>
    <li><b>Call an incident recovered</b> until an independent verification agrees.</li>
    <li><b>Claim an integration is working</b> when it is not. Unconfigured providers show as off and store <span class="mono">unavailable</span>.</li>
  </ul>
</div>

<footer class="foot">
  <span>Fly Sprites · Postgres on Neon</span>
  <a href="/start">Try it</a>
  <a href="https://github.com/kaelah971/scout-ops-agent">Source</a>
  <a href="/app">Console</a>
</footer>`,
  );
}

export function loginPage(msg?: string) {
  return shell(
    "Sign in",
    `<section class="hero" style="max-width:460px;margin:0 auto;text-align:center">
  <span class="chip"><span class="dot"></span>Operator access</span>
  <h1 style="margin-top:18px;font-size:44px">Sign <span class="serif">in</span></h1>
  <p class="lede" style="margin:0 auto 22px">Paste the operator token from the service environment (<span class="mono">SCOUT_ADMIN_TOKEN</span>).</p>
  <form method="post" action="/login" class="stack" style="text-align:left">
    <div><label class="f" for="token">Operator token</label>
    <input id="token" type="password" name="token" placeholder="ad_…" autocomplete="off" autocapitalize="off" spellcheck="false" required></div>
    <button class="btn" type="submit" style="justify-content:center">Sign in</button>
  </form>
  ${msg ? `<p class="note err" style="margin-top:16px;text-align:left">${esc(msg)}</p>` : ""}
</section>`,
  );
}

export function overviewPage(c: Chrome, d: { counts: Record<string, number>; incidents: any[]; metrics?: any }) {
  const strips = d.incidents
    .map(
      (i) => `<a class="strip" href="/app/incidents/${esc(i.id)}">
      <span class="bar ${esc(i.decision ?? "NONE")}"></span>
      <span class="body"><b>${esc(i.operation ?? i.error_signature)}${i.occurrences > 1 ? ` <span class="pill">×${i.occurrences}</span>` : ""}</b><span class="mono">${esc(i.decision ?? "pending")} · ${esc(String(i.status).replace(/_/g, " "))} · ${esc(i.agent_name ?? "")}</span></span>
      <span class="when">${when(i.created_at)}</span></a>`,
    )
    .join("");
  return shell(
    "Overview",
    `<section class="hero" style="padding-top:34px"><span class="kicker">Console</span>
<h1>What your agents <span class="serif">ran into</span>.</h1>
<p class="lede">Every failure becomes an incident with a decision, an action and a receipt.</p></section>
<div class="grid g4" style="margin:26px 0 0">
  <div class="stat"><b>${d.counts.agents ?? 0}</b><span>agents</span></div>
  <div class="stat"><b>${d.counts.runs ?? 0}</b><span>runs</span></div>
  <div class="stat"><b>${d.counts.active ?? 0}</b><span>active</span></div>
  <div class="stat"><b>${d.counts.waiting ?? 0}</b><span>awaiting you</span></div>
</div>
${d.metrics ? `<h2>Last 7 <span class="serif">days</span></h2>
<div class="grid g4" style="margin-top:14px">
  <div class="stat"><b>${fmt(d.metrics.median_time_to_decision_ms)}</b><span>median time to decision</span></div>
  <div class="stat"><b>${d.metrics.verification_coverage === null ? "—" : d.metrics.verification_coverage + "%"}</b><span>verification coverage</span></div>
  <div class="stat"><b>${d.metrics.duplicates_prevented}</b><span>duplicates prevented</span></div>
  <div class="stat"><b>${d.metrics.blocked}</b><span>blocked</span></div>
  <div class="stat"><b>${d.metrics.approvals.requested}</b><span>approvals · ${fmt(d.metrics.approvals.median_wait_ms)} wait</span></div>
  <div class="stat"><b>${d.metrics.sightings}</b><span>grouped sightings</span></div>
</div>` : ""}
<h2>Recent <span class="serif">incidents</span></h2>
${strips ? `<div class="strips">${strips}</div>` : `<div class="empty">No incidents yet. Send an event with the SDK, or open <a href="/start">the sandbox</a> to watch one happen.</div>`}`,
    c,
  );
}

export function agentsPage(c: Chrome, agents: any[], baseUrl: string) {
  const rows = agents
    .map(
      (a) => `<tr><td><a href="/app/agents/${esc(a.id)}"><b>${esc(a.name)}</b></a><div class="mono">${esc(a.id)}</div></td>
<td>${esc(a.runtime_type)}${a.runtime_ref ? `<div class="mono">${esc(a.runtime_ref)}</div>` : ""}</td>
<td>${pill(a.status)}</td><td class="mono">${when(a.last_seen_at)}</td>
<td class="mono">${a.runs ?? 0} runs · ${a.incidents ?? 0} incidents</td></tr>`,
    )
    .join("");
  return shell(
    "Agents",
    `<section class="hero" style="padding-top:34px"><span class="kicker">Connected</span>
<h1>Agents that <span class="serif">report</span>.</h1>
<p class="lede">A Sprite, a VPS, a laptop, another cloud. The agent needs no inbound port.</p></section>
${agents.length ? `<div class="tablewrap" style="margin-top:26px"><table><thead><tr><th>Agent</th><th>Runtime</th><th>Status</th><th>Last seen</th><th>Activity</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="empty" style="margin-top:26px">No agents yet.</div>`}
<h2>Connect <span class="serif">one</span></h2>
<p class="sectionnote">Create a key under <a href="/app/keys">Keys</a>. The hash is stored; the plaintext is shown once.</p>
<div class="card"><pre>// The SDK is one file with no dependencies: copy sdk/index.ts into your project,
// or import it straight from a checkout.
import { Scout } from "./scout/sdk/index.ts";

const scout = new Scout({
  baseUrl: "${baseUrl}",
  projectKey: process.env.SCOUT_PROJECT_KEY!,
  agentId: "my-agent",
  runtime: { type: "local" },
});

const run = scout.startRun();
await run.step("charge", { name: "payments.charge", side_effect: "payment", idempotent: false, idempotency_key: orderId }, () => charge(orderId));

// Or skip the SDK entirely — one POST:
// curl -X POST ${baseUrl}/v1/events -H "authorization: Bearer $KEY" -H "content-type: application/json" -d '{...}'

// Already emitting OpenTelemetry? Point the exporter at ${baseUrl}/v1/otlp</pre></div>`,
    c,
  );
}

export function agentPage(c: Chrome, agent: any, runs: any[], incidents: any[]) {
  const runRows = runs
    .map((r) => `<tr><td><a href="/app/runs/${esc(r.id)}"><b>${esc(r.external_run_id)}</b></a></td><td>${pill(r.status)}</td><td class="mono">${when(r.started_at)}</td><td class="mono">${r.steps ?? 0} steps</td></tr>`)
    .join("");
  const incRows = incidents
    .map((i) => `<tr><td><a href="/app/incidents/${esc(i.id)}"><b>${esc(String(i.error_signature).split(":")[0])}</b></a></td><td>${esc(i.decision ?? "—")}</td><td>${pill(i.status)}</td><td class="mono">${when(i.created_at)}</td></tr>`)
    .join("");
  return shell(
    agent.name,
    `<section class="hero" style="padding-top:34px"><span class="kicker">Agent</span>
<h1>${esc(agent.name)}</h1>
<dl class="kv" style="margin-top:16px">
  <dt>Agent id</dt><dd class="mono">${esc(agent.id)}</dd>
  <dt>Runtime</dt><dd>${esc(agent.runtime_type)}${agent.runtime_ref ? ` · <span class="mono">${esc(agent.runtime_ref)}</span>` : ""}</dd>
  <dt>Status</dt><dd>${pill(agent.status)}</dd>
  <dt>Last seen</dt><dd class="mono">${when(agent.last_seen_at)}</dd>
</dl></section>
<h2>Runs</h2>
${runs.length ? `<div class="tablewrap"><table><thead><tr><th>Run</th><th>Status</th><th>Started</th><th></th></tr></thead><tbody>${runRows}</tbody></table></div>` : `<div class="empty">No runs yet.</div>`}
<h2>Incidents</h2>
${incidents.length ? `<div class="tablewrap"><table><thead><tr><th>Operation</th><th>Decision</th><th>Status</th><th>Opened</th></tr></thead><tbody>${incRows}</tbody></table></div>` : `<div class="empty">Nothing has failed for this agent. That is allowed.</div>`}`,
    c,
  );
}

export function connectorsPage(c: Chrome, rows: any[], note?: string) {
  const body = rows
    .map(
      (r) => `<tr><td><b>${esc(r.provider)}</b></td><td>${r.connected ? `<span class="pill s-recovered">connected</span>` : `<span class="pill">not connected</span>`}</td>
<td class="mono">${esc(r.account ?? "—")}</td><td>${esc(r.usedFor ?? "—")}</td></tr>`,
    )
    .join("");
  return shell(
    "Connectors",
    `<section class="hero" style="padding-top:34px"><span class="kicker">Credentials</span>
<h1>Connectors, read from the <span class="serif">gateway</span>.</h1>
<p class="lede">Credentials live in the connector, not in this process. This page asks the gateway what exists, so it cannot claim one that is not there.</p></section>
${note ? `<p class="note err">${esc(note)}</p>` : ""}
${rows.length ? `<div class="tablewrap" style="margin-top:26px"><table><thead><tr><th>Provider</th><th>State</th><th>Account</th><th>Used for</th></tr></thead><tbody>${body}</tbody></table></div>` : `<div class="empty">The gateway returned nothing.</div>`}
<div class="note" style="margin-top:14px">SCOUT uses <b>Pinecone</b> for incident memory, <b>GitHub</b> for tickets, <b>Neon</b> for the system of record and <b>Box</b> for passports. Anything else is available but unused, and says so.</div>`,
    c,
  );
}

export function incidentsPage(c: Chrome, incidents: any[], filter?: string) {
  const rows = incidents
    .map(
      (i) => `<tr><td><a href="/app/incidents/${esc(i.id)}"><b>${esc(i.operation ?? i.error_signature)}</b>${i.occurrences > 1 ? ` <span class="pill">×${i.occurrences}</span>` : ""}</a><div class="mono">${esc(i.error_signature)}</div></td>
<td>${esc(i.decision ?? "—")}</td><td>${pill(i.status)}</td><td>${esc(i.agent_name ?? "")}</td><td class="mono">${when(i.created_at)}</td></tr>`,
    )
    .join("");
  const tabs = ["all", "awaiting_approval", "blocked", "recovered", "resolved_no_retry"]
    .map((f) => `<a class="chip ${filter === f ? "on" : ""}" href="/app/incidents?status=${f}" style="${filter === f ? "color:var(--ink)" : ""}">${f.replace(/_/g, " ")}</a>`)
    .join("");
  return shell(
    "Incidents",
    `<section class="hero" style="padding-top:34px"><span class="kicker">Recorded</span>
<h1>One row per <span class="serif">decision</span>.</h1>
<p class="lede">Every failure that reached the policy, with what it decided and why.</p></section>
<div class="row" style="margin:24px 0 16px">${tabs}</div>
${incidents.length ? `<div class="tablewrap"><table><thead><tr><th>Operation</th><th>Decision</th><th>Status</th><th>Agent</th><th>Opened</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="empty">Nothing here.</div>`}`,
    c,
  );
}

export function runPage(c: Chrome, run: any, steps: any[]) {
  const rows = steps
    .map((s) => `<tr><td class="mono">${s.sequence}</td><td><b>${esc(s.name)}</b></td><td>${pill(s.status)}</td><td class="mono">${when(s.started_at)}</td><td class="mono">${esc(s.tool ?? "")}</td></tr>`)
    .join("");
  return shell(
    `Run ${run.external_run_id}`,
    `<section class="hero" style="padding-top:34px"><span class="kicker">Run</span>
<h1 class="mono" style="font-size:34px;letter-spacing:-.02em">${esc(run.external_run_id)}</h1>
<dl class="kv" style="margin-top:16px">
  <dt>Agent</dt><dd>${esc(run.agent_name)}</dd>
  <dt>Status</dt><dd>${pill(run.status)}</dd>
  <dt>Started</dt><dd class="mono">${when(run.started_at)}</dd>
  <dt>Ended</dt><dd class="mono">${when(run.ended_at)}</dd>
</dl></section>
<h2>Steps</h2>
<div class="tablewrap"><table><thead><tr><th>#</th><th>Step</th><th>Status</th><th>Started</th><th>Tool</th></tr></thead><tbody>${rows}</tbody></table></div>`,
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
  const assess = (d.assessments as any[])
    .map((a) => `<li>${esc(a.provider)}: ${esc(a.status)}${a.confidence != null ? ` · confidence ${a.confidence}` : ""}${a.note ? ` — ${esc(a.note)}` : ""}</li>`)
    .join("");
  const attempts = (d.attempts as any[])
    .map((a) => `<li><span class="mono">${esc(a.kind)}</span> → ${esc(a.result)}${a.detail ? ` — ${esc(a.detail)}` : ""}</li>`)
    .join("");
  const canApprove = last && last.status === "awaiting_approval";
  return shell(
    `Incident ${i.id}`,
    `<section class="hero" style="padding-top:34px">
  <span class="kicker">Incident</span>
  <h1 style="font-size:clamp(30px,4.4vw,44px)">${esc(ev.operation?.name ?? i.error_signature)}</h1>
  <div class="row" style="margin-top:8px">${pill(i.status)}<span class="pill d-${esc(last?.outcome ?? "NONE")}">${esc(last?.outcome ?? "pending")}</span><span class="pill">risk ${esc(last?.risk ?? "—")}</span></div>
</section>

<div class="card" style="margin-top:22px"><dl class="kv">
  <dt>Agent</dt><dd>${esc(i.agent_name)} · <a href="/app/runs/${esc(i.run_id)}">run ${esc(i.external_run_id)}</a></dd>
  <dt>Error</dt><dd>${esc(ev.error?.class ?? "unknown")}${ev.error?.http_status ? ` (HTTP ${ev.error.http_status})` : ""}</dd>
  <dt>Side effect</dt><dd>${esc(ev.operation?.side_effect ?? "?")} · ${ev.operation?.idempotent ? "idempotent" : "not idempotent"}</dd>
  <dt>Opened</dt><dd class="mono">${when(i.created_at)}${i.occurrences > 1 ? ` · <b>${i.occurrences} sightings</b> of the same failure${i.last_seen_at ? `, last at ${when(i.last_seen_at)}` : ""}` : ""}</dd>
  ${i.issue_url ? `<dt>Ticket</dt><dd><a href="${esc(i.issue_url)}">${esc(i.issue_url)}</a></dd>` : ""}
</dl></div>

${i.diagnosis ? `<h2>Diagnosis</h2><div class="card"><ul class="plain">
  ${(i.diagnosis.observed_facts ?? []).map((f: string) => `<li><b>Observed:</b> ${esc(f)}</li>`).join("")}
  ${(i.diagnosis.hypotheses ?? []).map((h: string) => `<li><b>Hypothesis:</b> ${esc(h)}</li>`).join("")}
</ul></div>` : ""}

<h2>Why this decision</h2>
<div class="card">${reasons ? `<ul class="plain">${reasons}</ul>` : `<p class="sectionnote" style="margin:0">No proposal yet.</p>`}</div>

<h2>Assessment <span class="serif">(advisory)</span></h2>
<div class="card">${assess ? `<ul class="plain">${assess}</ul>` : `<p class="sectionnote" style="margin:0">None.</p>`}</div>

<h2>Memory <span class="serif">(evidence, not permission)</span></h2>
<div class="card">${mem ? `<ul class="plain">${mem}</ul>` : `<p class="sectionnote" style="margin:0">No similar incidents retrieved.</p>`}</div>

<h2>Attempts</h2>
<div class="card">${attempts ? `<ul class="plain">${attempts}</ul>` : `<p class="sectionnote" style="margin:0">Nothing executed.</p>`}</div>

${canApprove ? approvalForm(i.id, last) : ""}

<div class="row" style="margin-top:26px">
  <a class="btn ghost" href="/app/evidence/${esc(i.id)}">Evidence Passport</a>
  <a class="btn ghost" href="/v1/incidents/${esc(i.id)}/passport">JSON</a>
  <form class="inline" method="post" action="/app/incidents/${esc(i.id)}/erase" onsubmit="return confirm('Erase this incident and its vector? The audit keeps only a tombstone.')">
    <button class="btn ghost" type="submit">Erase</button>
  </form>
</div>`,
    c,
  );
}

function approvalForm(incidentId: string, proposal: any) {
  return `<h2>Awaiting <span class="serif">your decision</span></h2>
<div class="card sunken">
  <p class="sectionnote">Bound to hash <span class="mono">${esc(String(proposal.payload_hash).slice(0, 20))}…</span>. A changed action needs a new approval.</p>
  <form class="inline" method="post" action="/app/incidents/${esc(incidentId)}/approve">
    <input type="hidden" name="proposal_id" value="${esc(proposal.id)}">
    <input type="hidden" name="payload_hash" value="${esc(proposal.payload_hash)}">
    <div class="row">
      <button class="btn hold" name="decision" value="approve">Approve</button>
      <button class="btn ghost" name="decision" value="reject">Reject</button>
      <button class="btn ghost" name="decision" value="keep_paused">Keep paused</button>
    </div>
  </form>
</div>`;
}

export function policiesPage(
  c: Chrome,
  rules: any,
  version: string,
  handlers: any[],
  sim?: { result?: any; error?: string },
  draft?: string,
  history: any[] = [],
  me?: any,
) {
  const rows = handlers
    .map(
      (h) => `<tr><td><b>${esc(h.operation)}</b><div class="mono">${esc(h.id)}</div></td><td>${esc(h.side_effect)}</td>
<td>${h.idempotent ? "yes" : "no"}</td><td>${h.can_verify ? "yes" : "no"}</td><td class="mono">${esc(h.timeout_ms)}ms</td></tr>`,
    )
    .join("");

  const r = sim?.result;
  const summary = r
    ? `<div class="grid g4" style="margin:18px 0 0">
        <div class="stat"><b>${r.evaluated}</b><span>replayed</span></div>
        <div class="stat"><b>${r.changed}</b><span>would change</span></div>
        <div class="stat"><b>${r.looser}</b><span>looser</span></div>
        <div class="stat"><b>${r.stricter}</b><span>stricter</span></div>
      </div>
      ${r.skipped_missing_handler ? `<p class="sectionnote" style="margin-top:12px">${r.skipped_missing_handler} incident(s) skipped: their handler is no longer registered, so the contract the policy would read is unknown.</p>` : ""}`
    : "";

  const changeRows = (r?.changes ?? [])
    .map(
      (x: any) => `<tr><td><b>${esc(x.operation)}</b><div class="mono">${esc(x.record)}</div></td>
<td>${esc(x.recorded ?? "—")} → <b>${esc(x.simulated)}</b></td>
<td><span class="pill ${x.direction === "looser" ? "s-failed" : "s-recovered"}">${esc(x.direction)}</span></td>
<td class="sectionnote" style="margin:0">${esc(x.why)}</td></tr>`,
    )
    .join("");

  const resultBlock = r
    ? `${summary}
      <h2>What would change</h2>
      ${r.changed ? `<div class="tablewrap"><table><thead><tr><th>Operation</th><th>Recorded → simulated</th><th>Direction</th><th>Why</th></tr></thead><tbody>${changeRows}</tbody></table></div>`
        : `<div class="empty">Nothing would change. This rule set reproduces every recorded decision.</div>`}`
    : "";

  return shell(
    "Policy",
    `<section class="hero" style="padding-top:34px"><span class="kicker">Rules · version ${esc(version)}</span>
<h1>Deterministic, <span class="serif">hand-written</span>.</h1>
<p class="lede">A model, a memory hit or an error message can make this engine more cautious. None of them can authorise an action.</p></section>

<h2>Simulate a change</h2>
<p class="sectionnote">The policy is a pure function, so a proposed rule set can be replayed against every incident on record. Each incident is replayed as a <b>first decision</b> — no attempts spent, compared with the policy's initial verdict. Later proposals are escalations, not rule outcomes. This is the difference between editing rules and guessing at them.</p>
<div class="card">
  <form method="post" action="/app/policies/simulate" class="stack">
    <div><label class="f" for="rules">Rules (JSON)</label>
    <textarea id="rules" name="rules" spellcheck="false" style="width:100%;min-height:190px;padding:14px;border-radius:14px;border:0;background:#fff;color:var(--ink);font:12.5px/1.7 var(--mono);box-shadow:inset 0 0 0 1px var(--line)">${esc(draft ?? JSON.stringify(rules, null, 2))}</textarea></div>
    <div><button class="btn" type="submit">Replay against history</button></div>
  </form>
  ${sim?.error ? `<p class="note err" style="margin-top:14px">${esc(sim.error)}</p>` : ""}
</div>
${resultBlock}

${me ? `<h2>Publish a change</h2>
<p class="sectionnote">Saving creates a new version, attributes it to you, and invalidates any approval granted under the old rules. The old version stays in the history and can be restored.</p>
<div class="card"><form method="post" action="/app/policies/publish" class="stack">
  <div><label class="f" for="pub">Rules (JSON)</label>
  <textarea id="pub" name="rules" spellcheck="false" style="width:100%;min-height:150px;padding:14px;border-radius:14px;border:0;background:#fff;color:var(--ink);font:12.5px/1.7 var(--mono);box-shadow:inset 0 0 0 1px var(--line)">${esc(draft ?? JSON.stringify(rules, null, 2))}</textarea></div>
  <div><label class="f" for="note">Note</label><input id="note" type="text" name="note" placeholder="why this change" spellcheck="false"></div>
  <div><button class="btn" type="submit">Publish as a new version</button></div>
</form></div>` : `<p class="sectionnote">Only an owner can change the rules. You can still run a simulation.</p>`}

<h2>Version history</h2>
${history.length > 1 ? `<div class="tablewrap"><table><thead><tr><th>Version</th><th>Rules</th><th>By</th><th>When</th><th></th></tr></thead><tbody>
${history.map((h) => `<tr><td><b>${esc(h.version)}</b>${h.active ? ` <span class="pill s-recovered">active</span>` : ""}<div class="mono">${esc(h.note ?? "")}</div></td>
<td class="mono">retries ${esc(h.rules.max_auto_retries)} · conf ${esc(h.rules.min_confidence_for_auto)} · high ${esc((h.rules.high_risk_side_effects ?? []).join(","))}</td>
<td class="mono">${esc(h.created_by ?? "")}</td><td class="mono">${when(h.created_at)}</td>
<td>${!h.active && me ? `<form class="inline" method="post" action="/app/policies/${esc(h.version)}/activate"><button class="btn ghost small" type="submit">Restore</button></form>` : ""}</td></tr>`).join("")}
</tbody></table></div>` : `<div class="empty">One version so far. Publishing creates the second.</div>`}

<h2>Current rules</h2>
<div class="card"><pre>${esc(JSON.stringify(rules, null, 2))}</pre></div>

<h2>Registered handlers</h2>
<p class="sectionnote">Only these can execute. An operation without one fails closed.</p>
<div class="tablewrap"><table><thead><tr><th>Operation</th><th>Side effect</th><th>Idempotent</th><th>Can verify</th><th>Timeout</th></tr></thead><tbody>${rows}</tbody></table></div>`,
    c,
  );
}

export function keysPage(c: Chrome, keys: any[], freshKey?: string) {
  const rows = keys
    .map(
      (k) => `<tr><td class="mono">${esc(k.prefix)}…</td><td>${esc(k.label ?? "")}</td><td class="mono">${when(k.created_at)}</td>
<td>${k.revoked_at ? pill("blocked") : pill("recovered")}</td>
<td>${k.revoked_at ? "" : `<form class="inline" method="post" action="/app/keys/${esc(k.id)}/revoke"><button class="btn ghost small" type="submit">Revoke</button></form>`}</td></tr>`,
    )
    .join("");
  return shell(
    "Keys",
    `<section class="hero" style="padding-top:34px"><span class="kicker">Project keys</span>
<h1>Shown <span class="serif">once</span>.</h1>
<p class="lede">Agents authenticate with these. Only a hash is stored, so a lost key is replaced, never recovered.</p></section>
${freshKey ? `<div class="card sunken" style="margin-top:22px"><div class="kicker">Copy it now</div><pre style="background:#fff">${esc(freshKey)}</pre></div>` : ""}
<div class="card" style="margin-top:22px"><form method="post" action="/app/keys" class="row">
  <input type="text" name="label" placeholder="label, e.g. laptop-agent" style="max-width:320px" autocapitalize="off">
  <button class="btn" type="submit">Issue key</button>
</form></div>
<h2>Issued</h2>
<div class="tablewrap"><table><thead><tr><th>Prefix</th><th>Label</th><th>Created</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`,
    c,
  );
}

export function evidencePage(c: Chrome, markdown: string, id: string) {
  return shell(
    `Evidence ${id}`,
    `<section class="hero" style="padding-top:34px"><span class="kicker">Evidence Passport</span>
<h1 style="font-size:clamp(30px,4.4vw,44px)">The <span class="serif">record</span>.</h1>
<p class="lede">Generated from stored rows. Nothing is reconstructed.</p>
<div class="row" style="margin-top:18px">
  <a class="btn" href="/app/evidence/${esc(id)}/download">Download Markdown</a>
  <a class="btn ghost" href="/v1/incidents/${esc(id)}/passport">JSON</a>
</div></section>
<div class="card" style="margin-top:24px"><pre>${esc(markdown)}</pre></div>`,
    c,
  );
}

export function startPage(opts: { targets: { url: string; label: string; why: string }[]; error?: string }) {
  const choices = opts.targets
    .map(
      (t) => `<form method="post" action="/start/try" style="margin:0">
      <input type="hidden" name="url" value="${esc(t.url)}">
      <button class="card" type="submit" style="width:100%;text-align:left;border:0;cursor:pointer">
        <div class="kicker">${esc(t.why)}</div>
        <h3>${esc(t.label)}</h3>
        <div class="mono">${esc(t.url)}</div>
      </button></form>`,
    )
    .join("");
  return shell(
    "Watch a real request",
    `<section class="hero">
  <span class="chip"><span class="dot"></span>No signup · real requests</span>
  <h1 style="margin-top:18px">Watch SCOUT handle<br>a real <span class="serif">failure</span>.</h1>
  <p class="lede">Pick an endpoint. SCOUT performs a real HTTPS request, records the run, and when it fails decides whether recovery is safe — then shows you the receipt.</p>
</section>
<div class="grid g3" style="margin-top:26px">${choices}</div>
<form method="post" action="/start/try" class="card" style="margin-top:12px">
  <label class="f" for="u">Or paste an https URL</label>
  <div class="row"><input id="u" type="text" name="url" placeholder="https://your-api.example/health" autocapitalize="off" spellcheck="false" style="flex:1;min-width:220px">
  <button class="btn" type="submit">Check it</button></div>
</form>
${opts.error ? `<p class="note err" style="margin-top:12px">${esc(opts.error)}</p>` : ""}
<h2>What you'll <span class="serif">see</span></h2>
<div class="grid g3">
  <div class="card"><h3>200</h3><p class="sectionnote" style="margin:0">Run completes and is recorded. Nothing to repair.</p></div>
  <div class="card"><h3>403</h3><p class="sectionnote" style="margin:0">Blocked, with zero attempts. Retrying cannot fix permissions.</p></div>
  <div class="card"><h3>503</h3><p class="sectionnote" style="margin:0">Retried for real, then escalated to a human instead of looping.</p></div>
</div>
<p class="sectionnote" style="margin-top:16px">Only allowlisted hosts can be re-requested during recovery (<span class="mono">SCOUT_READ_HOSTS</span>). Anything else is checked once and then refused — visibly, not silently.</p>`,
  );
}

export function sharedRunPage(d: { run: any; steps: any[]; incident: any; proposal: any; attempts: any[] }) {
  const rows = d.steps
    .map((s) => `<tr><td class="mono">${s.sequence}</td><td><b>${esc(s.name)}</b></td><td>${pill(s.status)}</td><td class="mono">${esc(String(s.tool ?? ""))}</td></tr>`)
    .join("");
  const attempts = d.attempts
    .map((a: any) => `<li><span class="mono">${esc(a.kind)}</span> → ${esc(a.result)}${a.detail ? ` — ${esc(a.detail)}` : ""}</li>`)
    .join("");
  return shell(
    "Run result",
    `<section class="hero" style="padding-top:34px">
  <span class="kicker">Result</span>
  <h1 style="font-size:clamp(30px,4.6vw,46px)">${d.incident ? esc(d.proposal?.outcome ?? "pending") : "Completed"}<span class="serif">${d.incident ? "." : ""}</span></h1>
  <div class="row" style="margin-top:10px">${pill(d.run.status)}${d.incident ? pill(d.incident.status) : ""}<span class="mono">${esc(d.steps[0]?.evidence?.operation?.service ?? "")}</span></div>
</section>
${d.incident && d.proposal ? `<h2>Why</h2><div class="card"><ul class="plain">${(d.proposal.reasons ?? []).map((r: string) => `<li>${esc(r)}</li>`).join("")}</ul></div>` : `<p class="note" style="margin-top:20px">Nothing failed, so there was nothing to recover.</p>`}
<h2>Attempts</h2>
<div class="card">${attempts ? `<ul class="plain">${attempts}</ul>` : `<p class="sectionnote" style="margin:0">No recovery was attempted.</p>`}</div>
<h2>Steps</h2>
<div class="tablewrap"><table><thead><tr><th>#</th><th>Step</th><th>Status</th><th>Service</th></tr></thead><tbody>${rows}</tbody></table></div>
<p class="sectionnote" style="margin-top:18px">This page is public and tied to this run only. The console, other runs and every credential stay behind the operator token.</p>`,
  );
}

export function handlersPage(
  c: Chrome,
  configured: any[],
  builtins: any[],
  error?: string,
  test?: { id: string; result?: { state: string; detail: string; ms: number }; error?: string },
) {
  const rows = configured
    .map((h) => {
      const ex = new URL(h.execute_url);
      const ve = h.verify_url ? new URL(h.verify_url) : null;
      const marked = test?.id === h.id ? test : undefined;
      const badge = marked
        ? marked.error
          ? `<div class="note err" style="margin-top:8px">${esc(marked.error)}</div>`
          : marked.result
            ? `<div class="note" style="margin-top:8px;border-left:2px solid ${marked.result.state === "completed" ? "#6fa563" : "#e2957c"}">
                 <b>${esc(marked.result.state)}</b> · ${esc(marked.result.ms)}ms · ${esc(marked.result.detail)}
               </div>`
            : ""
        : "";
      return `<tr><td><b>${esc(h.operation)}</b><div class="mono">${esc(h.description ?? "")}</div></td>
<td>${esc(h.side_effect)} · ${h.idempotent ? "idempotent" : "not idempotent"}</td>
<td class="mono">${esc(h.execute_method)} ${esc(ex.host)}${esc(ex.pathname)}<div class="mono" style="opacity:.6">{operation, idempotency_key, args}</div></td>
<td class="mono">${ve ? `${esc(ve.host)}${esc(ve.pathname)}` : "—"}</td>
<td><div class="row">
  <form class="inline" method="post" action="/app/handlers/${esc(h.id)}/test"><button class="btn ghost small" type="submit">Test verify</button></form>
  <form class="inline" method="post" action="/app/handlers/${esc(h.id)}/delete"><button class="btn ghost small" type="submit">Remove</button></form>
</div>${badge}</td></tr>`;
    })
    .join("");
  const built = builtins
    .map(
      (h) => `<tr><td><b>${esc(h.operation)}</b><div class="mono">${esc(h.id)}</div></td><td>${esc(h.side_effect)} · ${h.idempotent ? "idempotent" : "not idempotent"}</td><td class="mono">built in</td><td>${h.has_verification ? "yes" : "no"}</td></tr>`,
    )
    .join("");
  return shell(
    "Handlers",
    `<section class="hero" style="padding-top:34px"><span class="kicker">Execution surface</span>
<h1>What SCOUT is <span class="serif">allowed</span> to do.</h1>
<p class="lede">Declare an operation's contract here and SCOUT can recover it. That declaration is what the policy trusts — not the agent's claim.</p></section>
${error ? `<p class="note err" style="margin-top:18px">${esc(error)}</p>` : ""}
${configured.length ? `<div class="tablewrap" style="margin-top:22px"><table><thead><tr><th>Operation</th><th>Contract</th><th>Execute (preview only)</th><th>Verify</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="empty" style="margin-top:22px">No console handlers yet. Add one below and SCOUT can recover your own operations.</div>`}
<p class="sectionnote" style="margin-top:12px"><b>Test verify</b> calls your verification URL with a synthetic idempotency key and reports the real response. It never calls the execute URL — recovery requests are shown, not fired.</p>

<h2>Add a <span class="serif">handler</span></h2>
<div class="card"><form method="post" action="/app/handlers" class="stack">
  <div class="grid g3">
    <div><label class="f" for="op">Operation</label><input id="op" type="text" name="operation" placeholder="payments.charge" required autocapitalize="off" spellcheck="false"></div>
    <div><label class="f" for="se">Side effect</label><select id="se" name="side_effect">
      <option value="read">read</option><option value="write">write</option><option value="payment">payment</option>
      <option value="message">message</option><option value="destructive">destructive</option><option value="none">none</option></select></div>
    <div><label class="f" for="idem">Idempotent</label><select id="idem" name="idempotent"><option value="false">no</option><option value="true">yes</option></select></div>
  </div>
  <div><label class="f" for="ex">Execute URL (called only after policy allows)</label><input id="ex" type="text" name="execute_url" placeholder="https://api.example.com/recover" required autocapitalize="off" spellcheck="false"></div>
  <div><label class="f" for="ve">Verify URL (leave empty if the state cannot be checked)</label><input id="ve" type="text" name="verify_url" placeholder="https://api.example.com/charges/{idempotency_key}" autocapitalize="off" spellcheck="false"></div>
  <div class="grid g2">
    <div><label class="f" for="ve2">Verification expects</label><input id="ve2" type="text" name="verify_expect" value='{"status":[200]}' autocapitalize="off" spellcheck="false"></div>
    <div><label class="f" for="de">Description</label><input id="de" type="text" name="description" placeholder="Charge lookup by idempotency key" spellcheck="false"></div>
  </div>
  <div><button class="btn" type="submit">Add handler</button></div>
</form></div>

<h2>Built <span class="serif">in</span></h2>
<div class="tablewrap"><table><thead><tr><th>Operation</th><th>Contract</th><th>Source</th><th>Verify</th></tr></thead><tbody>${built}</tbody></table></div>
<p class="sectionnote" style="margin-top:14px">Only <span class="mono">https</span> to a public host. Loopback and link-local addresses are refused, and a handler with no verification endpoint can never be auto-retried.</p>`,
    c,
  );
}

export function retentionPage(c: Chrome, plan: any, result?: { applied: boolean; deleted: any; memory: any; cutoff: string } | null, error?: string) {
  const r = result && typeof result === "object" ? result : null;
  return shell(
    "Retention",
    `<section class="hero" style="padding-top:34px"><span class="kicker">Data lifecycle</span>
<h1>Old evidence, <span class="serif">removed</span>.</h1>
<p class="lede">Telemetry older than the window is deleted from Postgres, and the matching vectors are deleted from Pinecone. An incident deleted here is deleted there — memory cannot outlive the record.</p></section>
${error ? `<p class="note err" style="margin-top:16px">${esc(error)}</p>` : ""}
<div class="grid g3" style="margin-top:24px">
  <div class="stat"><b>${plan.events}</b><span>events older than ${plan.days}d</span></div>
  <div class="stat"><b>${plan.incidents}</b><span>incidents</span></div>
  <div class="stat"><b>${plan.runs}</b><span>runs</span></div>
</div>
<p class="sectionnote" style="margin-top:12px">Cutoff ${esc(plan.cutoff.slice(0, 19).replace("T", " "))} UTC${plan.oldest ? ` · oldest incident ${esc(String(plan.oldest).slice(0, 10))}` : ""}.</p>
<div class="card" style="margin-top:18px"><form method="post" action="/app/retention" class="row" style="align-items:flex-end">
  <div><label class="f" for="days">Keep days</label><input id="days" type="text" name="days" value="${esc(plan.days)}" style="max-width:120px"></div>
  <div><label class="f" for="mode">Mode</label><select id="mode" name="mode" style="min-width:200px">
    <option value="dry">Dry run (count only)</option>
    <option value="apply">Delete for real</option>
  </select></div>
  <div><button class="btn" type="submit">Run retention</button></div>
</form></div>
${r ? `<h2>Result</h2><div class="card">
  <p class="sectionnote" style="margin:0 0 10px">${r.applied ? "Applied." : "Dry run — nothing was deleted."} Cutoff ${esc(String(r.cutoff).slice(0, 19).replace("T", " "))}.</p>
  <dl class="kv">
    <dt>Events</dt><dd>${r.deleted.events}</dd>
    <dt>Incidents</dt><dd>${r.deleted.incidents}</dd>
    <dt>Runs</dt><dd>${r.deleted.runs}</dd>
    <dt>Vectors</dt><dd>${esc(r.memory.status)}${r.memory.ids ? ` · ${r.memory.ids} requested` : ""}</dd>
  </dl></div>` : ""}
<h2>Erase one incident</h2>
<p class="sectionnote">Every incident page has an <b>Erase</b> action: it deletes the incident, its proposals, attempts and assessments, drops its vector, and leaves an append-only audit tombstone with counts — not content.</p>`,
    c,
  );
}

export function usersPage(c: Chrome, users: any[], me: any, freshToken?: string, error?: string) {
  const rows = users
    .map(
      (u) => `<tr><td><b>${esc(u.email)}</b><div class="mono">${esc(u.name ?? "")}</div></td>
<td><span class="pill ${u.role === "owner" ? "s-recovered" : ""}">${esc(u.role)}</span></td>
<td class="mono">${when(u.last_seen_at)}</td>
<td>${u.disabled ? `<span class="pill s-failed">disabled</span>` : u.role === "owner" ? "" : `<form class="inline" method="post" action="/app/users/${esc(u.id)}/disable"><button class="btn ghost small" type="submit">Disable</button></form>`}</td></tr>`,
    )
    .join("");
  return shell(
    "People",
    `<section class="hero" style="padding-top:34px"><span class="kicker">Access</span>
<h1>Who can <span class="serif">approve</span>.</h1>
<p class="lede">Everyone signs in with their own token, so an approval carries a name. Roles: <b>owner</b> changes who exists and what is deleted, <b>member</b> can approve and test handlers, <b>viewer</b> reads.</p></section>
${error ? `<p class="note err" style="margin-top:16px">${esc(error)}</p>` : ""}
${freshToken ? `<div class="card sunken" style="margin-top:18px"><div class="kicker">Token for the new person</div><pre style="background:#fff;margin-top:8px">${esc(freshToken)}</pre><p class="sectionnote" style="margin:10px 0 0">Shown once. They paste it at <span class="mono">/login</span>.</p></div>` : ""}
<div class="tablewrap" style="margin-top:20px"><table><thead><tr><th>Person</th><th>Role</th><th>Last seen</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
<h2>Add a <span class="serif">person</span></h2>
<div class="card"><form method="post" action="/app/users" class="row" style="align-items:flex-end">
  <div style="flex:1;min-width:220px"><label class="f" for="email">Email</label><input id="email" type="text" name="email" placeholder="teammate@example.com" autocapitalize="off" spellcheck="false" required></div>
  <div><label class="f" for="name">Name</label><input id="name" type="text" name="name" placeholder="optional" style="max-width:180px"></div>
  <div><label class="f" for="role">Role</label><select id="role" name="role" style="min-width:140px"><option value="member">member</option><option value="viewer">viewer</option><option value="owner">owner</option></select></div>
  <div><button class="btn" type="submit">Create person</button></div>
</form></div>
<p class="sectionnote" style="margin-top:14px">You are signed in as <b>${esc(me.email)}</b> (${esc(me.role)}).</p>`,
    c,
  );
}
