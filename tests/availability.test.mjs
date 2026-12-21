import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Script } from "node:vm";
import { DatabaseSync } from "node:sqlite";
import { onRequest as publicAvailability } from "../functions/api/availability.js";
import { onRequest as adminAvailability } from "../functions/api/admin/availability.js";
import { authenticateAdmin } from "../functions/_lib/access.js";
import { onRequest as galleryRange } from "../functions/public/videos/swift-gallery-faststart.mp4.js";

function createDatabase() {
  const native = new DatabaseSync(":memory:");
  native.exec(readFileSync(new URL("../migrations/0001_vehicle_availability.sql", import.meta.url), "utf8"));
  const statement = (sql, params = []) => ({
    sql,
    params,
    bind(...values) { return statement(sql, values); },
    async all() { return { results: native.prepare(sql).all(...params) }; },
    async first() { return native.prepare(sql).get(...params) ?? null; },
  });
  return {
    prepare(sql) { return statement(sql); },
    async batch(statements) {
      native.exec("BEGIN");
      try {
        const results = statements.map(({ sql, params }) => ({ meta: { changes: Number(native.prepare(sql).run(...params).changes) } }));
        native.exec("COMMIT");
        return results;
      } catch (error) {
        native.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

const localEnv = () => ({ DB: createDatabase(), AUTH_MODE: "local", ACCESS_ADMIN_EMAILS: "one@example.test,two@example.test" });
const readRequest = (method = "GET") => new Request("http://127.0.0.1:8788/api/availability?from=2027-01-01&to=2027-01-31", { method });
const writeRequest = (body, origin = "http://127.0.0.1:8788") => new Request("http://127.0.0.1:8788/api/admin/availability", {
  method: "PUT",
  headers: { Origin: origin, "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

test("admin updates are shared with public reads and available dates can be restored", async () => {
  const env = localEnv();
  const first = await adminAvailability({ request: writeRequest({ expectedRevision: 0, updates: [{ vehicleId: "ertiga", date: "2027-01-15", available: false }] }), env });
  assert.equal(first.status, 200);
  const publicResponse = await publicAvailability({ request: readRequest(), env });
  const data = await publicResponse.json();
  assert.deepEqual(data.unavailable.ertiga, ["2027-01-15"]);

  const restored = await adminAvailability({ request: writeRequest({ expectedRevision: 1, updates: [{ vehicleId: "ertiga", date: "2027-01-15", available: true }] }), env });
  assert.equal(restored.status, 200);
  const afterRestore = await publicAvailability({ request: readRequest(), env });
  assert.deepEqual((await afterRestore.json()).unavailable.ertiga, []);
});

test("admin can update a selected date range in one atomic write", async () => {
  const env = localEnv();
  const dates = ["2027-01-21", "2027-01-22", "2027-01-23", "2027-01-24"];
  const response = await adminAvailability({
    request: writeRequest({ expectedRevision: 0, updates: dates.map((date) => ({ vehicleId: "swift", date, available: false })) }),
    env,
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).updated, 4);
  const publicResponse = await publicAvailability({ request: readRequest(), env });
  assert.deepEqual((await publicResponse.json()).unavailable.swift, dates);
});

test("stale availability writes return 409 and make no partial changes", async () => {
  const env = localEnv();
  const first = await adminAvailability({ request: writeRequest({ expectedRevision: 0, updates: [{ vehicleId: "ertiga", date: "2027-01-15", available: false }] }), env });
  assert.equal(first.status, 200);
  const stale = await adminAvailability({ request: writeRequest({ expectedRevision: 0, updates: [
    { vehicleId: "swift", date: "2027-01-16", available: false },
    { vehicleId: "swift", date: "2027-01-17", available: false },
  ] }), env });
  assert.equal(stale.status, 409);
  const data = await (await publicAvailability({ request: readRequest(), env })).json();
  assert.deepEqual(data.unavailable.ertiga, ["2027-01-15"]);
  assert.deepEqual(data.unavailable.swift, []);
});

test("public availability is read-only and admin writes reject cross-origin requests", async () => {
  const env = localEnv();
  assert.equal((await publicAvailability({ request: readRequest("POST"), env })).status, 405);
  const crossOrigin = await adminAvailability({ request: writeRequest({ expectedRevision: 0, updates: [{ vehicleId: "swift", date: "2027-01-16", available: false }] }, "https://attacker.example"), env });
  assert.equal(crossOrigin.status, 403);
});

test("customer and admin page inline scripts parse", () => {
  for (const page of ["index.html", "rent.html", "admin/index.html"]) {
    const html = readFileSync(new URL(`../${page}`, import.meta.url), "utf8");
    const inlineScripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
      .map((match) => match[1].trim())
      .filter(Boolean);
    for (const [index, source] of inlineScripts.entries()) new Script(source, { filename: `${page}#script-${index + 1}` });
  }
});

test("Swift gallery video function serves valid byte ranges", async () => {
  const source = new Uint8Array([0, 1, 2, 3, 4, 5]);
  const context = (range) => ({
    request: new Request("https://solo.pages.dev/public/videos/swift-gallery-faststart.mp4", { headers: range ? { Range: range } : {} }),
    env: { ASSETS: { fetch: async () => new Response(source, { headers: { "Content-Type": "video/mp4", ETag: '"video-v1"' } }) } },
    next: async () => new Response("next"),
  });
  const partial = await galleryRange(context("bytes=2-4"));
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get("Content-Range"), "bytes 2-4/6");
  assert.deepEqual([...new Uint8Array(await partial.arrayBuffer())], [2, 3, 4]);
  const suffix = await galleryRange(context("bytes=-2"));
  assert.deepEqual([...new Uint8Array(await suffix.arrayBuffer())], [4, 5]);
  const invalid = await galleryRange(context("bytes=9-10"));
  assert.equal(invalid.status, 416);
  const full = await galleryRange(context(null));
  assert.equal(full.status, 200);
  assert.equal(full.headers.get("Accept-Ranges"), "bytes");
});

function encodePart(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

async function signedAccessToken(privateKey, claims) {
  const header = encodePart({ alg: "RS256", kid: "access-key-1", typ: "JWT" });
  const payload = encodePart(claims);
  const message = `${header}.${payload}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(message));
  return `${message}.${Buffer.from(signature).toString("base64url")}`;
}

test("Access verification enforces signature, app audience, and the exact two-email allowlist", async (context) => {
  const keys = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  Object.assign(jwk, { kid: "access-key-1", use: "sig", alg: "RS256" });
  context.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ keys: [jwk] }), { headers: { "Content-Type": "application/json" } }));
  const now = Math.floor(Date.now() / 1000);
  const env = { AUTH_MODE: "cloudflare-access", ACCESS_TEAM_DOMAIN: "solo-team.cloudflareaccess.com", ACCESS_AUD: "solo-admin-audience", ACCESS_ADMIN_EMAILS: "one@example.test,two@example.test" };
  const claims = { iss: "https://solo-team.cloudflareaccess.com", aud: ["solo-admin-audience"], iat: now, nbf: now, exp: now + 600, email: "one@example.test" };
  const good = await authenticateAdmin(new Request("https://solo.pages.dev/api/admin/availability", { headers: { "Cf-Access-Jwt-Assertion": await signedAccessToken(keys.privateKey, claims) } }), env);
  assert.deepEqual(good, { ok: true, email: "one@example.test" });

  const outsider = await authenticateAdmin(new Request("https://solo.pages.dev/api/admin/availability", { headers: { "Cf-Access-Jwt-Assertion": await signedAccessToken(keys.privateKey, { ...claims, email: "third@example.test" }) } }), env);
  assert.equal(outsider.status, 401);
  const wrongAudience = await authenticateAdmin(new Request("https://solo.pages.dev/api/admin/availability", { headers: { "Cf-Access-Jwt-Assertion": await signedAccessToken(keys.privateKey, { ...claims, aud: ["other-app"] }) } }), env);
  assert.equal(wrongAudience.status, 401);
  const expired = await authenticateAdmin(new Request("https://solo.pages.dev/api/admin/availability", { headers: { "Cf-Access-Jwt-Assertion": await signedAccessToken(keys.privateKey, { ...claims, exp: now - 1 }) } }), env);
  assert.equal(expired.status, 401);
});
