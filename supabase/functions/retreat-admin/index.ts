import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.2";

// Backs the Retreats tab in /admin. Uses the same admin password as the other tabs,
// sent in the request body so it stays out of URLs and logs.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const body = await req.json();
    const adminPassword = Deno.env.get("ADMIN_SEED_PASSWORD");
    if (!adminPassword || body?.password !== adminPassword) return json({ error: "Wrong admin password" }, 401);

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
      { auth: { persistSession: false } },
    );

    if (body.action === "list") {
      const [reservations, codes] = await Promise.all([
        supabase.from("retreat_reservations").select("*").order("created_at", { ascending: false }),
        supabase.from("retreat_codes").select("*").order("created_at", { ascending: false }),
      ]);
      if (reservations.error) throw reservations.error;
      if (codes.error) throw codes.error;
      return json({ success: true, reservations: reservations.data, codes: codes.data });
    }

    if (body.action === "cancel-reservation") {
      const { error } = await supabase.from("retreat_reservations").update({ status: "cancelled" }).eq("id", String(body.id));
      if (error) throw error;
      return json({ success: true });
    }

    if (body.action === "create-code") {
      const code = String(body.code ?? "").trim().toUpperCase();
      const percentOff = Number(body.percentOff);
      const maxPeople = body.maxPeople ? Number(body.maxPeople) : null;
      if (!/^[A-Z0-9_-]{3,30}$/.test(code)) return json({ error: "Use 3 to 30 letters, numbers, - or _" }, 400);
      if (!Number.isInteger(percentOff) || percentOff < 1 || percentOff > 100) return json({ error: "Discount must be 1 to 100%" }, 400);
      if (maxPeople !== null && (!Number.isInteger(maxPeople) || maxPeople < 1)) return json({ error: "Limit must be a whole number" }, 400);
      const { error } = await supabase.from("retreat_codes").insert({
        code, percent_off: percentOff, max_people: maxPeople, label: String(body.label ?? "").trim().slice(0, 100) || null,
      });
      if (error?.code === "23505") return json({ error: "This code already exists" }, 409);
      if (error) throw error;
      return json({ success: true });
    }

    if (body.action === "set-code-active") {
      const { error } = await supabase.from("retreat_codes").update({ active: Boolean(body.active) }).eq("code", String(body.code));
      if (error) throw error;
      return json({ success: true });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (err: unknown) {
    console.error("[retreat-admin] error:", err);
    return json({ error: "Something went wrong" }, 500);
  }
});
