// Tickets bought by people with no SHAKE account: the shared pieces used by create-guest-checkout,
// the Stripe webhook and get-guest-join (the page a guest lands on after paying).
import qrcode from "https://esm.sh/qrcode-generator@1.4.4";
import Stripe from "https://esm.sh/stripe@18.5.0";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.57.2";
import { sendEmail } from "./postmark-email-service.ts";

/** What a ticket's QR holds; the host's scanner only accepts this prefix (src/lib/ticketsApi.ts). */
export const TICKET_PREFIX = "SHAKE:";
export const SITE = "https://www.shakeapp.today";
export const MAX_GUEST_TICKETS_PER_EMAIL_PER_PLAN = 1;
/** The standard group size when a plan sets no capacity of its own (see check_activity_group_cap). */
export const DEFAULT_CAPACITY = 7;

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const LABELS: Record<string, string> = { dinner: "Dinner", drinks: "Drinks", brunch: "Brunch" };

/** A price SHAKE can charge as written: dollars only ("$20", "20", "$20 USD", "12.50"). "€20 EUR" would be charged as dollars, so it is refused. */
export const isPlainUsdPrice = (v: string | null | undefined) => !!v && /^\s*\$?\s*\d+(\.\d{1,2})?\s*(usd)?\s*$/i.test(v);

/** "$5", "5", "€10", "10.50" -> cents. */
export function parsePriceToCents(priceStr: string | null | undefined): number | null {
  if (!priceStr) return null;
  const amount = parseFloat(String(priceStr).replace(/[$€£¥₹]/g, "").trim());
  if (isNaN(amount) || amount <= 0) return null;
  return Math.round(amount * 100);
}

export interface PlanPricing { cents: number; tierLabel: string | null }

/** The price a guest pays, worked out from the plan itself; a client-sent amount is never trusted. */
export function resolvePrice(plan: { price_amount: string | null; price_tiers: unknown }, tierLabel?: string | null): PlanPricing | { error: string } {
  const tiers = Array.isArray(plan.price_tiers) ? (plan.price_tiers as { label: string; amount: number }[]) : null;
  if (tiers && tiers.length > 0) {
    if (!tierLabel) return { error: "Please choose a ticket type" };
    const t = tiers.find((x) => x.label === tierLabel);
    if (!t || typeof t.amount !== "number" || t.amount <= 0) return { error: "That ticket type is not available" };
    return { cents: Math.round(t.amount * 100), tierLabel: t.label };
  }
  if (!isPlainUsdPrice(plan.price_amount)) return { error: "This ticket can't be bought online here" };
  const cents = parsePriceToCents(plan.price_amount);
  return cents ? { cents, tierLabel: null } : { error: "This plan has no valid price" };
}

/** A fresh, hard-to-guess ticket code (32 hex characters, same shape as a member's). */
export const newTicketCode = () => crypto.randomUUID().replace(/-/g, "");

/** The QR as a GIF (base64, no data: prefix) for an inline email image; mail apps refuse data: URLs. */
export function qrGifBase64(text: string): string {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createDataURL(8, 12).replace(/^data:image\/gif;base64,/, "");
}

const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));

/** The plan's own time zone when we know it (a recurring plan's, else the city's from the venue crawler). */
async function planTimeZone(supabase: SupabaseClient, plan: { recurrence_tz?: string | null; city: string }): Promise<string | null> {
  if (plan.recurrence_tz) return plan.recurrence_tz;
  const key = plan.city.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const { data } = await supabase.from("cultural_venue_cities").select("tz").eq("key", key).maybeSingle();
  return (data?.tz as string | null) ?? null;
}

function whenLabel(iso: string | null, tz: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (isNaN(d.getTime())) return null;
  try {
    return new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZone: tz ?? "UTC", timeZoneName: "short" }).format(d);
  } catch { return null; }
}

export interface FulfilResult { ok: boolean; token?: string; created?: boolean; duplicate?: boolean; full?: boolean; error?: string }

/**
 * The plan filled up between the guest starting checkout and paying (the seat rule is enforced when the ticket row is
 * inserted). They have paid for nothing, so give the money back in full and tell them. Safe to call twice: it looks for an
 * existing refund first, so the webhook and the return page never refund (or email) twice.
 */
