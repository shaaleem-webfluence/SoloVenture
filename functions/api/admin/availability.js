import { authenticateAdmin } from "../../_lib/access.js";
import { adminEmails, json, methodNotAllowed, validDate } from "../../_lib/http.js";

const VEHICLES = new Set(["ertiga", "swift"]);
const MAX_UPDATES = 366;
const MAX_FUTURE_DAYS = 730;

export async function onRequest({ request, env }) {
  if (request.method !== "PUT") return methodNotAllowed("PUT");
  const origin = request.headers.get("Origin");
  if (!origin || origin !== new URL(request.url).origin) return json({ error: "Cross-origin update rejected" }, 403);

  const auth = await authenticateAdmin(request, env);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("Content-Type") || "")) return json({ error: "Content-Type must be application/json" }, 415);

  let body;
  try {
    const reader = request.body?.getReader();
    if (!reader) return json({ error: "Invalid JSON" }, 400);
    const chunks = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 64 * 1024) {
        await reader.cancel();
        return json({ error: "Request is too large" }, 413);
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch { return json({ error: "Invalid JSON" }, 400); }
  if (!Number.isSafeInteger(body?.expectedRevision) || body.expectedRevision < 0 || !Array.isArray(body.updates) || body.updates.length < 1 || body.updates.length > MAX_UPDATES) {
    return json({ error: "Invalid availability update" }, 400);
  }

  const today = new Date().toISOString().slice(0, 10);
  const latest = new Date(Date.now() + MAX_FUTURE_DAYS * 86400000).toISOString().slice(0, 10);
  const seen = new Set();
  for (const item of body.updates) {
    if (!VEHICLES.has(item?.vehicleId) || !validDate(item?.date) || item.date < today || item.date > latest || typeof item.available !== "boolean") {
      return json({ error: "Invalid vehicle, date, or availability value" }, 400);
    }
    const key = `${item.vehicleId}:${item.date}`;
    if (seen.has(key)) return json({ error: "Duplicate vehicle date" }, 400);
    seen.add(key);
  }

  const emails = adminEmails(env);
  if (!emails) return json({ error: "Admin access is not configured" }, 503);
  const operationId = crypto.randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const statements = [env.DB.prepare(
    "UPDATE availability_meta SET revision = revision + 1, operation_id = ? WHERE id = 1 AND revision = ?",
  ).bind(operationId, body.expectedRevision)];

  for (const item of body.updates) {
    if (item.available) {
      statements.push(env.DB.prepare(
        "DELETE FROM vehicle_unavailable_dates WHERE vehicle_id = ? AND unavailable_date = ? AND EXISTS (SELECT 1 FROM availability_meta WHERE id = 1 AND operation_id = ?)",
      ).bind(item.vehicleId, item.date, operationId));
    } else {
      statements.push(env.DB.prepare(
        "INSERT INTO vehicle_unavailable_dates (vehicle_id, unavailable_date, updated_at, updated_by) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM availability_meta WHERE id = 1 AND operation_id = ?) ON CONFLICT (vehicle_id, unavailable_date) DO UPDATE SET updated_at = excluded.updated_at, updated_by = excluded.updated_by",
      ).bind(item.vehicleId, item.date, now, auth.email, operationId));
    }
  }

  const results = await env.DB.batch(statements);
  if ((results[0]?.meta?.changes || 0) !== 1) {
    const current = await env.DB.prepare("SELECT revision FROM availability_meta WHERE id = 1").first();
    return json({ error: "Availability changed in another session", revision: current?.revision ?? null }, 409);
  }
  return json({ ok: true, revision: body.expectedRevision + 1, updated: body.updates.length });
}
