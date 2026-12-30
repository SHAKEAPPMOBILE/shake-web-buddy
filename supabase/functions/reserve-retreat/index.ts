import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.2";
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

    const retreat = Object.hasOwn(RETREATS, slug) ? RETREATS[slug] : null;
    if (!retreat || !Object.hasOwn(retreat.prices, room)) return json({ error: "Unknown retreat or room" }, 400);
    if (!Number.isInteger(guests) || guests < 1 || guests > MAX_GUESTS) return json({ error: "Invalid number of people" }, 400);
    if (!name) return json({ error: "Name is required" }, 400);
    if (!EMAIL_RE.test(email)) return json({ error: "A valid email is required" }, 400);

    const discount = code ? await findCode(supabase, code, guests) : null;
    if (code && !discount) return json({ success: false, invalidCode: true });
    const percentOff = discount?.percentOff ?? 0;

    const { data: taken, error: takenError } = await supabase
      .from("retreat_reservations")
      .select("guests")
      .eq("retreat_slug", slug)
      .eq("status", "reserved");
    if (takenError) throw takenError;

    const seats = (taken ?? []).reduce((sum: number, r: { guests: number }) => sum + r.guests, 0);
    const status = seats + guests > retreat.capacity ? "waitlist" : "reserved";
    const total = Math.round(retreat.prices[room] * guests * (100 - percentOff)) / 100;

    const { error: insertError } = await supabase.from("retreat_reservations").insert({
      retreat_slug: slug, room, guests, name, email, whatsapp, note, status,
      price_per_person_eur: retreat.prices[room],
      total_eur: total,
      code: code || null,
      percent_off: percentOff,
    });
    // 23505: this email already has a reservation for this retreat. The first one stands, and
    // no second email goes out, so the form can't be used to flood somebody's inbox.
    if (insertError?.code === "23505") {
      const { data: existing } = await supabase
        .from("retreat_reservations").select("status, total_eur")
        .eq("retreat_slug", slug).eq("email", email).neq("status", "cancelled").maybeSingle();
      return json({ success: true, already: true, status: existing?.status ?? "reserved", total: Number(existing?.total_eur ?? total) });
    }
    if (insertError) throw insertError;

    const guestIntro = status === "waitlist"
      ? `${retreat.label} is full right now, so you're on the waiting list. We'll email you if a place opens up.`
      : `Your spot is reserved for ${retreat.label}. You haven't paid anything. Once the venue and dates are confirmed, we'll send you the programme, terms and payment details.`;
    const summary = `${guests} × ${room} room, €${total} in total${percentOff ? ` (${percentOff}% off with ${code})` : ""}`;

    const results = await Promise.all([
      sendEmail({
        from: "SHAKE <noreply@shakeapp.today>",
        to: email,
        subject: status === "waitlist" ? `Waiting list: ${retreat.label}` : `Reserved: ${retreat.label}`,
        html: `<p>Hi ${escapeHtml(name)},</p><p>${guestIntro}</p><p>${summary}</p><p>Questions, or need to change something? Write to ${TEAM_EMAIL}.</p><p>SHAKE</p>`,
        text: `Hi ${name},\n\n${guestIntro}\n\n${summary}\n\nQuestions, or need to change something? Write to ${TEAM_EMAIL}.\n\nSHAKE`,
      }),
      sendEmail({
        from: "SHAKE <noreply@shakeapp.today>",
        to: NOTIFY_EMAILS,
        subject: `New retreat ${status === "waitlist" ? "waitlist entry" : "reservation"}: ${retreat.label}`,
        html: `<p>${escapeHtml(name)} (${escapeHtml(email)}${whatsapp ? `, WhatsApp ${escapeHtml(whatsapp)}` : ""})</p><p>${summary}</p>${note ? `<p>${escapeHtml(note)}</p>` : ""}<p>${status === "reserved" ? seats + guests : seats} of ${retreat.capacity} places reserved.</p><p><a href="https://www.shakeapp.today/admin">See all reservations in the admin portal</a></p>`,
      }),
    ]);
    // The reservation is saved either way, so a mail problem is logged, not shown to the visitor.
    results.filter((r) => !r.success).forEach((r) => console.error("[reserve-retreat] email failed:", r.error));

    return json({ success: true, status, total });
  } catch (err: unknown) {
    console.error("[reserve-retreat] error:", err);
    return json({ error: "Could not save the reservation" }, 500);
  }
});