// deno-lint-ignore no-explicit-any
async function refundBecausePlanFull(session: any, email: string, name: string | null, planLabel: string): Promise<void> {
  const pi = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id;
  if (!pi) { console.error("[guest-tickets] PLAN FULL but the session has no payment_intent: refund by hand", { session: session.id, email }); return; }
  const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY") ?? "", { apiVersion: "2025-08-27.basil" });
  const existing = await stripe.refunds.list({ payment_intent: pi, limit: 1 });
  if (existing.data.length > 0) return;
  await stripe.refunds.create({ payment_intent: pi, metadata: { reason: "plan_full", checkout_session: session.id } }, { idempotencyKey: `plan-full-${session.id}` });
  console.error("[guest-tickets] plan was full after payment: refunded", { session: session.id, email });
  const hi = name ? `Hi ${esc(name)},` : "Hi,";
  void sendEmail({
    from: "SHAKE <noreply@shakeapp.today>", to: email, subject: `Refund: ${planLabel} filled up`,
    html: `<p>${hi}</p><p>Someone took the last spot of <b>${esc(planLabel)}</b> a moment before your payment went through, so we couldn't give you a ticket. We've refunded you in full; it usually shows on your card within 5 to 10 days.</p><p>Sorry about that. There are more plans on SHAKE: <a href="${SITE}">${SITE}</a></p>`,
    text: `${name ? `Hi ${name},` : "Hi,"}\n\nSomeone took the last spot of ${planLabel} a moment before your payment went through, so we couldn't give you a ticket. We've refunded you in full; it usually shows on your card within 5 to 10 days.\n\nSorry about that. More plans: ${SITE}`,
  }).catch((e) => console.error("[guest-tickets] refund email failed:", e));
}

/**
 * Turns a paid Checkout Session into a guest ticket and emails it. Safe to call twice (the webhook and the
 * return page both do): the session id is unique, so the second call just returns the same token.
 */
// deno-lint-ignore no-explicit-any
export async function fulfilGuestSession(supabase: SupabaseClient, session: any): Promise<FulfilResult> {
  const md = session?.metadata ?? {};
  const email = String(md.guest_email ?? "").trim().toLowerCase();
  const activityId = String(md.activity_id ?? "");
  if (!email || !activityId) return { ok: false, error: "not a guest ticket" };
  if (session.payment_status !== "paid") return { ok: false, error: "not paid yet" };

  const { data: existing } = await supabase.from("guest_joins").select("token").eq("stripe_session_id", session.id).maybeSingle();
  if (existing) return { ok: true, token: existing.token, created: false };

  const { data: plan } = await supabase
    .from("user_activities")
    .select("id, activity_type, city, scheduled_for, note, venue_name, venue_address, recurrence_tz")
    .eq("id", activityId).maybeSingle();
  if (!plan) return { ok: false, error: "plan not found" };

  const code = newTicketCode();
  const name = String(md.guest_name ?? "").trim() || null;
  const { data: row, error } = await supabase.from("guest_joins").insert({
    join_key: plan.id, activity_id: plan.id, activity_type: plan.activity_type, city: plan.city, scheduled_for: plan.scheduled_for,
    email, name, amount_paid_cents: session.amount_total ?? null, price_tier_label: md.price_tier_label || null,
    stripe_session_id: session.id, ticket_code: code,
  }).select("token").single();

  if (error || !row) {
    // Same session raced us (both callers inserting): the other one won; use its row.
    const { data: again } = await supabase.from("guest_joins").select("token").eq("stripe_session_id", session.id).maybeSingle();
    if (again) return { ok: true, token: again.token, created: false };
    // Last seat went to someone else while this guest was paying: refund instead of keeping money for no ticket.
    if (/plan_full/.test(error?.message ?? "")) {
      try { await refundBecausePlanFull(session, email, name, plan.note?.trim() || LABELS[plan.activity_type] || plan.activity_type); }
      catch (e) { console.error("[guest-tickets] PLAN FULL and the refund FAILED, refund by hand", { session: session.id, email, error: e instanceof Error ? e.message : String(e) }); }
      return { ok: false, full: true, error: "plan full" };
    }
    // The same email already holds a ticket for this plan from another payment: the money is taken, so flag it loudly.
    console.error("[guest-tickets] PAID BUT NOT FULFILLED (needs a manual look/refund)", { session: session.id, email, activityId, error: error?.message });
    return { ok: false, duplicate: true, error: error?.message ?? "insert failed" };
  }

  const tz = await planTimeZone(supabase, plan);
  void sendTicketEmail({ to: email, name, planLabel: plan.note?.trim() || LABELS[plan.activity_type] || plan.activity_type, city: plan.city,
    when: whenLabel(plan.scheduled_for, tz), venue: [plan.venue_name, plan.venue_address].filter(Boolean).join(", ") || null,
    tierLabel: md.price_tier_label || null, amountCents: session.amount_total ?? null, code, token: row.token })
    .catch((e) => console.error("[guest-tickets] email failed:", e));
  return { ok: true, token: row.token, created: true };
}

