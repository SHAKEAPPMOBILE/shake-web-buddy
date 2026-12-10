import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.2";
import { sendEmail } from "../_shared/postmark-email-service.ts";

// A member picks someone from their phone contacts and we send that person a personal invite email. Called by signed-in
// members only. Guard rails, because this sends mail to strangers from our domain: one email per (member, person) ever,
// a daily cap per member, a monthly cap per recipient across all members, and never to an address that already has an
// account. Only a SHA-256 of the address is stored.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PER_MEMBER_PER_DAY = 25;
const PER_RECIPIENT_PER_MONTH = 3;
const SITE = "https://www.shakeapp.today";

const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

type Lang = "en" | "es" | "pt";
const COPY: Record<Lang, { subject: (who: string) => string; hi: (name: string | null) => string; lead: (who: string) => string; body: string; cta: string; foot: (who: string) => string }> = {
  en: {
    subject: (who) => `${who} invited you to join a plan on SHAKE`,
    hi: (n) => (n ? `Hi ${n},` : "Hi,"),
    lead: (who) => `${who} is on SHAKE and thought you'd like it.`,
    body: "SHAKE is how people in your city meet over dinners, brunches and events, without the awkward part. Pick a plan, show up, and you're already part of a table.",
    cta: "Join a plan",
    foot: (who) => `You're getting this once because ${who} asked us to send it. We won't email you again about it.`,
  },
  es: {
    subject: (who) => `${who} te invitó a unirte a un plan en SHAKE`,
    hi: (n) => (n ? `Hola ${n},` : "Hola,"),
    lead: (who) => `${who} está en SHAKE y pensó que te iba a gustar.`,
    body: "SHAKE es la forma de conocer gente de tu ciudad en cenas, brunches y eventos, sin la parte incómoda. Elige un plan, llega y ya eres parte de una mesa.",
    cta: "Unirme a un plan",
    foot: (who) => `Recibes esto una sola vez porque ${who} nos pidió enviarlo. No te volveremos a escribir sobre esto.`,
  },
  pt: {
    subject: (who) => `${who} convidou-te para um plano na SHAKE`,
    hi: (n) => (n ? `Olá ${n},` : "Olá,"),
    lead: (who) => `${who} está na SHAKE e achou que ias gostar.`,
    body: "A SHAKE é a forma de conheceres pessoas da tua cidade em jantares, brunches e eventos, sem a parte desconfortável. Escolhe um plano, aparece e já fazes parte de uma mesa.",
    cta: "Juntar-me a um plano",
    foot: (who) => `Recebes isto uma única vez porque ${who} nos pediu para enviar. Não voltaremos a escrever-te sobre isto.`,
  },
};

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const supabase = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "", { auth: { persistSession: false } });

    const token = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");
    const { data: authData } = token ? await supabase.auth.getUser(token) : { data: { user: null } };
    const inviter = authData.user;
    if (!inviter?.id) return json({ ok: false, reason: "unauthorized" }, 401);

    const body = await req.json().catch(() => ({}));
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!email || email.length > 254 || !EMAIL_RE.test(email)) return json({ ok: false, reason: "invalid" }, 400);
    const lang: Lang = body?.lang === "es" || body?.lang === "pt" ? body.lang : "en";
    const rawName = typeof body?.name === "string" ? body.name.trim().split(/\s+/)[0].slice(0, 40) : "";
    const friendName = rawName || null;

    const { data: registered } = await supabase.rpc("email_is_registered", { p_email: email });
    if (registered) return json({ ok: false, reason: "already_member" });

    const hash = await sha256Hex(email);
    const dayAgo = new Date(Date.now() - 86400_000).toISOString();
    const monthAgo = new Date(Date.now() - 30 * 86400_000).toISOString();

    const [{ count: sentToday }, { count: sentToThem }, { data: dup }] = await Promise.all([
      supabase.from("contact_invites").select("id", { count: "exact", head: true }).eq("inviter_id", inviter.id).gte("created_at", dayAgo),
      supabase.from("contact_invites").select("id", { count: "exact", head: true }).eq("recipient_hash", hash).gte("created_at", monthAgo),
      supabase.from("contact_invites").select("id").eq("inviter_id", inviter.id).eq("recipient_hash", hash).maybeSingle(),
    ]);
    if (dup) return json({ ok: false, reason: "already_invited" });
    if ((sentToday ?? 0) >= PER_MEMBER_PER_DAY) return json({ ok: false, reason: "limit" });
    if ((sentToThem ?? 0) >= PER_RECIPIENT_PER_MONTH) return json({ ok: false, reason: "recipient_limit" });

    // Reserve the slot first (the unique key makes a double tap a no-op), then send; a failed send frees it again.
    const { error: insErr } = await supabase.from("contact_invites").insert({ inviter_id: inviter.id, recipient_hash: hash, channel: "email" });
    if (insErr) return json({ ok: false, reason: "already_invited" });

    const { data: profile } = await supabase.from("profiles").select("name, referral_code").eq("user_id", inviter.id).maybeSingle();
    const who = (profile?.name ?? "").trim().split(/\s+/)[0] || (lang === "es" ? "Un amigo" : lang === "pt" ? "Um amigo" : "A friend");
    const link = profile?.referral_code ? `${SITE}/${encodeURIComponent(profile.referral_code)}` : SITE;
    const c = COPY[lang];

    const html = `<!DOCTYPE html><html><body style="margin:0;background:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#111827;">
  <div style="max-width:480px;margin:0 auto;padding:24px;">
    <div style="background:#fff;padding:28px;border:1px solid #e5e7eb;border-radius:16px;">
      <p style="margin:0 0 12px;font-size:16px;">${esc(c.hi(friendName))}</p>
      <p style="margin:0 0 12px;font-size:18px;font-weight:700;">${esc(c.lead(who))}</p>
      <p style="margin:0 0 22px;font-size:15px;line-height:1.55;color:#374151;">${esc(c.body)}</p>
      <a href="${link}" style="display:inline-block;background:#111827;color:#fff;text-decoration:none;padding:13px 30px;border-radius:999px;font-weight:700;">${esc(c.cta)}</a>
      <p style="margin:24px 0 0;font-size:12px;line-height:1.5;color:#6b7280;">${esc(c.foot(who))}</p>
    </div>
  </div></body></html>`;
    const text = `${c.hi(friendName)}\n\n${c.lead(who)}\n\n${c.body}\n\n${c.cta}: ${link}\n\n${c.foot(who)}`;

    const res = await sendEmail({ from: "SHAKE <noreply@shakeapp.today>", to: email, subject: c.subject(who), html, text });
    if (!res.success) {
      console.error("[invite-contact-email] send failed:", res.error);
      await supabase.from("contact_invites").delete().eq("inviter_id", inviter.id).eq("recipient_hash", hash);
      return json({ ok: false, reason: "send_failed" }, 502);
    }
    return json({ ok: true });
  } catch (e) {
    console.error("[invite-contact-email]", e instanceof Error ? e.message : e);
    return json({ ok: false, reason: "failed" }, 500);
  }
});
