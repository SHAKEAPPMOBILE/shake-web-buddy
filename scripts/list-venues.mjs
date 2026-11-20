#!/usr/bin/env node
// Seed a city's cultural venues from this computer. OpenStreetMap's public servers refuse requests from cloud servers
// (including Supabase's edge), so the long tail of small venues is listed here, where they answer, and loaded into the
// same tables the edge crawler uses. The crawler then reads each venue's website; nothing else is needed.
//
//   SUPABASE_SERVICE_ROLE_KEY=... node scripts/list-venues.mjs "Lisbon" 38.7223 -9.1393 Europe/Lisbon
//
// (Node 22+; the key is the service-role key from the vault / dashboard. It is only used to write the tables.)
import dns from "node:dns";

globalThis.Deno = { resolveDns: async (h, t) => (t === "A" ? dns.promises.resolve4(h) : dns.promises.resolve6(h)) };
const { listVenues, cityKey } = await import("../supabase/functions/_shared/venue-sources.ts");

const [city, latS, lngS, tz = "UTC"] = process.argv.slice(2);
const lat = Number(latS), lng = Number(lngS);
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const URL_ = process.env.SUPABASE_URL ?? "https://mpgrjzubegorcijgfjri.supabase.co";
if (!city || !Number.isFinite(lat) || !Number.isFinite(lng) || !KEY) {
  console.error('usage: SUPABASE_SERVICE_ROLE_KEY=... node scripts/list-venues.mjs "<city>" <lat> <lng> [tz]');
  process.exit(1);
}

const rest = async (path, rows) => {
  const res = await fetch(`${URL_}/rest/v1/${path}`, {
    method: "POST",
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify(rows),
  });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
};

const log = [];
const venues = await listVenues(lat, lng, log);
console.log(log.join("\n"));
console.log(`${city}: ${venues.length} venues with a website`);
if (venues.length === 0) process.exit(2);

const key = cityKey(city);
const now = new Date().toISOString();
await rest("cultural_venue_cities", [{ key, city, lat, lng, tz, listed_at: now, list_tried_at: now, active_at: now }]);
const rows = venues.map((v) => ({ id: v.id, city_key: key, name: v.name, kind: v.kind, website: v.website, lat: v.lat, lng: v.lng, address: v.address }));
for (let i = 0; i < rows.length; i += 150) await rest("cultural_venues", rows.slice(i, i + 150));
const kinds = {};
for (const v of venues) kinds[v.kind] = (kinds[v.kind] ?? 0) + 1;
console.log("loaded:", kinds);
