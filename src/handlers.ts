// Handler registry: the ONLY things Scout can execute. Each declares its contract up front.
import type { HandlerContract } from "./policy.ts";
import type { SpriteRuntime } from "./adapters/types.ts";
import { world } from "./sim.ts";

export type VerifyResult = { state: "completed" | "not_completed" | "unknown"; detail: string };
export type ExecResult = { ok: boolean; unavailable?: boolean; detail: string };

export interface HandlerPayload {
  operation: string;
  idempotency_key?: string;
  args?: Record<string, string | number | boolean | null>;
}

export interface RecoveryHandler {
  contract: HandlerContract;
  simulated: boolean;
  description: string;
  execute(p: HandlerPayload): Promise<ExecResult>;
  verify?(p: HandlerPayload): Promise<VerifyResult>;
}

export class HandlerRegistry {
  private byOp = new Map<string, RecoveryHandler>();
  register(h: RecoveryHandler) {
    if (this.byOp.has(h.contract.operation)) throw new Error(`handler already registered for ${h.contract.operation}`);
    this.byOp.set(h.contract.operation, h);
  }
  forOperation(op: string): RecoveryHandler | null {
    return this.byOp.get(op) ?? null;
  }
  byId(id: string): RecoveryHandler | null {
    for (const h of this.byOp.values()) if (h.contract.id === id) return h;
    return null;
  }
  list() {
    return [...this.byOp.values()].map((h) => ({ ...h.contract, simulated: h.simulated, description: h.description }));
  }
}

export function defaultRegistry(sprite: SpriteRuntime): HandlerRegistry {
  const r = new HandlerRegistry();

  r.register({
    contract: { id: "h.weather.fetch", operation: "weather.fetch", idempotent: true, side_effect: "read", can_verify: true, timeout_ms: 3000 },
    simulated: true,
    description: "Re-issue the idempotent weather read (SIMULATED service).",
    async execute(p) {
      const res = world.weather(String(p.args?.city ?? "unknown"));
      return { ok: res.status === 200, detail: `SIMULATED weather API responded ${res.status}` };
    },
    async verify(p) {
      // Independent check: a fresh read must succeed and contain a forecast.
      const res = world.weather(String(p.args?.city ?? "unknown"));
      const ok = res.status === 200 && typeof (res.body as any)?.forecast === "string";
      return ok
        ? { state: "completed", detail: "Independent read returned 200 with a forecast." }
        : { state: "unknown", detail: `Verification read returned ${res.status}.` };
    },
  });

  r.register({
    contract: { id: "h.payments.charge", operation: "payments.charge", idempotent: false, side_effect: "payment", can_verify: true, timeout_ms: 5000 },
    simulated: true,
    description: "Charge via payment provider using the original idempotency key (SIMULATED provider).",
    async execute(p) {
      if (!p.idempotency_key) return { ok: false, detail: "Refusing: no idempotency key." };
      const res = world.charge(p.idempotency_key, Number(p.args?.amount_cents ?? 0));
      return { ok: res.status === 200, detail: `SIMULATED provider responded ${res.status}` };
    },
    async verify(p) {
      if (!p.idempotency_key) return { state: "unknown", detail: "No idempotency key to look up." };
      const c = world.lookupCharge(p.idempotency_key);
      return c
        ? { state: "completed", detail: `Provider ledger has charge ${c.idempotency_key} for ${c.amount_cents} cents at ${c.created_at}.` }
        : { state: "not_completed", detail: "Provider ledger has no charge for this idempotency key." };
    },
  });

  r.register({
    contract: { id: "h.crm.update", operation: "crm.update_contact", idempotent: true, side_effect: "write", can_verify: false, timeout_ms: 3000 },
    simulated: true,
    description: "Re-send CRM contact update (SIMULATED CRM).",
    async execute() {
      const res = world.crm();
      return { ok: res.status === 200, detail: `SIMULATED CRM responded ${res.status}` };
    },
  });

  r.register({
    contract: { id: "h.sprite.cleanup", operation: "workspace.cleanup", idempotent: true, side_effect: "destructive", can_verify: true, timeout_ms: 30000 },
    simulated: false,
    description: "On the monitored Sprite: take a filesystem checkpoint, then remove /tmp/scout-demo-scratch.",
    async execute() {
      // Hard-coded command. Nothing from the incident (error text, Jev, memory) reaches this argv.
      const cp = await sprite.checkpoint("scout: before approved workspace.cleanup");
      if (!cp.available) return { ok: false, unavailable: true, detail: `Checkpoint unavailable: ${cp.note}` };
      const res = await sprite.exec(["rm", "-rf", "/tmp/scout-demo-scratch"]);
      if (!res.available) return { ok: false, unavailable: true, detail: `Sprite exec unavailable: ${res.note}` };
      world.cleanupRuns++;
      return { ok: res.exit_code === 0, detail: `Checkpoint ${cp.checkpoint_id}; cleanup exit code ${res.exit_code}.` };
    },
    async verify() {
      const res = await sprite.exec(["test", "!", "-e", "/tmp/scout-demo-scratch"]);
      if (!res.available) return { state: "unknown", detail: `Sprite exec unavailable: ${res.note}` };
      return res.exit_code === 0
        ? { state: "completed", detail: "Directory no longer exists on the Sprite." }
        : { state: "not_completed", detail: "Directory still exists on the Sprite." };
    },
  });

  // Real network, not a fixture. An idempotent read SCOUT is allowed to re-issue.
  // The URL comes from the operation's declared args, never from error text, and it
  // must be https on an allowlisted host. Redirects are not followed.
  const READ_HOSTS = new Set(["api.github.com", "httpbin.org"]);
  const readUrl = (p: HandlerPayload): string | null => {
    const raw = typeof p.args?.url === "string" ? p.args.url : "";
    try {
      const u = new URL(raw);
      return u.protocol === "https:" && READ_HOSTS.has(u.hostname) ? u.toString() : null;
    } catch {
      return null;
    }
  };

  r.register({
    contract: { id: "h.http.read", operation: "http.read", idempotent: true, side_effect: "read", can_verify: true, timeout_ms: 8000 },
    simulated: false,
    description: "Re-issue an idempotent HTTPS GET against an allowlisted public host (real network).",
    async execute(p) {
      const url = readUrl(p);
      if (!url) return { ok: false, detail: "Refusing: URL must be https and on the read allowlist." };
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(7000), redirect: "manual" });
        return { ok: res.ok, detail: `GET ${url} → HTTP ${res.status}` };
      } catch (err) {
        return { ok: false, detail: `GET ${url} failed: ${String((err as Error).message ?? err).slice(0, 200)}` };
      }
    },
    async verify(p) {
      const url = readUrl(p);
      if (!url) return { state: "unknown", detail: "No allowlisted URL to verify against." };
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(7000), redirect: "manual" });
        const body = await res.text();
        return res.ok && body.length > 0
          ? { state: "completed", detail: `Independent read returned HTTP ${res.status} with ${body.length} bytes.` }
          : { state: "unknown", detail: `Independent read returned HTTP ${res.status} with ${body.length} bytes.` };
      } catch (err) {
        return { state: "unknown", detail: `Independent read failed: ${String((err as Error).message ?? err).slice(0, 200)}` };
      }
    },
  });

  return r;
}
