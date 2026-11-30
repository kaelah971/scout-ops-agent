// Policy versions. A rule change is the one action that changes what SCOUT may do on its own,
// so it is versioned, attributed and reversible — and every proposal records the version that
// produced it, which is also what stops an approval outliving the rules it was granted under.
import type { DB } from "./db/pg.ts";
import { audit } from "./db/audit.ts";
import { DEFAULT_RULES, POLICY_VERSION, type PolicyRules } from "./policy.ts";
import { newId } from "./domain/ids.ts";
import { asJson } from "./domain/json.ts";

export interface PolicyVersion {
  version: string;
  rules: PolicyRules;
  note?: string | null;
  created_by?: string | null;
  created_at?: string;
  active: boolean;
}

export const SIDES = ["none", "read", "write", "payment", "message", "destructive"] as const;

export function validateRules(rules: unknown): string | null {
  if (rules === undefined) return null;
  if (typeof rules !== "object" || rules === null || Array.isArray(rules)) return "rules must be an object";
  const r = rules as Record<string, unknown>;
  if (r.max_auto_retries !== undefined && (typeof r.max_auto_retries !== "number" || r.max_auto_retries < 0 || r.max_auto_retries > 10))
    return "max_auto_retries must be a number between 0 and 10";
  if (r.min_confidence_for_auto !== undefined && (typeof r.min_confidence_for_auto !== "number" || r.min_confidence_for_auto < 0 || r.min_confidence_for_auto > 1))
    return "min_confidence_for_auto must be between 0 and 1";
  if (r.high_risk_side_effects !== undefined) {
    if (!Array.isArray(r.high_risk_side_effects)) return "high_risk_side_effects must be an array";
    for (const v of r.high_risk_side_effects) if (!SIDES.includes(String(v) as any)) return `unknown side effect: ${String(v)}`;
  }
  return null;
}

export interface RuleDiff {
  key: string;
  from: unknown;
  to: unknown;
}

export function diffRules(from: PolicyRules, to: PolicyRules): RuleDiff[] {
  const keys = new Set([...Object.keys(from ?? {}), ...Object.keys(to ?? {})]);
  const out: RuleDiff[] = [];
  for (const key of keys) {
    const a = (from as any)?.[key];
    const b = (to as any)?.[key];
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ key, from: a, to: b });
  }
  return out;
}

/** There is always an active policy: the first read creates the default one. */
export async function ensurePolicy(db: DB, projectId: string): Promise<PolicyVersion> {
  const active = await db.one<any>("select * from policies where project_id = $1 and active limit 1", [projectId]);
  if (active) return { version: active.version, rules: asJson<PolicyRules>(active.rules), note: active.note, created_by: active.created_by, created_at: active.created_at, active: true };
  await db.query("insert into policies (id, project_id, version, rules, note, created_by, active) values ($1,$2,$3,$4,$5,$6,true)", [
    newId("pol"),
    projectId,
    POLICY_VERSION,
    JSON.stringify(DEFAULT_RULES),
    "default rules",
    "system",
  ]);
  return { version: POLICY_VERSION, rules: DEFAULT_RULES, note: "default rules", created_by: "system", active: true };
}

export async function activePolicy(db: DB, projectId: string): Promise<PolicyVersion> {
  return ensurePolicy(db, projectId);
}

export async function policyHistory(db: DB, projectId: string): Promise<PolicyVersion[]> {
  const rows = await db.query<any>("select * from policies where project_id = $1 order by created_at desc", [projectId]);
  return rows.map((r) => ({ version: r.version, rules: asJson<PolicyRules>(r.rules), note: r.note, created_by: r.created_by, created_at: r.created_at, active: !!r.active }));
}

const nextVersion = (current: string): string => {
  const m = /^(\d{4}-\d{2}-\d{2})\.(\d+)$/.exec(current);
  const today = new Date().toISOString().slice(0, 10);
  if (m && m[1] === today) return `${today}.${Number(m[2]) + 1}`;
  return `${today}.1`;
};

export async function publishPolicy(
  db: DB,
  opts: { projectId: string; rules: Partial<PolicyRules>; note?: string; actor: string },
): Promise<{ error?: string; version?: PolicyVersion; diff?: RuleDiff[] }> {
  const bad = validateRules(opts.rules);
  if (bad) return { error: bad };
  const current = await activePolicy(db, opts.projectId);
  const next: PolicyRules = { ...current.rules, ...opts.rules };
  const diff = diffRules(current.rules, next);
  if (diff.length === 0) return { error: "no change: those rules are already active" };

  const version = nextVersion(current.version);
  await db.tx(async (tx) => {
    await tx.query("update policies set active = false where project_id = $1 and active", [opts.projectId]);
    await tx.query("insert into policies (id, project_id, version, rules, note, created_by, active) values ($1,$2,$3,$4,$5,$6,true)", [
      newId("pol"),
      opts.projectId,
      version,
      JSON.stringify(next),
      opts.note ?? null,
      opts.actor,
    ]);
    await audit(tx, opts.projectId, opts.actor, "policy.published", version, { from: current.version, diff });
  });

  return { version: { version, rules: next, note: opts.note ?? null, created_by: opts.actor, active: true }, diff };
}

/** Roll back by copying an old rule set forward as a new version — history stays linear. */
export async function revertPolicy(db: DB, opts: { projectId: string; version: string; actor: string }): Promise<{ error?: string; version?: PolicyVersion }> {
  const target = await db.one<any>("select * from policies where project_id = $1 and version = $2", [opts.projectId, opts.version]);
  if (!target) return { error: "version not found" };
  const r = await publishPolicy(db, { projectId: opts.projectId, rules: asJson<PolicyRules>(target.rules), note: `revert to ${opts.version}`, actor: opts.actor });
  if (r.error === "no change: those rules are already active") return { error: "that is already the active rule set" };
  return { version: r.version };
}
