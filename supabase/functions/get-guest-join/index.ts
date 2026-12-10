import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.2";
import Stripe from "https://esm.sh/stripe@18.5.0";
import { fulfilGuestSession } from "../_shared/guest-tickets.ts";

const ACTIVITY_LABELS: Record<string, string> = {
  dinner: "Dinner",
  drinks: "Drinks",
  brunch: "Brunch",
};

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
      { auth: { persistSession: false } }
    );

    const body = await req.json();

    // The page a guest lands on right after paying: turn the Stripe session into their ticket token. The webhook
    // normally got there first; if it is late, confirm the payment with Stripe here and create the ticket now.
    if (typeof body?.session_id === "string" && /^cs_[A-Za-z0-9_]+$/.test(body.session_id)) {
      const { data: found } = await supabase.from("guest_joins").select("token").eq("stripe_session_id", body.session_id).maybeSingle();
      if (found) return new Response(JSON.stringify({ success: true, token: found.token }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
      try {
        const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY") ?? "", { apiVersion: "2025-08-27.basil" });
        const session = await stripe.checkout.sessions.retrieve(body.session_id);
        if (session.metadata?.guest_email) {
          if (session.payment_status === "paid") {
            const res = await fulfilGuestSession(supabase, session);
            if (res.ok && res.token) return new Response(JSON.stringify({ success: true, token: res.token }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
            return new Response(JSON.stringify({ success: false, status: res.full ? "full" : "problem" }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
          return new Response(JSON.stringify({ success: false, status: session.status === "expired" ? "expired" : "pending" }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
      } catch (e) {
        console.error("[get-guest-join] session lookup failed:", e instanceof Error ? e.message : e);
      }
      return new Response(JSON.stringify({ success: false, status: "pending" }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const token: string | undefined = body?.token;
    if (!token) {
      return new Response(JSON.stringify({ error: "token is required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: guestJoin, error } = await supabase
      .from("guest_joins")
      .select("activity_id, activity_type, city, scheduled_for, name, email, ticket_code, checked_in_at, price_tier_label, amount_paid_cents, claimed_by")
      .eq("token", token)
      .maybeSingle();
    if (error || !guestJoin) {
      return new Response(JSON.stringify({ error: "Not found" }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    let planLabel = ACTIVITY_LABELS[guestJoin.activity_type] || guestJoin.activity_type;
    let note: string | null = null;
    let creatorName: string | null = null;
    let creatorAvatar: string | null = null;
    let promoVideoUrl: string | null = null;
    let promoImageUrl: string | null = null;
    let promoImageUrls: string[] = [];
    let description: string | null = null;
    let venueName: string | null = null;
    let venueAddress: string | null = null;
    let participantCount = 0;

    if (guestJoin.activity_id) {
      const { data: activity } = await supabase
        .from("user_activities")
        .select("note, user_id, promo_video_url, promo_image_url, promo_image_urls, description, venue_name, venue_address")
        .eq("id", guestJoin.activity_id)
        .maybeSingle();
      if (activity) {
        if (activity.note?.trim()) planLabel = activity.note.trim();
        note = activity.note;
        promoVideoUrl = activity.promo_video_url;
        promoImageUrl = activity.promo_image_url;
        promoImageUrls = Array.isArray(activity.promo_image_urls) ? activity.promo_image_urls : [];
        description = activity.description;
        venueName = activity.venue_name;
        venueAddress = activity.venue_address;
        if (activity.user_id) {
          const { data: profile } = await supabase
            .from("profiles")
            .select("name, avatar_url")
            .eq("user_id", activity.user_id)
            .maybeSingle();
          creatorName = profile?.name ?? null;
          creatorAvatar = profile?.avatar_url ?? null;
        }
      }
      const { count: realCount } = await supabase
        .from("activity_joins")
        .select("id", { count: "exact", head: true })
        .eq("activity_id", guestJoin.activity_id);
      const { count: guestCount } = await supabase
        .from("guest_joins")
        .select("id", { count: "exact", head: true })
        .eq("activity_id", guestJoin.activity_id)
        .is("claimed_by", null); // a guest who later signed up is already counted as a member
      participantCount = (realCount ?? 0) + (guestCount ?? 0);
    }

    return new Response(
      JSON.stringify({
        success: true,
        plan: {
          activity_id: guestJoin.activity_id,
          activity_type: guestJoin.activity_type,
          city: guestJoin.city,
          scheduled_for: guestJoin.scheduled_for,
          note,
          plan_label: planLabel,
          creator_name: creatorName,
          creator_avatar: creatorAvatar,
          promo_video_url: promoVideoUrl,
          promo_image_url: promoImageUrl,
          promo_image_urls: promoImageUrls,
          description,
          venue_name: venueName,
          participant_count: participantCount,
          guest_name: guestJoin.name,
          venue_address: venueAddress,
          // Only present for a paid ticket; the token in the link is the secret that protects it.
          ticket_code: guestJoin.ticket_code,
          checked_in_at: guestJoin.checked_in_at,
          price_tier_label: guestJoin.price_tier_label,
          amount_paid_cents: guestJoin.amount_paid_cents,
          claimed: !!guestJoin.claimed_by,
        },
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[get-guest-join] Unhandled error:", message);
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
