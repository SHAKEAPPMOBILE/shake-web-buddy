import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.2";
import { isValidTz } from "../_shared/event-sources.ts";
import { categoryFor, gatherFree, pickFree, type FreeEvent } from "../_shared/city-sources.ts";
import { venueEventsNear } from "../_shared/venue-sources.ts";
import { openDataEvents } from "../_shared/open-data.ts";
import { sendEmail } from "../_shared/postmark-email-service.ts";

// Event alerts for people who opted in (alert_prefs.enabled):
//   • a push when something trending that matches their interests is on in their city (at most one every 2 days,
//     never the same event twice)
//   • an email of picks about once a week (every 6+ days)
// Both are only sent during the person's local daytime. Runs every other day from a cron job (service role), at a
// time that is daytime across the Americas and Europe; people in Asia and Oceania would need a second run. Free sources only: Luma's city feed (its guest count is the "trending"
// signal) and Meetup's public search. Also serves the one-click email unsubscribe link (GET, signed).
//   POST { mode: "run" }                                     the scheduled job
//   POST { mode: "dry_run", user_id, kind: "push" | "email" } shows what would be sent, sends and saves nothing

// SHAKE Alerts is a subscription ($1.99/month, first month free through the App Store introductory offer). The
// webhook keeps alert_subscriptions up to date. Android and web have no billing yet, so people on those stay free.

const DAYTIME_FROM_HOUR = 8;  // local time window in which anything is sent
const DAYTIME_TO_HOUR = 22;
const PUSH_MIN_GAP_MS = 2 * 86400_000;
const EMAIL_MIN_GAP_MS = 6 * 86400_000;
const TRENDING_MIN_GOING = 15;
const PUSH_WINDOW_DAYS = 5;
const EMAIL_WINDOW_DAYS = 7;
const EMAIL_PICKS = 6;
const MAX_USERS_PER_RUN = 300;
const SITE = "https://www.shakeapp.today";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

type Prefs = {
  user_id: string; push: boolean; email: boolean; city: string; lat: number; lng: number; tz: string;
  platform: string | null; last_push_at: string | null; last_email_at: string | null;
};

function localParts(date: Date, tz: string) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hour12: false, weekday: "short" }).formatToParts(date);
  return { hour: Number(f.find((x) => x.type === "hour")?.value ?? "0") % 24, weekday: f.find((x) => x.type === "weekday")?.value ?? "" };
}
const whenLabel = (d: Date, tz: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(d);

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
const norm = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

async function unsubToken(uid: string, key: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`alerts-unsub:${uid}`));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Does this event echo what the person likes? (The interest search that found it, or their words in its text.) */
function matches(e: FreeEvent, interests: string[]): boolean {
  if (!interests.length) return true;
  const wanted = new Set(interests.map(norm));
  if (e.tag && wanted.has(norm(e.tag))) return true;
  const text = norm(`${e.title} ${e.description ?? ""}`);
  return interests.some((i) => norm(i).split(" ").some((w) => w.length >= 4 && text.includes(w)));
}