/**
 * Someone asked to buy a ticket for an email that already holds one. The caller is anonymous, so never hand the ticket
 * (or its link) back to them: re-send the email to the address on file instead, which only its owner can open.
 */
export async function resendGuestTicket(supabase: SupabaseClient, planId: string, email: string): Promise<void> {
  const { data: row } = await supabase.from("guest_joins")
    .select("token, name, ticket_code, amount_paid_cents, price_tier_label")
    .eq("join_key", planId).eq("email", email).not("ticket_code", "is", null).maybeSingle();
  if (!row) return;
  const { data: plan } = await supabase.from("user_activities")
    .select("id, activity_type, city, scheduled_for, note, venue_name, venue_address, recurrence_tz")
    .eq("id", planId).maybeSingle();
  if (!plan) return;
  const tz = await planTimeZone(supabase, plan);
  await sendTicketEmail({ to: email, name: row.name, planLabel: plan.note?.trim() || LABELS[plan.activity_type] || plan.activity_type, city: plan.city,
    when: whenLabel(plan.scheduled_for, tz), venue: [plan.venue_name, plan.venue_address].filter(Boolean).join(", ") || null,
    tierLabel: row.price_tier_label || null, amountCents: row.amount_paid_cents ?? null, code: row.ticket_code, token: row.token });
}

export async function sendTicketEmail(t: { to: string; name: string | null; planLabel: string; city: string; when: string | null; venue: string | null; tierLabel: string | null; amountCents: number | null; code: string; token: string }) {
  const url = `${SITE}/guest/${t.token}`;
  const price = t.amountCents != null ? `$${(t.amountCents / 100).toFixed(2)}` : null;
  const rows = [t.when, t.venue, t.city, t.tierLabel, price].filter(Boolean).map((x) => `<div style="margin:2px 0;">${esc(String(x))}</div>`).join("");
  const html = `<!DOCTYPE html><html><body style="margin:0;background:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#111827;">
  <div style="max-width:480px;margin:0 auto;padding:24px;">
    <div style="background:linear-gradient(135deg,#2563eb,#7c3aed);color:#fff;padding:22px;border-radius:14px 14px 0 0;text-align:center;">
      <div style="font-size:13px;letter-spacing:.12em;opacity:.85;">YOUR TICKET</div>
      <h1 style="margin:6px 0 0;font-size:22px;">${esc(t.planLabel)}</h1>
    </div>
    <div style="background:#fff;padding:24px;border:1px solid #e5e7eb;border-top:none;border-radius:0 0 14px 14px;text-align:center;">
      <p style="margin:0 0 14px;font-size:15px;">${t.name ? `Hi ${esc(t.name)}, you` : "You"}'re in. Show this code at the door.</p>
      <img src="cid:ticket-qr" alt="Ticket QR code" width="220" height="220" style="display:block;margin:0 auto 14px;border:1px solid #e5e7eb;border-radius:12px;padding:8px;background:#fff;" />
      <div style="font-size:14px;color:#374151;">${rows}</div>
      <a href="${url}" style="display:inline-block;margin-top:18px;background:#111827;color:#fff;text-decoration:none;padding:12px 28px;border-radius:999px;font-weight:600;">Open my ticket</a>
      <p style="margin:18px 0 0;font-size:12px;color:#6b7280;">Keep this email. The ticket also lives at the link above, so you can open it from your phone at the door. No account needed.</p>
    </div>
  </div></body></html>`;
  const text = `Your ticket: ${t.planLabel}\n${[t.when, t.venue, t.city, t.tierLabel, price].filter(Boolean).join("\n")}\n\nOpen your ticket (shows the QR to scan at the door): ${url}\nTicket code: ${t.code}`;
  const res = await sendEmail({
    from: "SHAKE <noreply@shakeapp.today>", to: t.to, subject: `Your ticket: ${t.planLabel}`, html, text,
    attachments: [{ Name: "ticket-qr.gif", Content: qrGifBase64(`${TICKET_PREFIX}${t.code}`), ContentType: "image/gif", ContentID: "cid:ticket-qr" }],
  });
  if (!res.success) console.error("[guest-tickets] ticket email not sent:", res.error);
  return res;
}
