// A person with no SHAKE account buys a ticket to a paid plan: validates the plan, then hands back a Stripe
// Checkout URL. The ticket itself is created once the payment is confirmed (stripe-webhook / get-guest-join).
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import Stripe from "https://esm.sh/stripe@18.5.0";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.2";
import { EMAIL_RE, SITE, resolvePrice, resendGuestTicket } from "../_shared/guest-tickets.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
const log = (step: string, d?: unknown) => console.log(`[CREATE-GUEST-CHECKOUT] ${step}${d ? ` - ${JSON.stringify(d)}` : ""}`);

/** Only send the buyer back to our own sites (never an arbitrary Origin header). */
function safeOrigin(req: Request): string {
  const o = req.headers.get("origin") ?? "";
  return /^https:\/\/([a-z0-9-]+\.)?shakeapp\.today$/.test(o) || /^http:\/\/localhost:\d+$/.test(o) ? o : SITE;
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const supabase = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "", { auth: { persistSession: false } });
    const body = await req.json().catch(() => ({}));
    const activityId = typeof body?.activity_id === "string" ? body.activity_id : "";
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const name = typeof body?.name === "string" ? body.name.trim().slice(0, 80) : "";
    const tierLabel = typeof body?.tier_label === "string" ? body.tier_label : null;

    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(activityId)) return json({ error: "Plan not found" }, 404);
    if (!email || email.length > 200 || !EMAIL_RE.test(email)) return json({ error: "A valid email is required" }, 400);

    const { data: plan } = await supabase.from("user_activities")
      .select("id, user_id, activity_type, city, scheduled_for, note, price_amount, price_tiers, audience, is_active, capacity, is_web_event, external_url")
      .eq("id", activityId).maybeSingle();
    if (!plan || !plan.is_active) return json({ error: "Plan not found" }, 404);
    // Events imported from other sites sell their own tickets; SHAKE can't honour a ticket it didn't issue.
    if (plan.is_web_event || plan.external_url) return json({ error: "This event sells its own tickets on the organizer's site" }, 400);
    if (!plan.price_amount && !(Array.isArray(plan.price_tiers) && plan.price_tiers.length)) return json({ error: "This plan is free: join it without paying" }, 400);
    if (plan.audience && plan.audience !== "everyone") return json({ error: "This plan needs a SHAKE account to check you're eligible" }, 400);
    if (plan.scheduled_for && new Date(plan.scheduled_for).getTime() < Date.now() - 3 * 3600_000) return json({ error: "This plan has already happened" }, 400);

    const price = resolvePrice(plan, tierLabel);
    if ("error" in price) return json({ error: price.error }, 400);

    // Already holds a ticket for this plan: send them to it instead of charging twice.
    // The caller is anonymous and only typed an email, so never return the ticket link: email it to that address instead.
    const { data: held } = await supabase.from("guest_joins").select("id").eq("join_key", plan.id).eq("email", email).not("ticket_code", "is", null).maybeSingle();
    if (held) {
      await resendGuestTicket(supabase, plan.id, email).catch((e) => console.error("[create-guest-checkout] resend failed:", e));
      return json({ already: true });
    }

    // Seats left, by the same rule the database enforces when the ticket is created (members + unclaimed guests; a user plan
    // with no capacity is unlimited). This is only a friendly early "full": the real guard is at the moment of payment.
    const [{ data: cap }, { data: taken }] = await Promise.all([
      supabase.rpc("plan_capacity", { p_activity: plan.id }),
      supabase.rpc("plan_seats_taken", { p_activity: plan.id }),
    ]);
    if (typeof cap === "number" && (taken ?? 0) >= cap) return json({ error: "This plan is full" }, 400);

    const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY") ?? "", { apiVersion: "2025-08-27.basil" });
    const origin = safeOrigin(req);
    const label = plan.note?.trim() || plan.activity_type;
    const session = await stripe.checkout.sessions.create({
      payment_method_types: ["card"],
      line_items: [{ price_data: { currency: "usd", product_data: { name: `Ticket: ${label}${price.tierLabel ? ` (${price.tierLabel})` : ""}`, description: `${plan.city}` }, unit_amount: price.cents }, quantity: 1 }],
      mode: "payment",
      customer_email: email,
      success_url: `${origin}/guest-ticket?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/invite/${plan.id}`,
      // Expires in 45 minutes so an abandoned checkout can't hold a seat's worth of confusion open for a day.
      expires_at: Math.floor(Date.now() / 1000) + 45 * 60,
      metadata: { activity_id: plan.id, guest_email: email, guest_name: name, creator_user_id: plan.user_id, ...(price.tierLabel ? { price_tier_label: price.tierLabel } : {}) },
    });
    log("Checkout session created", { activity: plan.id, cents: price.cents });
    return json({ url: session.url });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error("[create-guest-checkout]", message);
    return json({ error: "Could not start checkout" }, 500);
  }
});
