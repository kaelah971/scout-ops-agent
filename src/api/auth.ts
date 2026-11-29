// Authentication for a single-operator deployment.
//
// Two principals, two mechanisms:
//   - Agents present a project key. Only a SHA-256 hash is stored, keys are listed by prefix
//     and can be revoked, and the plaintext is shown once at creation.
//   - The operator presents the admin token, exchanged for a signed, HttpOnly session cookie.
//
// This is deliberately not a password system and not a multi-user auth provider. The PRD
// calls for a mature provider with real accounts; that is the next step, and this file is
// the seam where it goes.
import { createHmac, timingSafeEqual, randomBytes, createHash } from "node:crypto";
import type { DB } from "../db/pg.ts";
import { newId } from "../domain/ids.ts";

export const SESSION_COOKIE = "scout_session";

function sign(secret: string, payload: string) {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function issueSession(secret: string, ttlMs = 12 * 60 * 60 * 1000) {
  const exp = Date.now() + ttlMs;
  return `${exp}.${sign(secret, `scout:${exp}`)}`;
}

export function verifySession(secret: string, value: string | undefined): boolean {
  if (!value) return false;
  const [exp, sig] = value.split(".");
  if (!exp || !sig) return false;
  if (Number(exp) < Date.now()) return false;
  const expected = sign(secret, `scout:${exp}`);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function safeEqual(a: string, b: string) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

export function newProjectKey() {
  const key = `sk_${randomBytes(24).toString("base64url")}`;
  return { key, prefix: key.slice(0, 11), hash: hashKey(key) };
}

/** Create a project key and return the plaintext exactly once. */
export async function issueProjectKey(db: DB, projectId: string, label: string) {
  const { key, prefix, hash } = newProjectKey();
  await db.query("insert into project_keys (id, project_id, prefix, key_hash, label) values ($1,$2,$3,$4,$5)", [
    newId("key"),
    projectId,
    prefix,
    hash,
    label,
  ]);
  return key;
}

export async function projectForKey(db: DB, key: string): Promise<string | null> {
  const row = await db.one<{ project_id: string }>("select project_id from project_keys where key_hash = $1 and revoked_at is null", [hashKey(key)]);
  return row?.project_id ?? null;
}

export function bearer(header: string | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1].trim() : null;
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}
