// Integration adapter interfaces. Implementations must never fabricate results:
// when a provider is not configured or fails, they say so.
import type { Assessment } from "../policy.ts";

export interface IncidentContext {
  incident_id: string;
  simulated: boolean;
  runtime: string;
  operation: { name: string; service?: string; idempotent: boolean; side_effect: string };
  error: { class: string; code?: string; http_status?: number; message?: string };
  prior_steps: Array<{ sequence: number | null; name: string | null; status: string }>;
  error_signature: string;
}

export interface AssessmentResult extends Assessment {
  provider: string;
  question_set_version: string;
  note?: string;
  raw?: unknown;
}

export interface Assessor {
  name: string;
  configured(): boolean;
  assess(ctx: IncidentContext): Promise<AssessmentResult>;
}

export interface MemoryHit {
  id: string;
  score: number;
  summary: string;
  verification_status: "observed" | "hypothesized" | "verified" | "disproven";
  provenance: string;
}

export interface MemoryStore {
  name: string;
  configured(): boolean;
  query(ctx: IncidentContext, topK: number): Promise<{ status: "ok" | "unavailable"; hits: MemoryHit[]; note?: string }>;
  upsert(record: {
    id: string;
    summary: string;
    metadata: Record<string, string | number | boolean>;
  }): Promise<{ status: "ok" | "unavailable"; note?: string }>;
  /** Erasure: drop the vector when an incident is deleted, so memory cannot outlive it. */
  delete?(ids: string[]): Promise<{ status: "ok" | "unavailable"; note?: string }>;
}

export interface ExecResult {
  available: boolean;
  exit_code?: number;
  stdout?: string;
  stderr?: string;
  note?: string;
}

export interface SpriteRuntime {
  name: string;
  configured(): boolean;
  health(): Promise<{ ok: boolean; note: string; receipt?: unknown }>;
  exec(cmd: string[]): Promise<ExecResult>;
  checkpoint(reason: string): Promise<{ available: boolean; checkpoint_id?: string; note?: string }>;
}
export const QUESTION_SET_VERSION = "scout-q1";
