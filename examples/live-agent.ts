// Live agent: REAL HTTPS calls to public endpoints, no simulated services.
//
// This exists to answer one question honestly: does SCOUT work on traffic it did not
// invent? Three runs, three real responses:
//   1. 200 from api.github.com       → nothing to do, run completes
//   2. 403 from httpbin.org          → SCOUT must BLOCK, not retry a permission error
//   3. 503 from httpbin.org          → SCOUT retries for real, then escalates when the budget runs out
//
// Usage:
//   SCOUT_URL=https://<scout> SCOUT_PROJECT_KEY=... node examples/live-agent.ts
import { randomUUID } from "node:crypto";
import { Scout, HttpError, type Run } from "../sdk/index.ts";

const base = process.env.SCOUT_URL ?? "http://localhost:8080";
const key = process.env.SCOUT_PROJECT_KEY;
if (!key) {
  console.error("Set SCOUT_PROJECT_KEY");
  process.exit(1);
}

const onSprite = !!process.env.SPRITE_NAME;
const scout = new Scout({
  baseUrl: base,
  projectKey: key,
  agentId: process.env.AGENT_ID ?? (onSprite ? "live-agent-sprite" : "live-agent-local"),
  runtime: onSprite ? { type: "fly_sprite", ref: process.env.SPRITE_NAME } : { type: "local" },
  simulated: false, // real network, real status codes
});

const auth = { authorization: `Bearer ${key}`, "content-type": "application/json" };
async function verdict(incidentId: string) {
  for (let i = 0; i < 25; i++) {
    const res = await fetch(`${base}/v1/incidents/${incidentId}/outcome`, { headers: auth });
    if (res.ok) {
      const d: any = await res.json();
      if (d.settled) {
        const bits = [d.decision && `policy ${d.decision}`, String(d.status).replace(/_/g, " ")].filter(Boolean);
        console.log(`   → SCOUT: ${bits.join(" · ")}${d.agent_may_continue ? " (safe to continue)" : " (do not continue)"}`);
        return;
      }
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  console.log("   → SCOUT: still working");
}

// The agent performs the real call itself. SCOUT only re-issues it through a registered
// handler, and only if the policy allows that.
async function realGet(url: string): Promise<{ status: number; body: string }> {
  const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
  return { status: res.status, body: await res.text() };
}

let active: Run | null = null;

async function run(name: string, url: string) {
  console.log(`\n▶ ${name}  ${url}`);
  active = scout.startRun(`run-live-${randomUUID().slice(0, 6)}`);
  try {
    await active.step("read", { name: "http.read", service: "httpbin", idempotent: true, side_effect: "read" }, async () => {
      const { status, body } = await realGet(url);
      console.log(`   agent saw HTTP ${status} (${body.length} bytes)`);
      if (status >= 400) throw new HttpError(status, `GET ${url} returned ${status}`, { url });
      return body;
    });
    await active.complete();
    console.log("   ✓ run completed; nothing for SCOUT to repair");
  } catch (err: any) {
    await (active as Run | null)?.fail();
    console.log(`   ✗ the step failed (that is the point) → incident ${err.scoutIncidentId ?? "(none)"}`);
    if (err.scoutIncidentId) await verdict(err.scoutIncidentId);
  }
}

await run("baseline: a real 200 from GitHub", "https://api.github.com/zen");
await run("real 403: permission error at httpbin", "https://httpbin.org/status/403");
await run("real 503: transient failure at httpbin", "https://httpbin.org/status/503");