function emailHtml(city: string, tz: string, picks: FreeEvent[], unsubUrl: string): { subject: string; html: string; text: string } {
  const rows = picks.map((e) => {
    const going = e.popularity && e.popularity >= 5 ? ` · ${e.popularity} going` : "";
    const where = [e.venue].filter(Boolean).join(" · ");
    return `<tr><td style="padding:14px 0;border-top:1px solid #eef0f4">
      <a href="${esc(e.url)}" style="font-size:17px;font-weight:700;color:#0f1b2d;text-decoration:none">${esc(e.title)}</a>
      <div style="font-size:14px;color:#516070;margin-top:3px">${esc(whenLabel(e.starts, tz))}${esc(going)}</div>
      ${where ? `<div style="font-size:14px;color:#7b8794;margin-top:2px">${esc(where)}</div>` : ""}
      <div style="margin-top:8px"><a href="${esc(e.url)}" style="font-size:14px;font-weight:600;color:#2f8fe0;text-decoration:none">Open the event page ›</a></div>
    </td></tr>`;
  }).join("");
  const subject = `Your week in ${city}: ${picks.length} event${picks.length === 1 ? "" : "s"} picked for you`;
  const html = `<!doctype html><html><body style="margin:0;background:#f4f7fb;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif">
  <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
  <table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:18px;padding:28px">
    <tr><td><div style="font-size:13px;letter-spacing:2px;color:#7b8794;font-weight:700">SHAKE SOCIAL</div>
    <div style="font-size:26px;font-weight:800;color:#0f1b2d;margin-top:8px">Your week in ${esc(city)}</div>
    <div style="font-size:15px;color:#516070;margin:6px 0 14px">Events happening this week that match your interests.</div></td></tr>
    ${rows}
    <tr><td style="padding-top:22px"><a href="${SITE}" style="display:inline-block;background:#0f1b2d;color:#ffffff;text-decoration:none;font-weight:700;font-size:15px;padding:12px 22px;border-radius:999px">Open SHAKE</a></td></tr>
    <tr><td style="padding-top:24px;font-size:12px;color:#9aa5b1;line-height:1.5">You get this because you turned on event alerts in SHAKE (Profile &rarr; Event alerts).
      <a href="${esc(unsubUrl)}" style="color:#9aa5b1">Unsubscribe from this email</a>.</td></tr>
  </table></td></tr></table></body></html>`;
  const text = `${subject}\n\n` + picks.map((e) => `${e.title}\n${whenLabel(e.starts, tz)}\n${e.url}\n`).join("\n") + `\nUnsubscribe: ${unsubUrl}`;
  return { subject, html, text };
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const supabase = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

  // One-click unsubscribe from the email footer.
  if (req.method === "GET") {
    const u = new URL(req.url);
    const uid = u.searchParams.get("u") ?? "";
    const tok = u.searchParams.get("t") ?? "";
    const page = (msg: string) => new Response(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:-apple-system,Helvetica,Arial;max-width:420px;margin:15vh auto;padding:0 20px;text-align:center;color:#0f1b2d"><h2>SHAKE</h2><p>${msg}</p></body>`, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    if (!/^[0-9a-f-]{36}$/i.test(uid) || tok !== await unsubToken(uid, serviceKey)) return page("This link is not valid.");
    await supabase.from("alert_prefs").update({ email: false, updated_at: new Date().toISOString() }).eq("user_id", uid);
    return page("You are unsubscribed from SHAKE's weekly event email. You can turn alerts back on any time in the app: Profile, then Event alerts.");
  }

  try {
    const token = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");
    if (token !== serviceKey) return json({ ok: false, error: "unauthorized" }, 401);
    const body = await req.json().catch(() => ({}));
    const dry = body?.mode === "dry_run";
    const now = new Date();

    // Who is due now.
    let q = supabase.from("alert_prefs").select("user_id, push, email, city, lat, lng, tz, platform, last_push_at, last_email_at")
      .eq("enabled", true).not("city", "is", null).not("lat", "is", null).not("lng", "is", null).not("tz", "is", null).limit(MAX_USERS_PER_RUN);
    if (dry) q = q.eq("user_id", String(body?.user_id ?? ""));
    const { data: all } = await q;
    // Who has paid: active subscription that has not run out. (Billing exists on iPhone only for now.)
    const { data: subs } = await supabase.from("alert_subscriptions").select("user_id, active, expires_at").in("user_id", ((all ?? []) as Prefs[]).map((x) => x.user_id));
    const paid = new Set((subs ?? []).filter((s) => s.active && s.expires_at && new Date(s.expires_at) > now).map((s) => s.user_id as string));
    const entitled = (p: Prefs) => paid.has(p.user_id) || p.platform === "android" || p.platform === "web";
    const due: { p: Prefs; push: boolean; email: boolean }[] = [];
    for (const p of (all ?? []) as Prefs[]) {
      if (!isValidTz(p.tz) || !entitled(p)) continue;
      const lp = localParts(now, p.tz);
      let push = p.push && lp.hour >= DAYTIME_FROM_HOUR && lp.hour <= DAYTIME_TO_HOUR && (!p.last_push_at || now.getTime() - new Date(p.last_push_at).getTime() >= PUSH_MIN_GAP_MS);
      let email = p.email && lp.hour >= DAYTIME_FROM_HOUR && lp.hour <= DAYTIME_TO_HOUR && (!p.last_email_at || now.getTime() - new Date(p.last_email_at).getTime() >= EMAIL_MIN_GAP_MS);
      if (dry) { push = body.kind === "push"; email = body.kind === "email"; } // a dry run asks for one kind regardless of the clock
      if (push || email) due.push({ p, push, email });
    }
    if (!due.length) return json({ ok: true, due: 0 });

    const ids = due.map((d) => d.p.user_id);
    const { data: profs } = await supabase.from("profiles").select("user_id, interests, push_token").in("user_id", ids);
    const prof = new Map((profs ?? []).map((x) => [x.user_id as string, x as { interests: string[] | null; push_token: string | null }]));

    // One event pool per city (people in the same city share it), searched with everyone's interests combined.
    const pools = new Map<string, Promise<FreeEvent[]>>();
    const poolFor = (p: Prefs) => {
      const key = `${p.lat.toFixed(2)},${p.lng.toFixed(2)}`;
      if (!pools.has(key)) {
        const counts = new Map<string, number>();
        for (const d of due) if (`${d.p.lat.toFixed(2)},${d.p.lng.toFixed(2)}` === key) for (const i of prof.get(d.p.user_id)?.interests ?? []) counts.set(i, (counts.get(i) ?? 0) + 1);
        const union = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([i]) => i);
        pools.set(key, gatherFree({ city: p.city, lat: p.lat, lng: p.lng, tz: p.tz, interests: union, from: now, to: new Date(now.getTime() + EMAIL_WINDOW_DAYS * 86400_000),
          // Venues the crawler already knows (read only: alerts never start a crawl).
          extra: [(a) => venueEventsNear(supabase, a.lat, a.lng, a.from, a.to), (a) => openDataEvents(a)] }).catch(() => []));
      }
      return pools.get(key)!;
    };

    const out = { due: due.length, pushed: 0, emailed: 0, skipped: 0 } as Record<string, unknown>;
    const previews: unknown[] = [];

    for (const { p, push, email } of due) {
      const pr = prof.get(p.user_id);
      const interests = (pr?.interests ?? []).map((i) => String(i));
      const mine = (await poolFor(p)).filter((e) => !e.tag || interests.some((i) => norm(i) === norm(e.tag!)) || !interests.length);
      const { data: sentRows } = await supabase.from("alert_sent").select("url").eq("user_id", p.user_id).gte("sent_at", new Date(now.getTime() - 60 * 86400_000).toISOString());
      const already = new Set((sentRows ?? []).map((r) => r.url as string));

      if (push) {
        const horizon = now.getTime() + PUSH_WINDOW_DAYS * 86400_000;
        const best = mine
          .filter((e) => e.source === "luma" && (e.popularity ?? 0) >= TRENDING_MIN_GOING && e.starts.getTime() <= horizon && !already.has(e.url) && matches(e, interests))
          .sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0))[0];
        if (!best) { out.skipped = (out.skipped as number) + 1; if (dry) previews.push({ push: null }); }
        else {
          const msg = { to_user_id: p.user_id, title: `Trending in ${p.city} 🔥`, body: `${best.title} · ${whenLabel(best.starts, p.tz)} · ${best.popularity} going`, data: { type: "event_alert", url: best.url } };
          if (dry) previews.push({ push: msg, hasToken: !!pr?.push_token });
          else if (pr?.push_token) {
            const res = await fetch(`${supabaseUrl}/functions/v1/send-push-notification`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${serviceKey}` }, body: JSON.stringify(msg) });
            if (res.ok) {
              await supabase.from("alert_sent").upsert({ user_id: p.user_id, url: best.url, kind: "push" });
              await supabase.from("alert_prefs").update({ last_push_at: now.toISOString() }).eq("user_id", p.user_id);
              out.pushed = (out.pushed as number) + 1;
            }
          }
        }
      }

      if (email) {
        const picks = pickFree(mine.filter((e) => !already.has(e.url) || dry), interests, EMAIL_PICKS)
          .sort((a, b) => a.starts.getTime() - b.starts.getTime());
        if (!picks.length) { out.skipped = (out.skipped as number) + 1; if (dry) previews.push({ email: null }); }
        else {
          const unsub = `${supabaseUrl}/functions/v1/send-event-alerts?u=${p.user_id}&t=${await unsubToken(p.user_id, serviceKey)}`;
          const mail = emailHtml(p.city, p.tz, picks, unsub);
          if (dry) previews.push({ email: { subject: mail.subject, html: mail.html }, picks: picks.map((e) => ({ title: e.title, url: e.url, category: categoryFor(e) })) });
          else {
            const { data: au } = await supabase.auth.admin.getUserById(p.user_id);
            const to = au?.user?.email;
            if (to) {
              const r = await sendEmail({ from: "SHAKE <noreply@shakeapp.today>", to, subject: mail.subject, html: mail.html, text: mail.text });
              if (r.success) {
                await supabase.from("alert_sent").upsert(picks.map((e) => ({ user_id: p.user_id, url: e.url, kind: "email" })));
                await supabase.from("alert_prefs").update({ last_email_at: now.toISOString() }).eq("user_id", p.user_id);
                out.emailed = (out.emailed as number) + 1;
              } else console.warn("[send-event-alerts] email failed", r.error);
            }
          }
        }
      }
    }
    return json({ ok: true, ...out, ...(dry ? { previews } : {}) });
  } catch (e) {
    console.error("[send-event-alerts]", (e as Error).message);
    return json({ ok: false, error: "failed" }, 500);
  }
});
