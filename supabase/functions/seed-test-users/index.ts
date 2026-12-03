import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Random first names for test users
const FIRST_NAMES = [
  "Emma", "Liam", "Olivia", "Noah", "Ava", "Ethan", "Sophia", "Mason",
  "Isabella", "William", "Mia", "James", "Charlotte", "Oliver", "Amelia",
  "Benjamin", "Harper", "Elijah", "Evelyn", "Lucas", "Luna", "Leo", "Aria",
  "Jack", "Chloe", "Henry", "Ella", "Sebastian", "Lily", "Alexander",
  "Sofia", "Michael", "Layla", "Daniel", "Riley", "Matthew", "Zoey",
  "Jackson", "Nora", "David", "Victoria", "Samuel", "Scarlett", "Joseph",
  "Hannah", "Carter", "Addison", "Owen", "Aubrey", "Wyatt", "Ellie"
];

const LAST_NAMES = [
  "Smith", "Johnson", "Williams", "Brown", "Jones", "Garcia", "Miller",
  "Davis", "Rodriguez", "Martinez", "Hernandez", "Lopez", "Gonzalez",
  "Wilson", "Anderson", "Thomas", "Taylor", "Moore", "Jackson", "Martin",
  "Lee", "Perez", "Thompson", "White", "Harris", "Sanchez", "Clark",
  "Ramirez", "Lewis", "Robinson", "Walker", "Young", "Allen", "King"
];

// Available avatar URLs - using publicly accessible Dicebear avatars with diverse styles
const getAvatarUrl = (seed: string): string => {
  const styles = ['adventurer', 'avataaars', 'big-smile', 'lorelei', 'micah', 'notionists', 'personas'];
  const style = styles[Math.floor(Math.random() * styles.length)];
  return `https://api.dicebear.com/7.x/${style}/svg?seed=${encodeURIComponent(seed)}`;
};

// Predefined avatar URLs for the 20 test users
const TEST_AVATARS = [
  "https://api.dicebear.com/7.x/avataaars/svg?seed=Emma",
  "https://api.dicebear.com/7.x/adventurer/svg?seed=Liam",
  "https://api.dicebear.com/7.x/lorelei/svg?seed=Olivia",
  "https://api.dicebear.com/7.x/micah/svg?seed=Noah",
  "https://api.dicebear.com/7.x/personas/svg?seed=Ava",
  "https://api.dicebear.com/7.x/notionists/svg?seed=Ethan",
  "https://api.dicebear.com/7.x/big-smile/svg?seed=Sophia",
  "https://api.dicebear.com/7.x/avataaars/svg?seed=Mason",
  "https://api.dicebear.com/7.x/adventurer/svg?seed=Isabella",
  "https://api.dicebear.com/7.x/lorelei/svg?seed=James",
  "https://api.dicebear.com/7.x/micah/svg?seed=Charlotte",
  "https://api.dicebear.com/7.x/personas/svg?seed=Oliver",
  "https://api.dicebear.com/7.x/notionists/svg?seed=Amelia",
  "https://api.dicebear.com/7.x/big-smile/svg?seed=Benjamin",
  "https://api.dicebear.com/7.x/avataaars/svg?seed=Harper",
  "https://api.dicebear.com/7.x/adventurer/svg?seed=Elijah",
  "https://api.dicebear.com/7.x/lorelei/svg?seed=Luna",
  "https://api.dicebear.com/7.x/micah/svg?seed=Leo",
  "https://api.dicebear.com/7.x/personas/svg?seed=Aria",
  "https://api.dicebear.com/7.x/notionists/svg?seed=Jack",
];

function getRandomName(): string {
  const firstName = FIRST_NAMES[Math.floor(Math.random() * FIRST_NAMES.length)];
  const lastName = LAST_NAMES[Math.floor(Math.random() * LAST_NAMES.length)];
  return `${firstName} ${lastName}`;
}

function getRandomAvatar(): string {
  const styles = ['adventurer', 'avataaars', 'big-smile', 'lorelei', 'micah', 'notionists', 'personas'];
  const style = styles[Math.floor(Math.random() * styles.length)];
  const seed = FIRST_NAMES[Math.floor(Math.random() * FIRST_NAMES.length)] + Math.random().toString(36).substring(7);
  return `https://api.dicebear.com/7.x/${style}/svg?seed=${encodeURIComponent(seed)}`;
}

