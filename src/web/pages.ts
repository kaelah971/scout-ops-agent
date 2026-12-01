// Server-rendered console. One visual language: warm paper canvas, soft cards, a floating
// black pill for navigation, big tight headlines with a serif italic accent.
const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Inter+Tight:wght@400;500;600;700&family=Instrument+Serif:ital@0;1&family=JetBrains+Mono:wght@400;500&display=swap');
:root{
  --canvas:#EEEEEC; --surface:#FFFFFF; --panel:#F3F3F1; --sunken:#EAEAE7; --line:#E4E4E0;
  --ink:#111111; --muted:#6B6B66; --faint:#9C9C96;
  --ok:#DDEBD7; --ok-ink:#2C4A2B; --warn:#F6E7C6; --warn-ink:#6B4B12;
  --hold:#F8D6C6; --hold-ink:#6C2F1C; --stop:#DBE3E8; --stop-ink:#2B3C46;
  --sans:'Inter Tight',system-ui,-apple-system,sans-serif; --serif:'Instrument Serif',Georgia,serif;
  --mono:'JetBrains Mono',ui-monospace,monospace; --r:30px; --r-sm:18px;
  --shadow:0 1px 2px rgba(0,0,0,.04),0 12px 32px -18px rgba(0,0,0,.18);
}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{margin:0;background:var(--canvas);color:var(--ink);font:16px/1.6 var(--sans);letter-spacing:-.011em;-webkit-font-smoothing:antialiased}
a{color:inherit;text-decoration:none}
a:hover{opacity:.72}
button{font:inherit;color:inherit}
:focus-visible{outline:2px solid var(--ink);outline-offset:3px;border-radius:10px}
.wrap{max-width:1040px;margin:0 auto;padding:0 22px 90px}
.mono,.kv dd,td{overflow-wrap:anywhere}

