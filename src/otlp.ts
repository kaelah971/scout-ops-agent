// OpenTelemetry ingestion. Agents already emit spans; making them write our SDK first is a
// tax that stops adoption. A span becomes a step, a trace becomes a run, and the failure
// classification stays structured — we read status codes, never the message text.
import type { ErrorClass, ScoutEventInput, SideEffect } from "./contracts.ts";
import { redactString } from "./redact.ts";

type OtlpValue = {
  stringValue?: string;
  boolValue?: boolean;
  intValue?: string | number;
  doubleValue?: number;
  arrayValue?: { values?: OtlpValue[] };
  kvlistValue?: { values?: Array<{ key: string; value: OtlpValue }> };
};
type OtlpAttribute = { key: string; value: OtlpValue };
type OtlpSpan = {
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  name?: string;
  startTimeUnixNano?: string | number;
  endTimeUnixNano?: string | number;
  status?: { code?: number | string; message?: string };
  attributes?: OtlpAttribute[];
};
type OtlpPayload = {
  resourceSpans?: Array<{
    resource?: { attributes?: OtlpAttribute[] };
    scopeSpans?: Array<{ spans?: OtlpSpan[] }>;
    instrumentationLibrarySpans?: Array<{ spans?: OtlpSpan[] }>;
  }>;
};

export function attrValue(v: OtlpValue | undefined): string | number | boolean | null {
  if (!v) return null;
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.boolValue !== undefined) return v.boolValue;
  if (v.intValue !== undefined) return Number(v.intValue);
  if (v.doubleValue !== undefined) return v.doubleValue;
  if (v.arrayValue) return v.arrayValue.values?.map((x) => attrValue(x)).join(",") ?? null;
  return null;
}

export function attrMap(attrs: OtlpAttribute[] | undefined): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  for (const a of attrs ?? []) out[a.key] = attrValue(a.value);
  return out;
}

const nanosToIso = (v: string | number | undefined, fallback: number): string => {
  if (v === undefined) return new Date(fallback).toISOString();
  const nanos = Number(v);
  if (!Number.isFinite(nanos) || nanos <= 0) return new Date(fallback).toISOString();
  return new Date(Math.floor(nanos / 1_000_000)).toISOString();
};

const SIDES: SideEffect[] = ["none", "read", "write", "payment", "message", "destructive"];

function classify(httpStatus: number | null, type: string | null): ErrorClass {
  if (httpStatus !== null) {
    if (httpStatus === 401 || httpStatus === 403) return "permission";
    if (httpStatus === 404) return "not_found";
    if (httpStatus === 429) return "rate_limit";
    if (httpStatus >= 500) return "http_5xx";
    if (httpStatus >= 400) return "validation";
  }
  const t = (type ?? "").toLowerCase();
  if (t.includes("timeout") || t.includes("deadline")) return "timeout";
  if (t.includes("permission") || t.includes("forbidden") || t.includes("unauthor")) return "permission";
  if (t.includes("notfound") || t.includes("not_found")) return "not_found";
  if (t.includes("ratelimit") || t.includes("rate_limit")) return "rate_limit";
  return "unknown";
}

export interface OtlpResult {
  accepted: number;
  dropped: number;
  errors: string[];
  events: ScoutEventInput[];
}

export function otlpToEvents(payload: unknown, opts: { now?: number } = {}): OtlpResult {
  const now = opts.now ?? Date.now();
  const events: ScoutEventInput[] = [];
  const errors: string[] = [];
  let dropped = 0;

  const body = payload as OtlpPayload;
  const resourceSpans = Array.isArray(body?.resourceSpans) ? body.resourceSpans : null;
  if (!resourceSpans) return { accepted: 0, dropped: 0, errors: ["payload has no resourceSpans"], events };

  for (const rs of resourceSpans) {
    const resource = attrMap(rs.resource?.attributes);
    const serviceName = String(resource["service.name"] ?? resource["service.namespace"] ?? "otlp-agent").slice(0, 120);
    const spans = (rs.scopeSpans ?? rs.instrumentationLibrarySpans ?? []).flatMap((s) => s.spans ?? []);

    for (const span of spans) {
      const traceId = String(span.traceId ?? "").trim();
      const spanId = String(span.spanId ?? "").trim();
      const name = String(span.name ?? "").trim();
      if (!traceId || !spanId || !name) {
        dropped++;
        errors.push("span missing traceId, spanId or name");
        continue;
      }

      const attrs = attrMap(span.attributes);
      const httpStatus = attrs["http.status_code"] ?? attrs["http.response.status_code"];
      const httpNum = httpStatus === null || httpStatus === undefined ? null : Number(httpStatus);
      const statusCode = Number(span.status?.code ?? 0);
      const failed = statusCode === 2 || (httpNum !== null && httpNum >= 400);
      const errorType = attrs["error.type"] ? String(attrs["error.type"]) : null;
      const sideRaw = String(attrs["scout.side_effect"] ?? "write") as SideEffect;
      const side = SIDES.includes(sideRaw) ? sideRaw : "write";

      const operation = {
        name: name.slice(0, 120),
        service: serviceName,
        // Conservative: a span does not tell us an operation is idempotent, so we assume it is
        // not until the span says so. The handler contract still overrides this.
        idempotent: attrs["scout.idempotent"] === true || attrs["scout.idempotent"] === "true",
        side_effect: side,
      };

      events.push({
        schema_version: "1",
        event_id: `otlp:${traceId}:${spanId}:${failed ? "f" : "ok"}`,
        occurred_at: nanosToIso(span.startTimeUnixNano, now),
        agent_id: serviceName,
        run_id: traceId,
        event_type: failed ? "step_failed" : "step_completed",
        step_id: spanId,
        sequence: 0,
        operation,
        error: failed
          ? {
              class: classify(Number.isFinite(httpNum as number) ? (httpNum as number) : null, errorType),
              http_status: Number.isFinite(httpNum as number) ? (httpNum as number) : undefined,
              message: span.status?.message ? redactString(String(span.status.message)).slice(0, 500) : undefined,
            }
          : undefined,
        evidence: { safe_metadata: attrs["http.url"] ? { url: String(attrs["http.url"]).slice(0, 500) } : undefined },
        runtime: { type: "other", ref: "opentelemetry" },
        simulated: false,
      });
    }
  }

  return { accepted: events.length, dropped, errors: errors.slice(0, 10), events };
}
