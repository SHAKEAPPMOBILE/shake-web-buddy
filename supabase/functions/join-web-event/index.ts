import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.2";

// Join an event that was found on the web. The first person creates the shared plan (owned by the SHAKE Events
// account, linking back to the organizer's own page for tickets); everyone after joins that same plan.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const TRACKING = /^(utm_|fbclid$|gclid$|msclkid$|mc_|igshid$|ref$|ref_|source$|_hs)/i;

async function sha1(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const supabase = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "", { auth: { persistSession: false } });
    const hostId = Deno.env.get("WEB_EVENTS_USER_ID") ?? "";
    const token = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");
    const { data: auth } = await supabase.auth.getUser(token);
    const userId = auth.user?.id;
    if (!userId) return json({ ok: false, error: "unauthorized" }, 401);
    if (!hostId) return json({ ok: false, error: "not_configured" }, 500);

    const body = await req.json().catch(() => ({}));
    const eventId = typeof body?.event_id === "string" ? body.event_id : "";
    if (!/^[0-9a-f-]{36}$/i.test(eventId)) return json({ ok: false, error: "bad_request" }, 400);

    // Only an event that was found for this person.
    const { data: ev } = await supabase.from("discovered_events")
      .select("title, description, venue, address, city, starts_at, url, image_url")
      .eq("id", eventId).eq("user_id", userId).maybeSingle();
    if (!ev) return json({ ok: false, error: "not_found" }, 404);
    if (new Date(ev.starts_at).getTime() < Date.now()) return json({ ok: false, error: "past" });

    // A plan's title holds 50 characters: a longer title is shortened and given in full at the top of the description.
    const full = String(ev.title ?? "").trim();
    const note = full.length > 50 ? `${full.slice(0, 49).trimEnd()}…` : full;
    const description = full.length > 50 ? [full, ev.description].filter(Boolean).join("\n\n") : ev.description;

    // The shared plan's key = the event's page (its identifying query parameters kept, tracking ones dropped) + its start
    // time, so two different events never merge and a weekly event gets one plan per date. KEEP IN SYNC with src/lib/webEvents.ts.
    const eventUrl = ev.url as string;
    let pageKey = eventUrl;
    try {
      const u = new URL(eventUrl);
      for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
      u.searchParams.sort();
      pageKey = u.toString();
    } catch { /* keep as is */ }
    const startsStamp = new Date(ev.starts_at).toISOString();
    const uid = `web:${await sha1(`${pageKey}|${startsStamp}`)}`;
    // Plans made before this change were keyed on the address with the whole query string removed: reuse one only when it
    // starts at the very same time, so people who already joined stay in the same plan.
    let legacy = eventUrl;
    try { const u = new URL(eventUrl); u.search = ""; legacy = u.toString(); } catch { /* keep as is */ }
    const legacyUid = `web:${await sha1(legacy)}`;

    type Plan = { id: string; activity_type: string; city: string };
    const find = async (): Promise<Plan | null> => {
      const { data: rows } = await supabase.from("user_activities").select("id, activity_type, city, external_uid, scheduled_for")
        .in("external_uid", [uid, legacyUid]).eq("is_web_event", true);
      const list = rows ?? [];
      return list.find((r) => r.external_uid === uid)
        ?? list.find((r) => r.external_uid === legacyUid && r.scheduled_for && new Date(r.scheduled_for).getTime() === new Date(ev.starts_at).getTime())
        ?? null;
    };
    let plan: Plan | null = await find();
    if (!plan) {
      const { data: created, error } = await supabase.from("user_activities").insert({
        user_id: hostId, external_uid: uid, external_url: ev.url, is_web_event: true,
        activity_type: "general", city: ev.city, scheduled_for: ev.starts_at, note,
        description, venue_name: ev.venue, venue_address: ev.address, promo_image_url: ev.image_url,
        audience: "everyone", is_active: true, is_quick_post: false, requires_ticket: false,
      }).select("id, activity_type, city").single();
      if (error) {
        plan = await find(); // someone else created it a moment ago
        if (!plan) { console.error("[join-web-event] create failed:", error); return json({ ok: false, error: "save_failed" }); }
      } else plan = created;
    }

    const { count } = await supabase.from("activity_joins").select("*", { count: "exact", head: true }).eq("activity_id", plan.id).eq("user_id", userId);
    const already = (count ?? 0) > 0;
    if (!already) {
      const { error } = await supabase.from("activity_joins").insert({ user_id: userId, activity_id: plan.id, activity_type: plan.activity_type, city: plan.city });
      if (error) { console.error("[join-web-event] join failed:", error); return json({ ok: false, error: "join_failed" }); }
    }
    return json({ ok: true, plan_id: plan.id, already });
  } catch (err) {
    console.error("[join-web-event] error:", err);
    return json({ ok: false, error: "server_error" }, 500);
  }
});
