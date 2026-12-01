// Handlers declared from the console instead of in code.
//
// This is what makes the product usable by someone who is not us: a person can tell SCOUT
// "payments.charge is not idempotent, it is a payment, here is how to check whether it
// landed" without shipping a TypeScript file. The declared contract becomes what the policy
// engine trusts, so a wrong declaration is a real risk — hence the https-only guard and the
// explicit side-effect classes on the form.
import type { DB } from "../db/pg.ts";
import type { SideEffect } from "../contracts.ts";
import type { HandlerPayload, RecoveryHandler } from "./registry.ts";

export interface HandlerConfigRow {
  id: string;
  project_id: string;
  operation: string;
  side_effect: SideEffect;
  idempotent: boolean;
  timeout_ms: number;
  execute_url: string;
  execute_method: string;
  verify_url: string | null;
  verify_expect: unknown;
  expect_count: number;
  count_field: string | null;
  description: string | null;
}

const BLOCKED_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "169.254.169.254", "metadata.google.internal"]);

/** Recovery calls leave the machine, so only https to a public name is allowed. */
export function safeEndpoint(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return null;
    if (BLOCKED_HOSTS.has(u.hostname)) return null;
    if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(u.hostname)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

function matches(status: number, body: string, expect: unknown): boolean {
  const e = (expect ?? {}) as { status?: number[]; json?: Record<string, unknown> };
  if (Array.isArray(e.status) && e.status.length && !e.status.includes(status)) return false;
  if (e.json) {
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      for (const [k, v] of Object.entries(e.json)) if (parsed[k] !== v) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export function handlerFromConfig(row: HandlerConfigRow): RecoveryHandler | null {
  const executeUrl = safeEndpoint(row.execute_url);
  if (!executeUrl) return null;
  const verifyUrl = row.verify_url ? safeEndpoint(row.verify_url) : null;

  const call = async (url: string, method: string, payload: HandlerPayload) => {
    const res = await fetch(url, {
      method,
      headers: { "content-type": "application/json" },
      body: method === "GET" ? undefined : JSON.stringify({ operation: payload.operation, idempotency_key: payload.idempotency_key ?? null, args: payload.args ?? {} }),
      redirect: "manual",
      signal: AbortSignal.timeout(Math.min(row.timeout_ms, 20_000)),
    });
    const body = await res.text();
    const host = new URL(url).host;
    return { status: res.status, ok: res.ok, body, detail: `${method} ${host}${new URL(url).pathname} → HTTP ${res.status}` };
  };

  return {
    contract: {
      id: `cfg:${row.id}`,
      operation: row.operation,
      idempotent: row.idempotent,
      side_effect: row.side_effect,
      can_verify: !!verifyUrl,
      timeout_ms: Math.min(row.timeout_ms, 20_000),
    },
    description: row.description ?? `Console handler for ${row.operation}`,
    async execute(payload) {
      try {
        const r = await call(executeUrl, row.execute_method.toUpperCase(), payload);
        return { ok: r.ok, detail: r.detail };
      } catch (err) {
        return { ok: false, detail: `Handler call failed: ${String((err as Error).message ?? err).slice(0, 200)}` };
      }
    },
    async verify(payload) {
      if (!verifyUrl) return { state: "unknown", detail: "No verification endpoint configured." };
      try {
        const r = await call(verifyUrl, "GET", payload);
        const ok = matches(r.status, r.body, row.verify_expect);
        // A count in the provider's answer is what catches a silent duplicate, not the status.
        let observed: number | undefined;
        if (row.count_field) {
          try {
            const parsed = JSON.parse(r.body) as Record<string, unknown>;
            const raw = row.count_field.split(".").reduce<any>((acc, k) => (acc == null ? acc : acc[k]), parsed);
            if (typeof raw === "number") observed = raw;
          } catch {
            /* not JSON: no count */
          }
        }
        return ok
          ? { state: "completed" as const, detail: `${r.detail} — matched the declared expectation`, observed_count: observed }
          : { state: "not_completed" as const, detail: `${r.detail} — did not match`, observed_count: observed };
      } catch (err) {
        return { state: "unknown", detail: `Verification call failed: ${String((err as Error).message ?? err).slice(0, 200)}` };
      }
    },
  };
}

/** One console handler for an operation, read fresh — the worker is a different process. */
export async function configuredHandlerFor(db: DB, projectId: string, operation: string): Promise<RecoveryHandler | null> {
  const row = await db.one<HandlerConfigRow & { id: string }>(
    "select * from handler_configs where project_id = $1 and operation = $2 and disabled = false limit 1",
    [projectId, operation],
  );
  return row ? handlerFromConfig(row) : null;
}

export async function configuredHandlerById(db: DB, projectId: string, id: string): Promise<RecoveryHandler | null> {
  const rowId = id.startsWith("cfg:") ? id.slice(4) : id;
  const row = await db.one<HandlerConfigRow & { id: string }>("select * from handler_configs where id = $1 and project_id = $2 and disabled = false", [rowId, projectId]);
  return row ? handlerFromConfig(row) : null;
}

export async function configuredHandlers(db: DB, projectId: string): Promise<RecoveryHandler[]> {
  const rows = await db.query<HandlerConfigRow & { id: string }>(
    "select * from handler_configs where project_id = $1 and disabled = false order by created_at",
    [projectId],
  );
  return rows.map(handlerFromConfig).filter((h): h is RecoveryHandler => h !== null);
}
