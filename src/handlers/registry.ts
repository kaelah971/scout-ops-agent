// Handler registry: the ONLY things Scout can execute. Each declares its contract up front,
// and the policy engine reads that contract — not the agent's claim — when deciding risk.
import type { HandlerContract } from "../policy.ts";
import type { SpriteRuntime } from "../adapters/types.ts";

export type VerifyResult = { state: "completed" | "not_completed" | "unknown"; detail: string; observed_count?: number };
export type ExecResult = { ok: boolean; unavailable?: boolean; detail: string };

export interface HandlerPayload {
  operation: string;
  idempotency_key?: string;
  args?: Record<string, string | number | boolean | null>;
}

export interface RecoveryHandler {
  contract: HandlerContract;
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
  /** Replace whatever is registered for an operation (used when a console handler changes). */
  set(h: RecoveryHandler) {
    this.byOp.set(h.contract.operation, h);
  }
  remove(operation: string) {
    this.byOp.delete(operation);
  }
  /** Built-in operations cannot be shadowed by a console declaration. */
  has(operation: string) {
    return this.byOp.has(operation);
  }
  byId(id: string): RecoveryHandler | null {
    for (const h of this.byOp.values()) if (h.contract.id === id) return h;
    return null;
  }
  list() {
    return [...this.byOp.values()].map((h) => ({ ...h.contract, description: h.description, has_verification: !!h.verify }));
  }
}

/** Hosts an idempotent read may be re-issued against. Anything else is refused. */
const READ_HOSTS = new Set((process.env.SCOUT_READ_HOSTS ?? "api.github.com,httpbin.org").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean));

export function isReadAllowed(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && READ_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

function readUrl(p: HandlerPayload): string | null {
  const raw = typeof p.args?.url === "string" ? p.args.url : "";
  return isReadAllowed(raw) ? new URL(raw).toString() : null;
}

export function defaultRegistry(deps: { sprite: SpriteRuntime }): HandlerRegistry {
  const { sprite } = deps;
  const r = new HandlerRegistry();

  r.register({
    contract: { id: "h.http.read", operation: "http.read", idempotent: true, side_effect: "read", can_verify: true, timeout_ms: 8000 },
    description: "Re-issue an idempotent HTTPS GET against an allowlisted host. The URL comes from the operation's declared args, never from error text.",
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

  r.register({
    contract: { id: "h.sprite.cleanup", operation: "workspace.cleanup", idempotent: true, side_effect: "destructive", can_verify: true, timeout_ms: 30000 },
    description: "On the monitored Sprite: take a filesystem checkpoint, then remove one fixed directory. Nothing from the incident reaches the argv.",
    async execute() {
      const cp = await sprite.checkpoint("scout: before approved workspace.cleanup");
      if (!cp.available) return { ok: false, unavailable: true, detail: `Checkpoint unavailable: ${cp.note}` };
      const res = await sprite.exec(["rm", "-rf", "/tmp/scout-demo-scratch"]);
      if (!res.available) return { ok: false, unavailable: true, detail: `Exec unavailable: ${res.note}` };
      return { ok: res.exit_code === 0, detail: `Checkpoint ${cp.checkpoint_id}; cleanup exit code ${res.exit_code}.` };
    },
    async verify() {
      const res = await sprite.exec(["test", "!", "-e", "/tmp/scout-demo-scratch"]);
      if (!res.available) return { state: "unknown", detail: `Exec unavailable: ${res.note}` };
      return res.exit_code === 0
        ? { state: "completed", detail: "Directory no longer exists on the Sprite." }
        : { state: "not_completed", detail: "Directory still exists on the Sprite." };
    },
  });

  return r;
}