Deno.serve(async (req) => {
  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const url = new URL(req.url);
  const password = url.searchParams.get("password");
  const adminPassword = Deno.env.get("ADMIN_SEED_PASSWORD");

  if (!adminPassword) {
    return new Response("Admin password not configured", { status: 500 });
  }

  if (!password || password !== adminPassword) {
    // Show password form
    const html = `
<!DOCTYPE html>
<html>
<head>
  <title>Admin Access</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { 
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
    }
    .card {
      background: white;
      border-radius: 16px;
      padding: 40px;
      box-shadow: 0 25px 50px -12px rgba(0,0,0,0.25);
      max-width: 400px;
      width: 100%;
    }
    h1 { color: #1a1a2e; margin-bottom: 8px; font-size: 24px; }
    p { color: #666; margin-bottom: 24px; font-size: 14px; }
    input {
      width: 100%;
      padding: 14px 16px;
      border: 2px solid #e5e7eb;
      border-radius: 10px;
      font-size: 16px;
      margin-bottom: 16px;
      transition: border-color 0.2s;
    }
    input:focus { outline: none; border-color: #667eea; }
    button {
      width: 100%;
      padding: 14px;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
      border: none;
      border-radius: 10px;
      font-size: 16px;
      font-weight: 600;
      cursor: pointer;
      transition: transform 0.2s, box-shadow 0.2s;
    }
    button:hover { transform: translateY(-2px); box-shadow: 0 10px 20px rgba(102,126,234,0.3); }
  </style>
</head>
<body>
  <div class="card" style="text-align: center;">
    <h1>🔐 Admin Access</h1>
    <p>Enter the admin password to continue</p>
    <form method="GET">
      <input type="password" name="password" placeholder="Admin Password" required autofocus>
      <button type="submit">Continue</button>
    </form>
  </div>
</body>
</html>`;
    return new Response(html, { headers: { "Content-Type": "text/html" } });
  }

  // Get action from query params first
  const action = url.searchParams.get("action");
  
  // If there's an action in query params, skip the generic POST/DELETE handlers
  // and let the action-specific handlers below process it
  if (!action) {
    // Handle POST - create a new user (only if no action specified)
    if (req.method === "POST") {
      try {
        const body = await req.json();
        const { phone, userPassword, name, isPremium } = body;

        if (!phone || !userPassword) {
          return new Response(
            JSON.stringify({ error: "Phone and password are required" }),
            { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }

      const supabaseAdmin = createClient(
        Deno.env.get("SUPABASE_URL") ?? "",
        Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
        { auth: { autoRefreshToken: false, persistSession: false } }
      );

      // Check if user already exists
      const { data: existingUsers } = await supabaseAdmin.auth.admin.listUsers();
      const cleanPhone = phone.replace(/\s+/g, "");
      const existingUser = existingUsers?.users?.find(
        u => u.phone === cleanPhone.replace("+", "") || u.phone === cleanPhone
      );

      if (existingUser) {
        return new Response(
          JSON.stringify({ error: "User with this phone already exists", userId: existingUser.id }),
          { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      // Generate random name and avatar if not provided
      const userName = name?.trim() || getRandomName();
      const userAvatar = getRandomAvatar();

      // Create new user with phone and password - phone verified!
      const { data: newUser, error: createError } = await supabaseAdmin.auth.admin.createUser({
        phone: cleanPhone,
        password: userPassword,
        phone_confirm: true, // Skip phone verification - user can login immediately
        user_metadata: { name: userName, admin_password: userPassword }
      });

      if (createError) {
        console.error("[ADMIN] Error creating user:", createError);
        return new Response(
          JSON.stringify({ error: createError.message }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      if (newUser?.user) {
        console.log(`[ADMIN] Created user ${cleanPhone} with ID: ${newUser.user.id}, name: ${userName}`);

        // Create profile with random name and avatar
        await supabaseAdmin.from("profiles").upsert({
          user_id: newUser.user.id,
          name: userName,
          avatar_url: userAvatar,
        }, { onConflict: "user_id" });

        // Create private profile with phone and premium status
        await supabaseAdmin.from("profiles_private").upsert({
          user_id: newUser.user.id,
          phone_number: cleanPhone,
          premium_override: isPremium || false,
        }, { onConflict: "user_id" });

        return new Response(
          JSON.stringify({ 
            success: true, 
            userId: newUser.user.id,
            phone: cleanPhone,
            message: "User created successfully! They can now login with phone + password."
          }),
          { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      return new Response(
        JSON.stringify({ error: "Unknown error creating user" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    } catch (err) {
      console.error("[ADMIN] Error:", err);
      return new Response(
        JSON.stringify({ error: err instanceof Error ? err.message : "Unknown error" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
    }

    // Handle DELETE - delete a user (only if no action specified)
    if (req.method === "DELETE") {
      try {
        const body = await req.json();
        const { userId } = body;

        if (!userId) {
          return new Response(
            JSON.stringify({ error: "User ID is required" }),
            { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }

        const supabaseAdmin = createClient(
          Deno.env.get("SUPABASE_URL") ?? "",
          Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
          { auth: { autoRefreshToken: false, persistSession: false } }
        );

        const { error } = await supabaseAdmin.auth.admin.deleteUser(userId);

        if (error) {
          return new Response(
            JSON.stringify({ error: error.message }),
            { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }

        return new Response(
          JSON.stringify({ success: true, message: "User deleted" }),
          { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      } catch (err) {
        return new Response(
          JSON.stringify({ error: err instanceof Error ? err.message : "Unknown error" }),
          { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
    }
  } // End of if (!action) block

  // Initialize admin client for GET operations
  const supabaseAdmin = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    { auth: { autoRefreshToken: false, persistSession: false } }
  );

  // Handle search action
  const query = url.searchParams.get("query");
  
  // Handle bulk password update for all users
  if (action === "set-all-passwords") {
    const defaultPassword = url.searchParams.get("defaultPassword") || "Test1234!";
    
    const { data: usersData } = await supabaseAdmin.auth.admin.listUsers();
    const users = usersData?.users || [];
    
    let updated = 0;
    let failed = 0;
    
    for (const user of users) {
      try {
        // Update user metadata with the password
        const { error } = await supabaseAdmin.auth.admin.updateUserById(user.id, {
          password: defaultPassword,
          user_metadata: { 
            ...user.user_metadata,
            admin_password: defaultPassword 
          }
        });
        
        if (error) {
          console.error(`[ADMIN] Failed to update user ${user.id}:`, error);
          failed++;
        } else {
          updated++;
        }
      } catch (err) {
        console.error(`[ADMIN] Error updating user ${user.id}:`, err);
        failed++;
      }
    }
    
    return new Response(
      JSON.stringify({ 
        success: true, 
        message: `Updated ${updated} users, ${failed} failed`,
        updated,
        failed,
        total: users.length
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }

  // Handle bulk-seed-test-users action - creates 20 test users with avatars and nationalities
  if (action === "bulk-seed-test-users") {
    const testUsers = [
      { phone: "+15552010001", name: "Emma Martinez", avatar: TEST_AVATARS[0], nationality: "United States" },
      { phone: "+15552010002", name: "Liam Rodriguez", avatar: TEST_AVATARS[1], nationality: "Colombia" },
      { phone: "+15552010003", name: "Olivia Silva", avatar: TEST_AVATARS[2], nationality: "Portugal" },
      { phone: "+15552010004", name: "Noah Garcia", avatar: TEST_AVATARS[3], nationality: "Spain" },
      { phone: "+15552010005", name: "Ava Dupont", avatar: TEST_AVATARS[4], nationality: "France" },
      { phone: "+15552010006", name: "Ethan Rossi", avatar: TEST_AVATARS[5], nationality: "Italy" },
      { phone: "+15552010007", name: "Sophia Williams", avatar: TEST_AVATARS[6], nationality: "United Kingdom" },
      { phone: "+15552010008", name: "Mason Brown", avatar: TEST_AVATARS[7], nationality: "United States" },
      { phone: "+15552010009", name: "Isabella Lopez", avatar: TEST_AVATARS[8], nationality: "Mexico" },
      { phone: "+15552010010", name: "James Schmidt", avatar: TEST_AVATARS[9], nationality: "Germany" },
      { phone: "+15552010011", name: "Charlotte Santos", avatar: TEST_AVATARS[10], nationality: "Brazil" },
      { phone: "+15552010012", name: "Oliver Fernandez", avatar: TEST_AVATARS[11], nationality: "Argentina" },
      { phone: "+15552010013", name: "Amelia van Berg", avatar: TEST_AVATARS[12], nationality: "Netherlands" },
      { phone: "+15552010014", name: "Benjamin Kowalski", avatar: TEST_AVATARS[13], nationality: "Poland" },
      { phone: "+15552010015", name: "Harper Tanaka", avatar: TEST_AVATARS[14], nationality: "Japan" },
      { phone: "+15552010016", name: "Elijah Torres", avatar: TEST_AVATARS[15], nationality: "Chile" },
      { phone: "+15552010017", name: "Luna O'Brien", avatar: TEST_AVATARS[16], nationality: "Ireland" },
      { phone: "+15552010018", name: "Leo Andersson", avatar: TEST_AVATARS[17], nationality: "Sweden" },
      { phone: "+15552010019", name: "Aria Patel", avatar: TEST_AVATARS[18], nationality: "India" },
      { phone: "+15552010020", name: "Jack Nguyen", avatar: TEST_AVATARS[19], nationality: "Australia" },
    ];

    const defaultPassword = "Test1234!";
    let created = 0;
    let skipped = 0;
    const results: Array<{ phone: string; status: string; userId?: string; error?: string }> = [];

    // Get existing users first
    const { data: existingUsersData } = await supabaseAdmin.auth.admin.listUsers();
    const existingPhones = new Set(
      existingUsersData?.users?.map(u => u.phone?.replace(/\D/g, '')) || []
    );

    for (const testUser of testUsers) {
      const cleanPhone = testUser.phone.replace(/\D/g, '');
      
      // Skip if user already exists
      if (existingPhones.has(cleanPhone)) {
        skipped++;
        results.push({ phone: testUser.phone, status: "skipped", error: "User already exists" });
        continue;
      }

      try {
        // Create new user
        const { data: newUser, error: createError } = await supabaseAdmin.auth.admin.createUser({
          phone: cleanPhone,
          password: defaultPassword,
          phone_confirm: true,
          user_metadata: { name: testUser.name, admin_password: defaultPassword }
        });

        if (createError) {
          results.push({ phone: testUser.phone, status: "error", error: createError.message });
          continue;
        }

        if (newUser?.user) {
          // Create profile with name, avatar, and nationality (no social links)
          await supabaseAdmin.from("profiles").upsert({
            user_id: newUser.user.id,
            name: testUser.name,
            avatar_url: testUser.avatar,
            nationality: testUser.nationality,
            instagram_url: null,
            linkedin_url: null,
            twitter_url: null,
          }, { onConflict: "user_id" });

          // Create private profile
          await supabaseAdmin.from("profiles_private").upsert({
            user_id: newUser.user.id,
            phone_number: testUser.phone,
            premium_override: false,
            onboarding_completed: true,
          }, { onConflict: "user_id" });

          created++;
          results.push({ phone: testUser.phone, status: "created", userId: newUser.user.id });
        }
      } catch (err) {
        results.push({ phone: testUser.phone, status: "error", error: err instanceof Error ? err.message : "Unknown error" });
      }
    }

    console.log(`[ADMIN] bulk-seed-test-users: created ${created}, skipped ${skipped}`);

    return new Response(
      JSON.stringify({ 
        success: true, 
        message: `Created ${created} users, skipped ${skipped} existing users`,
        created,
        skipped,
        results
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
  
  // Handle list-users action - returns all users with profile data
  if (action === "list-users") {
    try {
      // Paginate through all auth users (listUsers defaults to 50/page)
      let allAuthUsers: any[] = [];
      let page = 1;
      while (true) {
        const { data: usersData } = await supabaseAdmin.auth.admin.listUsers({ page, perPage: 1000 });
        const batch = usersData?.users || [];
        allAuthUsers = allAuthUsers.concat(batch);
        if (batch.length < 1000) break;
        page++;
      }

      // Get extended profiles
      const { data: profiles } = await supabaseAdmin
        .from("profiles")
        .select("user_id, name, created_at, city, occupation, nationality, date_of_birth, interests, instagram_url, linkedin_url, twitter_url, bio, avatar_url");
      const profileMap = new Map(profiles?.map((p: any) => [p.user_id, p]) || []);

      // Get private profiles for phone, premium, email
      const { data: privateProfiles } = await supabaseAdmin
        .from("profiles_private")
        .select("user_id, phone_number, premium_override, billing_email");
      const privateProfileMap = new Map(privateProfiles?.map((p: any) => [p.user_id, p]) || []);

      // Build user list with all data
      const allUsers = allAuthUsers.map((user: any) => {
        const profile = profileMap.get(user.id) as any;
        const privateProfile = privateProfileMap.get(user.id) as any;
        return {
          user_id: user.id,
          name: profile?.name || user.user_metadata?.name || null,
          phone_number: privateProfile?.phone_number || (user.phone ? (user.phone.startsWith('+') ? user.phone : '+' + user.phone) : null),
          email: privateProfile?.billing_email || user.email || null,
          created_at: profile?.created_at || user.created_at,
          isPremium: privateProfile?.premium_override || false,
          password: user.user_metadata?.admin_password || null,
          city: profile?.city || null,
          occupation: profile?.occupation || null,
          nationality: profile?.nationality || null,
          date_of_birth: profile?.date_of_birth || null,
          interests: profile?.interests || null,
          instagram_url: profile?.instagram_url || null,
          linkedin_url: profile?.linkedin_url || null,
          twitter_url: profile?.twitter_url || null,
          bio: profile?.bio || null,
          avatar_url: profile?.avatar_url || null,
        };
      });

      console.log(`[ADMIN] list-users: returning ${allUsers.length} users`);

      return new Response(
        JSON.stringify({ success: true, users: allUsers }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    } catch (err) {
      console.error("[ADMIN] list-users error:", err);
      return new Response(
        JSON.stringify({ error: err instanceof Error ? err.message : "Unknown error" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
  }

  // Handle list-payouts action - returns creator payout information
  if (action === "list-payouts") {
    try {
      console.log("[ADMIN] list-payouts: fetching creator payout data");
      
      // Get all paid activities
      const { data: activities, error: activitiesError } = await supabaseAdmin
        .from("user_activities")
        .select("id, user_id, activity_type, city, note, price_amount, scheduled_for, created_at")
        .not("price_amount", "is", null)
        .eq("is_active", true);

      if (activitiesError) throw activitiesError;

      if (!activities || activities.length === 0) {
        return new Response(
          JSON.stringify({ success: true, payouts: [], payout_history: [] }),
          { headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      // Get activity joins for participant counts
      const activityIds = activities.map(a => a.id);
      const { data: joins } = await supabaseAdmin
        .from("activity_joins")
        .select("activity_id, user_id, joined_at, amount_paid_cents, price_tier_label")
        .in("activity_id", activityIds);

      // Count participants per activity
      const participantCounts: Record<string, number> = {};
      const joinDetails: Record<string, Array<{ user_id: string; joined_at: string; amount_paid_cents: number | null; price_tier_label: string | null }>> = {};
      (joins || []).forEach(join => {
        if (join.activity_id) {
          participantCounts[join.activity_id] = (participantCounts[join.activity_id] || 0) + 1;
          if (!joinDetails[join.activity_id]) joinDetails[join.activity_id] = [];
          joinDetails[join.activity_id].push({
            user_id: join.user_id,
            joined_at: join.joined_at,
            amount_paid_cents: join.amount_paid_cents ?? null,
            price_tier_label: join.price_tier_label ?? null,
          });
        }
      });

      // Get unique creator user IDs
      const creatorIds = [...new Set(activities.map(a => a.user_id))];

      // Get profiles for names
      const { data: profiles } = await supabaseAdmin
        .from("profiles")
        .select("user_id, name")
        .in("user_id", creatorIds);
      const profileMap = new Map(profiles?.map(p => [p.user_id, p]) || []);

      // Get private profiles for payout info
      const { data: privateProfiles } = await supabaseAdmin
        .from("profiles_private")
        .select("user_id, phone_number, preferred_payout_method, stripe_account_id, stripe_account_status, billing_email, paypal_connected, paypal_email")
        .in("user_id", creatorIds);
      const privateProfileMap = new Map(privateProfiles?.map(p => [p.user_id, p]) || []);

      // Get payout history
      const { data: payoutHistory } = await supabaseAdmin
        .from("creator_payouts")
        .select("*")
        .order("paid_at", { ascending: false });

      // Parse price string
      function parsePriceString(priceString: string): { amount: number; currency: string } {
        const match = priceString.match(/([€$£¥R])?(\d+(?:\.\d+)?)\s*(\w+)?/);
        if (match) {
          const amount = parseFloat(match[2]);
          let currency = match[3] || "USD";
          if (!match[3]) {
            const symbolMap: Record<string, string> = { "$": "USD", "€": "EUR", "£": "GBP", "¥": "JPY", "R": "BRL" };
            if (match[1] && symbolMap[match[1]]) currency = symbolMap[match[1]];
          }
          return { amount, currency };
        }
        return { amount: 0, currency: "USD" };
      }

      // Calculate already paid amounts per creator
      const paidAmounts: Record<string, number> = {};
      (payoutHistory || []).forEach(payout => {
        paidAmounts[payout.creator_user_id] = (paidAmounts[payout.creator_user_id] || 0) + Number(payout.amount);
      });

      // Calculate earnings per creator
      const creatorEarnings: Record<string, {
        total_gross: number;
        total_net: number;
        currency: string;
        activity_count: number;
        participant_count: number;
        activities: Array<{
          id: string;
          type: string;
          city: string;
          note: string | null;
          price: string;
          participants: number;
          gross: number;
          net: number;
          scheduled_for: string;
          created_at: string;
        }>;
      }> = {};

      activities.forEach(activity => {
        const participants = participantCounts[activity.id] || 0;
        const { amount, currency } = parsePriceString(activity.price_amount || "");
        // Sum actual amounts charged (from Stripe, per-join) when available —
        // required once an activity can have participants paying different
        // tiered prices. Joins that predate amount_paid_cents (older data)
        // fall back to the flat base-price estimate.
        const activityJoins = joinDetails[activity.id] || [];
        const gross = activityJoins.reduce((sum, join) => {
          return sum + (typeof join.amount_paid_cents === "number" ? join.amount_paid_cents / 100 : amount);
        }, 0);
        const net = gross * 0.85; // 85% after platform fee

        if (!creatorEarnings[activity.user_id]) {
          creatorEarnings[activity.user_id] = {
            total_gross: 0,
            total_net: 0,
            currency,
            activity_count: 0,
            participant_count: 0,
            activities: [],
          };
        }

        creatorEarnings[activity.user_id].total_gross += gross;
        creatorEarnings[activity.user_id].total_net += net;
        creatorEarnings[activity.user_id].activity_count += 1;
        creatorEarnings[activity.user_id].participant_count += participants;
        creatorEarnings[activity.user_id].activities.push({
          id: activity.id,
          type: activity.activity_type,
          city: activity.city,
          note: activity.note,
          price: activity.price_amount || "",
          participants,
          gross,
          net,
          scheduled_for: activity.scheduled_for,
          created_at: activity.created_at,
        });
      });

      // Build payout list
      const payouts = creatorIds.map(userId => {
        const profile = profileMap.get(userId);
        const privateProfile = privateProfileMap.get(userId);
        const earnings = creatorEarnings[userId] || { 
          total_gross: 0, total_net: 0, currency: "USD", activity_count: 0, participant_count: 0, activities: [] 
        };
        const alreadyPaid = paidAmounts[userId] || 0;
        const pendingPayout = Math.max(0, earnings.total_net - alreadyPaid);

        return {
          user_id: userId,
          name: profile?.name || null,
          phone_number: privateProfile?.phone_number || null,
          preferred_payout_method: privateProfile?.preferred_payout_method || null,
          stripe_account_id: privateProfile?.stripe_account_id || null,
          stripe_account_status: privateProfile?.stripe_account_status || null,
          stripe_email: privateProfile?.billing_email || null,
          paypal_connected: privateProfile?.paypal_connected || false,
          paypal_email: privateProfile?.paypal_email || null,
          total_gross: earnings.total_gross,
          total_net: earnings.total_net,
          already_paid: alreadyPaid,
          pending_payout: pendingPayout,
          currency: earnings.currency,
          activity_count: earnings.activity_count,
          participant_count: earnings.participant_count,
          activities: earnings.activities,
        };
      });

      // Sort by pending payout (descending)
      payouts.sort((a, b) => b.pending_payout - a.pending_payout);

      console.log(`[ADMIN] list-payouts: returning ${payouts.length} creators`);

      return new Response(
        JSON.stringify({ success: true, payouts, payout_history: payoutHistory || [] }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    } catch (err) {
      console.error("[ADMIN] list-payouts error:", err);
      return new Response(
        JSON.stringify({ error: err instanceof Error ? err.message : "Unknown error" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
  }

  // Handle mark-paid action - record a manual payout
  if (action === "mark-paid" && req.method === "POST") {
    try {
      const body = await req.json();
      const { creator_user_id, amount, payout_method, payout_email, stripe_account_id, notes, activity_ids } = body;

      if (!creator_user_id || !amount || !payout_method) {
        return new Response(
          JSON.stringify({ error: "creator_user_id, amount, and payout_method are required" }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      const { data: payout, error: insertError } = await supabaseAdmin
        .from("creator_payouts")
        .insert({
          creator_user_id,
          amount: Number(amount),
          currency: "USD",
          payout_method,
          payout_email: payout_email || null,
          stripe_account_id: stripe_account_id || null,
          notes: notes || null,
          activity_ids: activity_ids || [],
          paid_by: "admin",
        })
        .select()
        .single();

      if (insertError) throw insertError;

      console.log(`[ADMIN] mark-paid: recorded payout of ${amount} to ${creator_user_id} via ${payout_method}`);

      return new Response(
        JSON.stringify({ success: true, payout }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    } catch (err) {
      console.error("[ADMIN] mark-paid error:", err);
      return new Response(
        JSON.stringify({ error: err instanceof Error ? err.message : "Unknown error" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
  }

  // Handle verification actions - these support both GET query param and POST body for action
  let requestAction = action;
  let requestBody: Record<string, unknown> = {};
  
  // For POST requests, parse body for additional data
  if (req.method === "POST") {
    try {
      requestBody = await req.json().catch(() => ({}));
      // If action not in query params, check body
      if (!requestAction) {
        requestAction = requestBody.action as string || null;
      }
    } catch {
      // Ignore parse errors
    }
  }

  // Blocked users: every block between two people, with why (the reason the blocker gave in their report, if they filed one).
  if (requestAction === "list-blocks") {
    try {
      const { data: blocks, error: blockError } = await supabaseAdmin
        .from("user_blocks")
        .select("id, blocker_id, blocked_id, created_at")
        .order("created_at", { ascending: false })
        .limit(1000);
      if (blockError) throw blockError;
      const rows = blocks ?? [];
      if (rows.length === 0) {
        return new Response(JSON.stringify({ success: true, blocks: [] }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      const blockedIds = [...new Set(rows.map((b) => b.blocked_id))];
      const allIds = [...new Set(rows.flatMap((b) => [b.blocker_id, b.blocked_id]))];

      const { data: reports } = await supabaseAdmin
        .from("user_reports")
        .select("reporter_id, reported_user_id, reason, description, created_at")
        .in("reported_user_id", blockedIds);
      const { data: profiles } = await supabaseAdmin.from("profiles").select("user_id, name, avatar_url").in("user_id", allIds);
      const { data: privateProfiles } = await supabaseAdmin.from("profiles_private").select("user_id, billing_email").in("user_id", allIds);
      const nameOf = new Map((profiles ?? []).map((p) => [p.user_id, p]));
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
          blocked_name: nameOf.get(b.blocked_id)?.name ?? null,
          blocked_email: emailOf.get(b.blocked_id) ?? null,
          blocked_avatar: nameOf.get(b.blocked_id)?.avatar_url ?? null,
          blocker_id: b.blocker_id,
          blocker_name: nameOf.get(b.blocker_id)?.name ?? null,
          blocker_email: emailOf.get(b.blocker_id) ?? null,
          reason: report ? String(report.reason) : null,        // null: they blocked without filing a report
          description: report?.description ?? null,
          times_blocked: blockedByCount.get(b.blocked_id) ?? 1,  // how many people have blocked this person
          times_reported: reportCount.get(b.blocked_id) ?? 0,    // how many people have reported this person
        };
      });
      return new Response(JSON.stringify({ success: true, blocks: out }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    } catch (err) {
      console.error("[ADMIN] list-blocks error:", err);
      return new Response(JSON.stringify({ error: err instanceof Error ? err.message : "Unknown error" }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
  }

  // Unblock: removes one block, so the blocker sees that person again.
  if (requestAction === "unblock") {
    try {
      const blockId = requestBody.blockId as string;
      if (!blockId || !/^[0-9a-f-]{36}$/i.test(blockId)) {
        return new Response(JSON.stringify({ error: "A valid blockId is required" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      const { error: delError } = await supabaseAdmin.from("user_blocks").delete().eq("id", blockId);
      if (delError) throw delError;
      console.log("[ADMIN] unblock: removed block", blockId);
      return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    } catch (err) {
      console.error("[ADMIN] unblock error:", err);
      return new Response(JSON.stringify({ error: err instanceof Error ? err.message : "Unknown error" }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }
  }

  if (requestAction === "list-verifications") {
    try {
      console.log("[ADMIN] list-verifications: fetching verification data");
      
      // Get all verifications
      const { data: verifications, error: verError } = await supabaseAdmin
        .from("creator_verifications")
        .select("*")
        .order("submitted_at", { ascending: false });

      if (verError) throw verError;

      if (!verifications || verifications.length === 0) {
        return new Response(
          JSON.stringify({ success: true, verifications: [] }),
          { headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      // Get user info for each verification
      const userIds = [...new Set(verifications.map(v => v.user_id))];
      
      const { data: profiles } = await supabaseAdmin
        .from("profiles")
        .select("user_id, name")
        .in("user_id", userIds);
      const profileMap = new Map(profiles?.map(p => [p.user_id, p]) || []);

      const { data: privateProfiles } = await supabaseAdmin
        .from("profiles_private")
        .select("user_id, billing_email")
        .in("user_id", userIds);
      const privateProfileMap = new Map(privateProfiles?.map(p => [p.user_id, p]) || []);

      const verificationsWithUsers = verifications.map(v => ({
        ...v,
        user_name: profileMap.get(v.user_id)?.name || null,
        user_email: privateProfileMap.get(v.user_id)?.billing_email || null,
      }));

      console.log(`[ADMIN] list-verifications: returning ${verificationsWithUsers.length} verifications`);

      return new Response(
        JSON.stringify({ success: true, verifications: verificationsWithUsers }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    } catch (err) {
      console.error("[ADMIN] list-verifications error:", err);
      return new Response(
        JSON.stringify({ error: err instanceof Error ? err.message : "Unknown error" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
  }

  // Handle get-verification-document action (via POST body)
  if (requestAction === "get-verification-document") {
    try {
      const documentPath = requestBody.documentPath as string;
      console.log("[ADMIN] get-verification-document: requested path =", documentPath);

      if (!documentPath) {
        console.error("[ADMIN] get-verification-document: no document path provided");
        return new Response(
          JSON.stringify({ error: "Document path required" }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      console.log("[ADMIN] get-verification-document: creating signed URL for", documentPath);
      const { data, error } = await supabaseAdmin.storage
        .from("id-verifications")
        .createSignedUrl(documentPath, 3600); // 1 hour expiry

      if (error) {
        console.error("[ADMIN] get-verification-document: storage error", error);
        throw error;
      }

      console.log("[ADMIN] get-verification-document: success, returning signed URL");
      return new Response(
        JSON.stringify({ success: true, signedUrl: data?.signedUrl }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    } catch (err) {
      console.error("[ADMIN] get-verification-document error:", err);
      return new Response(
        JSON.stringify({ error: err instanceof Error ? err.message : "Unknown error" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
  }

  // Handle update-verification action (via POST body)
  if (requestAction === "update-verification") {
    try {
      const verificationId = requestBody.verificationId as string;
      const status = requestBody.status as string;
      const rejectionReason = requestBody.rejectionReason as string;

      if (!verificationId || !status) {
        return new Response(
          JSON.stringify({ error: "Verification ID and status required" }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      const updateData: Record<string, unknown> = {
        status,
        reviewed_at: new Date().toISOString(),
        reviewed_by: "admin",
      };

      if (status === "rejected" && rejectionReason) {
        updateData.rejection_reason = rejectionReason;
      }

      const { error } = await supabaseAdmin
        .from("creator_verifications")
        .update(updateData)
        .eq("id", verificationId);

      if (error) throw error;

      console.log(`[ADMIN] update-verification: ${verificationId} -> ${status}`);

      return new Response(
        JSON.stringify({ success: true }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    } catch (err) {
      console.error("[ADMIN] update-verification error:", err);
      return new Response(
        JSON.stringify({ error: err instanceof Error ? err.message : "Unknown error" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
  }
  // Handle analytics action - returns comprehensive analytics data
  if (action === "analytics") {
    try {
      console.log("[ADMIN] analytics: fetching comprehensive analytics data");
      
      // 1. Message statistics
      const { count: activityMsgCount } = await supabaseAdmin
        .from("activity_messages")
        .select("*", { count: "exact", head: true });
      
      const { count: planMsgCount } = await supabaseAdmin
        .from("plan_messages")
        .select("*", { count: "exact", head: true });
      
      const { count: privateMsgCount } = await supabaseAdmin
        .from("private_messages")
        .select("*", { count: "exact", head: true });
      
      // Messages by month (last 12 months from all message types)
      const { data: activityMsgs } = await supabaseAdmin
        .from("activity_messages")
        .select("created_at");
      const { data: planMsgs } = await supabaseAdmin
        .from("plan_messages")
        .select("created_at");
      const { data: privateMsgs } = await supabaseAdmin
        .from("private_messages")
        .select("created_at");
      
      const allMsgDates = [
        ...(activityMsgs || []).map(m => m.created_at),
        ...(planMsgs || []).map(m => m.created_at),
        ...(privateMsgs || []).map(m => m.created_at),
      ];
      
      const msgByMonth: Record<string, number> = {};
      allMsgDates.forEach(dateStr => {
        const date = new Date(dateStr);
        const monthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
        msgByMonth[monthKey] = (msgByMonth[monthKey] || 0) + 1;
      });
      
      const messagesByMonth = Object.entries(msgByMonth)
        .map(([month, count]) => ({ month, count }))
        .sort((a, b) => b.month.localeCompare(a.month))
        .slice(0, 12);
      
      // 2. User statistics
      const { data: usersData } = await supabaseAdmin.auth.admin.listUsers();
      const totalUsers = usersData?.users?.length || 0;
      
      // Users by country (nationality)
      const { data: profilesNat } = await supabaseAdmin
        .from("profiles")
        .select("nationality");
      
      const countryCount: Record<string, number> = {};
      (profilesNat || []).forEach(p => {
        const country = p.nationality || "Not Set";
        countryCount[country] = (countryCount[country] || 0) + 1;
      });
      
      const usersByCountry = Object.entries(countryCount)
        .map(([country, count]) => ({ country, count }))
        .sort((a, b) => b.count - a.count);
      
      // Users by city (from activity_joins - where they're active)
      const { data: joinsByCity } = await supabaseAdmin
        .from("activity_joins")
        .select("city, user_id");
      
      // Normalize city names before grouping
      const normalizeCity = (city: string): string | null => {
        if (!city) return null;
        const c = city.trim();
        if (!c || c.toLowerCase() === "detecting..." || c.toLowerCase() === "detecting") return null;
        if (c.toLowerCase() === "new york") return "New York City";
        return c;
      };

      const cityUserSet: Record<string, Set<string>> = {};
      (joinsByCity || []).forEach(j => {
        const city = normalizeCity(j.city);
        if (!city) return; // skip invalid/placeholder values
        if (!cityUserSet[city]) cityUserSet[city] = new Set();
        cityUserSet[city].add(j.user_id);
      });

      const usersByCity = Object.entries(cityUserSet)
        .map(([city, users]) => ({ city, count: users.size }))
        .sort((a, b) => b.count - a.count);
      
      // 3. Activity statistics
      const { data: activities, count: totalActivities } = await supabaseAdmin
        .from("user_activities")
        .select("city, activity_type, created_at", { count: "exact" });

      const activitiesByCity: Record<string, number> = {};
      const activitiesByType: Record<string, number> = {};
      (activities || []).forEach(a => {
        const city = normalizeCity(a.city);
        if (city) activitiesByCity[city] = (activitiesByCity[city] || 0) + 1;
        activitiesByType[a.activity_type] = (activitiesByType[a.activity_type] || 0) + 1;
      });

      // Plan JOINS by city — the actual "where is Shake active" signal,
      // distinct from where plans were merely created. Reads from the
      // durable activity_join_history table, not the ephemeral
      // activity_joins table (which a nightly cron purges), so these
      // numbers actually accumulate over time instead of resetting.
      const { data: joinRowsForCities } = await supabaseAdmin
        .from("activity_join_history")
        .select("city, activity_type, joined_at");

      // --- Unified city x time-window breakdown (dinner / brunch / joins /
      // plans created / check-ins), each rolled up into 7d, 30d, and
      // all-time buckets so the admin UI can switch ranges with one dropdown
      // instead of needing a column per range.
      type WindowKey = "7d" | "30d" | "all";
      type WindowBucket = { dinner: number; brunch: number; joins: number; plans_created: number; check_ins: number };
      const WINDOW_KEYS: WindowKey[] = ["7d", "30d", "all"];
      const emptyBucket = (): WindowBucket => ({ dinner: 0, brunch: 0, joins: 0, plans_created: 0, check_ins: 0 });
      const cityWindowStats: Record<string, Record<WindowKey, WindowBucket>> = {};
      const ensureCity = (city: string) => {
        if (!cityWindowStats[city]) {
          cityWindowStats[city] = { "7d": emptyBucket(), "30d": emptyBucket(), "all": emptyBucket() };
        }
        return cityWindowStats[city];
      };
      const cutoff7d = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const cutoff30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const windowsFor = (dateStr: string): WindowKey[] => {
        const keys: WindowKey[] = ["all"];
        if (dateStr >= cutoff30d) keys.push("30d");
        if (dateStr >= cutoff7d) keys.push("7d");
        return keys;
      };

      (joinRowsForCities || []).forEach(j => {
        const city = normalizeCity(j.city);
        if (!city || !j.joined_at) return;
        const bucket = ensureCity(city);
        windowsFor(j.joined_at).forEach((w) => {
          bucket[w].joins += 1;
          if (j.activity_type === "dinner") bucket[w].dinner += 1;
          if (j.activity_type === "brunch") bucket[w].brunch += 1;
        });
      });

      (activities || []).forEach(a => {
        const city = normalizeCity(a.city);
        if (!city || !a.created_at) return;
        const bucket = ensureCity(city);
        windowsFor(a.created_at).forEach((w) => { bucket[w].plans_created += 1; });
      });
      
      // 4. Check-in statistics
      const { data: checkIns, count: totalCheckIns } = await supabaseAdmin
        .from("check_ins")
        .select("id, user_id, venue_name, city, activity_type, check_in_date", { count: "exact" });

      const checkInsByCity: Record<string, number> = {};
      const checkInsByVenue: Record<string, { venue: string; city: string; count: number }> = {};
      (checkIns || []).forEach(c => {
        const city = normalizeCity(c.city) ?? c.city;
        checkInsByCity[city] = (checkInsByCity[city] || 0) + 1;
        const key = `${c.venue_name}|${city}`;
        if (!checkInsByVenue[key]) {
          checkInsByVenue[key] = { venue: c.venue_name, city, count: 0 };
        }
        checkInsByVenue[key].count += 1;

        const normalized = normalizeCity(c.city);
        if (normalized && c.check_in_date) {
          const bucket = ensureCity(normalized);
          windowsFor(c.check_in_date).forEach((w) => { bucket[w].check_ins += 1; });
        }
      });

      // Global activity summary (not city-scoped) — Dinner / Brunch / Joins /
      // Plans Created / Check-ins, each rolled into 7d / 30d / all-time. This
      // is the primary "how active is Shake" view; the per-city table below
      // uses the exact same cityWindowStats buckets so the two can never
      // disagree with each other.
      const activitySummary: Record<WindowKey, WindowBucket> = { "7d": emptyBucket(), "30d": emptyBucket(), "all": emptyBucket() };
      (joinRowsForCities || []).forEach(j => {
        if (!j.joined_at) return;
        windowsFor(j.joined_at).forEach((w) => {
          activitySummary[w].joins += 1;
          if (j.activity_type === "dinner") activitySummary[w].dinner += 1;
          if (j.activity_type === "brunch") activitySummary[w].brunch += 1;
        });
      });
      (activities || []).forEach(a => {
        if (!a.created_at) return;
        windowsFor(a.created_at).forEach((w) => { activitySummary[w].plans_created += 1; });
      });
      (checkIns || []).forEach(c => {
        if (!c.check_in_date) return;
        windowsFor(c.check_in_date).forEach((w) => { activitySummary[w].check_ins += 1; });
      });
      
      // Recent check-ins with user names
      const recentCheckIns = (checkIns || [])
        .sort((a, b) => new Date(b.check_in_date).getTime() - new Date(a.check_in_date).getTime())
        .slice(0, 50);
      
      const checkInUserIds = [...new Set(recentCheckIns.map(c => c.user_id))];
      const { data: checkInProfiles } = await supabaseAdmin
        .from("profiles")
        .select("user_id, name")
        .in("user_id", checkInUserIds);
      const checkInProfileMap = new Map(checkInProfiles?.map(p => [p.user_id, p]) || []);
      
      const recentCheckInsWithNames = recentCheckIns.map(c => ({
        id: c.id,
        venue_name: c.venue_name,
        city: c.city,
        activity_type: c.activity_type,
        check_in_date: c.check_in_date,
        user_name: checkInProfileMap.get(c.user_id)?.name || null,
      }));
      
      // 5. Growth statistics (signups by day, referrals, referral clicks, active users)
      const sevenDaysAgoIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

      const signupsByDay: Record<string, number> = {};
      for (let i = 6; i >= 0; i--) {
        const day = new Date(Date.now() - i * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        signupsByDay[day] = 0;
      }
      (usersData?.users || []).forEach((u) => {
        if (!u.created_at || u.created_at < sevenDaysAgoIso) return;
        const day = u.created_at.slice(0, 10); // YYYY-MM-DD
        if (day in signupsByDay) signupsByDay[day] += 1;
      });
      const signupsLast7Days = Object.entries(signupsByDay)
        .map(([day, count]) => ({ day, count }))
        .sort((a, b) => a.day.localeCompare(b.day));

      const { count: totalReferrals } = await supabaseAdmin
        .from("referrals")
        .select("*", { count: "exact", head: true });
      const { count: referrals7d } = await supabaseAdmin
        .from("referrals")
        .select("*", { count: "exact", head: true })
        .gte("created_at", sevenDaysAgoIso);
      const { data: referralPointsRows } = await supabaseAdmin
        .from("referrals")
        .select("points_awarded");
      const totalReferralPoints = (referralPointsRows || []).reduce((sum, r) => sum + (r.points_awarded || 0), 0);

      const { count: totalReferralClicks } = await supabaseAdmin
        .from("referral_clicks")
        .select("*", { count: "exact", head: true });
      const { count: referralClicks7d } = await supabaseAdmin
        .from("referral_clicks")
        .select("*", { count: "exact", head: true })
        .gte("created_at", sevenDaysAgoIso);

      // Active users: distinct user touching an activity_join, a message, or
      // creating a plan in the last 7 days. Deliberately excludes check_ins.
      const activeUserIds = new Set<string>();
      const { data: recentJoins } = await supabaseAdmin
        .from("activity_join_history")
        .select("user_id")
        .gte("joined_at", sevenDaysAgoIso);
      (recentJoins || []).forEach((r) => activeUserIds.add(r.user_id));

      const { data: recentActivityMsgs } = await supabaseAdmin
        .from("activity_messages")
        .select("user_id")
        .gte("created_at", sevenDaysAgoIso);
      (recentActivityMsgs || []).forEach((r) => activeUserIds.add(r.user_id));

      const { data: recentPlanMsgs } = await supabaseAdmin
        .from("plan_messages")
        .select("user_id")
        .gte("created_at", sevenDaysAgoIso);
      (recentPlanMsgs || []).forEach((r) => activeUserIds.add(r.user_id));

      const { data: recentPrivateMsgs } = await supabaseAdmin
        .from("private_messages")
        .select("sender_id")
        .gte("created_at", sevenDaysAgoIso);
      (recentPrivateMsgs || []).forEach((r) => activeUserIds.add(r.sender_id));

      const { data: recentPlansCreated } = await supabaseAdmin
        .from("user_activities")
        .select("user_id")
        .gte("created_at", sevenDaysAgoIso);
      (recentPlansCreated || []).forEach((r) => activeUserIds.add(r.user_id));

      // Cities leaderboard — ranked by actual plan JOINS (real engagement),
      // not just where plans were created. Same windowed buckets as
      // activitySummary above, just broken out per city.
      const citiesLeaderboard = Object.entries(cityWindowStats)
        .map(([city, windows]) => ({ city, ...windows }))
        .sort((a, b) => b.all.joins - a.all.joins || b.all.plans_created - a.all.plans_created);

      const analyticsData = {
        growth: {
          activity_summary: activitySummary,
          cities: citiesLeaderboard,
          signups_last_7_days: signupsLast7Days,
          total_referrals: totalReferrals || 0,
          referrals_last_7_days: referrals7d || 0,
          total_referral_points: totalReferralPoints,
          total_referral_clicks: totalReferralClicks || 0,
          referral_clicks_last_7_days: referralClicks7d || 0,
          active_users_last_7_days: activeUserIds.size,
        },
        messages: {
          total_messages: (activityMsgCount || 0) + (planMsgCount || 0) + (privateMsgCount || 0),
          activity_messages: activityMsgCount || 0,
          plan_messages: planMsgCount || 0,
          private_messages: privateMsgCount || 0,
          messages_by_month: messagesByMonth,
        },
        users: {
          total_users: totalUsers,
          users_by_country: usersByCountry,
          users_by_city: usersByCity,
        },
        activities: {
          total_activities: totalActivities || 0,
          activities_by_city: Object.entries(activitiesByCity)
            .map(([city, count]) => ({ city, count }))
            .sort((a, b) => b.count - a.count),
          activities_by_type: Object.entries(activitiesByType)
            .map(([type, count]) => ({ type, count }))
            .sort((a, b) => b.count - a.count),
        },
        check_ins: {
          total_check_ins: totalCheckIns || 0,
          check_ins_by_city: Object.entries(checkInsByCity)
            .map(([city, count]) => ({ city, count }))
            .sort((a, b) => b.count - a.count),
          check_ins_by_venue: Object.values(checkInsByVenue)
            .sort((a, b) => b.count - a.count),
          recent_check_ins: recentCheckInsWithNames,
        },
      };
      
      console.log("[ADMIN] analytics: returning comprehensive data");
      
      return new Response(
        JSON.stringify(analyticsData),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    } catch (err) {
      console.error("[ADMIN] analytics error:", err);
      return new Response(
        JSON.stringify({ error: err instanceof Error ? err.message : "Unknown error" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
  }

  if (action === "search" && query) {
    const searchQuery = query.toLowerCase();
    
    // Get all users
    const { data: usersData } = await supabaseAdmin.auth.admin.listUsers();
    const users = usersData?.users || [];
    
    // Get profiles for names
    const { data: profiles } = await supabaseAdmin.from("profiles").select("user_id, name");
    const profileMap = new Map(profiles?.map(p => [p.user_id, p]) || []);
    
    // Get private profiles for premium status
    const { data: privateProfiles } = await supabaseAdmin.from("profiles_private").select("user_id, premium_override");
    const privateProfileMap = new Map(privateProfiles?.map(p => [p.user_id, p]) || []);
    
    // Filter users by name or phone
    const matchedUsers = users.filter(user => {
      const profile = profileMap.get(user.id);
      const userName = (profile?.name || user.user_metadata?.name || "").toLowerCase();
      const userPhone = (user.phone || "").toLowerCase();
      return userName.includes(searchQuery) || userPhone.includes(searchQuery);
    }).map(user => {
      const profile = profileMap.get(user.id);
      const privateProfile = privateProfileMap.get(user.id);
      return {
        id: user.id,
        phone: user.phone ? (user.phone.startsWith('+') ? user.phone : '+' + user.phone) : "",
        name: profile?.name || user.user_metadata?.name || null,
        password: user.user_metadata?.admin_password || null,
        isPremium: privateProfile?.premium_override || false,
        created_at: user.created_at
      };
    });
    
    return new Response(
      JSON.stringify({ users: matchedUsers }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }

  // GET - show admin dashboard (existing code)
  // Get existing users
  const { data: usersData } = await supabaseAdmin.auth.admin.listUsers();
  const users = usersData?.users || [];

  // Get profiles for additional info
  const { data: profiles } = await supabaseAdmin.from("profiles").select("*");
  const profileMap = new Map(profiles?.map(p => [p.user_id, p]) || []);

  const html = `
<!DOCTYPE html>
<html>
<head>
  <title>SHAKE Admin - Test Users</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { 
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      background: #f5f5f7;
      min-height: 100vh;
      padding: 20px;
    }
    .container { max-width: 900px; margin: 0 auto; }
    header {
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
      padding: 30px;
      border-radius: 16px;
      margin-bottom: 24px;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    header h1 { font-size: 28px; }
    header p { opacity: 0.9; margin-top: 4px; }
    .card {
      background: white;
      border-radius: 16px;
      padding: 24px;
      box-shadow: 0 4px 6px -1px rgba(0,0,0,0.1);
      margin-bottom: 24px;
    }
    .card h2 { color: #1a1a2e; margin-bottom: 20px; font-size: 18px; }
    .form-row { display: flex; gap: 12px; margin-bottom: 16px; flex-wrap: wrap; }
    .form-group { flex: 1; min-width: 200px; }
    .form-group label { display: block; font-size: 12px; color: #666; margin-bottom: 6px; font-weight: 500; }
    input {
      width: 100%;
      padding: 12px 14px;
      border: 2px solid #e5e7eb;
      border-radius: 10px;
      font-size: 15px;
      transition: border-color 0.2s;
    }
    input:focus { outline: none; border-color: #667eea; }
    button {
      padding: 12px 24px;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
      border: none;
      border-radius: 10px;
      font-size: 15px;
      font-weight: 600;
      cursor: pointer;
      transition: transform 0.2s, box-shadow 0.2s;
    }
    button:hover { transform: translateY(-1px); box-shadow: 0 6px 12px rgba(102,126,234,0.3); }
    button:disabled { opacity: 0.6; cursor: not-allowed; transform: none; }
    button.danger { background: #ef4444; }
    button.danger:hover { box-shadow: 0 6px 12px rgba(239,68,68,0.3); }
    .users-list { margin-top: 12px; }
    .user-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 16px;
      background: #f9fafb;
      border-radius: 12px;
      margin-bottom: 10px;
      transition: background 0.2s;
    }
    .user-item:hover { background: #f3f4f6; }
    .user-info { flex: 1; }
    .user-phone { font-weight: 600; color: #1a1a2e; font-size: 15px; }
    .user-meta { font-size: 13px; color: #666; margin-top: 4px; }
    .user-id { font-family: monospace; font-size: 11px; color: #999; margin-top: 2px; }
    .badge {
      display: inline-block;
      padding: 4px 10px;
      border-radius: 20px;
      font-size: 11px;
      font-weight: 600;
      margin-left: 8px;
    }
    .badge.verified { background: #d1fae5; color: #065f46; }
    .badge.unverified { background: #fee2e2; color: #991b1b; }
    .empty { text-align: center; padding: 40px; color: #666; }
    .toast {
      position: fixed;
      bottom: 20px;
      right: 20px;
      padding: 16px 24px;
      border-radius: 12px;
      color: white;
      font-weight: 500;
      transform: translateY(100px);
      opacity: 0;
      transition: all 0.3s;
      z-index: 1000;
    }
    .toast.show { transform: translateY(0); opacity: 1; }
    .toast.success { background: #10b981; }
    .toast.error { background: #ef4444; }
    .stats {
      display: flex;
      gap: 16px;
    }
    .stat {
      background: rgba(255,255,255,0.2);
      padding: 8px 16px;
      border-radius: 8px;
    }
    .stat-value { font-size: 24px; font-weight: 700; }
    .stat-label { font-size: 12px; opacity: 0.9; }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div>
        <h1>🎯 SHAKE Admin</h1>
        <p>Create and manage test users</p>
      </div>
      <div class="stats">
        <div class="stat">
          <div class="stat-value">${users.length}</div>
          <div class="stat-label">Total Users</div>
        </div>
      </div>
    </header>

    <div class="card">
      <h2>➕ Create New Test User</h2>
      <form id="createUserForm">
        <div class="form-row">
          <div class="form-group">
            <label>Phone Number (with country code)</label>
            <input type="tel" id="phone" placeholder="+1 555 123 4567" required>
          </div>
          <div class="form-group">
            <label>Password</label>
            <input type="text" id="userPassword" placeholder="Test1234!" required>
          </div>
          <div class="form-group">
            <label>Name (optional)</label>
            <input type="text" id="name" placeholder="Test User">
          </div>
        </div>
        <button type="submit" id="createBtn">Create User</button>
      </form>
      <p style="margin-top: 16px; font-size: 13px; color: #666;">
        ✨ Users created here can login immediately with phone + password. On first login, they'll be asked to complete their profile.
      </p>
    </div>

    <div class="card">
      <h2>👥 Existing Users (${users.length})</h2>
      <div class="users-list">
        ${users.length === 0 ? '<div class="empty">No users yet. Create your first test user above!</div>' : ''}
        ${users.map(user => {
          const profile = profileMap.get(user.id);
          const phone = user.phone || 'No phone';
          const displayPhone = phone.startsWith('+') ? phone : '+' + phone;
          return `
            <div class="user-item" data-user-id="${user.id}">
              <div class="user-info">
                <div class="user-phone">
                  ${displayPhone}
                  ${user.phone_confirmed_at ? '<span class="badge verified">Verified</span>' : '<span class="badge unverified">Unverified</span>'}
                </div>
                <div class="user-meta">
                  ${profile?.name || 'No name'} • Created ${new Date(user.created_at).toLocaleDateString()}
                </div>
                <div class="user-id">${user.id}</div>
              </div>
              <button class="danger" onclick="deleteUser('${user.id}', '${displayPhone}')">Delete</button>
            </div>
          `;
        }).join('')}
      </div>
    </div>
  </div>

  <div class="toast" id="toast"></div>

  <script>
    const adminPassword = '${password}';
    const baseUrl = window.location.origin + window.location.pathname;

    function showToast(message, type = 'success') {
      const toast = document.getElementById('toast');
      toast.textContent = message;
      toast.className = 'toast ' + type + ' show';
      setTimeout(() => toast.classList.remove('show'), 3000);
    }

    document.getElementById('createUserForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = document.getElementById('createBtn');
      btn.disabled = true;
      btn.textContent = 'Creating...';

      try {
        const response = await fetch(baseUrl + '?password=' + adminPassword, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            phone: document.getElementById('phone').value,
            userPassword: document.getElementById('userPassword').value,
            name: document.getElementById('name').value
          })
        });

        const data = await response.json();
        
        if (data.success) {
          showToast('✅ User created successfully!');
          setTimeout(() => location.reload(), 1000);
        } else {
          showToast('❌ ' + data.error, 'error');
        }
      } catch (err) {
        showToast('❌ ' + err.message, 'error');
      }

      btn.disabled = false;
      btn.textContent = 'Create User';
    });

    async function deleteUser(userId, phone) {
      if (!confirm('Delete user ' + phone + '?')) return;

      try {
        const response = await fetch(baseUrl + '?password=' + adminPassword, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId })
        });

        const data = await response.json();
        
        if (data.success) {
          showToast('✅ User deleted');
          document.querySelector('[data-user-id="' + userId + '"]').remove();
        } else {
          showToast('❌ ' + data.error, 'error');
        }
      } catch (err) {
        showToast('❌ ' + err.message, 'error');
      }
    }
  </script>
</body>
</html>
  `;

  return new Response(html, {
    headers: { ...corsHeaders, "Content-Type": "text/html" }
  });
});
