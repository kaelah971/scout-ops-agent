// SQLite system of record (node:sqlite). Postgres in the full design; SQLite for the hackathon slice.
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";

export type DB = DatabaseSync;

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, key_prefix TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agents (
  id TEXT NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id), runtime_type TEXT, runtime_ref TEXT,
  last_seen TEXT, PRIMARY KEY (project_id, id)
);
CREATE TABLE IF NOT EXISTS events (
  event_id TEXT NOT NULL, project_id TEXT NOT NULL, run_id TEXT NOT NULL, event_type TEXT NOT NULL,
  occurred_at TEXT NOT NULL, received_at TEXT NOT NULL, simulated INTEGER NOT NULL, body TEXT NOT NULL,
  PRIMARY KEY (project_id, event_id)
);
CREATE TABLE IF NOT EXISTS runs (
  project_id TEXT NOT NULL, id TEXT NOT NULL, agent_id TEXT NOT NULL, status TEXT NOT NULL,
  started_at TEXT, ended_at TEXT, runtime_type TEXT, simulated INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, id)
);
CREATE TABLE IF NOT EXISTS steps (
  project_id TEXT NOT NULL, run_id TEXT NOT NULL, id TEXT NOT NULL, sequence INTEGER, name TEXT, service TEXT,
  status TEXT NOT NULL, started_at TEXT, ended_at TEXT, operation TEXT, error TEXT,
  PRIMARY KEY (project_id, run_id, id)
);
CREATE TABLE IF NOT EXISTS incidents (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, run_id TEXT NOT NULL, step_id TEXT NOT NULL, event_id TEXT NOT NULL,
  status TEXT NOT NULL, severity TEXT, error_signature TEXT, diagnosis TEXT, simulated INTEGER NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE (project_id, event_id)
);
CREATE TABLE IF NOT EXISTS assessments (
  id TEXT PRIMARY KEY, incident_id TEXT NOT NULL, provider TEXT NOT NULL, question_set_version TEXT NOT NULL,
  status TEXT NOT NULL, answers TEXT, raw TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memory_refs (
  id TEXT PRIMARY KEY, incident_id TEXT NOT NULL, kind TEXT NOT NULL, vector_id TEXT, status TEXT NOT NULL,
  detail TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY, incident_id TEXT NOT NULL, handler_id TEXT, outcome TEXT NOT NULL, risk TEXT NOT NULL,
  reasons TEXT NOT NULL, payload TEXT NOT NULL, payload_hash TEXT NOT NULL, policy_version TEXT NOT NULL,
  status TEXT NOT NULL, expires_at TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY, proposal_id TEXT NOT NULL, approver TEXT NOT NULL, decision TEXT NOT NULL,
  reason TEXT, payload_hash TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS attempts (
  id TEXT PRIMARY KEY, proposal_id TEXT NOT NULL, action_id TEXT NOT NULL UNIQUE, handler_id TEXT NOT NULL,
  kind TEXT NOT NULL, result TEXT NOT NULL, detail TEXT, started_at TEXT NOT NULL, ended_at TEXT
);
CREATE TABLE IF NOT EXISTS audit (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, actor TEXT NOT NULL, event_type TEXT NOT NULL,
  entity_ref TEXT, details TEXT, created_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;
`;

export function openDb(path: string): DB {
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  return db;
}

export const now = () => new Date().toISOString();
export const newId = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Stable JSON (sorted keys) so payload hashes are reproducible. */
export function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v as object)
      .filter((k) => (v as any)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify((v as any)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

export function ensureProject(db: DB, projectId: string, name: string, apiKey: string) {
  const hash = sha256(apiKey);
  const existing = db.prepare("SELECT id FROM projects WHERE id = ?").get(projectId);
  if (existing) {
    db.prepare("UPDATE projects SET key_hash = ?, key_prefix = ? WHERE id = ?").run(hash, apiKey.slice(0, 8), projectId);
  } else {
    db.prepare("INSERT INTO projects (id, name, key_hash, key_prefix, created_at) VALUES (?,?,?,?,?)").run(
      projectId,
      name,
      hash,
      apiKey.slice(0, 8),
      now(),
    );
  }
}

export function projectForKey(db: DB, apiKey: string): string | null {
  const row = db.prepare("SELECT id FROM projects WHERE key_hash = ? AND status = 'active'").get(sha256(apiKey)) as
    | { id: string }
    | undefined;
  return row?.id ?? null;
}

export function audit(db: DB, projectId: string, actor: string, eventType: string, entityRef: string, details: unknown) {
  db.prepare("INSERT INTO audit (project_id, actor, event_type, entity_ref, details, created_at) VALUES (?,?,?,?,?,?)").run(
    projectId,
    actor,
    eventType,
    entityRef,
    JSON.stringify(details ?? null),
    now(),
  );
}
