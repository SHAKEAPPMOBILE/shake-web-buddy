import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.2";
import { findCalendarLinks, isValidTz, parseIcs, parseJsonLd, type ParsedEvent } from "../_shared/event-sources.ts";

// Connect a website or calendar: read its upcoming events and mirror them as plans that link back to the
// organizer's own registration page. Three ways in:
//   • a signed-in person   { url, city, tz }  or  { source_id }   (connect, or "sync now")
//   • the daily job        { all: true }       with the service-role key
//   • a dry run            { url, user_id, dry_run: true }  with the service-role key (nothing is written)

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const MAX_BYTES = 2_000_000;
const MAX_EVENTS = 60;
const HORIZON_DAYS = 180;
const MAX_SOURCES_PER_USER = 5;
const RESYNC_COOLDOWN_MS = 60_000;
const USER_AGENT = "SHAKE-EventSync/1.0 (+https://www.shakeapp.today)";
const PROBE_PATHS = ["/events.ics", "/calendar.ics", "/?ical=1", "/events/?ical=1"];

class SyncError extends Error {
  constructor(public code: string, message?: string) { super(message ?? code); }
}

// ── safe fetching: public https hosts only ─────────────────────────────────

function isPrivateIp(ip: string): boolean {
  if (ip.includes(":")) {
    const l = ip.toLowerCase();
    return l === "::1" || l === "::" || l.startsWith("fc") || l.startsWith("fd") || l.startsWith("fe80") || l.startsWith("::ffff:127.") || l.startsWith("::ffff:10.") || l.startsWith("::ffff:192.168.");
  }
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n))) return true;
  return p[0] === 10 || p[0] === 127 || p[0] === 0 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
    (p[0] === 192 && p[1] === 168) || (p[0] === 169 && p[1] === 254) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127) || p[0] >= 224;
}

async function assertPublicHost(u: URL) {
  if (u.protocol !== "https:") throw new SyncError("blocked_url", "Only https addresses can be connected.");
  const host = u.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".localhost")) throw new SyncError("blocked_url");
  if (/^[\d.]+$/.test(host) || host.includes(":")) throw new SyncError("blocked_url");
  const addrs: string[] = [];
  for (const type of ["A", "AAAA"] as const) {
    try { addrs.push(...await Deno.resolveDns(host, type)); } catch { /* no records of this type */ }
  }
  if (addrs.length === 0) throw new SyncError("unreachable");
  if (addrs.some(isPrivateIp)) throw new SyncError("blocked_url");
}

async function safeFetch(url: string): Promise<{ text: string; contentType: string; finalUrl: string }> {
  let current = url;
  for (let hop = 0; hop < 5; hop++) {
    const u = new URL(current);
    await assertPublicHost(u);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10_000);
    let res: Response;
    try {
      res = await fetch(u, { redirect: "manual", signal: ctrl.signal, headers: { "User-Agent": USER_AGENT, Accept: "text/calendar, text/html, application/xhtml+xml, */*;q=0.5" } });
    } catch {
      clearTimeout(timer);
      throw new SyncError("unreachable");
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      clearTimeout(timer);
      current = new URL(res.headers.get("location")!, u).toString();
      continue;
    }
    if (!res.ok) { clearTimeout(timer); throw new SyncError("unreachable", `HTTP ${res.status}`); }
    const reader = res.body?.getReader();
    const chunks: Uint8Array[] = []; let total = 0;
    try {
      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length; chunks.push(value);
        if (total > MAX_BYTES) { await reader.cancel(); break; }
      }
    } finally { clearTimeout(timer); }
    const merged = new Uint8Array(Math.min(total, MAX_BYTES));
    let off = 0; for (const c of chunks) { const part = c.subarray(0, merged.length - off); merged.set(part, off); off += part.length; if (off >= merged.length) break; }
    return { text: new TextDecoder().decode(merged), contentType: res.headers.get("content-type") ?? "", finalUrl: current };
  }
  throw new SyncError("unreachable", "Too many redirects");
}

