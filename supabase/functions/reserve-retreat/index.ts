import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.2";
import Stripe from "https://esm.sh/stripe@18.5.0";
import { sendEmail } from "../_shared/postmark-email-service.ts";

// Same slugs and prices as src/data/retreats.ts. Kept here as well so the price
// that gets stored never comes from the browser.
const RETREATS: Record<string, { label: string; prices: Record<string, number>; capacity: number }> = {
  "puerto-escondido": { label: "Puerto Escondido, 11–15 March 2027", prices: { shared: 890, private: 1090 }, capacity: 16 },
  "orxeta": { label: "Orxeta, 22–25 March 2027", prices: { shared: 810, private: 990 }, capacity: 16 },
  "koh-lanta": { label: "Koh Lanta, 4–11 April 2027", prices: { shared: 1690, private: 2090 }, capacity: 16 },
};

const TEAM_EMAIL = "contact@shakeapp.today";
const NOTIFY_EMAILS = [TEAM_EMAIL, "leoneltelesmeneses@gmail.com"];
const MAX_GUESTS = 4;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// deno-lint-ignore no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function findCode(supabase: any, code: string, guests: number): Promise<{ percentOff: number } | null> {
  const { data, error } = await supabase
    .from("retreat_codes").select("percent_off, max_people").eq("code", code).eq("active", true).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  if (data.max_people !== null) {
    const { data: used, error: usedError } = await supabase
      .from("retreat_reservations").select("guests").eq("code", code).neq("status", "cancelled");
    if (usedError) throw usedError;
    const people = (used ?? []).reduce((sum: number, r: { guests: number }) => sum + r.guests, 0);
    if (people + guests > data.max_people) return null;
  }
  return { percentOff: data.percent_off };
}

interface Booking {
  id: string;
  retreat_slug: string;
  room: string;
  guests: number;
  name: string;
  email: string;
  whatsapp: string | null;
  note: string | null;
  code: string | null;
  percent_off: number;
  total_eur: number;
  status: string;
  stripe_session_id: string | null;
}

const newStripe = () => new Stripe(Deno.env.get("STRIPE_SECRET_KEY") || "", { apiVersion: "2025-08-27.basil" });

/** Emails the guest and the team. The booking is saved either way, so a mail problem is only logged. */
async function sendBookingEmails(b: Booking, paid: boolean) {
  const retreat = RETREATS[b.retreat_slug];
  const waitlist = b.status === "waitlist";
  const guestIntro = waitlist
    ? `${retreat.label} is full right now, so you're on the waiting list. We'll email you if a place opens up.`
    : `You're booked for ${retreat.label}. We'll email you the programme and details soon.`;
  const summary = `${b.guests} × ${b.room} room, €${Number(b.total_eur)} ${paid ? "paid" : "in total"}${b.percent_off ? ` (${b.percent_off}% off with ${b.code})` : ""}`;

  const results = await Promise.all([
    sendEmail({
      from: "SHAKE <noreply@shakeapp.today>",
      to: b.email,
      subject: waitlist ? `Waiting list: ${retreat.label}` : `Booked: ${retreat.label}`,
      html: `<p>Hi ${escapeHtml(b.name)},</p><p>${guestIntro}</p><p>${summary}</p><p>Questions, or need to change something? Write to ${TEAM_EMAIL}.</p><p>SHAKE</p>`,
      text: `Hi ${b.name},\n\n${guestIntro}\n\n${summary}\n\nQuestions, or need to change something? Write to ${TEAM_EMAIL}.\n\nSHAKE`,
    }),
    sendEmail({
      from: "SHAKE <noreply@shakeapp.today>",
      to: NOTIFY_EMAILS,
      subject: `${waitlist ? "New retreat waitlist entry" : paid ? "New paid retreat booking" : "New retreat booking"}: ${retreat.label}`,
      html: `<p>${escapeHtml(b.name)} (${escapeHtml(b.email)}${b.whatsapp ? `, WhatsApp ${escapeHtml(b.whatsapp)}` : ""})</p><p>${summary}</p>${b.note ? `<p>${escapeHtml(b.note)}</p>` : ""}<p><a href="https://www.shakeapp.today/admin">See all bookings in the admin portal</a></p>`,
    }),
  ]);
  results.filter((r) => !r.success).forEach((r) => console.error("[reserve-retreat] email failed:", r.error));
}

