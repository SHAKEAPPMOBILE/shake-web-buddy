import { meetupPlace, eventbriteSlugs } from "../_shared/city-sources.ts";
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.2";
import { isValidTz } from "../_shared/event-sources.ts";
import { crawlBatch, crawlVenue, ensureListing, listVenues } from "../_shared/venue-sources.ts";
import { fetchPage } from "../_shared/safe-fetch.ts";

// Venue crawler worker: reads the websites of a city's cultural venues (found in OpenStreetMap) for upcoming events.
// Called by discover-events with the service-role key, never by the app.
//   { city, lat, lng, tz }                list the city's venues if needed, then crawl one batch and wait for it
//   { city, lat, lng, tz, async: true }   the same, but answer at once and do the work afterwards (background kicks)
// A batch is small on purpose: edge functions have a short CPU budget, and each run gets its own. When venues are
// still due, a run starts the next one (async) before it finishes, so a city is worked through batch by batch.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const BATCH = 14;
const MAX_DEPTH = 40; // up to ~550 venues per kick

// deno-lint-ignore no-explicit-any
const edge = () => (globalThis as any).EdgeRuntime as { waitUntil?: (p: Promise<unknown>) => void } | undefined;

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    if (!serviceKey || (req.headers.get("Authorization") ?? "").replace("Bearer ", "") !== serviceKey) return json({ ok: false, error: "unauthorized" }, 401);
    const body = await req.json().catch(() => ({}));
    // Nightly refresh (cron): every city someone searched in the last 45 days whose venues are stale gets its own background run.
    if (body?.all === true) {
      const dbAll = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
      const since = new Date(Date.now() - 45 * 86400_000).toISOString();
      const stale = new Date(Date.now() - 20 * 3600_000).toISOString();
      const { data: cities } = await dbAll.from("cultural_venue_cities").select("city, lat, lng, tz, last_run_at").gte("active_at", since).not("listed_at", "is", null).limit(60);
      const due = (cities ?? []).filter((c) => !c.last_run_at || c.last_run_at < stale);
      await Promise.all(due.map((c) => fetch(`${supabaseUrl}/functions/v1/crawl-venues`, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${serviceKey}` },
        body: JSON.stringify({ city: c.city, lat: c.lat, lng: c.lng, tz: c.tz ?? "UTC", async: true }),
      }).then((r) => r.body?.cancel()).catch(() => {})));
      return json({ ok: true, cities: (cities ?? []).length, refreshed: due.length });
    }
    const city = typeof body?.city === "string" ? body.city.trim().slice(0, 80) : "";
    const lat = Number(body?.lat), lng = Number(body?.lng);
    if (!city || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return json({ ok: false, error: "bad_request" }, 400);
    const tz = isValidTz(body?.tz) ? (body.tz as string) : "UTC";
    const depth = Math.max(0, Math.min(MAX_DEPTH, Number(body?.depth) || 0));
    const batch = Math.max(1, Math.min(20, Number(body?.batch) || BATCH));
    if (typeof body?.probe === "string") {
      const t0 = Date.now();
      const page = await fetchPage(body.probe, 10_000);
      const robots = await fetchPage(`${new URL(body.probe).origin}/robots.txt`, 5000);
      const out = await crawlVenue({ website: body.probe }, tz, new Date());
      return json({ ok: true, fetch: page.ok ? `ok ${page.html.length}b` : page.reason, robots: robots.ok ? `ok ${robots.html.length}b` : robots.reason, crawl: out.status, strategy: out.strategy, events: out.events.length, ms: Date.now() - t0 });
    }
    if (body?.places === true) { const [place, slugs] = await Promise.all([meetupPlace(city, lat, lng), eventbriteSlugs(city, lat, lng)]); return json({ ok: true, place, slugs }); }
    if (typeof body?.raw === "string") { const r = await fetch(body.raw, { headers: { "User-Agent": "SHAKE-EventCheck/1.0 (+https://www.shakeapp.today)", Accept: "application/json" }, signal: AbortSignal.timeout(8000) }).catch((e) => e as Error); return json({ ok: true, raw: r instanceof Error ? String(r) : { status: r.status, body: (await r.text()).slice(0, 500) } }); }
    if (body?.echo === true) {
      const r = await fetch("https://httpbin.org/headers", { headers: { "User-Agent": "SHAKE-EventCheck/1.0 (+https://www.shakeapp.today)", Accept: "application/json" } }).then((x) => x.text()).catch((e) => String(e));
      return json({ ok: true, echo: r.slice(0, 600) });
    }
    if (body?.debug === true) { const log: string[] = []; const v = await listVenues(lat, lng, log); return json({ ok: true, listed: v.length, log }); }
    const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

    const run = async () => {
      const { key, venues } = await ensureListing(db, { city, lat, lng, tz });
      if (venues === 0) return { venues: 0, crawled: 0 };
      const r = await crawlBatch(db, key, tz, batch);
      // More left: start the next batch in a fresh run, which answers at once so runs never nest.
      if (r.left && body?.chain !== false && depth < MAX_DEPTH && edge()?.waitUntil) {
        edge()!.waitUntil!(fetch(`${supabaseUrl}/functions/v1/crawl-venues`, {
          method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${serviceKey}` },
          body: JSON.stringify({ city, lat, lng, tz, depth: depth + 1, async: true }),
        }).then((x) => x.body?.cancel()).catch(() => {}));
      }
      return { venues, ...r, depth };
    };

    if (body?.async === true && edge()?.waitUntil) {
      edge()!.waitUntil!(run().catch((e) => console.error("[crawl-venues] background:", (e as Error).message)));
      return json({ ok: true, queued: true, depth });
    }
    return json({ ok: true, ...(await run()) });
  } catch (e) {
    console.error("[crawl-venues]", (e as Error).message);
    return json({ ok: false, error: "failed", detail: (e as Error).message.slice(0, 200) }, 500);
  }
});
