import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// Admin Blocked tab backend: who blocked whom, the picture of the blocked person, why (the reason from the
// blocker's report, if they filed one) and the path the block came from. Same admin password as seed-test-users.
// Kept apart from seed-test-users on purpose: that function also moves payouts and deletes users.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

function sameSecret(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const url = new URL(req.url);
  const adminPassword = Deno.env.get("ADMIN_SEED_PASSWORD");
  if (!adminPassword) return json({ error: "Admin password not configured" }, 500);
  const password = url.searchParams.get("password");
  if (!password || !sameSecret(password, adminPassword)) return json({ error: "Unauthorized" }, 401);

  const action = url.searchParams.get("action");
  const supabaseAdmin = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    { auth: { autoRefreshToken: false, persistSession: false } },
  );

  if (action === "list-blocks") {
    try {
      const { data: blocks, error: blockError } = await supabaseAdmin
        .from("user_blocks")
        .select("id, blocker_id, blocked_id, created_at, source")
        .order("created_at", { ascending: false })
        .limit(1000);
      if (blockError) throw blockError;
      const rows = blocks ?? [];
      if (rows.length === 0) return json({ success: true, blocks: [] });

      const blockedIds = [...new Set(rows.map((b) => b.blocked_id))];
      const allIds = [...new Set(rows.flatMap((b) => [b.blocker_id, b.blocked_id]))];

      const { data: reports } = await supabaseAdmin
        .from("user_reports")
        .select("reporter_id, reported_user_id, reason, description, created_at")
        .in("reported_user_id", blockedIds);
      const { data: profiles } = await supabaseAdmin.from("profiles").select("user_id, name, avatar_url").in("user_id", allIds);
      const { data: privateProfiles } = await supabaseAdmin.from("profiles_private").select("user_id, billing_email").in("user_id", allIds);
      const profileOf = new Map((profiles ?? []).map((p) => [p.user_id, p]));
      const emailOf = new Map((privateProfiles ?? []).map((p) => [p.user_id, p.billing_email]));

      const blockedByCount = new Map<string, number>();
      rows.forEach((b) => blockedByCount.set(b.blocked_id, (blockedByCount.get(b.blocked_id) ?? 0) + 1));
      const reportCount = new Map<string, number>();
      (reports ?? []).forEach((r) => reportCount.set(r.reported_user_id, (reportCount.get(r.reported_user_id) ?? 0) + 1));

      const out = rows.map((b) => {
        const report = (reports ?? []).find((r) => r.reporter_id === b.blocker_id && r.reported_user_id === b.blocked_id);
        return {
          id: b.id,
          created_at: b.created_at,
          blocked_id: b.blocked_id,
          blocked_name: profileOf.get(b.blocked_id)?.name ?? null,
          blocked_email: emailOf.get(b.blocked_id) ?? null,
          blocked_avatar: profileOf.get(b.blocked_id)?.avatar_url ?? null,
          blocker_id: b.blocker_id,
          blocker_name: profileOf.get(b.blocker_id)?.name ?? null,
          blocker_email: emailOf.get(b.blocker_id) ?? null,
          blocker_avatar: profileOf.get(b.blocker_id)?.avatar_url ?? null,
          source: b.source ?? "legacy_app",                      // the path the block came from; every block has one
          reason: report ? String(report.reason) : null,        // null: they blocked without filing a report
          description: report?.description ?? null,
          times_blocked: blockedByCount.get(b.blocked_id) ?? 1,  // how many people have blocked this person
          times_reported: reportCount.get(b.blocked_id) ?? 0,    // how many people have reported this person
        };
      });
      return json({ success: true, blocks: out });
    } catch (err) {
      console.error("[admin-blocks] list-blocks error:", err);
      return json({ error: err instanceof Error ? err.message : "Unknown error" }, 500);
    }
  }

  // Unblock: removes one block, so the blocker sees that person again.
  if (action === "unblock" && req.method === "POST") {
    try {
      const body = await req.json().catch(() => ({}));
      const blockId = body?.blockId as string;
      if (!blockId || !/^[0-9a-f-]{36}$/i.test(blockId)) return json({ error: "A valid blockId is required" }, 400);
      const { error: delError } = await supabaseAdmin.from("user_blocks").delete().eq("id", blockId);
      if (delError) throw delError;
      console.log("[admin-blocks] unblock: removed block", blockId);
      return json({ success: true });
    } catch (err) {
      console.error("[admin-blocks] unblock error:", err);
      return json({ error: err instanceof Error ? err.message : "Unknown error" }, 500);
    }
  }

  return json({ error: "Unknown action" }, 400);
});
