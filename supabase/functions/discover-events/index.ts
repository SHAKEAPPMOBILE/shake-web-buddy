import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.2";
import { isValidTz } from "../_shared/event-sources.ts";
import { addEventbriteTimes, categoryFor, gatherFree, geocodeCity, pickByCategory, pickFree, type ExtraSource } from "../_shared/city-sources.ts";
import { cityKey, venueEventsNear } from "../_shared/venue-sources.ts";
import { openDataEvents } from "../_shared/open-data.ts";

// "Find on the web": what is on in the person's city over the next 7 days that matches their signup interests,
// kept as a personal list for one week. Entirely free sources (Luma's city feed, Meetup's public search, Eventbrite's public listings, Ticketmaster's free API,
// the venue crawler: the cultural spaces of the city, whose own websites are read for events, and cities' open-data agendas), no paid search and no AI calls.
//   • one search per person per week (the saved list comes back for free until it expires)
//   • an empty search can be retried after an hour
//   • changing interests allows a redo (up to 3 a week)

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const WINDOW_DAYS = 7;
const MAX_EVENTS = 12;
const EMPTY_RETRY_MS = 60 * 60 * 1000;
const BUSY_MS = 2 * 60 * 1000;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const str = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const s = v.replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : null;
};

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const supabase = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
    const token = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");
    const body = await req.json().catch(() => ({}));
    // Shared city-level cache (Eventbrite), so many people in one city cost one fetch.
    const cache = {
      async get(key: string) {
        const { data } = await supabase.from("web_page_cache").select("body, fetched_at").eq("key", key).maybeSingle();
        return data ? { body: data.body, ageMs: Date.now() - new Date(data.fetched_at).getTime() } : null;
      },
      async set(key: string, body: unknown) { await supabase.from("web_page_cache").upsert({ key, body, fetched_at: new Date().toISOString() }); },
    };

    const isService = token === serviceKey;
    let userId: string | null = null;
    if (isService) userId = typeof body?.user_id === "string" ? body.user_id : null;
    else userId = (await supabase.auth.getUser(token)).data.user?.id ?? null;
    if (!userId) return json({ ok: false, error: "unauthorized" }, 401);

    const city = str(body?.city, 80);
    if (!city) return json({ ok: false, error: "no_city" }, 400);
    const tz = isValidTz(body?.tz) ? (body.tz as string) : "UTC";
    const now = new Date();

    // This person's interests drive the search; the key lets us tell when they changed them.
    const { data: profile } = await supabase.from("profiles").select("interests").eq("user_id", userId).maybeSingle();
    const interests = ((profile?.interests as string[] | null) ?? [])
      .map((i) => String(i).replace(/[^\p{L}\p{N} &'\-]/gu, "").trim().slice(0, 30))
      .filter(Boolean)
      .slice(0, 14);
    const interestsKey = [...interests].sort().join("|");

    // Already searched this week? Hand back the same list, for free. The one way past that: they changed their
    // interests since the last search and asked for a redo (up to 3 a week).
    const { data: run } = await supabase.from("discover_runs").select("ran_at, expires_at, found, interests_key, reruns, city").eq("user_id", userId).maybeSingle();
    let reruns = 0;
    // A saved list belongs to the city it was made for: a different city means a fresh search.
    if (run && run.city === city && !(isService && body?.force)) {
      const ran = new Date(run.ran_at).getTime();
      if (run.found < 0 && now.getTime() - ran < BUSY_MS) return json({ ok: true, status: "busy" });
      const wantsRedo = body?.refresh === true && run.found >= 0 && (run.interests_key ?? "") !== interestsKey && (run.reruns ?? 0) < 3 && now.getTime() - ran > 20_000;
      if (wantsRedo) {
        reruns = (run.reruns ?? 0) + 1;
      } else if (run.found >= 0 && new Date(run.expires_at) > now && (run.found > 0 || now.getTime() - ran < EMPTY_RETRY_MS)
        && (now.getTime() - ran < 24 * 3600_000 || ((await supabase.from("discovered_events").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("featured", false)).count ?? 0) > 0)) {
        // (A list saved before the type filter existed has no extras: after a day it is searched again instead of being reused all week.)
        return json({ ok: true, status: "cached", expires_at: run.expires_at, found: run.found, can_redo: (run.interests_key ?? "") !== interestsKey && (run.reruns ?? 0) < 3 });
      }
    }

    // Claim the slot first so a double tap can't run two searches.
    const expiresAt = new Date(now.getTime() + WINDOW_DAYS * 86400_000);
    await supabase.from("discover_runs").upsert({ user_id: userId, city, ran_at: now.toISOString(), expires_at: expiresAt.toISOString(), found: -1, interests_key: interestsKey, reruns });

    try {
      // Where the city is: the app sends it; otherwise look it up.
      let lat = typeof body?.lat === "number" && Math.abs(body.lat) <= 90 ? (body.lat as number) : null;
      let lng = typeof body?.lng === "number" && Math.abs(body.lng) <= 180 ? (body.lng as number) : null;
      if (lat == null || lng == null) { const g = await geocodeCity(city); lat = g?.lat ?? null; lng = g?.lng ?? null; }

      // The venue crawler (see crawl-venues): a brand-new city is listed and its first venues read right now, so this very
      // search already has them; a known city is refreshed in the background when it has gone stale.
      const kickCrawl = (wait: boolean, chain: boolean) => fetch(`${supabaseUrl}/functions/v1/crawl-venues`, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${serviceKey}` },
        body: JSON.stringify({ city, lat, lng, tz, async: !wait, chain }),
      }).then((r) => r.body?.cancel()).catch(() => {});
      const venueSource: ExtraSource = async (a) => {
        try {
          const { data: vc } = await supabase.from("cultural_venue_cities").select("listed_at, list_tried_at, last_run_at").eq("key", cityKey(a.city)).maybeSingle();
          const triedAgo = vc?.list_tried_at ? Date.now() - new Date(vc.list_tried_at).getTime() : Infinity;
          if (!vc?.listed_at && triedAgo < 3 * 3600_000) {
            // listing failed recently (OpenStreetMap's free servers were full): don't make this search wait on it
          } else if (!vc?.listed_at) {
            // Lists the venues and reads the first batch (about 15 sites); the rest carries on in the background.
            // Never more than ~25 s of this search: the nightly refresh keeps active cities ready before anyone asks.
            await Promise.race([kickCrawl(true, true), new Promise((r) => setTimeout(r, 25_000))]);
          } else if (!vc.last_run_at || Date.now() - new Date(vc.last_run_at).getTime() > 20 * 3600_000) {
            // deno-lint-ignore no-explicit-any
            const bg = kickCrawl(false, true); (globalThis as any).EdgeRuntime?.waitUntil?.(bg);
          }
        } catch { /* the venue crawler never blocks a search */ }
        return venueEventsNear(supabase, a.lat, a.lng, a.from, a.to);
      };

      let found: Awaited<ReturnType<typeof gatherFree>> = [];
      if (lat != null && lng != null) found = await gatherFree({ city, lat, lng, tz, interests, from: now, to: expiresAt, cache, extra: [venueSource, (a) => openDataEvents({ ...a, cache })] });
      // Pick a few extra: some Eventbrite events can't have their time read and drop out.
      const picked = (await addEventbriteTimes(pickFree(found, interests, MAX_EVENTS + 4), now)).slice(0, MAX_EVENTS);

      // The top picks are what people see by default; the wider pool (a few of every kind) is for the type filter.
      const pool = pickByCategory(found, interests, new Set(picked.map((p) => p.url)), 8);
      const toRow = (f: (typeof picked)[number], featured: boolean) => ({
        user_id: userId!, title: f.title, description: f.description, venue: f.venue, address: f.address, city,
        category: categoryFor(f), starts_at: f.starts.toISOString(), url: f.url, image_url: f.image, expires_at: expiresAt.toISOString(), featured,
      });
      const rows = [...picked.map((f) => toRow(f, true)), ...pool.map((f) => toRow(f, false))]
        .sort((a, b) => a.starts_at.localeCompare(b.starts_at));

      await supabase.from("discovered_events").delete().eq("user_id", userId);
      if (rows.length) {
        const { error } = await supabase.from("discovered_events").insert(rows);
        if (error) throw new Error(`insert: ${error.message}`);
      }
      await supabase.from("discover_runs").update({ found: picked.length, ran_at: new Date().toISOString() }).eq("user_id", userId);
      return json({
        ok: true, status: "fresh", found: picked.length, pool: pool.length, expires_at: expiresAt.toISOString(),
        ...(isService ? { luma: found.filter((f) => f.source === "luma").length, meetup: found.filter((f) => f.source === "meetup").length, eventbrite: found.filter((f) => f.source === "eventbrite").length, ticketmaster: found.filter((f) => f.source === "ticketmaster").length, bol: found.filter((f) => f.source === "bol").length, venue: found.filter((f) => f.source === "venue").length, opendata: found.filter((f) => f.source === "opendata").length, picked: Object.fromEntries(["luma", "meetup", "eventbrite", "ticketmaster", "bol", "venue", "opendata"].map((s) => [s, picked.filter((p) => p.source === s).length])) } : {}),
      });
    } catch (e) {
      // Free the slot so the person can try again.
      await supabase.from("discover_runs").delete().eq("user_id", userId);
      throw e;
    }
  } catch (e) {
    console.error("[discover-events]", (e as Error).message);
    return json({ ok: false, error: "failed" }, 500);
  }
});
