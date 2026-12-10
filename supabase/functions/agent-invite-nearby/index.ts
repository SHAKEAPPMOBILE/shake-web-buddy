import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// "Ask people nearby to join": the agent offers it after someone joins a Dinner / Brunch group. Nearby means the same
// city (SHAKE stores no precise location): people who joined or hosted something there in the last 60 days. Nobody is
// named to the inviter, only a count. Recipients get a push and an in-app join card.
//
// mode "count" -> { nearby }   (how many people could be asked, nothing is sent)
// mode "send"  -> { sent, pushed, nearby }
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const GROUPS: Record<string, { label: string; emoji: string }> = {
  dinner: { label: "Dinner", emoji: "🍽️" },
  brunch: { label: "Brunch", emoji: "🥂" },
  drinks: { label: "Drinks", emoji: "🍸" },
};
const ACTIVE_WINDOW_DAYS = 60;
const MAX_PER_INVITE = 8;       // people asked per tap
const MAX_PER_DAY = 16;         // people one member can ask per 24h
const RECIPIENT_COOLDOWN_H = 24; // nobody gets more than one nearby invite a day

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

    const token = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");
    const { data: auth } = await db.auth.getUser(token);
    const me = auth.user?.id;
    if (!me) return json({ error: "Unauthorized" }, 401);

    const body = await req.json().catch(() => ({}));
    const type = String(body?.activity_type ?? "").toLowerCase();
    const city = String(body?.city ?? "").trim().slice(0, 80);
    const mode = body?.mode === "send" ? "send" : "count";
    const group = GROUPS[type];
    if (!group || !city) return json({ error: "activity_type and city are required" }, 400);

    const nowIso = new Date().toISOString();

    // Only someone who is actually in the group can ask others to join it.
    const { data: myJoin } = await db.from("activity_joins").select("id")
      .eq("user_id", me).eq("activity_type", type).eq("city", city).gt("expires_at", nowIso).limit(1);
    if (!myJoin?.length) return json({ error: "Join this group first" }, 403);

    // Candidates: recently active in this city.
    const since = new Date(Date.now() - ACTIVE_WINDOW_DAYS * 86400000).toISOString();
    const [joined, hosted] = await Promise.all([
      // activity_joins is purged nightly; the history table keeps every join, so it is the real "recently active here" list.
      db.from("activity_join_history").select("user_id").eq("city", city).gte("joined_at", since).limit(2000),
      db.from("user_activities").select("user_id").eq("city", city).gte("created_at", since).limit(2000),
    ]);
    const pool = new Set<string>();
    for (const r of [...(joined.data ?? []), ...(hosted.data ?? [])]) if (r.user_id && r.user_id !== me) pool.add(r.user_id as string);
    let ids = [...pool];
    if (!ids.length) return json({ success: true, nearby: 0, sent: 0, pushed: 0 });

    // Not already in this group.
    const { data: already } = await db.from("activity_joins").select("user_id")
      .eq("activity_type", type).eq("city", city).gt("expires_at", nowIso).in("user_id", ids);
    const inGroup = new Set((already ?? []).map((r) => r.user_id as string));

    // Not blocked either way.
    const [blockedByMe, blockedMe] = await Promise.all([
      db.from("user_blocks").select("blocked_id").eq("blocker_id", me),
      db.from("user_blocks").select("blocker_id").eq("blocked_id", me),
    ]);
    const blocked = new Set([
      ...(blockedByMe.data ?? []).map((r) => r.blocked_id as string),
      ...(blockedMe.data ?? []).map((r) => r.blocker_id as string),
    ]);

    // Not opted out, not asked by me before for this group, not asked by anyone in the last day.
    const cooldown = new Date(Date.now() - RECIPIENT_COOLDOWN_H * 3600000).toISOString();
    const [optedOut, askedByMe, askedRecently] = await Promise.all([
      db.from("profiles_private").select("user_id").eq("nearby_invites_enabled", false).in("user_id", ids),
      db.from("nearby_invites").select("invitee_id").eq("inviter_id", me).eq("activity_type", type).eq("city", city),
      db.from("nearby_invites").select("invitee_id").gte("created_at", cooldown).in("invitee_id", ids),
    ]);
    const skip = new Set<string>([
      ...inGroup, ...blocked,
      ...(optedOut.data ?? []).map((r) => r.user_id as string),
      ...(askedByMe.data ?? []).map((r) => r.invitee_id as string),
      ...(askedRecently.data ?? []).map((r) => r.invitee_id as string),
    ]);
    ids = ids.filter((id) => !skip.has(id));

    if (mode === "count") return json({ success: true, nearby: ids.length });

    const { count: usedToday } = await db.from("nearby_invites").select("id", { count: "exact", head: true })
      .eq("inviter_id", me).gte("created_at", cooldown);
    const room = Math.max(0, MAX_PER_DAY - (usedToday ?? 0));
    if (room === 0) return json({ success: false, error: "daily_limit", nearby: ids.length, sent: 0, pushed: 0 });

    // Most recently active first.
    const recent = await db.from("activity_join_history").select("user_id, joined_at").eq("city", city).in("user_id", ids)
      .order("joined_at", { ascending: false }).limit(500);
    const order = new Map<string, number>();
    (recent.data ?? []).forEach((r, i) => { if (!order.has(r.user_id as string)) order.set(r.user_id as string, i); });
    ids.sort((a, b) => (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9));
    const chosen = ids.slice(0, Math.min(MAX_PER_INVITE, room));
    if (!chosen.length) return json({ success: true, nearby: 0, sent: 0, pushed: 0 });

    const { error: insErr } = await db.from("nearby_invites").upsert(
      chosen.map((invitee_id) => ({ inviter_id: me, invitee_id, activity_type: type, city })),
      { onConflict: "inviter_id,invitee_id,activity_type,city", ignoreDuplicates: true },
    );
    if (insErr) { console.error("[agent-invite-nearby] insert", insErr); return json({ error: "Could not send" }, 500); }

    const { data: inviter } = await db.from("profiles").select("name").eq("user_id", me).maybeSingle();
    const first = String(inviter?.name ?? "").trim().split(/\s+/)[0] || "Someone";
    const { data: rows } = await db.from("nearby_invites").select("id, invitee_id")
      .eq("inviter_id", me).eq("activity_type", type).eq("city", city).in("invitee_id", chosen);
    const inviteIdFor = new Map((rows ?? []).map((r) => [r.invitee_id as string, r.id as string]));

    let pushed = 0;
    await Promise.all(chosen.map(async (to) => {
      try {
        const res = await fetch(`${supabaseUrl}/functions/v1/send-push-notification`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${serviceKey}` },
          body: JSON.stringify({
            to_user_id: to,
            title: `${group.emoji} ${first} is going to ${group.label} in ${city}`,
            body: `Join the ${group.label} group, it takes one tap.`,
            data: { type: "nearby_invite", tab: "home", invite_id: inviteIdFor.get(to) ?? "" },
          }),
        });
        const out = await res.json().catch(() => ({}));
        if (res.ok && out?.notified !== 0) pushed++;
      } catch (e) { console.error("[agent-invite-nearby] push", e); }
    }));

    console.log(`[agent-invite-nearby] ${me} asked ${chosen.length} in ${city} for ${type}, pushed ${pushed}`);
    return json({ success: true, nearby: ids.length, sent: chosen.length, pushed });
  } catch (err) {
    console.error("[agent-invite-nearby]", err);
    return json({ error: "Something went wrong" }, 500);
  }
});
