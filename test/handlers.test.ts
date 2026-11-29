import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { defaultRegistry } from "../src/handlers/registry.ts";
import type { SpriteRuntime } from "../src/adapters/types.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const noSprite: SpriteRuntime = {
  name: "none",
  configured: () => false,
  health: async () => ({ ok: false, note: "no sprite" }),
  exec: async () => ({ available: false, note: "no sprite" }),
  checkpoint: async () => ({ available: false, note: "no sprite" }),
};

const handler = () => defaultRegistry({ sprite: noSprite }).forOperation("http.read")!;

test("http.read: refuses hosts outside the allowlist, and plain http", async () => {
  let called = false;
  globalThis.fetch = (async () => {
    called = true;
    return new Response("", { status: 200 });
  }) as typeof fetch;

  for (const url of [
    "https://evil.example.com/steal",
    "http://httpbin.org/get",
    "https://api.github.com.evil.example/zen",
    "file:///etc/passwd",
    "not a url",
  ]) {
    const r = await handler().execute({ operation: "http.read", args: { url } });
    assert.equal(r.ok, false, url);
    assert.match(r.detail, /Refusing/);
  }
  assert.equal(called, false, "no request may leave for a rejected URL");
});

test("http.read: follows an allowlisted https URL and reports the real status", async () => {
  globalThis.fetch = (async (url: any) => new Response("ok", { status: url.includes("403") ? 403 : 200 })) as typeof fetch;
  const ok = await handler().execute({ operation: "http.read", args: { url: "https://httpbin.org/status/200" } });
  assert.equal(ok.ok, true);
  assert.match(ok.detail, /HTTP 200/);

  const denied = await handler().execute({ operation: "http.read", args: { url: "https://httpbin.org/status/403" } });
  assert.equal(denied.ok, false);
  assert.match(denied.detail, /HTTP 403/);
});

test("http.read: verification is an independent read, and it is honest when it fails", async () => {
  globalThis.fetch = (async () => new Response("forecast", { status: 200 })) as typeof fetch;
  const v = await handler().verify!({ operation: "http.read", args: { url: "https://api.github.com/zen" } });
  assert.equal(v.state, "completed");

  globalThis.fetch = (async () => {
    throw new Error("ECONNRESET");
  }) as typeof fetch;
  const bad = await handler().verify!({ operation: "http.read", args: { url: "https://api.github.com/zen" } });
  assert.equal(bad.state, "unknown");
  assert.match(bad.detail, /ECONNRESET/);
});
