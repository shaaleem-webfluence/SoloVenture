import { json, methodNotAllowed, validDate } from "../_lib/http.js";

const VEHICLES = new Set(["ertiga", "swift"]);
const MAX_RANGE_DAYS = 400;

export async function onRequest({ request, env }) {
  if (request.method !== "GET") return methodNotAllowed("GET");
  const url = new URL(request.url);
  const today = new Date().toISOString().slice(0, 10);
  const defaultEnd = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const from = url.searchParams.get("from") || today;
  const to = url.searchParams.get("to") || defaultEnd;
  if (!validDate(from) || !validDate(to) || from > to) return json({ error: "Invalid date range" }, 400);
  const span = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000;
  if (span > MAX_RANGE_DAYS) return json({ error: "Date range is too large" }, 400);

  const results = await env.DB.prepare(
    "SELECT vehicle_id, unavailable_date FROM vehicle_unavailable_dates WHERE unavailable_date BETWEEN ? AND ? ORDER BY unavailable_date, vehicle_id",
  ).bind(from, to).all();
  const unavailable = Object.fromEntries([...VEHICLES].map((vehicle) => [vehicle, []]));
  for (const row of results.results || []) {
    if (VEHICLES.has(row.vehicle_id)) unavailable[row.vehicle_id].push(row.unavailable_date);
  }
  const meta = await env.DB.prepare("SELECT revision FROM availability_meta WHERE id = 1").first();
  return json({ revision: meta?.revision ?? 0, from, to, unavailable });
}
