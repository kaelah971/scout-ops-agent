// Operators. One token per person, hashed at rest, so an approval carries a name and a role
// rather than a shared secret.
import { createHash, randomBytes } from "node:crypto";
import type { DB } from "../db/pg.ts";
import { newId } from "../domain/ids.ts";

export type Role = "owner" | "member" | "viewer";
export const ROLES: Role[] = ["owner", "member", "viewer"];

export interface Principal {
  id: string;
  email: string;
  role: Role;
  name?: string | null;
}

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

export function roleAtLeast(role: Role, min: Role): boolean {
  const rank: Record<Role, number> = { viewer: 0, member: 1, owner: 2 };
  return rank[role] >= rank[min];
}

export async function createUser(
  db: DB,
  opts: { workspaceId: string; email: string; role: Role; name?: string; token?: string },
): Promise<{ user: Principal; token: string }> {
  const token = opts.token ?? `sk_user_${randomBytes(24).toString("base64url")}`;
  const id = newId("usr");
  await db.query(
    "insert into users (id, workspace_id, email, name, role, token_hash) values ($1,$2,$3,$4,$5,$6)",
    [id, opts.workspaceId, opts.email.toLowerCase(), opts.name ?? null, opts.role, hash(token)],
  );
  return { user: { id, email: opts.email.toLowerCase(), role: opts.role, name: opts.name ?? null }, token };
}

export async function principalForToken(db: DB, token: string): Promise<Principal | null> {
  if (!token) return null;
  const row = await db.one<Principal & { disabled: boolean }>(
    "select id, email, role, name, disabled from users where token_hash = $1",
    [hash(token)],
  );
  if (!row || row.disabled) return null;
  await db.query("update users set last_seen_at = now() where id = $1", [row.id]);
  return { id: row.id, email: row.email, role: row.role, name: row.name };
}

export async function ensureOwner(db: DB, workspaceId: string, email: string, token: string): Promise<Principal> {
  const existing = await db.one<Principal>("select id, email, role, name from users where workspace_id = $1 order by created_at limit 1", [workspaceId]);
  if (existing) return existing;
  const { user } = await createUser(db, { workspaceId, email, role: "owner", name: "Owner", token });
  return user;
}

export async function listUsers(db: DB, workspaceId: string) {
  return db.query("select id, email, name, role, created_at, last_seen_at, disabled from users where workspace_id = $1 order by created_at", [workspaceId]);
}

export async function setUserDisabled(db: DB, workspaceId: string, userId: string, disabled: boolean) {
  await db.query("update users set disabled = $1 where id = $2 and workspace_id = $3 and role <> 'owner'", [disabled, userId, workspaceId]);
}
