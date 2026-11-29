// Versioned event contract (v1). Everything that arrives here is untrusted data.
import { z } from "zod";

export const SCHEMA_VERSION = "1";
export const MAX_EVENT_BYTES = 16 * 1024;

export const EVENT_TYPES = [
  "run_started",
  "step_started",
  "step_completed",
  "step_failed",
  "run_completed",
  "run_failed",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

// Side-effect class of an operation. This drives risk, not the error text.
export const SIDE_EFFECTS = ["none", "read", "write", "payment", "message", "destructive"] as const;
export type SideEffect = (typeof SIDE_EFFECTS)[number];

export const ERROR_CLASSES = [
  "http_5xx",
  "timeout",
  "rate_limit",
  "permission",
  "not_found",
  "validation",
  "unknown",
] as const;
export type ErrorClass = (typeof ERROR_CLASSES)[number];

const id = z.string().min(1).max(128).regex(/^[A-Za-z0-9._:-]+$/, "invalid id characters");

export const EventSchema = z.object({
  schema_version: z.literal(SCHEMA_VERSION),
  event_id: id,
  event_type: z.enum(EVENT_TYPES),
  occurred_at: z.iso.datetime({ offset: true }),
  agent_id: id,
  run_id: id,
  step_id: id.optional(),
  sequence: z.number().int().min(0).max(1_000_000).optional(),
  simulated: z.boolean().default(false),
  runtime: z
    .object({
      type: z.enum(["fly_sprite", "vps", "local", "other"]),
      ref: z.string().max(200).optional(),
    })
    .optional(),
  operation: z
    .object({
      name: z.string().min(1).max(120),
      service: z.string().max(120).optional(),
      idempotent: z.boolean().default(false),
      side_effect: z.enum(SIDE_EFFECTS).default("write"),
      idempotency_key: z.string().max(200).optional(),
    })
    .optional(),
  error: z
    .object({
      class: z.enum(ERROR_CLASSES).default("unknown"),
      code: z.string().max(60).optional(),
      http_status: z.number().int().min(100).max(599).optional(),
      message: z.string().max(2000).optional(),
    })
    .optional(),
  evidence: z
    .object({
      correlation_id: z.string().max(200).optional(),
      safe_metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
    })
    .optional(),
});

export type ScoutEvent = z.infer<typeof EventSchema>;
export type ScoutEventInput = z.input<typeof EventSchema>;

export type ParseResult = { ok: true; event: ScoutEvent } | { ok: false; error: string };

export function parseEvent(raw: unknown): ParseResult {
  const size = Buffer.byteLength(JSON.stringify(raw ?? null), "utf8");
  if (size > MAX_EVENT_BYTES) return { ok: false, error: `event exceeds ${MAX_EVENT_BYTES} bytes` };
  if (raw && typeof raw === "object" && "schema_version" in raw && (raw as any).schema_version !== SCHEMA_VERSION) {
    return { ok: false, error: `unsupported schema_version; expected "${SCHEMA_VERSION}"` };
  }
  const r = EventSchema.safeParse(raw);
  if (!r.success) {
    return { ok: false, error: r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ") };
  }
  const e = r.data;
  if (e.event_type.startsWith("step_") && !e.step_id) return { ok: false, error: "step events require step_id" };
  if (e.event_type === "step_failed" && !e.error) return { ok: false, error: "step_failed requires error" };
  return { ok: true, event: e };
}
