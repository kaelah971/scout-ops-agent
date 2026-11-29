// Scout universal SDK. Outbound HTTPS only: no inbound port needed on the agent's host.
import { randomUUID } from "node:crypto";
import type { ScoutEventInput, SideEffect, ErrorClass } from "../src/contracts.ts";

export interface ScoutOptions {
  baseUrl: string; // e.g. https://my-scout.sprites.app
  projectKey: string;
  agentId: string;
  runtime?: { type: "fly_sprite" | "vps" | "local" | "other"; ref?: string };
  simulated?: boolean;
  fetchImpl?: typeof fetch;
}

export interface OperationInfo {
  name: string;
  service?: string;
  idempotent?: boolean;
  side_effect?: SideEffect;
  idempotency_key?: string;
}

export interface FailureInfo {
  class?: ErrorClass;
  code?: string;
  http_status?: number;
  message?: string;
}

export class Scout {
  private opts: ScoutOptions;
  constructor(opts: ScoutOptions) {
    this.opts = opts;
  }

  async send(e: Omit<ScoutEventInput, "schema_version" | "event_id" | "occurred_at" | "agent_id"> & { event_id?: string }) {
    const body: ScoutEventInput = {
      schema_version: "1",
      event_id: e.event_id ?? randomUUID(),
      occurred_at: new Date().toISOString(),
      agent_id: this.opts.agentId,
      runtime: this.opts.runtime,
      simulated: this.opts.simulated ?? false,
      ...e,
    };
    const f = this.opts.fetchImpl ?? fetch;
    // Retry delivery with the SAME event_id: the server deduplicates.
    let lastErr: unknown;
    for (let i = 0; i < 3; i++) {
      try {
        const res = await f(`${this.opts.baseUrl}/v1/events`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${this.opts.projectKey}` },
          body: JSON.stringify(body),
        });
        const json = (await res.json().catch(() => ({}))) as any;
        if (res.status >= 500) throw new Error(`scout ${res.status}`);
        if (!res.ok) throw Object.assign(new Error(`scout rejected event: ${json.error ?? res.status}`), { fatal: true });
        return json as { ok: boolean; duplicate: boolean; event_id: string; incident_id?: string };
      } catch (err: any) {
        lastErr = err;
        if (err?.fatal) throw err;
        await new Promise((r) => setTimeout(r, 200 * 2 ** i));
      }
    }
    throw lastErr;
  }

  startRun(runId: string = `run-${randomUUID().slice(0, 8)}`) {
    return new Run(this, runId);
  }
}

export class Run {
  private seq = 0;
  readonly scout: Scout;
  readonly runId: string;
  private started: Promise<unknown>;
  constructor(scout: Scout, runId: string) {
    this.scout = scout;
    this.runId = runId;
    this.started = scout.send({ event_type: "run_started", run_id: runId });
  }

  /** Wrap one step. Reports start/complete/fail; rethrows the original error. */
  async step<T>(stepName: string, op: OperationInfo, fn: () => Promise<T>, classify?: (err: unknown) => FailureInfo): Promise<T> {
    await this.started;
    const step_id = `${stepName}-${++this.seq}`;
    const operation = { idempotent: false, side_effect: "write" as const, ...op };
    await this.scout.send({ event_type: "step_started", run_id: this.runId, step_id, sequence: this.seq, operation });
    try {
      const out = await fn();
      await this.scout.send({ event_type: "step_completed", run_id: this.runId, step_id, sequence: this.seq, operation });
      return out;
    } catch (err) {
      const info = classify?.(err) ?? defaultClassify(err);
      const r = await this.scout.send({
        event_type: "step_failed",
        run_id: this.runId,
        step_id,
        sequence: this.seq,
        operation,
        error: { class: info.class ?? "unknown", code: info.code, http_status: info.http_status, message: info.message },
        evidence: (err as any)?.scoutMetadata ? { safe_metadata: (err as any).scoutMetadata } : undefined,
      });
      throw Object.assign(err as object, { scoutIncidentId: r.incident_id });
    }
  }

  complete() {
    return this.scout.send({ event_type: "run_completed", run_id: this.runId });
  }
  fail() {
    return this.scout.send({ event_type: "run_failed", run_id: this.runId });
  }
}

export class HttpError extends Error {
  status: number;
  scoutMetadata?: Record<string, string | number | boolean | null>;
  constructor(status: number, message: string, scoutMetadata?: Record<string, string | number | boolean | null>) {
    super(message);
    this.status = status;
    this.scoutMetadata = scoutMetadata;
  }
}

function defaultClassify(err: unknown): FailureInfo {
  if (err instanceof HttpError) {
    const s = err.status;
    return {
      http_status: s,
      class: s === 504 || s === 408 ? "timeout" : s >= 500 ? "http_5xx" : s === 429 ? "rate_limit" : s === 401 || s === 403 ? "permission" : "validation",
      message: err.message,
    };
  }
  const code = (err as any)?.code;
  if (code === "ETIMEDOUT" || (err as any)?.name === "TimeoutError") return { class: "timeout", code, message: String((err as any)?.message) };
  return { class: "unknown", code, message: String((err as any)?.message ?? err) };
}