/* nav: floating black pill */
.nav{position:sticky;top:14px;z-index:30;display:flex;justify-content:center;margin:14px 12px 0;pointer-events:none}
.nav-in{pointer-events:auto;display:flex;align-items:center;gap:4px;background:#111;color:#F6F5F1;border-radius:999px;padding:6px 6px 6px 20px;max-width:100%;overflow-x:auto;scrollbar-width:none;box-shadow:0 10px 30px -12px rgba(0,0,0,.45)}
.nav-in::-webkit-scrollbar{display:none}
.brand{font-weight:700;letter-spacing:.18em;font-size:13px;white-space:nowrap;margin-right:12px;display:flex;align-items:center;gap:9px}
.brand i{width:9px;height:9px;border-radius:3px;background:#F6F5F1;display:inline-block;transform:rotate(45deg)}
.nav a.link{font-size:13.5px;color:#BDBCB6;padding:8px 11px;border-radius:999px;white-space:nowrap}
.nav a.link:hover{color:#fff;opacity:1}
.nav .spacer{flex:1;min-width:8px}
.nav a.cta{background:#F6F5F1;color:#111;border-radius:999px;padding:10px 17px;font-size:13px;font-weight:600;white-space:nowrap;margin-left:6px}
.nav a.cta:hover{opacity:1;background:#fff}
.guestbar{max-width:1040px;margin:14px auto 0;padding:0 22px}
.guestbar .in{display:flex;gap:10px 16px;flex-wrap:wrap;align-items:center;justify-content:space-between;background:var(--surface);border-radius:var(--r-sm);padding:12px 12px 12px 18px;font-size:14px;color:var(--muted);box-shadow:var(--shadow)}
.guestbar b{color:var(--ink);font-weight:600}
.subnav{display:flex;gap:7px;flex-wrap:wrap;justify-content:center;margin:12px 0 0;padding:0 16px}
.subnav .chip{background:var(--surface);color:var(--muted)}

/* type */
h1{font-size:clamp(42px,7.2vw,76px);line-height:.98;letter-spacing:-.045em;font-weight:600;margin:0 0 16px}
.serif,h1 .serif,h2 .serif{font-family:var(--serif);font-style:italic;font-weight:400;letter-spacing:-.015em}
h2{font-size:clamp(28px,4.2vw,44px);line-height:1.05;letter-spacing:-.035em;font-weight:600;margin:64px 0 10px}
h3{font-size:clamp(20px,2.4vw,26px);font-weight:600;letter-spacing:-.025em;line-height:1.15;margin:0 0 8px}
p{margin:0 0 12px}
.lede{color:var(--muted);font-size:17px;max-width:58ch}
.kicker{font:500 11px/1 var(--mono);letter-spacing:.14em;text-transform:uppercase;color:var(--faint);margin:0 0 14px;display:block}
.sectionnote{color:var(--muted);font-size:15px;max-width:60ch;margin:0 0 18px}
.center{text-align:center}
.center .lede,.center .sectionnote{margin-left:auto;margin-right:auto}

/* chips + pills */
.chip{display:inline-flex;align-items:center;gap:8px;background:var(--surface);border-radius:999px;padding:7px 14px;font-size:13px;color:var(--muted);box-shadow:0 1px 0 rgba(0,0,0,.03)}
.chip .dot{width:7px;height:7px;border-radius:50%;background:#5DBB63;box-shadow:0 0 0 3px rgba(93,187,99,.18)}
.chip.off .dot{background:#C9C8C2;box-shadow:none}
.chip.on{color:var(--ink);box-shadow:inset 0 0 0 1.5px var(--ink)}
.pill{display:inline-block;font:500 11px/1 var(--mono);letter-spacing:.06em;text-transform:uppercase;padding:6px 10px;border-radius:999px;background:var(--sunken);color:var(--muted);white-space:nowrap}
.s-recovered,.s-resolved_no_retry,.s-completed{background:var(--ok);color:var(--ok-ink)}
.s-blocked{background:var(--stop);color:var(--stop-ink)}
.s-awaiting_approval{background:var(--hold);color:var(--hold-ink)}
.s-open,.s-assessing,.s-verifying,.s-recovering,.s-running{background:var(--warn);color:var(--warn-ink)}
.s-failed,.s-recovery_failed{background:#F3D2D2;color:#6B2020}
.s-grouped{background:var(--sunken);color:var(--muted)}
.d-AUTO_RETRY{background:var(--ok);color:var(--ok-ink)}
.d-VERIFY_FIRST{background:var(--warn);color:var(--warn-ink)}
.d-REQUIRE_APPROVAL{background:var(--hold);color:var(--hold-ink)}
.d-BLOCK{background:var(--stop);color:var(--stop-ink)}

/* cards */
.card{background:var(--surface);border-radius:var(--r);padding:28px;box-shadow:var(--shadow)}
.card + .card{margin-top:12px}
.card.sunken{background:var(--panel);box-shadow:none}
button.card{display:block;width:100%;text-align:left;border:0;cursor:pointer;font:inherit;color:var(--ink);transition:transform .18s ease,box-shadow .18s ease}
button.card:hover{transform:translateY(-2px);box-shadow:0 1px 2px rgba(0,0,0,.05),0 18px 40px -18px rgba(0,0,0,.28)}
.grid{display:grid;gap:12px}
.g2{grid-template-columns:repeat(auto-fit,minmax(240px,1fr))}
.g3{grid-template-columns:repeat(auto-fit,minmax(210px,1fr))}
.g4{grid-template-columns:repeat(auto-fit,minmax(160px,1fr))}
.stat{background:var(--surface);border-radius:var(--r-sm);padding:20px 20px 18px;box-shadow:var(--shadow)}
.stat b{display:block;font-size:32px;line-height:1;font-weight:600;letter-spacing:-.04em}
.stat span{display:block;margin-top:10px;font:500 10.5px/1.3 var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--faint)}

/* step cards (reference: text left, grey panel right) */
.steps{display:grid;gap:16px;margin-top:34px}
.stepcard{display:grid;grid-template-columns:1fr 1.15fr;gap:14px;background:var(--surface);border-radius:34px;padding:14px;box-shadow:var(--shadow);text-align:left}
.stepcard .txt{padding:34px 30px;display:flex;flex-direction:column;justify-content:center;align-items:flex-start}
.stepcard .txt p{color:var(--muted);font-size:15px;max-width:38ch;margin:0}
.stepcard .txt .row{margin-top:20px}
.stepcard .panel{background:var(--panel);border-radius:24px;padding:26px;min-height:240px;display:flex;flex-direction:column;justify-content:center;gap:10px;min-width:0}
.num{width:34px;height:34px;border-radius:50%;background:var(--sunken);display:inline-flex;align-items:center;justify-content:center;font:500 13px/1 var(--mono);color:var(--muted);margin-bottom:18px;flex:none}
.step{display:grid;grid-template-columns:auto 1fr;gap:18px;background:var(--surface);border-radius:var(--r);padding:26px;box-shadow:var(--shadow)}
.step .num{margin:0}

/* small UI mocks inside panels */
.logline{display:flex;gap:10px;align-items:center;font:12px/1.5 var(--mono);color:var(--muted);background:#fff;border-radius:12px;padding:9px 12px;box-shadow:0 1px 2px rgba(0,0,0,.04);min-width:0}
.logline b{color:var(--ink);font-weight:500}
.logline .t{color:var(--faint);flex:none}
.logline .pill{margin-left:auto}
.bubble{max-width:88%;padding:10px 14px;border-radius:16px;font-size:13px;line-height:1.45;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.05)}
.bubble.me{align-self:flex-end;background:#111;color:#F6F5F1}
.bubble .mono{font-size:11px}
.doc{background:#fff;border-radius:14px;padding:16px 18px;box-shadow:0 1px 2px rgba(0,0,0,.05),0 10px 24px -16px rgba(0,0,0,.3);font:12px/1.8 var(--mono);color:var(--muted)}
.doc b{color:var(--ink);font-weight:500}
.doc .h{font:600 15px/1.3 var(--sans);color:var(--ink);letter-spacing:-.01em;margin-bottom:6px}
.decisions{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.decisions span{background:#fff;border-radius:12px;padding:11px 12px;font:500 11px/1 var(--mono);letter-spacing:.06em;color:var(--faint);box-shadow:0 1px 2px rgba(0,0,0,.04)}
.decisions span.on{background:var(--warn);color:var(--warn-ink);box-shadow:inset 0 0 0 1.5px #E2C77A}

/* buttons */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;background:#111;color:#F7F6F2;border:0;border-radius:999px;padding:14px 24px;font:600 14.5px/1 var(--sans);cursor:pointer;text-align:center}
.btn:hover{opacity:.86}
.btn.ghost{background:var(--surface);color:var(--ink);box-shadow:inset 0 0 0 1px #DADAD5}
.btn.ghost:hover{opacity:1;box-shadow:inset 0 0 0 1px #111}
.btn.hold{background:var(--hold);color:var(--hold-ink)}
.btn.small{padding:10px 15px;font-size:13px}
.btn .arrow{display:inline-block;transition:transform .15s}
.btn:hover .arrow{transform:translateX(3px)}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
.center .row{justify-content:center}
form.inline{display:inline}

/* tables */
.tablewrap{overflow-x:auto;background:var(--surface);border-radius:var(--r);padding:6px;box-shadow:var(--shadow)}
table{width:100%;border-collapse:collapse;font-size:14.5px}
th{text-align:left;font:500 10.5px/1 var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--faint);padding:14px;border-bottom:1px solid var(--line);white-space:nowrap}
td{padding:14px;border-bottom:1px solid var(--line);vertical-align:top}
tr:last-child td{border-bottom:0}
td b{font-weight:600}
.mono{font:12px/1.65 var(--mono);color:var(--muted);letter-spacing:0}

/* incident strips */
.strips{display:flex;flex-direction:column;gap:8px}
.strip{display:grid;grid-template-columns:5px 1fr auto;background:var(--surface);border-radius:var(--r-sm);overflow:hidden;box-shadow:var(--shadow);transition:transform .15s ease}
.strip:hover{opacity:1;transform:translateX(3px)}
.strip .bar{background:#D8D7D0}
.strip .bar.AUTO_RETRY{background:#9FCB8C}.strip .bar.VERIFY_FIRST{background:#E8CE7A}
.strip .bar.REQUIRE_APPROVAL{background:#E8A98C}.strip .bar.BLOCK{background:#A9BCC8}
.strip .body{padding:15px 18px;display:flex;flex-direction:column;gap:3px;min-width:0}
.strip .when{padding:15px 18px;font:11px/1.7 var(--mono);color:var(--faint);white-space:nowrap}

/* keys / definitions */
.kv{display:grid;grid-template-columns:190px 1fr;gap:10px 18px;margin:0}
.kv dt{font:500 10.5px/1.9 var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--faint)}
.kv dd{margin:0}

/* forms */
label.f{display:block;margin:0 0 6px;font:500 10.5px/1.8 var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--faint)}
input[type=text],input[type=password],select{width:100%;padding:14px 16px;border:0;border-radius:16px;background:#fff;color:var(--ink);font:15px/1.4 var(--sans);box-shadow:inset 0 0 0 1px var(--line)}
input:focus,select:focus{outline:2px solid #111;outline-offset:1px}
form.stack{display:grid;gap:14px}

/* content blocks */
pre{margin:0;background:var(--panel);border-radius:var(--r-sm);padding:20px;overflow:auto;font:12px/1.7 var(--mono);color:#2C2C28}
.note{background:var(--panel);border-radius:var(--r-sm);padding:16px 18px;color:var(--muted);font-size:14px}
.note.err{background:#F7DEDC;color:#6B2020}
.empty{background:var(--surface);border-radius:var(--r);padding:40px 26px;text-align:center;color:var(--muted);box-shadow:var(--shadow)}
ul.plain{margin:0;padding-left:18px;color:var(--muted)}
ul.plain li{margin:6px 0}
ul.plain li b{color:var(--ink);font-weight:600}
footer.foot{margin-top:72px;padding-top:22px;border-top:1px solid var(--line);color:var(--faint);font-size:13px;display:flex;gap:16px;flex-wrap:wrap;justify-content:center}
.hero{padding:54px 0 10px}
.hero .lede{font-size:18px}
.hero-cta{margin:26px 0 6px}

/* landing hero: centred chip, headline with an italic accent, CTA, a stack line, then the scene */
.mhero{text-align:center;padding:78px 0 0}
.mhero h1{max-width:14ch;margin:22px auto 18px}
.mhero .lede{margin:0 auto;font-size:17px;max-width:46ch}
.mhero .row{justify-content:center;margin-top:28px}
.stackline{display:flex;align-items:center;justify-content:center;gap:12px;margin-top:26px;font-size:12.5px;color:var(--muted);text-align:left;line-height:1.35}
.faces{display:flex}
.faces span{width:30px;height:30px;border-radius:50%;margin-left:-8px;border:2px solid var(--canvas);display:inline-flex;align-items:center;justify-content:center;font:600 11px/1 var(--sans);color:#fff}
.faces span:first-child{margin-left:0}
.stackline b{color:var(--ink);font-weight:600}

/* the scene: a decision receipt with objects floating around it */
.scene{position:relative;height:440px;max-width:780px;margin:34px auto 0}
.receipt{position:absolute;left:50%;top:52%;width:min(360px,84vw);transform:translate(-50%,-50%) rotate(-2deg);background:#fff;border-radius:26px;padding:22px 22px 18px;box-shadow:0 2px 4px rgba(0,0,0,.05),0 40px 70px -30px rgba(0,0,0,.42);text-align:left}
.receipt .top{display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;gap:10px}
.receipt .op{font:600 19px/1.2 var(--sans);letter-spacing:-.02em}
.receipt .line{display:flex;justify-content:space-between;gap:12px;padding:9px 0;border-top:1px dashed #E3E3DF;font-size:13px;color:var(--muted)}
.receipt .line b{color:var(--ink);font-weight:500;text-align:right}
.receipt .verdict{margin-top:12px;border-radius:14px;background:var(--warn);color:var(--warn-ink);padding:12px 14px;font-size:13px;line-height:1.45}
.receipt .verdict strong{display:block;font:600 11px/1 var(--mono);letter-spacing:.12em;text-transform:uppercase;margin-bottom:6px}
.float{position:absolute;animation:bob 7s ease-in-out infinite}
.cube{width:66px;height:66px;border-radius:18px;background:linear-gradient(145deg,#3a3a3a,#0c0c0c 60%);box-shadow:inset 3px 3px 6px rgba(255,255,255,.18),0 24px 40px -14px rgba(0,0,0,.55)}
.orb{width:48px;height:48px;border-radius:50%;background:radial-gradient(circle at 32% 30%,#fff 0 8%,#d4d4d0 32%,#8f8f8a 78%);box-shadow:0 18px 30px -12px rgba(0,0,0,.4)}
.sticker{background:#fff;border-radius:999px;padding:10px 14px;font:500 12px/1 var(--mono);letter-spacing:.03em;box-shadow:0 14px 30px -14px rgba(0,0,0,.35);white-space:nowrap;display:flex;gap:8px;align-items:center;color:var(--ink)}
.sticker i{width:8px;height:8px;border-radius:50%;display:inline-block}
.f1{left:10%;top:8%;rotate:-14deg}
.f2{right:12%;top:4%;animation-delay:-2s}
.f3{left:0;top:66%;animation-delay:-4s}
.f4{right:0;top:44%;animation-delay:-1s}
.f5{right:24%;bottom:1%;animation-delay:-3s}
.f6{left:20%;bottom:3%;animation-delay:-5s}
@keyframes bob{0%,100%{translate:0 0}50%{translate:0 -12px}}

/* statement with inline mini-cards */
.statement{max-width:900px;margin:110px auto 0;text-align:center;font-size:clamp(24px,3.6vw,40px);line-height:1.55;letter-spacing:-.035em;font-weight:500;
  background:linear-gradient(180deg,#111 0%,#111 45%,#A3A39D 100%);-webkit-background-clip:text;background-clip:text;color:transparent}
.ins{display:inline-flex;vertical-align:middle;align-items:center;gap:7px;background:#fff;border-radius:12px;padding:7px 11px;margin:0 6px;box-shadow:0 10px 24px -14px rgba(0,0,0,.35);font:500 12px/1 var(--mono);letter-spacing:0;color:var(--ink);-webkit-text-fill-color:var(--ink);rotate:-2deg}
.ins.r{rotate:2deg}
.ins i{width:8px;height:8px;border-radius:50%;display:inline-block}

/* judges: real buttons inside the panel */
.judgebtns{display:grid;gap:10px}
.judgebtns form{margin:0}
.judgebtns button{display:flex;width:100%;justify-content:space-between;align-items:center;gap:12px;background:#fff;border:0;border-radius:16px;padding:14px 16px;cursor:pointer;text-align:left;box-shadow:0 1px 2px rgba(0,0,0,.05);transition:transform .15s ease,box-shadow .15s ease}
.judgebtns button:hover{transform:translateY(-1px);box-shadow:0 12px 26px -16px rgba(0,0,0,.35)}
.judgebtns .code{font:600 12px/1 var(--mono);padding:8px 9px;border-radius:9px;background:var(--panel);flex:none}
.judgebtns .lbl{flex:1;font-weight:600;font-size:14.5px;letter-spacing:-.01em;min-width:0}
.judgebtns .lbl small{display:block;font-weight:400;color:var(--muted);font-size:12.5px;margin-top:2px}
.judgebtns .go{flex:none;color:var(--faint)}

@media (max-width:760px){
  .stepcard{grid-template-columns:1fr;border-radius:28px}
  .stepcard .txt{padding:22px 18px 8px}
  .stepcard .panel{min-height:0;padding:16px}
}
@media (max-width:640px){
  .wrap{padding:0 16px 70px}
  .guestbar{padding:0 16px}
  .nav{top:10px;margin:10px 10px 0}
  .nav-in{padding:5px 5px 5px 16px;gap:0}
  .nav a.link.opt{display:none}
  .nav a.link{padding:8px 8px;font-size:13px}
  .brand{font-size:12px;margin-right:6px}
  h1{font-size:clamp(38px,11vw,52px)}
  h2{font-size:30px;margin-top:48px}
  .card{padding:22px 18px;border-radius:24px}
  .step{padding:20px 18px;gap:14px;border-radius:24px}
  .kv{grid-template-columns:1fr;gap:2px 0}
  .kv dt{margin-top:10px}
  .stat{padding:16px 16px 14px}
  .stat b{font-size:27px}
  .hero{padding:34px 0 6px}
  .mhero{padding-top:52px}
  .scene{height:350px;margin-top:20px}
  .receipt{top:56%}
  .f1{left:0;top:0}.f1 .cube{width:44px;height:44px;border-radius:13px}.f2{right:2%;top:0}.f2 .orb{width:34px;height:34px}.f3,.f4,.f5,.f6{display:none}
  .strip .when{display:none}
  .statement{margin-top:70px}
  .g3,.g4{grid-template-columns:repeat(auto-fit,minmax(140px,1fr))}
}
@media (prefers-reduced-motion:reduce){.float{animation:none}button.card,.strip,.judgebtns button,.btn .arrow{transition:none}html{scroll-behavior:auto}}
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
  /** Looking around without signing in: read-only. */
  guest?: boolean;
}

const REPO = "https://github.com/kaelah971/scout-ops-agent";

function nav(c?: Chrome) {
  if (!c) {
    return `<nav class="nav" aria-label="Main"><div class="nav-in">
      <a class="brand" href="/"><i></i>SCOUT</a>
      <a class="link opt" href="/#how">How it works</a>
      <a class="link" href="/#judges">For judges</a>
      <a class="link opt" href="/start">Sandbox</a>
      <a class="link opt" href="${REPO}">Source</a>
      <span class="spacer"></span>
      <a class="cta" href="/app">Open console</a>
    </div></nav>`;
  }
  return `<nav class="nav" aria-label="Console"><div class="nav-in">
    <a class="brand" href="/"><i></i>SCOUT</a>
    <a class="link" href="/app">Overview</a>
    <a class="link" href="/app/incidents">Incidents</a>
    <a class="link" href="/app/agents">Agents</a>
    <a class="link opt" href="/app/handlers">Handlers</a>
    <a class="link opt" href="/app/policies">Policy</a>
    ${c.guest ? "" : `<a class="link opt" href="/app/connectors">Connectors</a><a class="link opt" href="/app/keys">Keys</a><a class="link opt" href="/app/retention">Retention</a><a class="link opt" href="/app/users">People</a>`}
    <span class="spacer"></span>
    ${c.guest ? `<a class="cta" href="/login">Owner sign-in</a>` : `<a class="cta" href="/logout">Sign out</a>`}
  </div></nav>`;
}

function shell(title: string, body: string, c?: Chrome) {
  const chips = c
    ? `<div class="subnav">${Object.entries(c.integrations)
        .map(([k, on]) => `<span class="chip ${on ? "" : "off"}"><span class="dot"></span>${esc(INTEGRATION_LABEL[k] ?? k)}</span>`)
        .join("")}</div>`
    : "";
  const guestbar = c?.guest
    ? `<div class="guestbar"><div class="in"><span><b>You're looking around.</b> Everything here is live and read-only. Approving actions or changing rules is for the owner.</span><a class="btn small ghost" href="/#judges">Take the 2-minute tour</a></div></div>`
    : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · SCOUT</title>
<meta name="description" content="SCOUT watches over your AI agents. When one fails, it decides whether trying again is safe, acts only when it is, and keeps the receipt.">
<style>${CSS}</style></head><body>
${nav(c)}
${guestbar}
${chips}
<main class="wrap">${body}</main></body></html>`;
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

type Target = { url: string; label: string; why: string };

const TARGET_HINT: Record<string, string> = {
  "200": "Nothing breaks. SCOUT just records the run.",
  "403": "A permissions error. Watch it refuse to retry.",
  "503": "A service is down. Watch it retry, then stop.",
};

/** The three real failures, as buttons. Each one makes a real HTTPS request. */
function tryButtons(targets: Target[]) {
  return `<div class="judgebtns">${targets
    .map(
      (t) => `<form method="post" action="/start/try"><input type="hidden" name="url" value="${esc(t.url)}">
      <button type="submit"><span class="code">${esc(t.why)}</span><span class="lbl">${esc(t.label)}<small>${esc(TARGET_HINT[t.why] ?? t.url)}</small></span><span class="go" aria-hidden="true">→</span></button></form>`,
    )
    .join("")}</div>`;
}

const stepcard = (n: number, title: string, text: string, panel: string, extra = "") =>
  `<article class="stepcard"><div class="txt"><span class="num">${n}</span><h3>${title}</h3><p>${text}</p>${extra}</div><div class="panel">${panel}</div></article>`;

export function landingPage(opts: {
  incidents: number;
  recovered: number;
  blocked: number;
  waiting: number;
  agents: number;
  targets?: Target[];
  latestIncidentId?: string | null;
  guestConsole?: boolean;
}) {
  const targets = opts.targets ?? [];
  const receiptLink = opts.latestIncidentId ? `/app/evidence/${esc(opts.latestIncidentId)}` : "/app/incidents";
  return shell(
    "Your agents, made safe to retry",
    `<section class="mhero">
  <span class="chip"><span class="dot"></span>Live now on a Fly Sprite</span>
  <h1>When an agent fails, retry <span class="serif">safely</span>.</h1>
  <p class="lede">SCOUT watches over your AI agents. When one breaks halfway through a job, it works out whether trying again is safe, does it only if it is, and keeps the receipt.</p>
  <div class="row">
    <a class="btn" href="#judges">Try it in 2 minutes <span class="arrow">→</span></a>
    <a class="btn ghost" href="/app">Look inside the console</a>
  </div>
  <div class="stackline">
    <div class="faces" aria-hidden="true"><span style="background:#7C3AED">F</span><span style="background:#111">P</span><span style="background:#2DA44E">G</span><span style="background:#00A3A3">N</span><span style="background:#0061D5">B</span></div>
    <span>Built on <b>Fly Sprites</b><br>with Pinecone, GitHub, Neon and Box</span>
  </div>
</section>

<div class="scene" aria-hidden="true">
  <div class="float f1"><div class="cube"></div></div>
  <div class="float f2"><div class="orb"></div></div>
  <div class="float f3"><span class="sticker"><i style="background:#A9BCC8"></i>403 · blocked</span></div>
  <div class="float f4"><span class="sticker"><i style="background:#9FCB8C"></i>503 · recovered</span></div>
  <div class="float f5"><span class="sticker"><i style="background:#E8A98C"></i>waiting for you</span></div>
  <div class="float f6"><div class="cube" style="width:38px;height:38px;border-radius:11px"></div></div>
  <div class="receipt">
    <div class="top"><span class="op">payments.charge</span><span class="pill d-VERIFY_FIRST">verify first</span></div>
    <div class="line"><span>What happened</span><b>timed out after 30s</b></div>
    <div class="line"><span>Did it charge?</span><b>asked the provider: yes, once</b></div>
    <div class="line"><span>Retried?</span><b>no</b></div>
    <div class="verdict"><strong>SCOUT's call</strong>The charge already went through. Trying again would bill the customer twice, so nothing was repeated.</div>
  </div>
</div>

<p class="statement">Your agent hits an error <span class="ins"><i style="background:#E8A98C"></i>504 timeout</span> and doesn't know if the job went through. SCOUT checks <span class="ins r"><i style="background:#E8CE7A"></i>verify first</span> before anything runs twice, and writes down why <span class="ins"><i style="background:#9FCB8C"></i>receipt.md</span></p>

<section id="how" class="center">
  <h2 style="margin-top:110px">How it <span class="serif">works</span></h2>
  <p class="sectionnote">Four steps, every time, in this order. Nothing skips the rules.</p>
  <div class="steps">
    ${stepcard(
      1,
      "Your agent reports in",
      "Add a few lines to your agent, or send plain HTTP. Every step it takes is written down, with passwords and card numbers stripped out first.",
      `<div class="logline"><span class="t">09:41:02</span><b>run started</b></div>
       <div class="logline"><span class="t">09:41:03</span><b>build cart</b><span class="pill s-completed">done</span></div>
       <div class="logline"><span class="t">09:41:33</span><b>charge card</b><span class="pill s-failed">timed out</span></div>`,
    )}
    ${stepcard(
      2,
      "SCOUT makes the call",
      "Fixed rules decide, not a chatbot. Can this be retried? Might it already have happened? Does a person need to say yes? Error messages can't talk it into anything.",
      `<div class="decisions"><span>RETRY</span><span class="on">VERIFY FIRST</span><span>ASK A PERSON</span><span>BLOCK</span></div>
       <div class="bubble">A payment timed out. It may have gone through, so <b>check before repeating</b>.</div>`,
    )}
    ${stepcard(
      3,
      "It acts only when it's safe",
      "Only actions you've approved in advance can run. Anything risky waits for a person. Afterwards SCOUT checks the result itself instead of taking the agent's word.",
      `<div class="bubble">Ask the payment provider about order <span class="mono">ord_8812</span></div>
       <div class="bubble me">1 charge found · £42.99</div>
       <div class="bubble">Already paid. Not retrying. ✓</div>`,
    )}
    ${stepcard(
      4,
      "You get the receipt",
      "Every decision becomes an evidence report: what failed, what SCOUT decided, why, and what it checked. Download it, or find it filed in Box and GitHub.",
      `<div class="doc"><div class="h">Evidence passport</div>
       <b>Outcome</b> resolved, no retry<br><b>Decision</b> VERIFY_FIRST · risk high<br><b>Why</b> payment may have landed<br><b>Checked</b> provider ledger → 1 charge</div>`,
    )}
  </div>
</section>

<section id="judges" class="center">
  <h2 style="margin-top:110px">Judge it in <span class="serif">two minutes</span></h2>
  <p class="sectionnote">No sign-up and no keys. Everything below hits the live service running on a Fly Sprite right now.</p>
  <div class="steps">
    ${stepcard(
      1,
      "Break something on purpose",
      "Pick one. SCOUT makes a real web request, and when it fails you'll see exactly what it decided and why. The 403 is the quickest.",
      tryButtons(targets),
    )}
    ${stepcard(
      2,
      "Read the verdict",
      "You land on a page for that one run: the decision, the reasons in plain words, and every retry it actually made. Nothing is staged.",
      `<div class="doc"><div class="h">BLOCK.</div><b>Why</b> permission error (403): retrying can't fix missing access<br><b>Attempts</b> none<br><b>Status</b> blocked</div>`,
    )}
    ${stepcard(
      3,
      "Walk through the console",
      "The same screen the owner uses, in read-only mode: every incident, every decision, the rules, and what it's allowed to do.",
      `<div class="logline"><b>Overview</b><span class="pill">${opts.incidents} incidents</span></div>
       <div class="logline"><b>Resolved safely</b><span class="pill s-recovered">${opts.recovered}</span></div>
       <div class="logline"><b>Blocked</b><span class="pill s-blocked">${opts.blocked}</span></div>
       <div class="logline"><b>Waiting for a person</b><span class="pill s-awaiting_approval">${opts.waiting}</span></div>`,
      `<div class="row"><a class="btn small" href="/app">Open the console <span class="arrow">→</span></a></div>`,
    )}
    ${stepcard(
      4,
      "Check the receipt",
      "Open the evidence report for the latest incident. It's the record you'd hand to a customer or a teammate.",
      `<div class="doc"><div class="h">scout-evidence.md</div><b>Failure</b> what broke, when<br><b>Decision</b> and every reason<br><b>Actions</b> what ran, what was checked<br><b>Limits</b> what SCOUT couldn't see</div>`,
      `<div class="row"><a class="btn small" href="${receiptLink}">Open the latest receipt <span class="arrow">→</span></a></div>`,
    )}
  </div>
</section>

<footer class="foot">
  <span>SCOUT · runs on Fly Sprites</span>
  <a href="/start">Sandbox</a>
  <a href="/app">Console</a>
  <a href="${REPO}">Source</a>
</footer>`,
  );
}

export function loginPage(msg?: string, guestConsole = true) {
  return shell(
    "Owner sign-in",
    `<section class="mhero" style="max-width:480px;margin:0 auto">
  <span class="chip"><span class="dot"></span>For the person who runs this SCOUT</span>
  <h1 style="font-size:clamp(40px,8vw,58px)">Owner <span class="serif">sign-in</span></h1>
  <p class="lede">You only need this to approve actions or change the rules.${guestConsole ? " To look around, you don't need to sign in at all." : ""}</p>
  ${guestConsole ? `<div class="row" style="margin-top:22px"><a class="btn" href="/app">Look around without signing in <span class="arrow">→</span></a></div>` : ""}
  <form method="post" action="/login" class="stack card" style="text-align:left;margin-top:30px">
    <div><label class="f" for="token">Access key</label>
    <input id="token" type="password" name="token" placeholder="Paste your access key" autocomplete="current-password" autocapitalize="off" spellcheck="false" required></div>
    <button class="btn" type="submit">Sign in</button>
    <p class="mono" style="margin:0">The owner's key is set when SCOUT is deployed. Teammates get their own key from the owner, under People.</p>
  </form>
  ${msg ? `<p class="note err" style="margin-top:16px;text-align:left" role="alert">${esc(msg)}</p>` : ""}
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
    `<section class="hero" style="padding-top:40px"><span class="kicker">Overview</span>
<h1>What your agents <span class="serif">ran into</span>.</h1>
<p class="lede">Every time an agent hits an error, it shows up here with what SCOUT decided, what it did, and the receipt.</p></section>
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

${canApprove ? (c.guest ? `<h2>Waiting for <span class="serif">the owner</span></h2><div class="card sunken"><p class="sectionnote" style="margin:0">This action is risky enough that SCOUT will not run it without a person saying yes. The owner approves or rejects it here, and the approval only works for this exact action, once.</p></div>` : approvalForm(i.id, last)) : ""}

<div class="row" style="margin-top:26px">
  <a class="btn ghost" href="/app/evidence/${esc(i.id)}">Evidence Passport</a>
  <a class="btn ghost" href="/v1/incidents/${esc(i.id)}/passport">JSON</a>
${c.guest ? "" : `  <form class="inline" method="post" action="/app/incidents/${esc(i.id)}/erase" onsubmit="return confirm('Erase this incident and its vector? The audit keeps only a tombstone.')">
    <button class="btn ghost" type="submit">Erase</button>
  </form>`}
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
  return shell(
    "Sandbox",
    `<section class="mhero">
  <span class="chip"><span class="dot"></span>No sign-up · real requests</span>
  <h1>Watch SCOUT handle a real <span class="serif">failure</span>.</h1>
  <p class="lede">Pick one. SCOUT makes a real web request, writes down what happened, and if it fails, decides whether trying again is safe. Then it shows you why.</p>
</section>
${opts.error ? `<p class="note err" style="margin:26px auto 0;max-width:640px" role="alert">${esc(opts.error)}</p>` : ""}
<div style="max-width:640px;margin:34px auto 0">
  ${tryButtons(opts.targets)}
  <form method="post" action="/start/try" class="card" style="margin-top:12px">
    <label class="f" for="u">Or try your own https address</label>
    <div class="row"><input id="u" type="text" name="url" placeholder="https://your-api.example/health" autocapitalize="off" spellcheck="false" style="flex:1;min-width:200px">
    <button class="btn" type="submit">Check it</button></div>
  </form>
  <p class="sectionnote" style="margin-top:16px">SCOUT only retries addresses on its allowlist. Anything else is checked once, then SCOUT refuses to repeat it and tells you so.</p>
</div>`,
  );
}

export function sharedRunPage(d: { run: any; steps: any[]; incident: any; proposal: any; attempts: any[]; guestConsole?: boolean }) {
  const outcome: string = d.incident ? (d.proposal?.outcome ?? "pending") : "COMPLETED";
  const headline: Record<string, string> = {
    BLOCK: `Blocked, <span class="serif">on purpose</span>.`,
    AUTO_RETRY: `Retried, <span class="serif">carefully</span>.`,
    VERIFY_FIRST: `Checked <span class="serif">first</span>.`,
    REQUIRE_APPROVAL: `Waiting for a <span class="serif">person</span>.`,
    COMPLETED: `Nothing <span class="serif">broke</span>.`,
    pending: `Still <span class="serif">deciding</span>.`,
  };
  const plain: Record<string, string> = {
    BLOCK: "SCOUT refused to retry, because trying again could not have fixed this.",
    AUTO_RETRY: "It was safe to try again, so SCOUT did, a limited number of times, and checked the result.",
    VERIFY_FIRST: "The action may already have happened, so SCOUT checked before repeating anything.",
    REQUIRE_APPROVAL: "SCOUT tried what it safely could, then stopped and handed it to a person instead of looping forever.",
    COMPLETED: "The request worked, so the run was recorded and there was nothing to repair.",
    pending: "Refresh in a moment.",
  };
  const rows = d.steps
    .map((s) => `<div class="logline"><span class="t">#${esc(s.sequence)}</span><b>${esc(s.name)}</b>${pill(s.status)}</div>`)
    .join("");
  const attempts = d.attempts
    .map((a: any) => `<div class="logline"><span class="t">${esc(a.kind)}</span><b>${esc(a.result)}</b><span class="mono" style="margin-left:auto">${esc(a.detail ?? "")}</span></div>`)
    .join("");
  return shell(
    "Run result",
    `<section class="mhero" style="padding-top:60px">
  <span class="pill d-${esc(outcome)}">${esc(outcome.replace(/_/g, " "))}</span>
  <h1>${headline[outcome] ?? esc(outcome)}</h1>
  <p class="lede">${plain[outcome] ?? ""}</p>
</section>
<div style="max-width:720px;margin:36px auto 0;display:grid;gap:14px">
  ${d.incident && d.proposal ? `<div class="card"><span class="kicker">Why SCOUT decided this</span><ul class="plain">${(d.proposal.reasons ?? []).map((r: string) => `<li>${esc(r)}</li>`).join("")}</ul></div>` : ""}
  <div class="card"><span class="kicker">What it tried</span>${attempts ? `<div style="display:grid;gap:8px">${attempts}</div>` : `<p class="sectionnote" style="margin:0">Nothing. No retry was attempted.</p>`}</div>
  <div class="card"><span class="kicker">The run, step by step</span><div style="display:grid;gap:8px">${rows}</div></div>
  <div class="row" style="justify-content:center;margin-top:10px">
    ${d.incident && d.guestConsole !== false ? `<a class="btn" href="/app/incidents/${esc(d.incident.id)}">See it in the console <span class="arrow">→</span></a><a class="btn ghost" href="/app/evidence/${esc(d.incident.id)}">Read the receipt</a>` : ""}
    <a class="btn ghost" href="/#judges">Try another</a>
  </div>
</div>`,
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