/**
 * Brings a pending booking in line with Stripe: paid becomes "reserved", expired becomes "cancelled".
 * Safe to call twice: only the call that changes the row sends the emails.
 */
// deno-lint-ignore no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function settle(supabase: any, booking: Booking): Promise<string> {
  if (booking.status !== "pending" || !booking.stripe_session_id) return booking.status;
  const session = await newStripe().checkout.sessions.retrieve(booking.stripe_session_id);
  if (session.payment_status === "paid") {
    const { data, error } = await supabase
      .from("retreat_reservations")
      .update({ status: "reserved", paid_at: new Date().toISOString(), amount_paid_cents: session.amount_total })
      .eq("id", booking.id).eq("status", "pending").select("*").maybeSingle();
    if (error) throw error;
    if (data) await sendBookingEmails(data as Booking, true);
    return "reserved";
  }
  if (session.status === "expired") {
    const { error } = await supabase
      .from("retreat_reservations").update({ status: "cancelled" }).eq("id", booking.id).eq("status", "pending");
    if (error) throw error;
    return "cancelled";
  }
  return "pending";
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const body = await req.json();
    const slug = text(body?.retreat, 50);
    const room = text(body?.room, 20);
    const guests = Number(body?.guests);
    const name = text(body?.name, 100);
    const email = text(body?.email, 200).toLowerCase();
    const whatsapp = text(body?.whatsapp, 40) || null;
    const note = text(body?.note, 1000) || null;

    const code = text(body?.code, 30).toUpperCase();

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
      { auth: { persistSession: false } },
    );

    // The form's Apply button: says what a code is worth without reserving anything.
    if (body?.action === "check-code") {
      const found = code ? await findCode(supabase, code, Number.isInteger(guests) && guests > 0 ? guests : 1) : null;
      return json(found ? { success: true, percentOff: found.percentOff } : { success: false });
    }

    // Back from Stripe: the page asks whether this payment went through.
    if (body?.action === "confirm") {
      const sessionId = text(body?.sessionId, 200);
      if (!sessionId.startsWith("cs_")) return json({ error: "Unknown payment" }, 400);
      const { data, error } = await supabase
        .from("retreat_reservations").select("*").eq("stripe_session_id", sessionId).maybeSingle();
      if (error) throw error;
      if (!data) return json({ error: "Unknown payment" }, 404);
      return json({ success: true, status: await settle(supabase, data as Booking) });
    }

    // Called every few minutes by cron, for guests who paid and never came back to the page.
    if (body?.action === "settle-pending") {
      const { data, error } = await supabase
        .from("retreat_reservations").select("*").eq("status", "pending").order("created_at").limit(50);
      if (error) throw error;
      for (const booking of (data ?? []) as Booking[]) {
        if (booking.stripe_session_id) {
          await settle(supabase, booking).catch((err) => console.error("[reserve-retreat] settle failed:", booking.id, err));
        }
      }
      return json({ success: true });
    }

    const retreat = Object.hasOwn(RETREATS, slug) ? RETREATS[slug] : null;
    if (!retreat || !Object.hasOwn(retreat.prices, room)) return json({ error: "Unknown retreat or room" }, 400);
    if (!Number.isInteger(guests) || guests < 1 || guests > MAX_GUESTS) return json({ error: "Invalid number of people" }, 400);
    if (!name) return json({ error: "Name is required" }, 400);
    if (!EMAIL_RE.test(email)) return json({ error: "A valid email is required" }, 400);

    // An unfinished payment for the same person and retreat: finish it if it was paid, otherwise start over.
    const { data: unfinished, error: unfinishedError } = await supabase
      .from("retreat_reservations").select("*")
      .eq("retreat_slug", slug).eq("email", email).eq("status", "pending").maybeSingle();
    if (unfinishedError) throw unfinishedError;
    if (unfinished) {
      if ((await settle(supabase, unfinished as Booking)) === "reserved") {
        return json({ success: true, already: true, status: "reserved", total: Number(unfinished.total_eur) });
      }
      // Close the old Stripe page first, so it can't be paid after a new one is opened.
      if (unfinished.stripe_session_id) {
        await newStripe().checkout.sessions.expire(unfinished.stripe_session_id).catch(() => null);
        if ((await settle(supabase, unfinished as Booking)) === "reserved") {
          return json({ success: true, already: true, status: "reserved", total: Number(unfinished.total_eur) });
        }
      }
      await supabase.from("retreat_reservations").update({ status: "cancelled" }).eq("id", unfinished.id).eq("status", "pending");
    }

    const discount = code ? await findCode(supabase, code, guests) : null;
    if (code && !discount) return json({ success: false, invalidCode: true });
    const percentOff = discount?.percentOff ?? 0;

    const { data: taken, error: takenError } = await supabase
      .from("retreat_reservations")
      .select("guests")
      .eq("retreat_slug", slug)
      .in("status", ["reserved", "pending"]);
    if (takenError) throw takenError;

    const seats = (taken ?? []).reduce((sum: number, r: { guests: number }) => sum + r.guests, 0);
    const total = Math.round(retreat.prices[room] * guests * (100 - percentOff)) / 100;

    const full = seats + guests > retreat.capacity;
    // Free places and the waiting list skip Stripe.
    const status = full ? "waitlist" : total > 0 ? "pending" : "reserved";

    const { data: booking, error: insertError } = await supabase.from("retreat_reservations").insert({
      retreat_slug: slug, room, guests, name, email, whatsapp, note, status,
      price_per_person_eur: retreat.prices[room],
      total_eur: total,
      code: code || null,
      percent_off: percentOff,
    }).select("*").single();
    // 23505: this email already has a reservation for this retreat. The first one stands, and
    // no second email goes out, so the form can't be used to flood somebody's inbox.
    if (insertError?.code === "23505") {
      const { data: existing } = await supabase
        .from("retreat_reservations").select("status, total_eur")
        .eq("retreat_slug", slug).eq("email", email).neq("status", "cancelled").maybeSingle();
      return json({ success: true, already: true, status: existing?.status ?? "reserved", total: Number(existing?.total_eur ?? total) });
    }
    if (insertError) throw insertError;

    if (status === "pending") {
      try {
        const origin = req.headers.get("origin") || "https://www.shakeapp.today";
        const session = await newStripe().checkout.sessions.create({
          payment_method_types: ["card"],
          mode: "payment",
          customer_email: email,
          line_items: [{
            quantity: 1,
            price_data: {
              currency: "eur",
              unit_amount: Math.round(total * 100),
              product_data: {
                name: `SHAKE retreat: ${retreat.label}`,
                description: `${guests} ${guests === 1 ? "person" : "people"}, ${room} room${percentOff ? `, ${percentOff}% off with ${code}` : ""}`,
              },
            },
          }],
          // Places are held while the page is open. 30 minutes is Stripe's minimum.
          expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
          success_url: `${origin}/retreats/${slug}?paid={CHECKOUT_SESSION_ID}`,
          cancel_url: `${origin}/retreats/${slug}`,
          metadata: { retreat_reservation_id: booking.id, retreat: slug },
        });
        const { error: linkError } = await supabase
          .from("retreat_reservations").update({ stripe_session_id: session.id }).eq("id", booking.id);
        if (linkError) {
          await newStripe().checkout.sessions.expire(session.id).catch(() => null);
          throw linkError;
        }
        return json({ success: true, status, total, url: session.url });
      } catch (err) {
        await supabase.from("retreat_reservations").update({ status: "cancelled" }).eq("id", booking.id);
        throw err;
      }
    }

    await sendBookingEmails(booking as Booking, false);
    return json({ success: true, status, total });
  } catch (err: unknown) {
    console.error("[reserve-retreat] error:", err);
    return json({ error: "Could not save the reservation" }, 500);
  }
});