/** A band's tour page often embeds the Seated widget; its dates come from Seated's public tour feed, not the page. */
async function seatedEvents(html: string, now: Date): Promise<ParsedEvent[]> {
  const id = html.match(/data-artist-id="([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/i)?.[1];
  if (!id || !/widget\.seated\.com/i.test(html)) return [];
  try {
    const res = await safeFetch(`https://cdn.seated.com/api/tour/${id}?include=tour-events`);
    const d = JSON.parse(res.text);
    const artist = String(d?.data?.attributes?.name ?? "").trim();
    const image = typeof d?.data?.attributes?.["image-url"] === "string" ? d.data.attributes["image-url"] : null;
    const horizon = now.getTime() + 400 * 86400_000;
    const out: ParsedEvent[] = [];
    for (const it of (d?.included ?? []) as { id?: string; type?: string; attributes?: Record<string, unknown> }[]) {
      if (it?.type !== "tour-events" || !it.id || !it.attributes) continue;
      const a = it.attributes;
      const start = new Date(String(a["starts-at"] ?? ""));
      if (isNaN(start.getTime()) || start.getTime() < now.getTime() || start.getTime() > horizon) continue;
      const venue = typeof a["venue-name"] === "string" ? a["venue-name"].trim() : "";
      const address = typeof a["formatted-address"] === "string" ? a["formatted-address"].trim() : "";
      const bits = [a["is-sold-out"] ? "Sold out" : "", ].filter(Boolean);
      out.push({
        uid: `seated:${it.id}`,
        title: [artist, venue].filter(Boolean).join(" · ") || "Concert",
        start, end: null,
        description: bits.join(" "),
        venue: venue || null, address: address || null, lat: null, lng: null,
        city: address ? address.split(",")[0].trim() : null,
        url: `https://link.seated.com/${it.id}`, image,
      });
    }
    return out;
  } catch { return []; }
}

const looksLikeIcs = (text: string, contentType: string) => /text\/calendar/i.test(contentType) || text.trimStart().startsWith("BEGIN:VCALENDAR");

/** Links in the page's own menu that probably lead to the dates: Tour, Events, Shows, Tickets, Calendar… (same site only). */
function findEventPages(html: string, baseUrl: string): string[] {
  const WORDS = /\b(tour|tours|events?|shows?|concerts?|gigs?|live|tickets?|calendar|calendario|agenda|dates|fechas|conciertos|eventos|konzerte|veranstaltungen|termine|programm|programa|calendrier|spectacles|concerti|eventi|agenda|upcoming|schedule|lineup)\b/i;
  const base = new URL(baseUrl);
  const found = new Map<string, number>();
  for (const m of html.matchAll(/<a\b[^>]*\bhref="([^"#]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    let u: URL;
    try { u = new URL(m[1].replace(/&amp;/g, "&"), base); } catch { continue; }
    if (u.protocol !== "https:" || u.hostname.replace(/^www\./, "") !== base.hostname.replace(/^www\./, "")) continue;
    if (/\.(pdf|jpe?g|png|gif|webp|svg|zip|mp3|mp4)$/i.test(u.pathname)) continue;
    if (u.pathname === "/" || u.pathname === base.pathname) continue;
    const label = m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const hay = `${decodeURIComponent(u.pathname).replace(/[-_/]/g, " ")} ${label.length <= 40 ? label : ""}`;
    if (!WORDS.test(hay)) continue;
    u.hash = "";
    const key = u.toString();
    // The shortest, plainest menu entries ("Tour", "Events") first.
    found.set(key, Math.min(found.get(key) ?? 99, u.pathname.split("/").filter(Boolean).length));
  }
  return [...found.entries()].sort((a, b) => a[1] - b[1]).map(([u]) => u).slice(0, 5);
}

async function loadEvents(url: string, tz: string): Promise<{ events: ParsedEvent[]; kind: "ics" | "jsonld"; pageUrl: string }> {
  const opts = { tz, now: new Date(), horizonDays: HORIZON_DAYS };
  const first = await safeFetch(url);
  if (looksLikeIcs(first.text, first.contentType)) {
    return { events: parseIcs(first.text, opts), kind: "ics", pageUrl: first.finalUrl };
  }
  const fromPage = parseJsonLd(first.text, first.finalUrl, opts);
  if (fromPage.length > 0) return { events: fromPage, kind: "jsonld", pageUrl: first.finalUrl };

  const seated = await seatedEvents(first.text, opts.now);
  if (seated.length > 0) return { events: seated, kind: "jsonld", pageUrl: first.finalUrl };

  // Nothing on this page itself (a home page, say): follow the menu to its Tour / Events / Shows page.
  for (const page of findEventPages(first.text, first.finalUrl)) {
    try {
      const res = await safeFetch(page);
      if (looksLikeIcs(res.text, res.contentType)) {
        const events = parseIcs(res.text, opts);
        if (events.length > 0) return { events, kind: "ics", pageUrl: res.finalUrl };
        continue;
      }
      const events = parseJsonLd(res.text, res.finalUrl, opts);
      if (events.length > 0) return { events, kind: "jsonld", pageUrl: res.finalUrl };
      const fromSeated = await seatedEvents(res.text, opts.now);
      if (fromSeated.length > 0) return { events: fromSeated, kind: "jsonld", pageUrl: res.finalUrl };
    } catch { /* try the next one */ }
  }

  // Still nothing: look for a calendar file the site offers.
  const origin = new URL(first.finalUrl).origin;
  const candidates = [...findCalendarLinks(first.text, first.finalUrl), ...PROBE_PATHS.map((p) => origin + p)];
  for (const candidate of Array.from(new Set(candidates)).slice(0, 6)) {
    try {
      const res = await safeFetch(candidate);
      if (!looksLikeIcs(res.text, res.contentType)) continue;
      const events = parseIcs(res.text, opts);
      if (events.length > 0) return { events, kind: "ics", pageUrl: first.finalUrl };
    } catch { /* try the next one */ }
  }
  return { events: [], kind: "jsonld", pageUrl: first.finalUrl };
}

// ── syncing one source ─────────────────────────────────────────────────────

interface SourceRow { id: string; user_id: string; url: string; city: string | null; tz: string | null }

/** Dry run: what a page would give, nothing written (service role only). */
async function dryRun(url: string, tz: string) {
  const { events, kind } = await loadEvents(url, isValidTz(tz) ? tz : "UTC");
  const list = events.sort((a, b) => a.start.getTime() - b.start.getTime()).slice(0, MAX_EVENTS);
  return { kind, found: list.length, events: list.map((e) => ({ uid: e.uid, title: e.title, start: e.start.toISOString(), venue: e.venue, address: e.address, city: e.city ?? null, url: e.url, image: e.image })) };
}

/** The daily job: it never adds or changes what the person approved; it only removes upcoming events the site no longer lists. */
// deno-lint-ignore no-explicit-any
async function pruneSource(supabase: any, source: SourceRow) {
  const tz = isValidTz(source.tz) ? source.tz! : "UTC";
  const { events } = await loadEvents(source.url, tz);
  if (events.length === 0) { await supabase.from("plan_sources").update({ last_synced_at: new Date().toISOString(), last_status: "no_events" }).eq("id", source.id); return; }
  const keep = events.map((e) => e.uid.slice(0, 300));
  await supabase.from("user_activities").delete()
    .eq("source_id", source.id).gt("scheduled_for", new Date().toISOString())
    .not("external_uid", "in", `(${keep.map((k) => `"${k.replace(/"/g, '\\"')}"`).join(",")})`);
  await supabase.from("plan_sources").update({ last_synced_at: new Date().toISOString(), last_status: "ok" }).eq("id", source.id);
}

const httpsOr = (u: unknown) => (typeof u === "string" && /^https:\/\/[^\s]+$/i.test(u) && u.length <= 1000 ? u : null);
const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const supabase = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
    const token = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");
    const isService = token === serviceKey;
    const body = await req.json().catch(() => ({}));

    // Daily job: refresh every active source.
    if (isService && body?.all) {
      const { data: sources } = await supabase.from("plan_sources").select("id, user_id, url, city, tz").eq("active", true).limit(200);
      let ok = 0, failed = 0;
      for (const s of sources ?? []) {
        try { await pruneSource(supabase, s as SourceRow); ok++; } catch (e) { failed++; console.warn("[sync-event-source] daily sync failed", s.id, (e as Error).message); }
        await new Promise((r) => setTimeout(r, 400));
      }
      return json({ ok: true, synced: ok, failed });
    }

    // Who is asking?
    let userId: string | null = null;
    if (isService) userId = body?.user_id ?? null;
    else {
      const { data } = await supabase.auth.getUser(token);
      userId = data.user?.id ?? null;
    }
    if (!userId) return json({ ok: false, error: "unauthorized" }, 401);

    const normalize = (raw: unknown): string => {
      let u = String(raw ?? "").trim();
      if (/^webcal:\/\//i.test(u)) u = "https://" + u.slice(9);
      if (u && !/^[a-z]+:\/\//i.test(u)) u = "https://" + u;
      try { const parsed = new URL(u); if (parsed.protocol === "http:") parsed.protocol = "https:"; return parsed.toString(); } catch { throw new SyncError("bad_url"); }
    };

    // Dry run (service role only): show what would be found.
    if (isService && body?.dry_run) {
      return json({ ok: true, dry_run: true, ...(await dryRun(normalize(body.url), body.tz ?? "UTC")) });
    }

    // Step 1 — preview: read the page and return what it lists. Nothing is saved.
    if (body?.preview) {
      let url: string, tz: string;
      let sourceId: string | null = null;
      if (body?.source_id) {
        const { data } = await supabase.from("plan_sources").select("id, url, tz").eq("id", body.source_id).eq("user_id", userId).maybeSingle();
        if (!data) return json({ ok: false, error: "not_found" }, 404);
        url = data.url; tz = isValidTz(data.tz) ? data.tz : "UTC"; sourceId = data.id;
      } else {
        url = normalize(body?.url);
        tz = isValidTz(body?.tz) ? body.tz : "UTC";
        const { data: mine } = await supabase.from("plan_sources").select("id").eq("user_id", userId).eq("url", url).maybeSingle();
        sourceId = mine?.id ?? null;
      }
      await assertPublicHost(new URL(url));
      const { events, kind, pageUrl } = await loadEvents(url, tz);
      const list = events.sort((a, b) => a.start.getTime() - b.start.getTime()).slice(0, MAX_EVENTS);
      if (list.length === 0) return json({ ok: false, error: "no_events" });
      let known = new Set<string>();
      if (sourceId) {
        const { data: have } = await supabase.from("user_activities").select("external_uid").eq("source_id", sourceId);
        known = new Set((have ?? []).map((r: { external_uid: string }) => r.external_uid));
      }
      return json({
        ok: true, kind, url, page_url: pageUrl,
        events: list.map((e) => ({
          uid: e.uid.slice(0, 300), title: e.title, start: e.start.toISOString(), venue: e.venue, address: e.address, city: e.city ?? null,
          lat: e.lat, lng: e.lng, url: httpsOr(e.url) ?? httpsOr(pageUrl) ?? url, image: httpsOr(e.image), description: e.description || "",
          already_on_shake: known.has(e.uid.slice(0, 300)),
        })),
      });
    }

    // Step 2 — publish only what the person approved (with their edits).
    if (body?.publish) {
      const url = normalize(body?.url);
      const city = text(body?.city, 80);
      const tz = isValidTz(body?.tz) ? body.tz : "UTC";
      if (!city) return json({ ok: false, error: "city_required" });
      const picked = Array.isArray(body?.events) ? body.events.slice(0, MAX_EVENTS) : [];
      if (picked.length === 0) return json({ ok: false, error: "nothing_selected" });
      await assertPublicHost(new URL(url));
      const { data: mine } = await supabase.from("plan_sources").select("id, url").eq("user_id", userId);
      const already = (mine ?? []).find((s: { url: string }) => s.url === url);
      if (!already && (mine ?? []).length >= MAX_SOURCES_PER_USER) return json({ ok: false, error: "too_many_sources" });
      const { data: src, error: srcErr } = await supabase.from("plan_sources")
        .upsert({ user_id: userId, url, city, tz, active: true, kind: typeof body?.kind === "string" ? body.kind.slice(0, 20) : null }, { onConflict: "user_id,url" })
        .select("id").single();
      if (srcErr || !src) { console.error("[sync-event-source] source save failed:", srcErr); return json({ ok: false, error: "save_failed" }); }

      const now = Date.now();
      const rows = [];
      for (const e of picked) {
        const start = new Date(String(e?.start ?? ""));
        const title = text(e?.title, 200);
        const uid = text(e?.uid, 300);
        if (!title || !uid || isNaN(start.getTime()) || start.getTime() < now || start.getTime() > now + 800 * 86400_000) continue;
        rows.push({
          user_id: userId, source_id: src.id, external_uid: uid,
          external_url: httpsOr(e?.url) ?? url,
          activity_type: "general",
          city: text(e?.city, 80) || city,
          scheduled_for: start.toISOString(),
          note: title.length > 50 ? `${title.slice(0, 49).trimEnd()}…` : title,
          description: (title.length > 50 ? [title, text(e?.description, 2000)].filter(Boolean).join("\n\n") : text(e?.description, 2000)) || null,
          venue_name: text(e?.venue, 200) || null,
          venue_address: text(e?.address, 300) || null,
          venue_lat: Number.isFinite(Number(e?.lat)) && e?.lat !== null ? Number(e.lat) : null,
          venue_lng: Number.isFinite(Number(e?.lng)) && e?.lng !== null ? Number(e.lng) : null,
          promo_image_url: httpsOr(e?.image),
          audience: "everyone", is_active: true, is_quick_post: false, requires_ticket: false,
        });
      }
      if (rows.length === 0) return json({ ok: false, error: "nothing_selected" });
      const { data: have } = await supabase.from("user_activities").select("external_uid").eq("source_id", src.id);
      const known = new Set((have ?? []).map((r: { external_uid: string }) => r.external_uid));
      const { data: saved, error } = await supabase.from("user_activities").upsert(rows, { onConflict: "source_id,external_uid" }).select("id, scheduled_for");
      if (error) { console.error("[sync-event-source] upsert failed:", error); return json({ ok: false, error: "save_failed" }); }
      const planIds = ((saved ?? []) as { id: string; scheduled_for: string }[]).sort((a, b) => a.scheduled_for.localeCompare(b.scheduled_for)).map((r) => r.id);
      const total = (known.size) + rows.filter((r) => !known.has(r.external_uid)).length;
      await supabase.from("plan_sources").update({ last_synced_at: new Date().toISOString(), last_status: "ok", last_count: total }).eq("id", src.id);
      return json({ ok: true, source_id: src.id, plan_ids: planIds, imported: rows.filter((r) => !known.has(r.external_uid)).length, updated: rows.filter((r) => known.has(r.external_uid)).length });
    }

    return json({ ok: false, error: "bad_request" }, 400);
  } catch (err) {
    if (err instanceof SyncError) return json({ ok: false, error: err.code });
    console.error("[sync-event-source] error:", err);
    return json({ ok: false, error: "server_error" }, 500);
  }
});
