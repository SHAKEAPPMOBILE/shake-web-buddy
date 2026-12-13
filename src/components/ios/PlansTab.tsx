import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { Share } from '@capacitor/share';
import { Capacitor } from '@capacitor/core';
import confetti from 'canvas-confetti';
import barManAndCook from "@/assets/bar-man-and-cook.png";
import { Calendar, Users, Plus, Plane, Send, ChevronLeft, X, Play, Map as MapIcon, List as ListIcon, GalleryVertical as ScrollIcon } from "lucide-react";
import { WorldMap } from "@/components/WorldMap";
import { useIsMobile } from "@/hooks/use-mobile";
import { useCity } from "@/contexts/CityContext";
import { useAuth } from "@/contexts/AuthContext";
import { useNavigate } from "react-router-dom";
import { CitySelector } from "@/components/CitySelector";
import { CityPickerModal } from "@/components/CityPickerModal";
import { PlanGroupChatView } from "./PlanGroupChatView";
import { PlansEmptyState } from "./PlansEmptyState";
import { GroupChatView } from "./GroupChatView";
import { format, isToday, isTomorrow } from "date-fns";
import { ALL_ACTIVITY_TYPES, ACTIVITY_TYPES, STANDING_CAROUSEL_TYPES, getActivityDay, getNextOccurrenceDate, getActivityTimeString, joinCutoffIso } from "@/data/activityTypes";
import { formatDateWithTranslation, parseDbDate } from "@/lib/date-utils";
import { cn, getPriceValue } from "@/lib/utils";
import { useLanguage } from "@/contexts/LanguageContext";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "@/lib/app-toast";
import { findOrCreateOpenGroup, MAX_GROUP_CAPACITY } from "@/lib/activityGroups";
import { membershipAllows } from "@/lib/membership";
import { checkWomenOnlyGate, checkFriendsOnlyGate } from "@/lib/planAudience";
import { LoadingSpinner } from "../LoadingSpinner";
import { ReportContentButton } from "@/components/ReportContentButton";
import { PlanOptionsMenu } from "@/components/PlanOptionsMenu";
import { useReferralCode, getReferralLink } from "@/hooks/useReferralCode";
import { SwipeableCard } from "../SwipeableCard";
import { useTranslation } from "react-i18next";
import { UserProfileDialog } from "@/components/UserProfileDialog";
import { ShareEventSheet } from "@/components/ShareEventSheet";
import { PlanSwipeFeed } from "./PlanSwipeFeed";
import { useActivityPayment } from "@/hooks/useActivityPayment";
import { ActivityDetailDialog } from "@/components/ActivityDetailDialog";
import { LivingActivityIcon } from "@/components/LivingActivityIcon";
import { ActivityDetailsCard } from "./ActivityDetailsCard";
import { getTimeOfDayGradient } from "@/lib/timeOfDayGradient";
import { useSettlingGradient } from "@/hooks/useSettlingGradient";
import { useFriends } from "@/hooks/useFriends";
import { FriendsImportDialog } from "@/components/FriendsImportDialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useVenueContext } from "@/contexts/VenueContext";
import { PlanAvatarStack, CohostAvatar } from "@/components/PlanAvatarStack";

interface PlanActivity {
  id: string;
  user_id: string;
  activity_type: string;
  city: string;
  scheduled_for: string | null;
  created_at?: string;
  is_active: boolean;
  note?: string | null;
  price_amount?: string | null;
  price_tiers?: { label: string; amount: number }[] | null;
  venue_lat?: number | null;
  venue_lng?: number | null;
  promo_video_url?: string | null;
  promo_image_url?: string | null;
  promo_image_urls?: string[] | null;
  description?: string | null;
  group_number?: number | null;
  creator_name?: string;
  creator_avatar?: string;
  cohosts?: CohostAvatar[];
  participant_count?: number;
  isJoined?: boolean;
  isCarouselJoin?: boolean;
  realActivityId?: string | null;
  is_auto_generated?: boolean | null;
  is_quick_post?: boolean | null;
  audience?: string | null;
  background_id?: string | null;
}

interface PlansTabProps {
  onChatViewChange?: (isInChat: boolean) => void;
  pendingPaidActivityId?: string | null;
  onPendingPaidActivityHandled?: () => void;
  /** ID of a plan the user just created — opens the swipe feed on it once loaded. */
  pendingNewPlanId?: string | null;
  /** The city that plan is in, when known: Plans opens the matching tab (City, or All cities for another city). */
  pendingNewPlanCity?: string | null;
  onPendingNewPlanHandled?: () => void;
  /** The Dinner/Brunch group the user just joined: open the swipe feed on its card once it has loaded. */
  pendingJoinedGroup?: { type: string; city: string } | null;
  onPendingJoinedGroupHandled?: () => void;
  /** Home's "Find on the web" was tapped: show the scroll feed under My City, go to the globe card and search. */
  pendingDiscover?: boolean;
  onPendingDiscoverHandled?: () => void;
  onOpenEvents?: () => void;
  onJoinActivity?: () => void;
  /** Same callback HomeTab's carousel uses — joins a standing city group
   *  (dinner/brunch) by type and shows the shared "You're in!"
   *  ActivityJoinedConfirmation modal. Reused here so joining one of these
   *  types from the Plans swipe feed gives the identical confirm + join +
   *  celebration flow, instead of a separate bespoke one. */
  onConfirmActivity?: (activity: { id: string; label: string; emoji: string }, cityOverride?: string) => void | Promise<void>;
  /** Which of the three filters to land on when this tab mounts — 'friends'
   *  when arriving via a backward swipe from Chat (so the swipe ring enters
   *  from its "far" end), 'city' (the default) otherwise. */
  initialFilter?: 'city' | 'all' | 'friends';
  /** A swipe past the first filter (My City, swiping left/back) or past the
   *  last (Friends, swiping right/forward) hands off to the app's own
   *  Home↔Plans↔Chat↔Profile swipe ring instead of wrapping internally. */
  onSwipeBeyondEdge?: (direction: 1 | -1) => void;
}

/** Shape returned by the get_my_active_plans RPC. */
interface MyActivePlan {
  join_id: string;
  activity_id: string | null;
  activity_type: string;
  city: string;
  expires_at: string | null;
  joined_at: string;
  // null for carousel joins (activity_id IS NULL)
  plan_id: string | null;
  plan_user_id: string | null;
  scheduled_for: string | null;
  is_active: boolean | null;
  note: string | null;
  price_amount: string | null;
  group_number: number | null;
  is_auto_generated: boolean | null;
  created_at: string | null;
  is_carousel: boolean;
  audience: string | null;
  venue_lat: number | null;
  venue_lng: number | null;
}

/** Normalise a city string for comparison: trim whitespace and lower-case.
 *  Prevents "New York City " vs "New York City" or capitalisation variants
 *  from hiding a card the user is actually in. */
const normalizeCity = (city: string): string => city.trim().toLowerCase();

export function PlansTab({ onChatViewChange, pendingPaidActivityId, onPendingPaidActivityHandled, pendingNewPlanId, pendingNewPlanCity, onPendingNewPlanHandled, pendingJoinedGroup, onPendingJoinedGroupHandled, pendingDiscover, onPendingDiscoverHandled, onOpenEvents, onJoinActivity, onConfirmActivity, initialFilter = 'city', onSwipeBeyondEdge }: PlansTabProps = {}) {
  const { t, i18n } = useTranslation();
  const { style: plansSettlingGradientStyle } = useSettlingGradient("plans");
  const { selectedLanguage } = useLanguage();
  const { selectedCity, detectedCity, revertToDetectedLocation } = useCity();
  const { user } = useAuth();
  const navigate = useNavigate();
  const { getVenueForActivity } = useVenueContext();
  const { referralCode } = useReferralCode(user?.id);
  const { redirectToPayment, isLoading: paymentLoading } = useActivityPayment();
  const isMobile = useIsMobile();
  const [activities, setActivities] = useState<PlanActivity[]>([]);
  const [cityPlans, setCityPlans] = useState<PlanActivity[]>([]);
  const [sharePlan, setSharePlan] = useState<PlanActivity | null>(null);
  // Guards fetchPlans against out-of-order resolution — see fetchPlans's isStale().
  // fetchCounterRef generates strictly-increasing ids (Date.now() can collide
  // when two fetches start within the same millisecond, which defeats the guard).
  const latestFetchIdRef = useRef(0);
  const fetchCounterRef = useRef(0);
  const [isCitySheetOpen, setIsCitySheetOpen] = useState(false);
  const [joinedPlansCityFilter, setJoinedPlansCityFilter] = useState<string | null>(null);
  const [cityAtPickerOpen, setCityAtPickerOpen] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  // True only once a fetchPlans() pass has fully completed (quick render +
  // enrichment) — isLoading itself flips false as soon as the quick pass
  // finds ANY of the user's own plans, which says nothing about whether
  // there are truly zero plans overall. Gating the empty-state illustration
  // on this instead of just `!isLoading` stops it flashing before the full
  // picture is in.
  const [hasCompletedFullFetch, setHasCompletedFullFetch] = useState(false);
  // "My City" (false) is the default; "All Cities" (true) is opt-in
  const [showAllCities, setShowAllCities] = useState(initialFilter === 'all');
  // Fuzzed approximate-location map view of "My City" plans, alternative to the list.
  // "scroll" is the full-screen swipeable feed (same one opened by tapping a card),
  // embedded inline instead of as an overlay — it's the default landing view.
  const [tabView, setTabView] = useState<'list' | 'map' | 'scroll'>('scroll');
  // "Friends" is a third, orthogonal filter — independent of My City/All Cities,
  // with its own fetch (friend plans aren't city-scoped).
  const [showFriendsOnly, setShowFriendsOnly] = useState(initialFilter === 'friends');
  // Coming from Home's "Find on the web": the scroll feed under My City is where the globe card lives.
  useEffect(() => {
    if (!pendingDiscover) return;
    setTabView('scroll');
    setShowAllCities(false);
    setShowFriendsOnly(false);
  }, [pendingDiscover]);

  // Swipe sideways in the scroll feed to move between My City → All cities →
  // Friends → (back to My City). Fingers moving left = forward/next,
  // fingers moving right = backward/previous.
  const tabSwipeStart = useRef<{ x: number; y: number } | null>(null);
  const tabWheelGesture = useRef({ accumX: 0, accumY: 0, lastTime: 0, firedThisGesture: false });
  // One physical swipe can trigger both the pointer-drag handler and the
  // trackpad-wheel handler (a firm two-finger swipe can nudge both), which
  // was calling this twice per gesture and jumping two steps instead of
  // one. A short shared cooldown collapses that back to a single step.
  const lastCycleAt = useRef(0);
  const cycleFeedTab = useCallback((dir: 1 | -1) => {
    const now = Date.now();
    if (now - lastCycleAt.current < 400) return;
    lastCycleAt.current = now;
    const current = showFriendsOnly ? 2 : showAllCities ? 1 : 0;
    const next = current + dir;
    // Past either end of the three filters — hand off to the app-wide
    // Home ↔ Plans ↔ Chat ↔ Profile swipe ring instead of wrapping here.
    if (next < 0 || next > 2) {
      onSwipeBeyondEdge?.(dir);
      return;
    }
    setShowAllCities(next === 1);
    setShowFriendsOnly(next === 2);
  }, [showFriendsOnly, showAllCities, onSwipeBeyondEdge]);
  // Pointer Events cover mouse (desktop web), touch (mobile web/native) and
  // pen with one set of handlers — the old touch-only handlers never fired
  // for a mouse drag, which is why swiping did nothing on desktop Chrome.
  const tabSwipeHandlers = tabView === 'scroll'
    ? {
        onPointerDown: (e: React.PointerEvent) => {
          if (e.pointerType === 'mouse' && e.button !== 0) return;
          tabSwipeStart.current = { x: e.clientX, y: e.clientY };
          // No setPointerCapture: it also redirects the resulting native
          // `click` to the capturing element, which broke real clicks
          // (cards, buttons) inside this scroll feed.
        },
        onPointerUp: (e: React.PointerEvent) => {
          const start = tabSwipeStart.current;
          tabSwipeStart.current = null;
          if (!start) return;
          const dx = e.clientX - start.x;
          const dy = e.clientY - start.y;
          // A deliberate sideways flick — not a vertical scroll or a tap.
          if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 2) return;
          // Swiping left (dx < 0) moves forward through the ring (My City
          // → All cities → Friends → …continues on to Chat, Profile, Home);
          // swiping right runs it in reverse. (Per explicit instruction:
          // fingers moving left = forward.)
          cycleFeedTab(dx < 0 ? 1 : -1);
        },
        onPointerCancel: () => { tabSwipeStart.current = null; },
        // Trackpad two-finger swipes arrive as `wheel` events (deltaX), not
        // pointer events — separate from a real click-and-drag. Without
        // this, Chrome's own native swipe-to-go-back/forward gesture eats
        // the swipe instead (see overscroll-behavior-x in index.css), which
        // is why swiping used to land on unrelated pages from browser
        // history rather than doing anything in-app.
        onWheel: (e: React.WheelEvent) => {
          if (e.ctrlKey) return; // pinch-zoom
          const state = tabWheelGesture.current;
          const now = Date.now();
          if (now - state.lastTime > 150) {
            state.accumX = 0;
            state.accumY = 0;
            state.firedThisGesture = false;
          }
          state.lastTime = now;
          state.accumX += e.deltaX;
          state.accumY += e.deltaY;
          if (state.firedThisGesture) return;
          if (Math.abs(state.accumX) < 60 || Math.abs(state.accumX) < Math.abs(state.accumY) * 1.5) return;
          state.firedThisGesture = true;
          // Natural scrolling (macOS default): physical leftward swipe
          // reports positive deltaX — matches the dx<0=forward convention
          // above (physical left = forward).
          cycleFeedTab(state.accumX > 0 ? 1 : -1);
        },
      }
    : {};

  const { friends, isLoadingFriends } = useFriends();
  // A nudge to bring people in. Shown to anyone with fewer than 3 friends; closing it hides it for a week, not forever.
  const INVITE_NUDGE_KEY = "shake_invite_nudge_hidden_until";
  const [inviteNudgeHidden, setInviteNudgeHidden] = useState(() => Number(localStorage.getItem(INVITE_NUDGE_KEY) ?? 0) > Date.now());
  const hideInviteNudge = () => {
    localStorage.setItem(INVITE_NUDGE_KEY, String(Date.now() + 7 * 86400_000));
    setInviteNudgeHidden(true);
  };
  const [friendPlans, setFriendPlans] = useState<PlanActivity[]>([]);
  const [isFriendPlansLoading, setIsFriendPlansLoading] = useState(false);
  const [showFriendsImportDialog, setShowFriendsImportDialog] = useState(false);

  // Friend plans: any active, future-dated plan created by a mutual friend,
  // in any city — not filtered by My City/All Cities like the rest of the tab.
  useEffect(() => {
    if (!showFriendsOnly || !user) return;
    if (friends.length === 0) {
      setFriendPlans([]);
      return;
    }
    let cancelled = false;
    (async () => {
      setIsFriendPlansLoading(true);
      const friendIds = friends.map((f) => f.user_id);
      // Same 3h-after-start grace window as the main discovery query below.
      const cutoffIso = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
      const { data } = await supabase
        .from("user_activities")
        .select("*")
        .in("user_id", friendIds)
        .eq("is_active", true)
        .eq("is_hidden", false)
        .or(`scheduled_for.gte.${cutoffIso},scheduled_for.is.null`)
        .order("scheduled_for", { ascending: true, nullsFirst: false })
        .limit(50);
      if (cancelled) return;

      const rows = data ?? [];
      const activityIds = rows.map((a: any) => a.id);
      const [{ data: joinsData }] = await Promise.all([
        activityIds.length
          ? supabase.from("activity_joins").select("activity_id").in("activity_id", activityIds)
          : Promise.resolve({ data: [] as any[] }),
      ]);
      const countMap = new Map<string, number>();
      (joinsData ?? []).forEach((j: any) => countMap.set(j.activity_id, (countMap.get(j.activity_id) ?? 0) + 1));
      const friendByUserId = new Map(friends.map((f) => [f.user_id, f]));

      if (!cancelled) {
        setFriendPlans(
          rows.map((activity: any) => {
            const friend = friendByUserId.get(activity.user_id);
            return {
              ...activity,
              creator_name: friend?.name || "Friend",
              creator_avatar: friend?.avatar_url,
              participant_count: countMap.get(activity.id) ?? 0,
              isJoined: false,
            } as PlanActivity;
          })
        );
        setIsFriendPlansLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [showFriendsOnly, friends, user]);

  useEffect(() => {
    console.log("[PlansTab] showAllCities changed →", showAllCities);
    console.trace("[PlansTab:FLICKER] showAllCities effect fired — this triggers a full re-fetch");
    // Trigger a fresh fetch when the tab switches — fetchPlansRef may not be
    // set yet on first render, so guard with a check.
    fetchPlansRef.current?.();
  }, [showAllCities]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch all plans — single source of truth via get_my_active_plans RPC
  const fetchPlans = useCallback(async () => {
    if (!user) {
      console.log("[SET:fetchPlans:no-user] setActivities → [] | setCityPlans → []");
      console.trace("[SET:fetchPlans:no-user]");
      latestFetchIdRef.current = 0;
      setActivities([]);
      setCityPlans([]);
      setIsLoading(false);
      setHasCompletedFullFetch(true);
      return;
    }

    setHasCompletedFullFetch(false);

    setIsLoading(true);
    // Read showAllCities from the ref, not the closure — the ref is updated
    // synchronously during each render so this always reflects the active tab,
    // even when fetchPlansRef.current holds an older function instance.
    const showAllCities = allPlansRef.current.showAllCities;
    const effectiveCity = selectedCity;
    const fetchId = ++fetchCounterRef.current;
    // Only the most recently-started fetch is allowed to write state. Without this,
    // an older fetch (e.g. one already in flight when the user joins a plan and
    // triggers a fresh fetch) can resolve AFTER the newer one and clobber it with
    // stale data — silently dropping the just-joined plan from "My Plans".
    latestFetchIdRef.current = fetchId;
    const isStale = () => latestFetchIdRef.current !== fetchId;
    console.log(`[PlansTab] fetchPlans START #${fetchId}`, { effectiveCity, showAllCities, caller: new Error().stack?.split('\n')[2]?.trim() });

    const loadingTimeout = setTimeout(() => setIsLoading(false), 5000);

    try {
      // Visibility window: a plan stays in the public feed until 3h after its
      // start time, not the instant it starts — someone browsing at 5:30pm
      // should still see a plan that started at 5pm. This same cutoff also
      // has to gate the DB queries below (not just this JS safety net) —
      // they used to filter scheduled_for >= now(), which discarded a plan
      // right at start time before this filter ever got a chance to apply.
      const nowMs = Date.now();
      const threeHoursAgo = new Date(nowMs - 3 * 60 * 60 * 1000);
      const fiveDaysAgo   = new Date(nowMs - 5 * 24 * 60 * 60 * 1000);
      // "Post like this" quick posts (no title, just the captured video/pic)
      // get a longer 24h window instead of the normal 3h-after-start cutoff —
      // scheduled_for is set to the moment they were posted.
      const twentyFourHoursAgo = new Date(nowMs - 24 * 60 * 60 * 1000);

      const isActivityVisible = (a: { scheduled_for: string | null; created_at: string; is_quick_post?: boolean }) =>
        a.is_quick_post
          ? parseDbDate(a.scheduled_for ?? a.created_at) >= twentyFourHoursAgo
          : a.scheduled_for !== null
          ? parseDbDate(a.scheduled_for) >= threeHoursAgo
          : parseDbDate(a.created_at)    >= fiveDaysAgo;

      // Normalised city strings for comparison (trim + lowercase on both sides).
      // joinedPlansCityFilter is set when the user uses the in-Plans city picker.
      const cityForJoined = joinedPlansCityFilter ?? effectiveCity;
      const normCityForJoined = cityForJoined ? normalizeCity(cityForJoined) : null;

      // ── Phase 1: RPC (my active joins) + discovery carousel counts ─────────
      const [myPlansResult, cityCarouselResult] = await Promise.all([
        // Single source of truth: every non-expired join for this user.
        // Returns real-plan rows with the plan already joined in, and carousel
        // rows (activity_id IS NULL) as synthetic entries. SECURITY DEFINER so
        // soft-deleted plans are still readable by the participant.
        (supabase as any).rpc('get_my_active_plans', { p_user_id: user.id }) as
          Promise<{ data: MyActivePlan[] | null; error: unknown }>,

        // Discovery carousel: open-interest joins used to count members and surface
        // groups with >=3 people.
        // My City  → joins in effectiveCity only.
        // All Cities → joins in cities OTHER than effectiveCity.
        showAllCities
          ? effectiveCity
            ? supabase.from("activity_joins").select("activity_type, city, user_id, activity_id, expires_at").neq("city", effectiveCity)
            : supabase.from("activity_joins").select("activity_type, city, user_id, activity_id, expires_at")
          : effectiveCity
            ? supabase
                .from("activity_joins")
                .select("activity_type, city, user_id, activity_id, expires_at")
                .eq("city", effectiveCity)
                .is("activity_id", null)
            : Promise.resolve({ data: [] as any[], error: null }),
      ]);

      if (myPlansResult.error) {
        console.error("[PlansTab] get_my_active_plans error:", myPlansResult.error);
      }
      const myPlans: MyActivePlan[] = myPlansResult.data ?? [];
      console.log(`[PlansTab] RPC get_my_active_plans → ${myPlans.length} rows`, myPlans.map(p => ({ activity_type: p.activity_type, city: p.city, is_carousel: p.is_carousel, plan_id: p.plan_id })));

      const _carouselFilter = showAllCities
        ? effectiveCity ? `city != "${effectiveCity}"` : "all cities (no effectiveCity)"
        : effectiveCity ? `city = "${effectiveCity}" AND activity_id IS NULL` : "empty (no effectiveCity)";
      console.log(`[PlansTab] carousel query [${showAllCities ? "Todas las ciudades" : "Mi Ciudad"}] filter: ${_carouselFilter} → ${cityCarouselResult.data?.length ?? 0} rows`, cityCarouselResult.error ?? cityCarouselResult.data);

      // Split into real-plan joins and carousel joins.
      const realJoins     = myPlans.filter(p => !p.is_carousel);
      const carouselJoins = myPlans.filter(p =>  p.is_carousel);

      // IDs of real plans I've joined — used to deduplicate the discovery feed.
      const myJoinedPlanIds  = new Set<string>(realJoins.map(p => p.plan_id!).filter(Boolean));
      // Activity types I'm currently in — exclude from discovery carousel below.
      const myActiveTypes    = new Set<string>(myPlans
        .filter(p => !p.expires_at || new Date(p.expires_at).toISOString() > joinCutoffIso(p.activity_type))
        .map(p => p.activity_type));

      // Apply city filter to my real joins.
      // isActivityVisible is intentionally NOT applied here — the RPC already gates on
      // expires_at, so every row it returns is authoritative.  Applying a second
      // scheduled_for date check silently dropped plans (e.g. drinks/Medellín) whose
      // event date had passed the 24-h window but whose join was still active.
      //
      // My City  → only plans in normCityForJoined.
      // All Cities → only plans NOT in normCityForJoined (other cities only).
      const filteredRealJoins = realJoins.filter(p => {
        if (!normCityForJoined) return true;
        return showAllCities
          ? normalizeCity(p.city) !== normCityForJoined
          : normalizeCity(p.city) === normCityForJoined;
      });

      // Apply city filter to carousel joins (always future-dated, no visibility filter).
      const filteredCarouselJoins = carouselJoins.filter(p => {
        if (!normCityForJoined) return true;
        return showAllCities
          ? normalizeCity(p.city) !== normCityForJoined
          : normalizeCity(p.city) === normCityForJoined;
      });

      // ── Phase 2: discovery real plans ─────────────────────────────────────
      // My City  → non-hidden, non-auto plans in effectiveCity, future-dated.
      // All Cities → non-hidden plans in cities OTHER than effectiveCity, future-dated.
      //
      // The future-date filter (scheduled_for >= cutoff OR null) is applied at
      // the DB level so that LIMIT is never consumed by past plans. Without it,
      // Medellín's 16+ past-dated rows fill LIMIT 20 before newer plans (e.g.
      // July 29) are reached, causing them to silently vanish from the feed.
      // Cutoff is threeHoursAgo (not now()) so a plan doesn't drop out of the
      // query the instant it starts — matches isActivityVisible's grace window.
      const nowIso = threeHoursAgo.toISOString();
      // Quick posts get their own, more permissive OR branch (24h instead of
      // 3h) so they don't fall out of this query before isActivityVisible
      // ever gets a chance to apply its own 24h check — without widening the
      // general cutoff for everything else (that's the exact past-dated-rows-
      // eating-LIMIT bug the comment above warns about).
      const quickPostCutoffIso = twentyFourHoursAgo.toISOString();
      const visibilityOr = `scheduled_for.gte.${nowIso},scheduled_for.is.null,and(is_quick_post.eq.true,scheduled_for.gte.${quickPostCutoffIso})`;
      const cityPlansDataResult = await (
        !effectiveCity
          ? Promise.resolve({ data: [] as any[], error: null })
          : showAllCities
            ? supabase
                .from("user_activities")
                .select("*")
                .neq("city", effectiveCity)
                .eq("is_active", true)
                .eq("is_hidden", false)
                .or(visibilityOr)
                .order("scheduled_for", { ascending: true, nullsFirst: false })
                .limit(30)
            : supabase
                .from("user_activities")
                .select("*")
                .eq("city", effectiveCity)
                .eq("is_active", true)
                .eq("is_hidden", false)
                .neq("is_auto_generated", true)
                .or(visibilityOr)
                .order("scheduled_for", { ascending: true, nullsFirst: false })
                .limit(20)
      );
      const _tab = showAllCities ? "Todas las ciudades" : "Mi Ciudad";
      const _realFilter = !effectiveCity ? "empty (no effectiveCity)"
        : showAllCities ? `city != "${effectiveCity}", is_active=true, is_hidden=false, scheduled_for>=${nowIso} OR null, LIMIT 30`
        : `city = "${effectiveCity}", is_active=true, is_hidden=false, is_auto_generated!=true, scheduled_for>=${nowIso} OR null, LIMIT 20`;
      console.log(`[PlansTab] real-plans query [${_tab}] filter: ${_realFilter} → ${cityPlansDataResult.data?.length ?? 0} rows`, cityPlansDataResult.error ?? cityPlansDataResult.data?.map((a: any) => ({ id: a.id, title: a.title, activity_type: a.activity_type, city: a.city, is_active: a.is_active, scheduled_for: a.scheduled_for, user_id: a.user_id })));

      // Discovery real plans: active plans in the city that I haven't joined.
      // DB already gates on future dates; the frontend filters below are a safety net.
      const _rawRows = cityPlansDataResult.data ?? [];
      const _afterJoinFilter = _rawRows.filter((a: { id: string }) => !myJoinedPlanIds.has(a.id));
      // Creators see their own plans here when Feed A (RPC) didn't return them
      // (e.g. pre-fix plans with blank city in activity_joins). Plans already in
      // Feed A are already excluded by _afterJoinFilter, so no duplicates.
      // isActivityVisible already IS the 3h-after-start cutoff — no further
      // "is it still in the future" re-filter on top, or that would just
      // undo the grace window this fix exists for.
      const _afterVisibility = _afterJoinFilter.filter((a: { scheduled_for: string | null; created_at: string }) => isActivityVisible(a));
      const _dropped = _rawRows.filter((a: any) => !_afterVisibility.find((b: any) => b.id === a.id));
      if (_dropped.length > 0) {
        console.log(`[PlansTab:FILTER] ${_dropped.length} row(s) dropped from real-plans feed:`, _dropped.map((a: any) => ({
          id: a.id, title: a.title, city: a.city, is_active: a.is_active, user_id: a.user_id, scheduled_for: a.scheduled_for,
          reason: myJoinedPlanIds.has(a.id) ? "already-joined" : "not-visible-3h-window",
        })));
      }
      const cityPublicPlans: any[] = _afterVisibility;

      // IDs of plans already in the real-plans feed — used below to deduplicate the
      // discovery carousel so auto-generated plans don't appear in both sections.
      const cityPublicPlanIds = new Set<string>(cityPublicPlans.map((a: any) => a.id));

      // Discovery carousel: other users' open groups (any member count),
      // only for activity types I'm not already in.
      // No activity_type allowlist here — any type returned by the DB is eligible.
      const allCarouselJoins = ((cityCarouselResult.data ?? []) as any[])
        .filter((j) => !j.expires_at || new Date(j.expires_at).toISOString() > joinCutoffIso(j.activity_type));

      const discoveryCarouselMap = new Map<string, { activity_type: string; city: string; userIds: string[]; activityId: string | null }>();
      allCarouselJoins.forEach((j: any) => {
        const key = j.activity_id
          ? `${j.activity_type}-${j.city}-${j.activity_id}`
          : `${j.activity_type}-${j.city}-null-${j.user_id}`;
        if (!discoveryCarouselMap.has(key))
          discoveryCarouselMap.set(key, { activity_type: j.activity_type, city: j.city, userIds: [], activityId: j.activity_id ?? null });
        const entry = discoveryCarouselMap.get(key)!;
        if (!entry.userIds.includes(j.user_id)) entry.userIds.push(j.user_id);
      });

      // Any activity_type is eligible; unknown types fall back to default label/icon.
      // In All Cities mode: exclude entries already shown in the real-plans feed to
      // prevent the same group rendering twice (once per section).
      const discoveryCarouselEntries = Array.from(discoveryCarouselMap.values()).filter(c =>
        !c.userIds.includes(user.id) &&          // I'm not already in this specific group
        !myActiveTypes.has(c.activity_type) &&   // and I don't have this type at all
        (!c.activityId || (!myJoinedPlanIds.has(c.activityId) && !cityPublicPlanIds.has(c.activityId)))
      );

      // ── Phase 3: quick render — cards without profiles (stops spinner early) ─
      const sortByDate = (arr: PlanActivity[]) =>
        arr.sort((a, b) => {
          const da = a.scheduled_for ? parseDbDate(a.scheduled_for) : parseDbDate((a as any).created_at);
          const db = b.scheduled_for ? parseDbDate(b.scheduled_for) : parseDbDate((b as any).created_at);
          if (isToday(da)    && !isToday(db))    return -1;
          if (!isToday(da)   && isToday(db))     return  1;
          if (isTomorrow(da) && !isTomorrow(db)) return -1;
          if (!isTomorrow(da) && isTomorrow(db)) return  1;
          return da.getTime() - db.getTime();
        });

      const quickReal: PlanActivity[] = filteredRealJoins.map(p => ({
        id: p.plan_id!,
        user_id: p.plan_user_id!,
        activity_type: p.activity_type,
        city: p.city,
        scheduled_for: p.scheduled_for,
        is_active: true,
        note: p.note,
        price_amount: p.price_amount,
        group_number: p.group_number,
        is_auto_generated: p.is_auto_generated,
        audience: p.audience,
        venue_lat: p.venue_lat,
        venue_lng: p.venue_lng,
        created_at: p.created_at ?? undefined,
        creator_name: "...",
        participant_count: 0,
        isJoined: true,
        isCarouselJoin: false,
      }));

      const quickCarousel: PlanActivity[] = filteredCarouselJoins.map(p => ({
        id: `carousel-${p.activity_type}-${p.city}-${user.id}`,
        user_id: user.id,
        activity_type: p.activity_type,
        city: p.city,
        scheduled_for: getNextOccurrenceDate(p.activity_type).toISOString(),
        is_active: true,
        is_auto_generated: true,
        creator_name: "...",
        participant_count: 1,
        isJoined: true,
        isCarouselJoin: true,
      }));

      // ── Phase 3b: quick render for the city-discovery list too ─────────────
      // Previously only "activities" (My Plans) got a quick pass — cityPlans stayed
      // blank until every profile/count query in Phase 4 finished, which is the main
      // reason the plans list felt slow to populate. Render placeholder cards for the
      // city list immediately using data we already have, then patch in real
      // creator/count info once Phase 4 resolves.
      const quickCityPlans: PlanActivity[] = cityPublicPlans.map((activity: any) => ({
        ...activity,
        creator_name: "...",
        creator_avatar: undefined,
        participant_count: 0,
        isJoined: false,
      } as PlanActivity));

      const quickDiscovery: PlanActivity[] = discoveryCarouselEntries.map((c) => {
        const dayLabel = getActivityDay(c.activity_type);
        return {
          id: `carousel-${c.activity_type}-${c.city}-${c.activityId ?? c.userIds[0]}`,
          user_id: c.userIds[0],
          activity_type: c.activity_type,
          city: c.city,
          scheduled_for: getNextOccurrenceDate(c.activity_type).toISOString(),
          is_active: true,
          is_auto_generated: true,
          note: dayLabel ? `This ${dayLabel}` : null,
          creator_name: "...",
          participant_count: c.userIds.length,
          isJoined: false,
          isCarouselJoin: true,
        } as PlanActivity;
      });

      if (isStale()) return;

      if (quickReal.length > 0 || quickCarousel.length > 0) {
        const _quickNext = sortByDate([...quickReal, ...quickCarousel]);
        console.log(`[SET:fetchPlans:quick-render] setActivities → ${_quickNext.length} items`, _quickNext.map(a => ({ id: a.id, activity_type: a.activity_type, city: a.city, isJoined: a.isJoined })));
        console.trace("[SET:fetchPlans:quick-render]");
        setActivities(_quickNext);
        clearTimeout(loadingTimeout);
        setIsLoading(false);
      }
      if (quickCityPlans.length > 0 || quickDiscovery.length > 0) {
        const _quickCity = sortByDate([...quickCityPlans, ...quickDiscovery]);
        console.log(`[SET:fetchPlans:quick-render-city] setCityPlans → ${_quickCity.length} items`);
        setCityPlans(_quickCity);
      }

      // ── Phase 4: enrich with profiles + live counts ────────────────────────
      // Batched via .in() instead of one Promise.all-per-plan round trip each —
      // with 20+ plans the old per-plan approach fired 60-90 individual requests.
      const [enrichedReal, enrichedCarousel, enrichedCity, enrichedDiscovery] = await Promise.all([
        // My real plan joins — batch profiles, join counts, and video URLs in one query each.
        (async () => {
          const realUserIds = Array.from(new Set(filteredRealJoins.map(p => p.plan_user_id!).filter(Boolean)));
          const realPlanIds = filteredRealJoins.map(p => p.plan_id!).filter(Boolean);
          const [profilesRes, joinsRes, videosRes, cohostsRes] = await Promise.all([
            realUserIds.length ? supabase.from("profiles").select("user_id, name, avatar_url").in("user_id", realUserIds) : Promise.resolve({ data: [] as any[] }),
            realPlanIds.length ? supabase.from("activity_joins").select("activity_id").in("activity_id", realPlanIds) : Promise.resolve({ data: [] as any[] }),
            realPlanIds.length ? supabase.from("user_activities").select("id, promo_video_url, promo_image_url, promo_image_urls, description, is_quick_post, background_id").in("id", realPlanIds) : Promise.resolve({ data: [] as any[] }),
            realPlanIds.length ? supabase.from("plan_cohosts").select("activity_id, user_id").in("activity_id", realPlanIds).eq("status", "active") : Promise.resolve({ data: [] as any[] }),
          ]);
          const profileMap = new Map((profilesRes.data ?? []).map((p: any) => [p.user_id, p]));
          const countMap = new Map<string, number>();
          (joinsRes.data ?? []).forEach((j: any) => countMap.set(j.activity_id, (countMap.get(j.activity_id) ?? 0) + 1));
          const videoMap = new Map((videosRes.data ?? []).map((a: any) => [a.id, a.promo_video_url]));
          const imageMap = new Map((videosRes.data ?? []).map((a: any) => [a.id, a.promo_image_url]));
          const imagesMap = new Map((videosRes.data ?? []).map((a: any) => [a.id, a.promo_image_urls ?? []]));
          const descriptionMap = new Map((videosRes.data ?? []).map((a: any) => [a.id, a.description]));
          const quickPostMap = new Map((videosRes.data ?? []).map((a: any) => [a.id, a.is_quick_post]));
          const backgroundMap = new Map((videosRes.data ?? []).map((a: any) => [a.id, a.background_id]));
          const cohostUserIds = Array.from(new Set((cohostsRes.data ?? []).map((c: any) => c.user_id).filter(Boolean)));
          const cohostProfilesRes = cohostUserIds.length
            ? await supabase.from("profiles").select("user_id, name, avatar_url").in("user_id", cohostUserIds)
            : { data: [] as any[] };
          const cohostProfileMap = new Map((cohostProfilesRes.data ?? []).map((p: any) => [p.user_id, p]));
          const cohostsByActivity = new Map<string, CohostAvatar[]>();
          (cohostsRes.data ?? []).forEach((c: any) => {
            const profile = cohostProfileMap.get(c.user_id);
            const arr = cohostsByActivity.get(c.activity_id) ?? [];
            arr.push({ user_id: c.user_id, name: profile?.name, avatar_url: profile?.avatar_url });
            cohostsByActivity.set(c.activity_id, arr);
          });

          return filteredRealJoins.map(p => {
            const profile = profileMap.get(p.plan_user_id!);
            return {
              id: p.plan_id!,
              user_id: p.plan_user_id!,
              activity_type: p.activity_type,
              city: p.city,
              scheduled_for: p.scheduled_for,
              is_active: true,
              note: p.note,
              price_amount: p.price_amount,
              promo_video_url: videoMap.get(p.plan_id!) ?? null,
              promo_image_url: imageMap.get(p.plan_id!) ?? null,
              promo_image_urls: imagesMap.get(p.plan_id!) ?? [],
              description: descriptionMap.get(p.plan_id!) ?? null,
              is_quick_post: quickPostMap.get(p.plan_id!) ?? false,
              background_id: backgroundMap.get(p.plan_id!) ?? null,
              group_number: p.group_number,
              is_auto_generated: p.is_auto_generated,
              audience: p.audience,
              venue_lat: p.venue_lat,
              venue_lng: p.venue_lng,
              created_at: p.created_at ?? undefined,
              creator_name: profile?.name || "Anonymous",
              creator_avatar: profile?.avatar_url ?? undefined,
              cohosts: cohostsByActivity.get(p.plan_id!) ?? [],
              participant_count: countMap.get(p.plan_id!) ?? 0,
              isJoined: true,
              isCarouselJoin: false,
            } as PlanActivity;
          });
        })(),

        // My carousel joins — synthetic card, always shown regardless of group size
        Promise.all(filteredCarouselJoins.map(async p => {
          const dayLabel = getActivityDay(p.activity_type);
          const { count: liveCount } = await supabase
            .from("activity_joins")
            .select("user_id", { count: "exact", head: true })
            .eq("activity_type", p.activity_type)
            .eq("city", p.city);
          return {
            id: `carousel-${p.activity_type}-${p.city}-${user.id}`,
            user_id: user.id,
            activity_type: p.activity_type,
            city: p.city,
            scheduled_for: getNextOccurrenceDate(p.activity_type).toISOString(),
            is_active: true,
            is_auto_generated: true,
            note: dayLabel ? `This ${dayLabel}` : null,
            creator_name: "Open group",
            participant_count: liveCount ?? 1,
            isJoined: true,
            isCarouselJoin: true,
          } as PlanActivity;
        })),

        // City discovery real plans — batch profiles + join counts in one query each.
        // No per-plan "am I joined" query needed: cityPublicPlans is already filtered
        // to exclude every plan in myJoinedPlanIds, so isJoined is always false here.
        (async () => {
          const cityUserIds = Array.from(new Set(cityPublicPlans.map((a: any) => a.user_id).filter(Boolean)));
          const cityActivityIds = cityPublicPlans.map((a: any) => a.id);
          const [profilesRes, joinsRes, cohostsRes] = await Promise.all([
            cityUserIds.length ? supabase.from("profiles").select("user_id, name, avatar_url").in("user_id", cityUserIds) : Promise.resolve({ data: [] as any[] }),
            cityActivityIds.length ? supabase.from("activity_joins").select("activity_id").in("activity_id", cityActivityIds) : Promise.resolve({ data: [] as any[] }),
            cityActivityIds.length ? supabase.from("plan_cohosts").select("activity_id, user_id").in("activity_id", cityActivityIds).eq("status", "active") : Promise.resolve({ data: [] as any[] }),
          ]);
          const profileMap = new Map((profilesRes.data ?? []).map((p: any) => [p.user_id, p]));
          const countMap = new Map<string, number>();
          (joinsRes.data ?? []).forEach((j: any) => countMap.set(j.activity_id, (countMap.get(j.activity_id) ?? 0) + 1));
          const cohostUserIds = Array.from(new Set((cohostsRes.data ?? []).map((c: any) => c.user_id).filter(Boolean)));
          const cohostProfilesRes = cohostUserIds.length
            ? await supabase.from("profiles").select("user_id, name, avatar_url").in("user_id", cohostUserIds)
            : { data: [] as any[] };
          const cohostProfileMap = new Map((cohostProfilesRes.data ?? []).map((p: any) => [p.user_id, p]));
          const cohostsByActivity = new Map<string, CohostAvatar[]>();
          (cohostsRes.data ?? []).forEach((c: any) => {
            const profile = cohostProfileMap.get(c.user_id);
            const arr = cohostsByActivity.get(c.activity_id) ?? [];
            arr.push({ user_id: c.user_id, name: profile?.name, avatar_url: profile?.avatar_url });
            cohostsByActivity.set(c.activity_id, arr);
          });

          return cityPublicPlans.map((activity: any) => {
            const profile = profileMap.get(activity.user_id);
            return {
              ...activity,
              creator_name: profile?.name || "Anonymous",
              creator_avatar: profile?.avatar_url,
              cohosts: cohostsByActivity.get(activity.id) ?? [],
              participant_count: countMap.get(activity.id) ?? 0,
              isJoined: false,
            } as PlanActivity;
          });
        })(),

        // Discovery carousel groups (>=3 others, not my active type) — batch profiles
        // and join counts; the per-entry "latest real activity" lookup (only needed for
        // activityId-less carousel entries) stays per-entry since it's a distinct filter
        // per activity_type+city combo, but this list is small (bounded by distinct types).
        (async () => {
          const discoveryUserIds = Array.from(new Set(discoveryCarouselEntries.map(c => c.userIds[0])));
          const discoveryActivityIds = discoveryCarouselEntries.map(c => c.activityId).filter((id): id is string => !!id);
          const [profilesRes, joinsRes] = await Promise.all([
            discoveryUserIds.length ? supabase.from("profiles").select("user_id, name, avatar_url").in("user_id", discoveryUserIds) : Promise.resolve({ data: [] as any[] }),
            discoveryActivityIds.length ? supabase.from("activity_joins").select("activity_id").in("activity_id", discoveryActivityIds) : Promise.resolve({ data: [] as any[] }),
          ]);
          const profileMap = new Map((profilesRes.data ?? []).map((p: any) => [p.user_id, p]));
          const countMap = new Map<string, number>();
          (joinsRes.data ?? []).forEach((j: any) => countMap.set(j.activity_id, (countMap.get(j.activity_id) ?? 0) + 1));

          const withRealActivity = await Promise.all(discoveryCarouselEntries.map(async (carouselActivity) => {
            const realActivity = carouselActivity.activityId
              ? { id: carouselActivity.activityId }
              : (await supabase.from("user_activities").select("id")
                  .eq("activity_type", carouselActivity.activity_type)
                  .eq("city", carouselActivity.city)
                  .eq("is_active", true)
                  .order("scheduled_for", { ascending: false })
                  .limit(1)
                  .maybeSingle()).data;
            return { carouselActivity, realActivityId: realActivity?.id ?? null };
          }));

          // Look up the REAL underlying user_activities row for each entry so
          // is_auto_generated/creator/video reflect the actual plan, not the first
          // random person who happened to join it. Without this, every card here
          // (including genuine user-created plans surfaced via "All Cities") fell
          // back to treating the first joiner as the creator and never knew whether
          // the plan was an auto-generated open group (dinner/brunch/drinks) or a
          // real user-made plan — showing that joiner's face full-bleed either way.
          const realIds = Array.from(new Set(withRealActivity.map(w => w.realActivityId).filter((id): id is string => !!id)));
          const realRowsRes = realIds.length
            ? await supabase.from("user_activities").select("id, user_id, is_auto_generated, promo_video_url, promo_image_url, promo_image_urls, description").in("id", realIds)
            : { data: [] as any[] };
          const realRowMap = new Map((realRowsRes.data ?? []).map((r: any) => [r.id, r]));
          const realCreatorIds = Array.from(new Set((realRowsRes.data ?? []).map((r: any) => r.user_id).filter(Boolean)));
          const realProfilesRes = realCreatorIds.length
            ? await supabase.from("profiles").select("user_id, name, avatar_url").in("user_id", realCreatorIds)
            : { data: [] as any[] };
          const realProfileMap = new Map((realProfilesRes.data ?? []).map((p: any) => [p.user_id, p]));

          return withRealActivity.map(({ carouselActivity, realActivityId }) => {
            const firstUserId = carouselActivity.userIds[0];
            const realRow = realActivityId ? realRowMap.get(realActivityId) : undefined;
            // Built-in carousel types (dinner/drinks/brunch) with no matched real row
            // are, by definition, the virtual open-group container — always auto-generated.
            const isAutoGenerated = realRow ? realRow.is_auto_generated === true : true;
            const creatorUserId = realRow?.user_id ?? firstUserId;
            const profile = realRow ? realProfileMap.get(creatorUserId) : profileMap.get(firstUserId);
            const liveCount = carouselActivity.activityId
              ? countMap.get(carouselActivity.activityId) ?? 0
              : carouselActivity.userIds.length;
            const dayLabel      = getActivityDay(carouselActivity.activity_type);
            const nextOccurrence = getNextOccurrenceDate(carouselActivity.activity_type);
            return {
              id: `carousel-${carouselActivity.activity_type}-${carouselActivity.city}-${carouselActivity.activityId ?? firstUserId}`,
              realActivityId,
              user_id: creatorUserId,
              activity_type: carouselActivity.activity_type,
              city: carouselActivity.city,
              scheduled_for: nextOccurrence.toISOString(),
              is_active: true,
              is_auto_generated: isAutoGenerated,
              promo_video_url: realRow?.promo_video_url ?? null,
              promo_image_url: realRow?.promo_image_url ?? null,
              promo_image_urls: realRow?.promo_image_urls ?? [],
              description: realRow?.description ?? null,
              note: dayLabel ? `This ${dayLabel}` : null,
              creator_name: profile?.name || "Anonymous",
              creator_avatar: profile?.avatar_url,
              participant_count: liveCount ?? carouselActivity.userIds.length,
              isJoined: false,
              isCarouselJoin: true,
            } as PlanActivity;
          });
        })(),
      ]);

      console.log("[PlansTab] myPlans →", { total: myPlans.length, real: filteredRealJoins.length, carousel: filteredCarouselJoins.length });
      const actTotal = [...enrichedReal, ...enrichedCarousel, ...enrichedDiscovery].length;
      console.log(`[PlansTab] fetchPlans END #${fetchId} — setActivities(${actTotal}) setCityPlans(${enrichedCity.length}) showAllCities=${showAllCities}`);

      const _finalActivities = sortByDate([...enrichedReal, ...enrichedCarousel, ...enrichedDiscovery]);
      const _finalCity = sortByDate(enrichedCity);
      console.log(`[SET:fetchPlans:final] setActivities → ${_finalActivities.length} items`, _finalActivities.map(a => ({ id: a.id, activity_type: a.activity_type, city: a.city, isJoined: a.isJoined })));
      console.log(`[SET:fetchPlans:final] setCityPlans → ${_finalCity.length} items`, _finalCity.map(a => ({ id: a.id, activity_type: a.activity_type, city: a.city })));
      console.trace("[SET:fetchPlans:final]");
      if (isStale()) return;
      setActivities(_finalActivities);
      setCityPlans(_finalCity);

    } finally {
      clearTimeout(loadingTimeout);
      setIsLoading(false);
      setHasCompletedFullFetch(true);
    }
  }, [selectedCity, user, joinedPlansCityFilter]); // showAllCities intentionally omitted — read live from allPlansRef.current

  // Always-current ref so the realtime subscription callbacks never hold a stale
  // fetchPlans closure — without this the subscription would reinstall every time
  // showAllCities toggles, causing a brief window where the old stale closure fires.
  const fetchPlansRef = useRef(fetchPlans);
  useEffect(() => { fetchPlansRef.current = fetchPlans; }, [fetchPlans]);

  // Always-current ref for values the subscription handler (and fetchPlans) need
  // to read at call time without holding a stale closure snapshot.
  //
  // Assigned synchronously during render — NOT in a useEffect — so the value is
  // already current by the time any effect in this render cycle fires.
  // A useEffect([showAllCities]) would lose the ordering race: the showAllCities
  // effect (line ~120) is declared earlier and fires before a later useEffect
  // could update the ref, meaning fetchPlansRef.current() would still see the
  // old showAllCities snapshot.
  const allPlansRef = useRef<{ userId: string | undefined; showAllCities: boolean }>({ userId: user?.id, showAllCities });
  allPlansRef.current = { userId: user?.id, showAllCities };

  // Initial fetch and realtime subscription — deps: selectedCity only.
  // showAllCities is intentionally excluded: fetchPlansRef.current always points
  // to the latest fetchPlans so the callbacks stay correct without reinstalling.
  useEffect(() => {
    console.log("[PlansTab] subscription INSTALL", { selectedCity, showAllCities });
    fetchPlansRef.current();

    const channel = supabase
      .channel(`plans-tab-${selectedCity ?? "none"}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "user_activities" },
        (payload: { new?: { user_id?: string } }) => {
          // Skip refetch for changes to the current user's own plan — Edit/
          // Delete/background-change callers already apply their own local
          // setActivities/setCityPlans patch (handleBackgroundChanged, etc.),
          // same reasoning as the activity_joins guard just below: a
          // redundant fetchPlans() here would clear+refill both lists and
          // jump the swipe feed to a different card. Other users' plans
          // (different user_id) still trigger a refetch as before.
          if (payload.new?.user_id === allPlansRef.current.userId) return;
          console.log("[PlansTab] realtime user_activities fired (other user) → fetchPlans");
          fetchPlansRef.current();
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "activity_joins" },
        (payload: { new?: { user_id?: string } }) => {
          // Skip refetch when the change was caused by the current user's own join.
          // handleFeedJoin already applies the local setActivities/setCityPlans update,
          // so a redundant fetchPlans() here would clear+refill the feed, losing the
          // user's scroll position and jumping to a different card.
          // Other users' joins (different user_id) still trigger a refetch so
          // participant counts stay current for everyone watching.
          if (payload.new?.user_id === allPlansRef.current.userId) return;
          console.log("[PlansTab] realtime activity_joins fired (other user) → fetchPlans");
          fetchPlansRef.current();
        }
      )
      .subscribe();

    return () => {
      console.log("[PlansTab] subscription TEARDOWN", { selectedCity, showAllCities });
      supabase.removeChannel(channel);
    };
  }, [selectedCity]); // fetchPlans intentionally omitted — fetchPlansRef.current() is always fresh

  // Only treat city changes as explicit plans-filter choices when the header picker is open.
  useEffect(() => {
    if (!isCitySheetOpen) return;
    if (!selectedCity) return;
    if (cityAtPickerOpen && selectedCity === cityAtPickerOpen) return;
    setJoinedPlansCityFilter(selectedCity);
  }, [isCitySheetOpen, selectedCity, cityAtPickerOpen]);

  // When the city changes from the home screen (picker is closed), clear any stale
  // Plans-internal city override so My City always reflects the global CityContext value.
  useEffect(() => {
    if (isCitySheetOpen) return;
    setJoinedPlansCityFilter(null);
  }, [selectedCity]); // eslint-disable-line react-hooks/exhaustive-deps
  
  const [selectedPlan, setSelectedPlan] = useState<PlanActivity | null>(null);
  const [showChatView, setShowChatView] = useState(false);
  const [planToLeave, setPlanToLeave] = useState<PlanActivity | null>(null);
  const [duplicateActivityBlock, setDuplicateActivityBlock] = useState<{
    activityType: string;
    oldCity: string;
    newCity: string;
  } | null>(null);
  const [selectedCarouselActivity, setSelectedCarouselActivity] = useState<PlanActivity | null>(null);
  const [showCarouselChatView, setShowCarouselChatView] = useState(false);
  const [selectedUserProfile, setSelectedUserProfile] = useState<{
    userId: string;
    userName: string | null;
    avatarUrl: string | null;
  } | null>(null);
  const [paidActivityDetail, setPaidActivityDetail] = useState<PlanActivity | null>(null);
  // Store the activity to restore when closing user profile opened from ActivityDetailDialog
  const [activityDetailToRestore, setActivityDetailToRestore] = useState<PlanActivity | null>(null);
  // Plan preview before joining (city discovery plans)
  const [planPreview, setPlanPreview] = useState<PlanActivity | null>(null);
  const [planPreviewAttendees, setPlanPreviewAttendees] = useState<{ avatar_url: string | null; name: string | null }[]>([]);
  const [planPreviewVideoFullscreen, setPlanPreviewVideoFullscreen] = useState(false);

  // Swipe feed (full-screen, opened by tapping a city card OR a plan in "My Plans").
  // feedSourceList holds whichever list was tapped from, so the feed loops through
  // that same set of plans instead of always defaulting to the city carousel list.
  const [feedOpen, setFeedOpen] = useState(false);
  const [feedStartIndex, setFeedStartIndex] = useState(0);
  const [feedSourceList, setFeedSourceList] = useState<PlanActivity[]>([]);
  const [autoGenCardPlan, setAutoGenCardPlan] = useState<PlanActivity | null>(null);
  // Same "Yes!/Hum!" prompt as autoGenCardPlan, but confirming here routes
  // through onConfirmActivity (the shared Home-carousel join pipeline) so the
  // full "You're in!" celebration shows too — see handleFeedJoin.
  const [swipeCarouselJoinPrompt, setSwipeCarouselJoinPrompt] = useState<PlanActivity | null>(null);
  // Same light, time-of-day-tinted backdrop Home's carousel uses behind this
  // exact card — a dark bg-black/40 read as broken/unreadable layered over
  // the swipe feed's own video/photo background.
  const timeOfDayGradient = useMemo(() => getTimeOfDayGradient(), []);


  // Notify parent when entering/leaving chat view
  useEffect(() => {
    const isInChat = showChatView || showCarouselChatView;
    onChatViewChange?.(isInChat);
  }, [showChatView, showCarouselChatView, onChatViewChange]);

  // Fetch attendee profiles when plan preview opens
  useEffect(() => {
    if (!planPreview) {
      setPlanPreviewAttendees([]);
      return;
    }
    const fetchAttendees = async () => {
      const { data: joins } = await supabase
        .from("activity_joins")
        .select("user_id")
        .eq("activity_id", planPreview.id)
        .limit(4);
      if (!joins?.length) {
        setPlanPreviewAttendees([]);
        return;
      }
      const profiles = await Promise.all(
        joins.map(async (join) => {
          const { data: profile } = await supabase
            .from("profiles")
            .select("name, avatar_url")
            .eq("user_id", join.user_id)
            .maybeSingle();
          return { name: profile?.name ?? null, avatar_url: profile?.avatar_url ?? null };
        })
      );
      setPlanPreviewAttendees(profiles);
    };
    fetchAttendees();
  }, [planPreview?.id]);

  // Handle pending paid activity (after payment success redirect)
  useEffect(() => {
    if (pendingPaidActivityId && activities.length > 0 && !isLoading) {
      // Find the activity in our list
      const paidActivity = activities.find(a => a.id === pendingPaidActivityId);
      if (paidActivity) {
        // Open the chat directly (user has paid and is now joined)
        confetti({
          particleCount: 100,
          spread: 70,
          origin: { y: 0.6 },
          colors: ['#3b82f6', '#A78BFA', '#C4B5FD', '#FFD700', '#FF69B4'],
        });
        setSelectedPlan(paidActivity);
        setShowChatView(true);
        onPendingPaidActivityHandled?.();
      } else {
        // Activity not in current city's list - fetch it directly
        const fetchAndOpenActivity = async () => {
          const { data: activity } = await supabase
            .from("user_activities")
            .select("*")
            .eq("id", pendingPaidActivityId)
            .eq("is_active", true)
            .maybeSingle();
          
          if (activity) {
            const { data: profile } = await supabase
              .from("profiles")
              .select("name, avatar_url")
              .eq("user_id", activity.user_id)
              .maybeSingle();
            
            const { count } = await supabase
              .from("activity_joins")
              .select("*", { count: "exact", head: true })
              .eq("activity_id", activity.id);

            const activityWithDetails: PlanActivity = {
              ...activity,
              creator_name: profile?.name || "Anonymous",
              creator_avatar: profile?.avatar_url || undefined,
              participant_count: count || 0,
              isJoined: true, // User just paid, so they're joined
            };
            
            confetti({
              particleCount: 100,
              spread: 70,
              origin: { y: 0.6 },
              colors: ['#3b82f6', '#A78BFA', '#C4B5FD', '#FFD700', '#FF69B4'],
            });
            setSelectedPlan(activityWithDetails);
            setShowChatView(true);
          }
          onPendingPaidActivityHandled?.();
        };
        fetchAndOpenActivity();
      }
    }
  }, [pendingPaidActivityId, activities, isLoading, onPendingPaidActivityHandled]);

  const browsingDifferentFromDetected =
    !!detectedCity &&
    !!selectedCity &&
    selectedCity.toLowerCase() !== detectedCity.name.toLowerCase();

  const isSoon = (scheduledFor: string | null): boolean => {
    if (!scheduledFor) return false;
    const diff = parseDbDate(scheduledFor).getTime() - Date.now();
    return diff > 0 && diff <= 3 * 60 * 60 * 1000;
  };

  const getActivityEmoji = (type: string) => {
    const activity = ALL_ACTIVITY_TYPES.find(a => a.id === type);
    return activity?.emoji || "📍";
  };

  const getActivityIcon = (type: string) => {
    const activity = ALL_ACTIVITY_TYPES.find(a => a.id === type);
    return activity?.icon || null;
  };

  // True when the plan's activity_type maps to a known standard type (dinner, brunch, etc.)
  const isStandardActivity = (type: string) => ALL_ACTIVITY_TYPES.some(a => a.id === type);

  // Map activity type to translation key
  const activityKeyMap: Record<string, string> = {
    dinner: "dinner",
    drinks: "drinks",
    brunch: "brunch",
    surf: "surf",
    run: "run",
    "co-working": "coWorking",
    basketball: "basketball",
    "tennis-padel": "tennisPadel",
    football: "football",
    shopping: "shopping",
    arts: "arts",
  };

  const getActivityLabel = (type: string | null | undefined): string => {
    if (!type) return t('plans.untitledPlan', 'Untitled Plan');
    const key = activityKeyMap[type];
    if (key) {
      return t(`activities.${key}`, type);
    }
    const activity = ALL_ACTIVITY_TYPES.find(a => a.id === type);
    return activity?.label || type;
  };

  const handleInviteFromEmptyState = async () => {
    const link = getReferralLink(referralCode);
    if (Capacitor.isNativePlatform()) {
      try { await Share.share({ title: "Join SHAKE!", text: "Join me on SHAKE to find fun activities and meet new people!", url: link, dialogTitle: "Invite a Friend" }); }
      catch (err) { if ((err as any).errorMessage !== 'Share canceled') { try { await navigator.clipboard.writeText(link); toast.success(t('plans.linkCopied')); } catch {} } }
    } else if (navigator.share) {
      try { await navigator.share({ title: "Join SHAKE!", text: "Join me on SHAKE to find fun activities and meet new people!", url: link }); }
      catch (err) { if ((err as Error).name !== "AbortError") { try { await navigator.clipboard.writeText(link); toast.success(t('plans.linkCopied')); } catch {} } }
    } else {
      try { await navigator.clipboard.writeText(link); toast.success(t('plans.linkCopied'), { description: t('plans.shareEarnPoints') }); }
      catch { toast.error(t('plans.failedToCopyLink')); }
    }
  };

  const handleCreatePlan = () => {
    if (!user) {
      return;
    }
    navigate("/propose-plan");
  };

  // The full visual list — "My Plans" (activities) followed by the discovery
  // plans not already in that section (cityPlans, deduped) — exactly matching
  // what's rendered on screen. Both handlePlanClick and handleCityPlanClick use
  // this as the swipe-feed source so opening the feed from ANY card lets the
  // user keep swiping through every plan visible in the list, not just the
  // section the tapped card happened to live in.
  const combinedPlansList = useMemo(() => {
    const cityOnly = cityPlans.filter((p) => !activities.some((a) => a.id === p.id));
    return [...activities, ...cityOnly];
  }, [activities, cityPlans]);

  // Swipe-only extras: the standing city groups (dinner/brunch — see
  // STANDING_CAROUSEL_TYPES, "drinks" is no longer offered as fresh) the
  // user hasn't joined and that have no card already in combinedPlansList
  // (i.e. nobody's joined them yet either, so they never made it into
  // discovery). These must NOT appear in the plain scrollable list — only
  // reachable while swiping, appended after everything already visible.
  // No DB round-trip: purely derived from state already loaded, and never
  // attached to any real user_activities row (there may not be one).
  const standingOpenGroupCards = useMemo(() => {
    if (!selectedCity) return [];
    const normCity = normalizeCity(selectedCity);
    const myTypes = new Set(activities.map((a) => a.activity_type));
    return ACTIVITY_TYPES.filter((type) => STANDING_CAROUSEL_TYPES.includes(type.id)).filter((type) => {
      if (myTypes.has(type.id)) return false;
      return !combinedPlansList.some(
        (p) => p.activity_type === type.id && normalizeCity(p.city) === normCity
      );
    }).map((type) => {
      const dayLabel = getActivityDay(type.id);
      return {
        id: `standing-open-${type.id}-${normCity}`,
        user_id: undefined,
        activity_type: type.id,
        city: selectedCity,
        scheduled_for: getNextOccurrenceDate(type.id).toISOString(),
        is_active: true,
        is_auto_generated: true,
        note: dayLabel ? `This ${dayLabel}` : null,
        creator_name: "Open group",
        participant_count: 0,
        isJoined: false,
        isCarouselJoin: true,
      } as PlanActivity;
    })
      // Whichever's next occurrence is soonest goes first — e.g. on a
      // Thursday, dinner (today) sorts ahead of brunch (Saturday), not by
      // ACTIVITY_TYPES' fixed declaration order.
      .sort((a, b) => parseDbDate(a.scheduled_for!).getTime() - parseDbDate(b.scheduled_for!).getTime());
  }, [selectedCity, activities, combinedPlansList]);

  // What the plain list shows for discovery: real city plans, plus — on My
  // City only — the standing dinner/brunch groups nobody's joined yet, so
  // they stay joinable as cards. All Cities keeps just what's happening.
  const listCityPlans = useMemo(
    () => showAllCities ? cityPlans : [...cityPlans, ...standingOpenGroupCards],
    [showAllCities, cityPlans, standingOpenGroupCards]
  );

  const swipeFeedList = useMemo(
    () => [...combinedPlansList, ...standingOpenGroupCards],
    [combinedPlansList, standingOpenGroupCards]
  );

  // True from the moment we land here with a just-created plan until the
  // swipe feed actually opens on it (see the effect below) — covers the
  // exact window that otherwise flashed the "no plans yet" empty state,
  // then a plain list, then finally the feed, all within under a second.
  const awaitingPendingPlan = (() => {
    if (!pendingNewPlanId) return false;
    const entry = combinedPlansList.find((p) => p.id === pendingNewPlanId);
    return !entry || entry.creator_name === "...";
  })();

  // A just-imported event can be in another city (a band's tour): open the tab it lives in, and if it still isn't
  // in that list once everything has loaded, try the other tab once before giving up (so the loader never hangs).
  const pendingTabFallbackRef = useRef<string | null>(null);
  useEffect(() => {
    if (!pendingNewPlanId || !pendingNewPlanCity || !selectedCity) return;
    const elsewhere = normalizeCity(pendingNewPlanCity) !== normalizeCity(selectedCity);
    if (elsewhere !== showAllCities) { setShowAllCities(elsewhere); setShowFriendsOnly(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingNewPlanId, pendingNewPlanCity, selectedCity]);
  useEffect(() => {
    if (!pendingNewPlanId || !pendingNewPlanCity || !hasCompletedFullFetch) return;
    if (combinedPlansList.some((p) => p.id === pendingNewPlanId)) return;
    if (pendingTabFallbackRef.current !== pendingNewPlanId) {
      pendingTabFallbackRef.current = pendingNewPlanId;
      setShowAllCities((v) => !v);
      return;
    }
    onPendingNewPlanHandled?.(); // not in either tab: stop waiting
  }, [pendingNewPlanId, pendingNewPlanCity, hasCompletedFullFetch, combinedPlansList, onPendingNewPlanHandled]);

  // Open the swipe feed on a plan the user just created (see PlansTabProps.pendingNewPlanId,
  // set by ProposePlanPage's navigate("/", { state: { pendingNewPlanId } }) on success).
  // Waits for it to actually show up in combinedPlansList — fetchPlans' initial load /
  // realtime subscription is what surfaces the fresh insert — rather than assuming
  // it's already there the instant this component mounts.
  useEffect(() => {
    if (!pendingNewPlanId) return;
    const idx = combinedPlansList.findIndex((p) => p.id === pendingNewPlanId);
    if (idx < 0) return;
    // Still on the quick-render pass (creator_name "..." placeholder, no
    // promo media yet) — opening now flashes the purple/blue "no media"
    // fallback card for the ~1s Phase 4 enrichment takes to fill in the
    // real photo/video and creator info. Wait for that pass instead.
    if (combinedPlansList[idx].creator_name === "...") return;
    setFeedSourceList(swipeFeedList);
    setFeedStartIndex(idx);
    setFeedOpen(true);
    onPendingNewPlanHandled?.();
  }, [pendingNewPlanId, combinedPlansList, onPendingNewPlanHandled]);

  // Land on the Dinner/Brunch group the user just joined (see pendingJoinedGroup) rather than the first plan in the list.
  const joinedGroupCityRef = useRef<string | null>(null);
  useEffect(() => {
    if (!pendingJoinedGroup || !selectedCity) return;
    const elsewhere = normalizeCity(pendingJoinedGroup.city) !== normalizeCity(selectedCity);
    // Switch to the tab that group lives in once, then wait for the list to load.
    if (joinedGroupCityRef.current !== pendingJoinedGroup.city) {
      joinedGroupCityRef.current = pendingJoinedGroup.city;
      if (elsewhere !== showAllCities) { setShowAllCities(elsewhere); setShowFriendsOnly(false); return; }
    }
    const idx = combinedPlansList.findIndex((p) =>
      p.isCarouselJoin && p.isJoined !== false &&
      p.activity_type === pendingJoinedGroup.type &&
      normalizeCity(p.city) === normalizeCity(pendingJoinedGroup.city));
    if (idx < 0) {
      if (hasCompletedFullFetch) { joinedGroupCityRef.current = null; onPendingJoinedGroupHandled?.(); } // not there: stop waiting
      return;
    }
    if (combinedPlansList[idx].creator_name === "...") return; // still the quick-render pass
    setFeedSourceList(swipeFeedList);
    setFeedStartIndex(idx);
    setFeedOpen(true);
    joinedGroupCityRef.current = null;
    onPendingJoinedGroupHandled?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingJoinedGroup, selectedCity, combinedPlansList, hasCompletedFullFetch]);

  // Keep an already-open swipe feed's cards patched with fresh data as background
  // enrichment (creator name/avatar, promo_video_url, join counts) streams in.
  // feedSourceList is a snapshot taken at click time — without this, a card tapped
  // during the brief "quick render" window (placeholder creator_name "...", no
  // video yet, before Phase 4 of fetchPlans finishes) stays stuck showing that
  // broken-looking placeholder (purple circle + "." for the rest of the viewing
  // session, even after the real data has loaded elsewhere in the app.
  // Merges by id in place — same order, same length — so the currently-scrolled
  // position never jumps or reshuffles, each card just quietly fills in.
  useEffect(() => {
    if (!feedOpen) return;
    setFeedSourceList((prev) => {
      const freshById = new Map(combinedPlansList.map((p) => [p.id, p]));
      let changed = false;
      const merged = prev.map((p) => {
        const fresh = freshById.get(p.id);
        if (fresh && fresh !== p) { changed = true; return fresh; }
        return p;
      });
      return changed ? merged : prev;
    });
  }, [combinedPlansList, feedOpen]);

  const handlePlanClick = async (plan: PlanActivity) => {
    // If it's a paid plan and user hasn't joined and is not the creator, show detail dialog
    if (plan.price_amount && !plan.isJoined && plan.user_id !== user?.id) {
      setPaidActivityDetail(plan);
      return;
    }

    // Open the same full-page swipeable feed used for the city carousel, seeded
    // to this plan and looping through every plan in the list (My Plans +
    // discovery) — matching the video-detail experience everywhere else in the
    // app instead of a small popup modal, and letting the user swipe past their
    // own joined plans into the rest of the feed instead of getting stuck.
    const idx = swipeFeedList.findIndex((p) => p.id === plan.id);
    setFeedSourceList(swipeFeedList);
    setFeedStartIndex(idx >= 0 ? idx : 0);
    setFeedOpen(true);
  };

  const handleBackFromChat = () => {
    setShowChatView(false);
    setShowCarouselChatView(false);
    setSelectedPlan(null);
    setSelectedCarouselActivity(null);
    fetchPlans();
  };

  const openCityPicker = () => {
    setCityAtPickerOpen(selectedCity ?? null);
    setIsCitySheetOpen(true);
  };

  const clearJoinedPlansCityFilter = () => {
    setJoinedPlansCityFilter(null);
    setIsCitySheetOpen(false);
  };

  const handleLeavePlan = async () => {
    if (!planToLeave || !user) return;
    try {
      let error: unknown;
      if (planToLeave.isCarouselJoin) {
        // Carousel join: no activity_id on the row — delete by type + city
        ({ error } = await supabase
          .from("activity_joins")
          .delete()
          .eq("user_id", user.id)
          .eq("activity_type", planToLeave.activity_type)
          .is("activity_id", null));
      } else {
        // Real plan join: delete by activity_id
        ({ error } = await supabase
          .from("activity_joins")
          .delete()
          .eq("activity_id", planToLeave.id)
          .eq("user_id", user.id));
      }
      if (error) throw error;
      console.log("[SET:handleLeavePlan] setActivities ← remove plan", planToLeave.id);
      console.trace("[SET:handleLeavePlan]");
      setActivities(prev => prev.filter(a => a.id !== planToLeave.id));
      setPlanToLeave(null);
      toast.success(t('plans.leftActivity'));
    } catch (err) {
      console.error("Error leaving plan:", err);
      toast.error(t('plans.failedToLeave'));
    }
  };

  /** Local patch for a background change on one of MY OWN plans — mirrors
   *  handleLeavePlan/handleDirectCityJoin's pattern. PlanOptionsMenu already
   *  writes background_id to the DB itself; this just keeps `activities`/
   *  `cityPlans` in sync without a realtime-triggered fetchPlans(), which
   *  would clear+refill both lists and jump the swipe feed to whatever plan
   *  ends up at the old scroll offset — the same class of bug the
   *  activity_joins "skip my own join" guard below exists to avoid. */
  const handleBackgroundChanged = useCallback((planId: string, backgroundId: string | null) => {
    setActivities(prev => prev.map(a => a.id === planId ? { ...a, background_id: backgroundId } : a));
    setCityPlans(prev => prev.map(p => p.id === planId ? { ...p, background_id: backgroundId } : p));
    // feedSourceList is a separate snapshot taken when the full-screen feed
    // opens (see setFeedSourceList call sites) — not re-derived from
    // activities/cityPlans on every render, so it needs its own patch too.
    setFeedSourceList(prev => prev.map(p => p.id === planId ? { ...p, background_id: backgroundId } : p));
  }, []);

  /** Local patch for deleting one of MY OWN plans — same reasoning as
   *  handleBackgroundChanged above. Without this, deleting a plan from the
   *  list view (which never wired an onDeleted at all) or the swipe feed
   *  left a ghost row on screen until something else happened to refetch,
   *  now that the realtime subscription skips refetching my own changes. */
  const handlePlanDeleted = useCallback((planId: string) => {
    setActivities(prev => prev.filter(a => a.id !== planId));
    setCityPlans(prev => prev.filter(p => p.id !== planId));
    setFeedSourceList(prev => prev.filter(p => p.id !== planId));
  }, []);

  /** Single-source-of-truth guard check.
   *  Calls the same RPC as the feed so the two can never disagree.
   *  Returns the active join for the given activity type, or null if the user
   *  has no non-expired join for that type. */
  const checkExistingJoin = async (activityType: string): Promise<MyActivePlan | null> => {
    if (!user) return null;
    const { data } = await (supabase as any).rpc('get_my_active_plans', { p_user_id: user.id }) as
      { data: MyActivePlan[] | null };
    // Last week's seat (still listed for a day after its event) does not count as joined for the coming one.
    const cutoff = joinCutoffIso(activityType);
    return (data ?? []).find(p => p.activity_type === activityType && (!p.expires_at || new Date(p.expires_at).toISOString() > cutoff)) ?? null;
  };

  // Returns an existing joined activity of the same type in a different city, or null.
  const getConflictingActivity = (activityType: string, targetCity: string): PlanActivity | null => {
    return activities.find(
      a => a.activity_type === activityType && a.city.toLowerCase() !== targetCity.toLowerCase()
    ) ?? null;
  };

  const handleSharePlan = (plan: PlanActivity, e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    // In-app share sheet (card preview, recent contacts, Instagram / Messages / Mail)
    // rather than the bare OS share sheet — see ShareEventSheet.
    setSharePlan(plan);
  };

  // findOrCreateOpenGroup and MAX_GROUP_CAPACITY are imported from @/lib/activityGroups.

  // Plans whose activity_type is in this set join immediately (no preview modal),
  // regardless of whether the plan was user-created or auto-generated.
  // A user-created dinner/drinks/brunch plan routes to handleDirectCityJoin, not the preview.
  // Non-carousel types (general, run, surf, etc.) show the preview modal first.
  const CAROUSEL_ACTIVITY_TYPES = new Set(['dinner', 'drinks', 'brunch']);

  const handleCityPlanClick = (plan: PlanActivity) => {
    if (!user) return;
    // Open the same full-screen swipe feed as "My City" — auto-generated plans
    // included. Previously auto-generated plans opened a small ActivityDetailsCard
    // modal here, which was inconsistent with the My City tab behaviour.
    const idx = combinedPlansList.findIndex((p) => p.id === plan.id);
    setFeedSourceList(swipeFeedList);
    setFeedStartIndex(idx >= 0 ? idx : 0);
    setFeedOpen(true);
  };

  const handleFriendPlanClick = (plan: PlanActivity) => {
    if (!user) return;
    const idx = friendPlans.findIndex((p) => p.id === plan.id);
    setFeedSourceList(friendPlans);
    setFeedStartIndex(idx >= 0 ? idx : 0);
    setFeedOpen(true);
  };

  const handleDirectCityJoin = async (plan: PlanActivity) => {
    if (!user) {
      return;
    }
    if (!plan.isJoined && plan.user_id !== user.id && !(await membershipAllows())) return;

    if (!plan.isJoined && plan.user_id !== user.id && !(await checkWomenOnlyGate(plan.audience, user.id))) {
      return;
    }
    if (!plan.isJoined && plan.user_id !== user.id && !(await checkFriendsOnlyGate(plan.audience, plan.user_id, user.id))) {
      return;
    }

    // Safety guard: never free-insert a paid plan.
    if (getPriceValue(plan.price_amount) > 0 && !plan.isJoined && plan.user_id !== user.id) {
      toast.error(t('plans.requiresPayment'));
      return;
    }

    // Block joining events that started on a PREVIOUS day.
    // Same-day events are always joinable (plans often default to midnight).
    if (plan.scheduled_for) {
      const scheduledDate = parseDbDate(plan.scheduled_for);
      const isSameDay = scheduledDate.toDateString() === new Date().toDateString();
      if (!isSameDay && scheduledDate < new Date()) {
        toast.error(t('plans.eventAlreadyStarted'));
        return;
      }
    }

    const targetGroup = await findOrCreateOpenGroup(plan.activity_type, plan.city, user.id);
    if (!targetGroup) {
      toast.error(t('plans.groupFull'));
      return;
    }
    if (targetGroup.id !== plan.id) {
      if ((targetGroup.group_number ?? 1) > (plan.group_number ?? 1)) {
        toast.info(t('plans.groupFullNewCreated'));
      } else {
        toast.info(t('plans.groupFullJoiningAnother'));
      }
    }
    const targetPlan: PlanActivity = targetGroup.id === plan.id
      ? plan
      : {
          id: targetGroup.id,
          user_id: targetGroup.user_id,
          activity_type: targetGroup.activity_type,
          city: targetGroup.city,
          scheduled_for: targetGroup.scheduled_for,
          is_active: true,
          note: targetGroup.note ?? null,
          group_number: targetGroup.group_number ?? null,
          is_auto_generated: targetGroup.is_auto_generated ?? null,
          creator_name: "Open Group",
          participant_count: 0,
          isJoined: false,
        };

    // Guard: same RPC as the feed — expired and orphaned joins never block here.
    {
      const existingJoin = await checkExistingJoin(targetPlan.activity_type);
      if (existingJoin) {
        if (normalizeCity(existingJoin.city) === normalizeCity(targetPlan.city)) {
          // Already in — open the plan they're actually in, never show the guard.
          // Carousel joins have no plan_id (activity_id is null on the join row), so
          // fall back to the synthetic card id "activities" actually uses for those —
          // without this, the lookup always missed and silently opened whatever plan
          // was just tapped (e.g. another city's card) instead of the user's own.
          const ownedPlanId = existingJoin.plan_id ?? `carousel-${existingJoin.activity_type}-${existingJoin.city}-${user.id}`;
          const ownedPlan = activities.find(a => a.id === ownedPlanId) ?? plan;
          setSelectedPlan(ownedPlan);
          setShowChatView(true);
        } else {
          setDuplicateActivityBlock({ activityType: targetPlan.activity_type, oldCity: existingJoin.city, newCity: targetPlan.city });
        }
        return;
      }
    }

    const insertPayload = {
      user_id: user.id,
      activity_id: targetPlan.id,
      activity_type: targetPlan.activity_type,
      city: targetPlan.city,
    };
    const { error } = await supabase
      .from("activity_joins")
      .insert(insertPayload);

    if (error) {
      console.error("[JOIN:handleDirectCityJoin] insert failed", { code: error.code, message: error.message, details: error.details, hint: (error as any).hint });
      if (error.message?.includes("WOMEN_ONLY_PLAN")) {
        toast.error("Hold on Tiger, this plan is only for women");
      } else if (error.message?.includes("FRIENDS_ONLY_PLAN")) {
        toast.error("This plan is only for the creator's friends");
      } else {
        toast.error(`Failed to join: ${error.message}`);
      }
      return;
    }

    // Notify creator (fire-and-forget)
    if (targetPlan.user_id && targetPlan.user_id !== user.id) {
      void (async () => {
        const { data: joinerProfile } = await supabase.from("profiles").select("name").eq("user_id", user.id).maybeSingle();
        const joinerName = joinerProfile?.name || "Someone";
        await supabase.functions.invoke("send-push-notification", {
          body: {
            to_user_id: targetPlan.user_id,
            title: "New shaker joined! 🎉",
            body: `${joinerName} just joined ${targetPlan.note?.trim() || "a plan"} in ${targetPlan.city}`,
          },
        });
      })();
    }

    const joinedPlan = { ...targetPlan, isJoined: true };
    console.log("[SET:handleDirectCityJoin] setActivities ← prepend joinedPlan if absent | setCityPlans ← remove plan", { planId: targetPlan.id, activity_type: targetPlan.activity_type, city: targetPlan.city });
    console.trace("[SET:handleDirectCityJoin]");
    setActivities(prev => prev.find(a => a.id === targetPlan.id) ? prev : [joinedPlan, ...prev]);
    setCityPlans(prev => prev.filter(p => p.id !== targetPlan.id));

    confetti({
      particleCount: 100,
      spread: 70,
      origin: { y: 0.6 },
      colors: ['#3b82f6', '#A78BFA', '#C4B5FD', '#FFD700', '#FF69B4'],
    });

    setSelectedPlan(joinedPlan);
    setShowChatView(true);
  };

  /**
   * In-feed join: same logic as handleConfirmJoinPreview but takes the plan as a
   * parameter, fires confetti, and does NOT navigate to chat — lets the feed stay open
   * and the card update its own joined state.
   * Returns { success: true } on join, { success: false } otherwise.
   */
  const handleFeedJoin = async (plan: PlanActivity): Promise<{ success: boolean }> => {
    if (!user) return { success: false };
    if (!plan.isJoined && plan.user_id !== user.id && !(await membershipAllows())) return { success: false };

    // Any standing city group (dinner/brunch, or a legacy drinks group that
    // already exists) opened from the swipe feed
    // get the same "Yes!/Hum!" confirm + join + celebration flow as the Home
    // carousel, instead of joining silently in place. This handler never
    // performs the insert for these itself — it just opens the prompt and
    // returns success:false so FeedCard doesn't prematurely flip to
    // "joined" before the user has actually confirmed.
    if (plan.isCarouselJoin && plan.is_auto_generated && !plan.isJoined) {
      setSwipeCarouselJoinPrompt(plan);
      return { success: false };
    }

    if (!plan.isJoined && plan.user_id !== user.id && !(await checkWomenOnlyGate(plan.audience, user.id))) {
      return { success: false };
    }
    if (!plan.isJoined && plan.user_id !== user.id && !(await checkFriendsOnlyGate(plan.audience, plan.user_id, user.id))) {
      return { success: false };
    }

    // Safety guard: never free-insert a paid plan.
    // The feed button should already call onPayForPlan for paid plans, but if
    // display logic misfires this is the definitive block.
    if (getPriceValue(plan.price_amount) > 0 && !plan.isJoined && plan.user_id !== user.id) {
      toast.error(t('plans.requiresPayment'));
      return { success: false };
    }

    if (plan.scheduled_for) {
      const scheduledDate = parseDbDate(plan.scheduled_for);
      const isSameDay = scheduledDate.toDateString() === new Date().toDateString();
      if (!isSameDay && scheduledDate < new Date()) {
        toast.error(t('plans.eventAlreadyStarted'));
        return { success: false };
      }
    }

    // User-created plans join their own plan.id directly.
    // Overflow grouping (findOrCreateOpenGroup) is only for auto-generated capacity-capped
    // activities. Routing a user-created plan through it can redirect the join to a different
    // activity_id, causing an RLS mismatch when the user later tries to send a message.
    // Discovery-carousel cards (isCarouselJoin) are ALSO synthetic — their id is a
    // fake string like "carousel-drinks-Doha-xyz", not a real activity_id UUID —
    // so they must be excluded here too, or the insert below fails silently with
    // an invalid-UUID error and the join button appears to do nothing.
    if (!plan.is_auto_generated && !plan.isCarouselJoin) {
      // For user-created plans, check membership scoped to THIS plan.id only.
      // A type-scoped check would wrongly block joining a second different plan
      // of the same activity_type in the same city.
      const { count: alreadyJoinedCount } = await supabase
        .from("activity_joins")
        .select("*", { count: "exact", head: true })
        .eq("activity_id", plan.id)
        .eq("user_id", user.id);

      if ((alreadyJoinedCount ?? 0) > 0) {
        toast.info(t('plans.alreadyJoined'));
        return { success: true };
      }

      const { error } = await supabase.from("activity_joins").insert({
        user_id: user.id,
        activity_id: plan.id,
        activity_type: plan.activity_type,
        city: plan.city,
      });

      if (error) {
        console.error("[JOIN:handleFeedJoin] insert failed (user-created)", { code: error.code, message: error.message, details: error.details, hint: error.hint });
        if (error.message?.includes("WOMEN_ONLY_PLAN")) {
          toast.error("Hold on Tiger, this plan is only for women");
        } else if (error.message?.includes("FRIENDS_ONLY_PLAN")) {
          toast.error("This plan is only for the creator's friends");
        } else {
          toast.error(`Failed to join: ${error.message}`);
        }
        return { success: false };
      }

      if (plan.user_id && plan.user_id !== user.id) {
        void (async () => {
          const { data: joinerProfile } = await supabase.from("profiles").select("name").eq("user_id", user.id).maybeSingle();
          const joinerName = joinerProfile?.name || "Someone";
          await supabase.functions.invoke("send-push-notification", {
            body: {
              to_user_id: plan.user_id,
              title: "New shaker joined! 🎉",
              body: `${joinerName} just joined ${plan.note?.trim() || "a plan"} in ${plan.city}`,
            },
          });
        })();
      }

      const joinedPlan = { ...plan, isJoined: true };
      console.log("[SET:handleFeedJoin:user-created] setActivities ← prepend joinedPlan if absent | setCityPlans ← mark isJoined in-place", { planId: plan.id, activity_type: plan.activity_type, city: plan.city });
      console.trace("[SET:handleFeedJoin:user-created]");
      setActivities(prev => prev.find(a => a.id === plan.id) ? prev : [joinedPlan, ...prev]);
      setCityPlans(prev => prev.map(p => p.id === plan.id ? { ...p, isJoined: true } : p));

      confetti({
        particleCount: 100,
        spread: 70,
        origin: { y: 0.6 },
        colors: ['#3b82f6', '#A78BFA', '#C4B5FD', '#FFD700', '#FF69B4'],
      });

      return { success: true };
    }

    // Auto-generated plans: use overflow grouping so users are clustered into
    // capacity-capped slots across multiple groups of the same activity type.
    const targetGroup = await findOrCreateOpenGroup(plan.activity_type, plan.city, user.id);
    if (!targetGroup) {
      toast.error(t('plans.groupFull'));
      return { success: false };
    }

    const targetPlan: PlanActivity = targetGroup.id === plan.id
      ? plan
      : {
          id: targetGroup.id,
          user_id: targetGroup.user_id,
          activity_type: targetGroup.activity_type,
          city: targetGroup.city,
          scheduled_for: targetGroup.scheduled_for,
          is_active: true,
          note: targetGroup.note ?? null,
          group_number: targetGroup.group_number ?? null,
          is_auto_generated: targetGroup.is_auto_generated ?? null,
          creator_name: "Open Group",
          participant_count: 0,
          isJoined: false,
        };

    const existingJoin = await checkExistingJoin(targetPlan.activity_type);
    if (existingJoin) {
      if (normalizeCity(existingJoin.city) === normalizeCity(targetPlan.city)) {
        toast.info(t('plans.alreadyJoined'));
        return { success: true }; // already joined — treat as success so button flips
      } else {
        setDuplicateActivityBlock({ activityType: targetPlan.activity_type, oldCity: existingJoin.city, newCity: targetPlan.city });
        return { success: false };
      }
    }

    const { error } = await supabase.from("activity_joins").insert({
      user_id: user.id,
      activity_id: targetPlan.id,
      activity_type: targetPlan.activity_type,
      city: targetPlan.city,
    });

    if (error) {
      console.error("[JOIN:handleFeedJoin] insert failed", error);
      if (error.message?.includes("WOMEN_ONLY_PLAN")) {
        toast.error("Hold on Tiger, this plan is only for women");
      } else if (error.message?.includes("FRIENDS_ONLY_PLAN")) {
        toast.error("This plan is only for the creator's friends");
      } else {
        toast.error(`Failed to join: ${error.message}`);
      }
      return { success: false };
    }

    // Notify creator (fire-and-forget)
    if (targetPlan.user_id && targetPlan.user_id !== user.id) {
      void (async () => {
        const { data: joinerProfile } = await supabase.from("profiles").select("name").eq("user_id", user.id).maybeSingle();
        const joinerName = joinerProfile?.name || "Someone";
        await supabase.functions.invoke("send-push-notification", {
          body: {
            to_user_id: targetPlan.user_id,
            title: "New shaker joined! 🎉",
            body: `${joinerName} just joined ${targetPlan.note?.trim() || "a plan"} in ${targetPlan.city}`,
          },
        });
      })();
    }

    const joinedPlan = { ...targetPlan, isJoined: true };
    console.log("[SET:handleFeedJoin:auto-generated] setActivities ← prepend joinedPlan if absent | setCityPlans ← mark isJoined in-place", { planId: targetPlan.id, activity_type: targetPlan.activity_type, city: targetPlan.city });
    console.trace("[SET:handleFeedJoin:auto-generated]");
    setActivities(prev => prev.find(a => a.id === targetPlan.id) ? prev : [joinedPlan, ...prev]);
    setCityPlans(prev => prev.map(p => p.id === targetPlan.id ? { ...p, isJoined: true } : p));

    confetti({
      particleCount: 100,
      spread: 70,
      origin: { y: 0.6 },
      colors: ['#3b82f6', '#A78BFA', '#C4B5FD', '#FFD700', '#FF69B4'],
    });

    return { success: true };
  };

  const handleConfirmJoinPreview = async () => {
    if (!planPreview || !user) {
      return;
    }
    const plan = planPreview;
    setPlanPreview(null);
    if (!plan.isJoined && plan.user_id !== user.id && !(await membershipAllows())) return;

    if (!plan.isJoined && plan.user_id !== user.id && !(await checkWomenOnlyGate(plan.audience, user.id))) {
      return;
    }
    if (!plan.isJoined && plan.user_id !== user.id && !(await checkFriendsOnlyGate(plan.audience, plan.user_id, user.id))) {
      return;
    }

    // Safety guard: never free-insert a paid plan.
    if (getPriceValue(plan.price_amount) > 0 && !plan.isJoined && plan.user_id !== user.id) {
      toast.error(t('plans.requiresPayment'));
      return;
    }

    // Block joining events that started on a PREVIOUS day.
    // Same-day events are always joinable (plans often default to midnight).
    if (plan.scheduled_for) {
      const scheduledDate = parseDbDate(plan.scheduled_for);
      const isSameDay = scheduledDate.toDateString() === new Date().toDateString();
      if (!isSameDay && scheduledDate < new Date()) {
        toast.error(t('plans.eventAlreadyStarted'));
        return;
      }
    }

    const targetGroup = await findOrCreateOpenGroup(plan.activity_type, plan.city, user.id);
    if (!targetGroup) {
      toast.error(t('plans.groupFull'));
      return;
    }
    if (targetGroup.id !== plan.id) {
      if ((targetGroup.group_number ?? 1) > (plan.group_number ?? 1)) {
        toast.info(t('plans.groupFullNewCreated'));
      } else {
        toast.info(t('plans.groupFullJoiningAnother'));
      }
    }
    const targetPlan: PlanActivity = targetGroup.id === plan.id
      ? plan
      : {
          id: targetGroup.id,
          user_id: targetGroup.user_id,
          activity_type: targetGroup.activity_type,
          city: targetGroup.city,
          scheduled_for: targetGroup.scheduled_for,
          is_active: true,
          note: targetGroup.note ?? null,
          group_number: targetGroup.group_number ?? null,
          is_auto_generated: targetGroup.is_auto_generated ?? null,
          creator_name: "Open Group",
          participant_count: 0,
          isJoined: false,
        };

    // Guard: same RPC as the feed — expired and orphaned joins never block here.
    {
      const existingJoin = await checkExistingJoin(targetPlan.activity_type);
      if (existingJoin) {
        if (normalizeCity(existingJoin.city) === normalizeCity(targetPlan.city)) {
          // Already in — open the plan they're actually in, never show the guard.
          // Carousel joins have no plan_id (activity_id is null on the join row), so
          // fall back to the synthetic card id "activities" actually uses for those —
          // without this, the lookup always missed and silently opened whatever plan
          // was just tapped (e.g. another city's card) instead of the user's own.
          const ownedPlanId = existingJoin.plan_id ?? `carousel-${existingJoin.activity_type}-${existingJoin.city}-${user.id}`;
          const ownedPlan = activities.find(a => a.id === ownedPlanId) ?? plan;
          setSelectedPlan(ownedPlan);
          setShowChatView(true);
        } else {
          setDuplicateActivityBlock({ activityType: targetPlan.activity_type, oldCity: existingJoin.city, newCity: targetPlan.city });
        }
        return;
      }
    }

    const insertPayload = {
      user_id: user.id,
      activity_id: targetPlan.id,
      activity_type: targetPlan.activity_type,
      city: targetPlan.city,
    };
    const { error } = await supabase
      .from("activity_joins")
      .insert(insertPayload);

    if (error) {
      console.error("[JOIN:handleConfirmJoinPreview] insert failed", { code: error.code, message: error.message, details: error.details, hint: (error as any).hint });
      if (error.message?.includes("WOMEN_ONLY_PLAN")) {
        toast.error("Hold on Tiger, this plan is only for women");
      } else if (error.message?.includes("FRIENDS_ONLY_PLAN")) {
        toast.error("This plan is only for the creator's friends");
      } else {
        toast.error(`Failed to join: ${error.message}`);
      }
      return;
    }

    // Notify creator (fire-and-forget)
    if (targetPlan.user_id && targetPlan.user_id !== user.id) {
      void (async () => {
        const { data: joinerProfile } = await supabase.from("profiles").select("name").eq("user_id", user.id).maybeSingle();
        const joinerName = joinerProfile?.name || "Someone";
        await supabase.functions.invoke("send-push-notification", {
          body: {
            to_user_id: targetPlan.user_id,
            title: "New shaker joined! 🎉",
            body: `${joinerName} just joined ${targetPlan.note?.trim() || "a plan"} in ${targetPlan.city}`,
          },
        });
      })();
    }

    const joinedPlan = { ...targetPlan, isJoined: true };
    console.log("[SET:handleConfirmJoinPreview] setActivities ← prepend joinedPlan if absent | setCityPlans ← remove plan", { planId: targetPlan.id, activity_type: targetPlan.activity_type, city: targetPlan.city });
    console.trace("[SET:handleConfirmJoinPreview]");
    setActivities(prev => prev.find(a => a.id === targetPlan.id) ? prev : [joinedPlan, ...prev]);
    setCityPlans(prev => prev.filter(p => p.id !== targetPlan.id));

    confetti({
      particleCount: 100,
      spread: 70,
      origin: { y: 0.6 },
      colors: ['#3b82f6', '#A78BFA', '#C4B5FD', '#FFD700', '#FF69B4'],
    });

    setSelectedPlan(joinedPlan);
    setShowChatView(true);
  };

  // Show full-page chat when a plan is selected.
  // is_auto_generated plans (dinner/brunch clusters) use GroupChatView — it has
  // venue, attendee count, and the X/7 capacity pill.
  // User-created plans (is_auto_generated false/null) keep PlanGroupChatView.
  if (selectedPlan && showChatView) {
    if (selectedPlan.is_auto_generated) {
      return (
        <GroupChatView
          activityType={selectedPlan.activity_type}
          city={selectedPlan.city}
          onBack={handleBackFromChat}
          attendeeCount={selectedPlan.participant_count || 1}
          eventDate={selectedPlan.scheduled_for}
          activityId={selectedPlan.id}
        />
      );
    }
    return (
      <PlanGroupChatView
        activity={{
          ...selectedPlan,
          note: selectedPlan.note,
          created_at: selectedPlan.scheduled_for,
          updated_at: selectedPlan.scheduled_for,
          promo_video_url: selectedPlan.promo_video_url ?? null,
          promo_image_url: selectedPlan.promo_image_url ?? null,
          promo_image_urls: selectedPlan.promo_image_urls ?? [],
        }}
        onBack={handleBackFromChat}
      />
    );
  }

  // Show full-page GroupChatView when a carousel activity is selected
  if (selectedCarouselActivity && showCarouselChatView) {
    return (
      <GroupChatView
        activityType={selectedCarouselActivity.activity_type}
        city={selectedCarouselActivity.city}
        onBack={handleBackFromChat}
        attendeeCount={selectedCarouselActivity.participant_count || 1}
        eventDate={selectedCarouselActivity.scheduled_for}
        activityId={selectedCarouselActivity.realActivityId ?? null}
      />
    );
  }

  return (
    <div className="flex flex-col h-full relative bg-white dark:bg-white">
      {/* ── Header ────────────────────────────────────────────────────────── */}
      {/* In list mode: normal flow with border. In feed mode: absolute overlay with gradient. */}
      <div className="flex flex-col px-4 py-3 gap-2 shrink-0 border-b border-neutral-200 bg-white dark:bg-white dark:border-neutral-200">
        {/* Title */}
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-display font-bold text-gray-900 dark:text-gray-900">
            {t('plans.myPlans')}
          </h2>
          <div className="flex items-center rounded-full border border-gray-200 bg-gray-50 p-0.5">
            <button
              type="button"
              onClick={() => setTabView('scroll')}
              aria-label={t('plans.scrollView', 'Scroll view')}
              className={cn(
                "flex items-center justify-center w-7 h-7 rounded-full transition-all",
                tabView === 'scroll' ? "bg-white shadow-sm text-gray-900" : "text-gray-400"
              )}
            >
              <ScrollIcon className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setTabView('list')}
              aria-label={t('plans.listView', 'List view')}
              className={cn(
                "flex items-center justify-center w-7 h-7 rounded-full transition-all",
                tabView === 'list' ? "bg-white shadow-sm text-gray-900" : "text-gray-400"
              )}
            >
              <ListIcon className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setTabView('map')}
              aria-label={t('plans.mapView', 'Map view')}
              className={cn(
                "flex items-center justify-center w-7 h-7 rounded-full transition-all",
                tabView === 'map' ? "bg-white shadow-sm text-gray-900" : "text-gray-400"
              )}
            >
              <MapIcon className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* My City / All Cities / Friends filter chips — horizontally scrollable
            so it never visually breaks regardless of how long a locale's
            translations run (e.g. Spanish "Todas las ciudades"). */}
        <div className="flex items-center gap-2 overflow-x-auto whitespace-nowrap -mx-4 px-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <button
            type="button"
            onClick={() => { setShowAllCities(false); setShowFriendsOnly(false); }}
            className={cn(
              "shrink-0 px-3 py-1 rounded-full text-xs font-semibold transition-all border",
              !showAllCities && !showFriendsOnly
                ? "bg-gray-200 text-gray-900 border-gray-300"
                : "bg-transparent text-gray-500 border-gray-200 hover:border-gray-400"
            )}
          >
            📍 {t('plans.myCity')}
          </button>
          <button
            type="button"
            onClick={() => { setShowAllCities(true); setShowFriendsOnly(false); }}
            className={cn(
              "shrink-0 px-3 py-1 rounded-full text-xs font-semibold transition-all border",
              showAllCities && !showFriendsOnly
                ? "bg-gray-200 text-gray-900 border-gray-300"
                : "bg-transparent text-gray-500 border-gray-200 hover:border-gray-400"
            )}
          >
            🌍 {t('common.allCities')}
          </button>
          <button
            type="button"
            onClick={() => setShowFriendsOnly(true)}
            className={cn(
              "shrink-0 px-3 py-1 rounded-full text-xs font-semibold transition-all border",
              showFriendsOnly
                ? "bg-gray-200 text-gray-900 border-gray-300"
                : "bg-transparent text-gray-500 border-gray-200 hover:border-gray-400"
            )}
          >
            🤝 {t('plans.friends', 'Friends')}
          </button>
        </div>
      </div>

      <FriendsImportDialog open={showFriendsImportDialog} onOpenChange={setShowFriendsImportDialog} />

      <CityPickerModal
        open={isCitySheetOpen}
        onOpenChange={setIsCitySheetOpen}
        title={t("plans.chooseYourCity", "Choose your city")}
      >
        <button
          type="button"
          onClick={clearJoinedPlansCityFilter}
          className="w-full mb-3 rounded-xl px-3 py-2 text-left text-sm text-white font-medium transition-colors hover:opacity-90"
          style={plansSettlingGradientStyle}
        >
          {t("common.allCities")}
        </button>
        <CitySelector
          variant="picker"
          autoFocusSearch={isCitySheetOpen}
          onPickerClose={() => setIsCitySheetOpen(false)}
        />
      </CityPickerModal>

      <div className="flex-1 flex flex-col min-h-0" {...tabSwipeHandlers}>
      {showFriendsOnly && tabView !== 'scroll' ? (
        <div className="flex-1 overflow-y-auto px-4 pt-4 pb-32 space-y-3 bg-white dark:bg-white min-h-0">
          {isFriendPlansLoading ? (
            <div className="flex items-center justify-center h-40">
              <LoadingSpinner size="lg" />
            </div>
          ) : friends.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-64 text-center gap-3 px-6">
              <p className="text-sm text-gray-500">
                {t('plans.noFriendsYet', "You haven't added any friends yet.")}
              </p>
              <button
                type="button"
                onClick={() => setShowFriendsImportDialog(true)}
                className="px-4 py-2 rounded-full text-sm font-semibold text-white"
                style={plansSettlingGradientStyle}
              >
                {t('plans.addFriends', 'Add friends')}
              </button>
            </div>
          ) : friendPlans.length === 0 ? (
            <>
              <div className="flex items-center justify-center h-40 text-center px-6">
                <p className="text-sm text-gray-500">
                  {t('plans.noFriendPlans', "None of your friends have an upcoming plan right now.")}
                </p>
              </div>
            <button
              type="button"
              onClick={() => setShowFriendsImportDialog(true)}
              className="w-full flex items-center justify-center gap-2 p-4 rounded-xl border border-dashed border-gray-300 bg-gray-50 hover:bg-gray-100 text-gray-900 text-sm font-semibold transition-colors"
            >
              <Plus className="w-4 h-4" />
              {t('plans.addFriends', 'Add friends')}
            </button>
            </>
          ) : (
            <>
            {friendPlans.map((plan) => (
              <SwipeableCard
                key={plan.id}
                canDelete={false}
                onDelete={() => {}}
                onClick={() => handleFriendPlanClick(plan)}
                className="w-full text-left p-4 rounded-xl border border-gray-200 bg-gray-50 hover:bg-gray-100 dark:bg-gray-50 dark:border-gray-200 dark:hover:bg-gray-100 cursor-pointer transition-colors"
                style={{}}
              >
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-full overflow-hidden bg-gray-100 shrink-0 flex items-center justify-center">
                    {plan.creator_avatar ? (
                      <img src={plan.creator_avatar} alt={plan.creator_name || "Friend"} className="w-full h-full object-cover" />
                    ) : (
                      <span className="text-base font-bold text-gray-500">
                        {plan.creator_name?.charAt(0)?.toUpperCase() || "?"}
                      </span>
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <h3 className="font-semibold text-gray-900 text-sm">
                        {plan.note || getActivityLabel(plan.activity_type)}
                      </h3>
                      {plan.price_amount && (
                        <span className="text-xs bg-green-50 text-green-700 border border-green-200 font-semibold px-2 py-0.5 rounded-full">
                          {plan.price_amount}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1 mt-0.5 flex-wrap">
                      <span className="text-xs font-medium text-primary">{plan.city}</span>
                      <span className="text-xs text-gray-400">·</span>
                      <span className="text-xs text-gray-500">{plan.creator_name || "Friend"}</span>
                    </div>
                    <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                      <Calendar className="w-3 h-3 text-gray-400 shrink-0" />
                      <span className="text-xs text-gray-500">
                        {plan.scheduled_for ? (() => {
                          const d = parseDbDate(plan.scheduled_for);
                          const timeStr = getActivityTimeString(plan.activity_type, plan.is_auto_generated, d, (dt) => format(dt, "h:mm a"));
                          return timeStr ? `${format(d, "EEE, d MMM")} · ${timeStr}` : format(d, "EEE, d MMM");
                        })() : t('common.today')}
                      </span>
                    </div>
                  </div>
                </div>
              </SwipeableCard>
            ))}
            <button
              type="button"
              onClick={() => setShowFriendsImportDialog(true)}
              className="w-full flex items-center justify-center gap-2 p-4 rounded-xl border border-dashed border-gray-300 bg-gray-50 hover:bg-gray-100 text-gray-900 text-sm font-semibold transition-colors"
            >
              <Plus className="w-4 h-4" />
              {t('plans.addFriends', 'Add friends')}
            </button>
            </>
          )}
        </div>
      ) : tabView === 'scroll' && showFriendsOnly ? (
        <div className="flex-1 min-h-0 relative">
          {isFriendPlansLoading ? (
            <div className="flex items-center justify-center h-full bg-white">
              <LoadingSpinner size="lg" />
            </div>
          ) : friendPlans.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-center gap-3 px-6 bg-white">
              <p className="text-sm text-gray-500">
                {friends.length === 0
                  ? t('plans.noFriendsYet', "You haven't added any friends yet.")
                  : t('plans.noFriendPlans', "None of your friends have an upcoming plan right now.")}
              </p>
              <button
                type="button"
                onClick={() => setShowFriendsImportDialog(true)}
                className="px-4 py-2 rounded-full text-sm font-semibold text-white"
                style={plansSettlingGradientStyle}
              >
                {t('plans.addFriends', 'Add friends')}
              </button>
            </div>
          ) : (
            <PlanSwipeFeed
              plans={friendPlans}
              startIndex={0}
              myCity={selectedCity}
              inline
              onClose={() => setTabView('list')}
              onJoinInPlace={(plan) => handleFeedJoin(plan as PlanActivity)}
              onPayForPlan={(plan) => setPaidActivityDetail(plan as PlanActivity)}
              onEnterChat={(plan) => {
                const p = plan as PlanActivity;
                if (p.isCarouselJoin) {
                  setSelectedCarouselActivity(p);
                  setShowCarouselChatView(true);
                } else {
                  setSelectedPlan(p);
                  setShowChatView(true);
                }
              }}
              onViewProfile={(userId, userName, avatarUrl) => {
                setSelectedUserProfile({ userId, userName, avatarUrl });
              }}
              onPlanDeleted={handlePlanDeleted}
              onPlanBackgroundChanged={handleBackgroundChanged}
            />
          )}
        </div>
      ) : tabView === 'scroll' ? (
        <div className="flex-1 min-h-0 relative">
          {isLoading || awaitingPendingPlan || !!pendingNewPlanId || (!hasCompletedFullFetch && swipeFeedList.length === 0) ? (
            <div className="flex items-center justify-center h-full bg-white">
              <LoadingSpinner size="lg" />
            </div>
          ) : swipeFeedList.length === 0 ? (
            <PlansEmptyState onJoinActivity={onJoinActivity ?? (() => {})} />
          ) : (
            <PlanSwipeFeed
              plans={swipeFeedList}
              startIndex={0}
              myCity={selectedCity}
              inline
              showDiscover={!showAllCities}
              onProposePlan={handleCreatePlan}
              autoDiscover={!!pendingDiscover}
              onAutoDiscoverHandled={onPendingDiscoverHandled}
              onClose={() => setTabView('list')}
              onJoinInPlace={(plan) => handleFeedJoin(plan as PlanActivity)}
              onPayForPlan={(plan) => setPaidActivityDetail(plan as PlanActivity)}
              onEnterChat={(plan) => {
                const p = plan as PlanActivity;
                if (p.isCarouselJoin) {
                  setSelectedCarouselActivity(p);
                  setShowCarouselChatView(true);
                } else {
                  setSelectedPlan(p);
                  setShowChatView(true);
                }
              }}
              onViewProfile={(userId, userName, avatarUrl) => {
                setSelectedUserProfile({ userId, userName, avatarUrl });
              }}
              onPlanDeleted={handlePlanDeleted}
              onPlanBackgroundChanged={handleBackgroundChanged}
            />
          )}
        </div>
      ) : tabView === 'map' ? (
        // The bottom bar floats over the page: leave its height free so the map's own buttons ("Center on ...") stay visible.
        <div className="flex-1 min-h-0 px-4 pt-4 pb-[calc(6.5rem+env(safe-area-inset-bottom,0px))]">
          <WorldMap
            activities={combinedPlansList}
            onActivityClick={(a) => {
              const plan = a as unknown as PlanActivity;
              // Match exactly how the corresponding list row would route this
              // plan: "My Plans" entries (joined/owned) go through the paid-gate
              // check, city-discovery entries always open the swipe feed.
              const isMyPlan = activities.some((p) => p.id === plan.id);
              if (isMyPlan) {
                handlePlanClick(plan);
              } else {
                handleCityPlanClick(plan);
              }
            }}
            initialCity={selectedCity ?? undefined}
          />
        </div>
      ) : (
      <div className="flex-1 overflow-y-auto px-4 pt-4 pb-32 space-y-3 bg-white dark:bg-white min-h-0">
        {isLoading || awaitingPendingPlan || !!pendingNewPlanId || (!hasCompletedFullFetch && activities.length === 0 && cityPlans.length === 0) ? (
          <div className="flex items-center justify-center h-40">
            <LoadingSpinner size="lg" />
          </div>
        ) : activities.length === 0 && listCityPlans.length === 0 ? (
          <PlansEmptyState onJoinActivity={onJoinActivity ?? (() => {})} />
        ) : (
          <>
            {!isLoadingFriends && friends.length < 3 && !inviteNudgeHidden && (
              <div className="relative rounded-xl border border-gray-200 bg-white p-4 pr-9 shadow-sm">
                <button type="button" onClick={hideInviteNudge} aria-label={t('common.close', 'Close')} className="absolute right-2.5 top-2.5 text-gray-400 hover:text-gray-600">
                  <X className="w-4 h-4" />
                </button>
                <p className="text-sm font-bold text-gray-900">{t('plans.inviteNudgeTitle', 'Plans are better with your people')}</p>
                <p className="mt-0.5 text-xs text-gray-500">{t('plans.inviteNudgeBody', 'See who from your contacts is on SHAKE and invite the rest by WhatsApp, text or email.')}</p>
                <button
                  type="button"
                  onClick={() => setShowFriendsImportDialog(true)}
                  className="mt-3 rounded-full bg-gray-900 px-4 py-2 text-xs font-semibold text-white"
                >
                  {t('plans.inviteNudgeCta', 'Invite friends')}
                </button>
              </div>
            )}
            {/* Joined / own plans */}
            {activities.map((plan) => (
              <SwipeableCard
                key={plan.id}
                canDelete={false}
                onDelete={() => {}}
                canLeave={!!plan.isJoined && (plan.isCarouselJoin || plan.user_id !== user?.id)}
                onLeave={() => setPlanToLeave(plan)}
                onClick={() => handlePlanClick(plan)}
                className="w-full text-left p-4 space-y-3 rounded-xl border border-gray-200 bg-gray-50 hover:bg-gray-100 dark:bg-gray-50 dark:border-gray-200 dark:hover:bg-gray-100 cursor-pointer transition-colors"
                style={{}}
              >
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-full overflow-hidden bg-gray-100 shrink-0 flex items-center justify-center">
                    {plan.promo_video_url ? (
                      <video src={plan.promo_video_url} autoPlay muted loop playsInline className="w-full h-full object-cover" />
                    ) : plan.promo_image_url ? (
                      <img src={plan.promo_image_url} alt={plan.note || plan.activity_type} className="w-full h-full object-cover" />
                    ) : isStandardActivity(plan.activity_type) ? (
                      getActivityIcon(plan.activity_type) ? (
                        <LivingActivityIcon activityType={plan.activity_type} src={getActivityIcon(plan.activity_type)!} alt={plan.activity_type} className="w-full h-full object-cover" />
                      ) : (
                        <span className="text-xl">{getActivityEmoji(plan.activity_type)}</span>
                      )
                    ) : plan.creator_avatar ? (
                      <img src={plan.creator_avatar} alt={plan.creator_name || "Creator"} className="w-full h-full object-cover" />
                    ) : (
                      <span className="text-base font-bold text-gray-500">
                        {plan.creator_name?.charAt(0)?.toUpperCase() || "?"}
                      </span>
                    )}
                  </div>
                  <div className="flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="font-semibold text-gray-900">
                        {plan.isCarouselJoin
                          ? getActivityLabel(plan.activity_type)
                          : (plan.note?.trim() || (plan.is_quick_post ? "" : getActivityLabel(plan.activity_type)))}
                      </h3>
                      {plan.isJoined && (
                        !plan.is_auto_generated && plan.user_id === user?.id ? (
                          <span className="text-xs bg-blue-50 text-blue-700 border border-blue-200 px-1.5 py-0.5 rounded-full">
                            {t('plans.yourPlan')}
                          </span>
                        ) : (
                          <span className="text-xs bg-green-50 text-green-600 border border-green-200 px-1.5 py-0.5 rounded-full">
                            {t('common.joined')} ✓
                          </span>
                        )
                      )}
                      {isSoon(plan.scheduled_for) && (
                        <span className="text-xs font-semibold px-1.5 py-0.5 rounded-full bg-red-50 text-red-600 border border-red-200">
                          🔴 {t('plans.soon')}
                        </span>
                      )}
                      {/* Price badge for paid activities */}
                      {plan.price_amount && !plan.isCarouselJoin && (
                        <span className="text-xs bg-green-50 text-green-700 border border-green-200 font-semibold px-2 py-0.5 rounded-full flex items-center gap-1">
                          {plan.price_amount}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1 mt-0.5">
                      <span className="text-xs text-gray-600">{plan.city}</span>
                      {!plan.isCarouselJoin && !plan.is_auto_generated && (
                        <span className="text-xs text-gray-500">
                          • {t('common.by')}{' '}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedUserProfile({
                                userId: plan.user_id,
                                userName: plan.creator_name || null,
                                avatarUrl: plan.creator_avatar || null,
                              });
                            }}
                            className="underline hover:text-gray-700 transition-colors"
                          >
                            {plan.creator_name || "Anonymous"}
                          </button>
                        </span>
                      )}
                      {plan.cohosts && plan.cohosts.length > 0 && (
                        <PlanAvatarStack
                          creatorAvatarUrl={plan.creator_avatar}
                          creatorName={plan.creator_name}
                          cohosts={plan.cohosts}
                          size={16}
                          ringClassName="ring-1 ring-white"
                        />
                      )}
                    </div>

                    <div className="flex items-center gap-2 mt-1">
                      <Calendar className="w-3.5 h-3.5 text-gray-600" />
                      {!plan.scheduled_for ? (
                        <span className="text-xs text-gray-500">{t('common.today')}</span>
                      ) : isToday(parseDbDate(plan.scheduled_for)) ? (
                        <span className="text-xs bg-amber-50 text-amber-700 border border-amber-200 font-semibold px-2 py-0.5 rounded-full animate-pulse">
                          {t('common.today')}
                        </span>
                      ) : isTomorrow(parseDbDate(plan.scheduled_for)) ? (
                        <span className="text-xs bg-gray-100 text-gray-700 border border-gray-200 font-semibold px-2 py-0.5 rounded-full">
                          {t('common.tomorrow')}
                        </span>
                      ) : (
                        <span className="text-sm text-gray-600">
                          {format(parseDbDate(plan.scheduled_for), "EEE, d MMM")}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Action buttons */}
                  <div className="flex items-center gap-2">
                    {!plan.is_auto_generated && plan.user_id === user?.id ? (
                      /* Owner: plan options (edit / background / delete) instead of a report flag */
                      <PlanOptionsMenu
                        activity={plan}
                        isCreator
                        otherParticipantsCount={plan.participant_count ?? 0}
                        isPaidPlan={getPriceValue(plan.price_amount) > 0}
                        onDeleted={() => handlePlanDeleted(plan.id)}
                        onBackgroundChange={(bg) => handleBackgroundChanged(plan.id, bg)}
                        triggerClassName="p-2 rounded-full hover:bg-gray-100 transition-colors"
                        iconClassName="w-4 h-4 text-gray-500"
                      />
                    ) : (
                      /* Report button (only for non-owners on custom activities) */
                      user && plan.user_id !== user.id && !isStandardActivity(plan.activity_type) && (
                        <ReportContentButton contentId={plan.id} contentType="post" iconOnly />
                      )
                    )}
                    <button
                      type="button"
                      onClick={(e) => handleSharePlan(plan, e)}
                      className="flex flex-col items-center gap-0.5 px-3 py-1.5 rounded-full bg-gray-100 hover:bg-gray-200 transition-all border border-gray-200"
                      title={t('plans.inviteFriend')}
                      aria-label={t('plans.inviteFriend')}
                    >
                      <Send className="w-4 h-4 text-gray-500" />
                      <span className="text-[10px] text-gray-400 leading-none whitespace-nowrap">{t('plans.inviteFriend')}</span>
                    </button>
                  </div>
                </div>

                {/* Show participant count if someone joined */}
                {plan.participant_count > 0 && (
                  <div className="flex items-center gap-1.5 mt-2">
                    <span className="text-sm text-gray-600">+{plan.participant_count} {t('common.joined').toLowerCase()}</span>
                  </div>
                )}
              </SwipeableCard>
            ))}

            {/* City discovery plans — other users' plans in selectedCity.
                No section header here anymore: it used to repeat "Todas las
                ciudades", which the toggle above already says. */}
            {listCityPlans.length > 0 && (
              <>
                {listCityPlans.filter(p => !activities.some(a => a.id === p.id)).map((plan) => (
                  <SwipeableCard
                    key={plan.id}
                    canDelete={false}
                    onDelete={() => {}}
                    onClick={() => handleCityPlanClick(plan)}
                    className="w-full text-left p-4 rounded-xl border border-gray-200 bg-gray-50 hover:bg-gray-100 dark:bg-gray-50 dark:border-gray-200 dark:hover:bg-gray-100 cursor-pointer transition-colors"
                    style={{}}
                  >
                    <div className="flex items-start gap-3">
                      {/* Activity icon for standard types, creator avatar for custom plans */}
                      <div className="w-10 h-10 rounded-full overflow-hidden bg-gray-100 shrink-0 flex items-center justify-center">
                        {plan.promo_video_url ? (
                          <video src={plan.promo_video_url} autoPlay muted loop playsInline className="w-full h-full object-cover" />
                        ) : plan.promo_image_url ? (
                          <img src={plan.promo_image_url} alt={plan.note || plan.activity_type} className="w-full h-full object-cover" />
                        ) : isStandardActivity(plan.activity_type) ? (
                          getActivityIcon(plan.activity_type) ? (
                            <LivingActivityIcon activityType={plan.activity_type} src={getActivityIcon(plan.activity_type)!} alt={plan.activity_type} className="w-full h-full object-cover" />
                          ) : (
                            <span className="text-xl">{getActivityEmoji(plan.activity_type)}</span>
                          )
                        ) : plan.creator_avatar ? (
                          <img src={plan.creator_avatar} alt={plan.creator_name || "Creator"} className="w-full h-full object-cover" />
                        ) : (
                          <span className="text-base font-bold text-gray-500">
                            {plan.creator_name?.charAt(0)?.toUpperCase() || "?"}
                          </span>
                        )}
                      </div>

                      <div className="flex-1 min-w-0">
                        {/* Activity type name — icon is already in the left circle */}
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <h3 className="font-semibold text-gray-900 text-sm">
                            {plan.isCarouselJoin
                              ? getActivityLabel(plan.activity_type)
                              : (plan.note?.trim() || (plan.is_quick_post ? "" : getActivityLabel(plan.activity_type)))}
                            {showAllCities && ` · ${plan.city}`}
                          </h3>
                          {isSoon(plan.scheduled_for) && (
                            <span className="text-xs font-semibold px-1.5 py-0.5 rounded-full bg-red-50 text-red-600 border border-red-200">
                              🔴 {t('plans.soon')}
                            </span>
                          )}
                          {!plan.is_auto_generated && plan.user_id === user?.id ? (
                            /* Owner: never show Join or price CTA */
                            <span className="text-xs bg-blue-50 text-blue-700 border border-blue-200 px-1.5 py-0.5 rounded-full">
                              {t('plans.yourPlan')}
                            </span>
                          ) : plan.price_amount ? (
                            <span className="text-xs bg-green-50 text-green-700 border border-green-200 font-semibold px-2 py-0.5 rounded-full">
                              {plan.price_amount}
                            </span>
                          ) : (
                            <span className="text-xs bg-blue-50 text-blue-600 border border-blue-200 px-1.5 py-0.5 rounded-full">
                              {t('common.join', 'Join')}
                            </span>
                          )}
                        </div>

                        {/* City (My City only) + organiser */}
                        <div className="flex items-center gap-1 mt-0.5 flex-wrap">
                          {!showAllCities && <span className="text-xs font-medium text-primary">{plan.city}</span>}
                          {!showAllCities && <span className="text-xs text-gray-400">·</span>}
                          {!plan.is_auto_generated && (
                            <span className="text-xs text-gray-500">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedUserProfile({
                                    userId: plan.user_id,
                                    userName: plan.creator_name || null,
                                    avatarUrl: plan.creator_avatar || null,
                                  });
                                }}
                                className="underline hover:text-gray-700 transition-colors"
                              >
                                {plan.creator_name || "Anonymous"}
                              </button>
                            </span>
                          )}
                          {plan.cohosts && plan.cohosts.length > 0 && (
                            <PlanAvatarStack
                              creatorAvatarUrl={plan.creator_avatar}
                              creatorName={plan.creator_name}
                              cohosts={plan.cohosts}
                              size={16}
                              ringClassName="ring-1 ring-white"
                            />
                          )}
                        </div>

                        {/* Date + time */}
                        <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                          <Calendar className="w-3 h-3 text-gray-400 shrink-0" />
                          <span className="text-xs text-gray-500">
                            {plan.scheduled_for ? (() => {
                              const d = parseDbDate(plan.scheduled_for);
                              const timeStr = getActivityTimeString(plan.activity_type, plan.is_auto_generated, d, (dt) => format(dt, "h:mm a"));
                              return timeStr ? `${format(d, "EEE, d MMM")} · ${timeStr}` : format(d, "EEE, d MMM");
                            })() : t('common.today')}
                          </span>
                          {plan.scheduled_for && isToday(parseDbDate(plan.scheduled_for)) && (
                            <span className="text-xs bg-amber-50 text-amber-700 border border-amber-200 font-semibold px-1.5 py-0.5 rounded-full animate-pulse">
                              {t('common.today')}
                            </span>
                          )}
                          {plan.scheduled_for && isTomorrow(parseDbDate(plan.scheduled_for)) && (
                            <span className="text-xs bg-gray-100 text-gray-700 border border-gray-200 font-semibold px-1.5 py-0.5 rounded-full">
                              {t('common.tomorrow')}
                            </span>
                          )}
                        </div>

                        {/* Attendee count */}
                        <div className="flex items-center gap-1 mt-1">
                          <Users className="w-3 h-3 text-gray-400" />
                          <span className="text-xs text-gray-500">
                            {plan.participant_count ?? 0}{plan.is_auto_generated ? `/${MAX_GROUP_CAPACITY}` : ""} {t('common.joined').toLowerCase()}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {!plan.is_auto_generated && plan.user_id === user?.id ? (
                          /* Owner: plan options (edit / background / delete) instead of a report flag */
                          <PlanOptionsMenu
                            activity={plan}
                            isCreator
                            otherParticipantsCount={plan.participant_count ?? 0}
                            isPaidPlan={getPriceValue(plan.price_amount) > 0}
                            onDeleted={() => handlePlanDeleted(plan.id)}
                            onBackgroundChange={(bg) => handleBackgroundChanged(plan.id, bg)}
                            triggerClassName="p-2 rounded-full hover:bg-gray-100 transition-colors"
                            iconClassName="w-4 h-4 text-gray-500"
                          />
                        ) : (
                          !isStandardActivity(plan.activity_type) && (
                            <ReportContentButton contentId={plan.id} contentType="post" iconOnly />
                          )
                        )}
                        <button
                          type="button"
                          onClick={(e) => handleSharePlan(plan, e)}
                          className="flex flex-col items-center gap-0.5 px-3 py-1.5 rounded-full bg-gray-100 hover:bg-gray-200 transition-all border border-gray-200"
                          title={t('plans.inviteFriend')}
                          aria-label={t('plans.inviteFriend')}
                        >
                          <Send className="w-4 h-4 text-gray-500" />
                          <span className="text-[10px] text-gray-400 leading-none whitespace-nowrap">{t('plans.inviteFriend')}</span>
                        </button>
                      </div>
                    </div>
                  </SwipeableCard>
                ))}
              </>
            )}
          </>
        )}
      </div>
      )}
      </div>
      {sharePlan && <ShareEventSheet plan={sharePlan} onClose={() => setSharePlan(null)} />}
      {/* Leave Confirmation Dialog */}
      <AlertDialog open={!!planToLeave} onOpenChange={(open) => !open && setPlanToLeave(null)}>
        <AlertDialogContent className="border-2 border-destructive/40">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('plans.leavePlanTitle', { activity: planToLeave ? getActivityLabel(planToLeave.activity_type) : "" })}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('plans.leavePlanDesc')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={handleLeavePlan} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              {t('plans.leaveBtn')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Duplicate-activity block modal */}
      {duplicateActivityBlock && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-6 pointer-events-auto">
          <div
            className="absolute inset-0 pointer-events-auto"
            style={{ background: "rgba(0,0,0,0.3)", backdropFilter: "blur(8px)", WebkitBackdropFilter: "blur(8px)" }}
            onClick={() => setDuplicateActivityBlock(null)}
          />
          <div
            className="relative z-10 w-full max-w-sm pointer-events-auto px-6 py-7 flex flex-col gap-4"
            style={{
              background: "rgba(255,255,255,0.55)",
              backdropFilter: "blur(20px)",
              WebkitBackdropFilter: "blur(20px)",
              border: "1px solid rgba(255,255,255,0.4)",
              borderRadius: "24px",
              boxShadow: "0 8px 32px rgba(0,0,0,0.12)",
            }}
          >
            <div className="text-center space-y-2">
              <p className="text-xl font-bold text-gray-900">{t('plans.holdOnTitle')}</p>
              <p className="text-sm text-gray-600 leading-relaxed">
                {t('plans.duplicateActivityDesc', {
                  activity: getActivityLabel(duplicateActivityBlock.activityType),
                  oldCity: duplicateActivityBlock.oldCity,
                  newCity: duplicateActivityBlock.newCity,
                })}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setDuplicateActivityBlock(null);
                // Switch to All Cities so the user can see their existing plan
                // regardless of which city is currently selected.
                setShowAllCities(true);
              }}
              className="w-full h-11 rounded-full font-semibold text-base text-white transition-all hover:opacity-90 active:scale-95 bg-blue-600"
            >
              {t('plans.seeMyPlan', { activity: getActivityLabel(duplicateActivityBlock.activityType) })}
            </button>
            <button
              type="button"
              onClick={() => setDuplicateActivityBlock(null)}
              className="w-full h-11 rounded-full font-semibold text-base transition-all hover:opacity-90 active:scale-95"
              style={{
                background: "rgba(255,255,255,0.7)",
                border: "1px solid rgba(0,0,0,0.12)",
                color: "#1a1a1a",
              }}
            >
              {t('plans.gotIt')}
            </button>
          </div>
        </div>
      )}

      {/* User Profile Dialog */}
      {selectedUserProfile && (
        <UserProfileDialog
          open={!!selectedUserProfile}
          onOpenChange={(open) => {
            if (!open) {
              setSelectedUserProfile(null);
              // Restore ActivityDetailDialog if it was open before
              if (activityDetailToRestore) {
                setPaidActivityDetail(activityDetailToRestore);
                setActivityDetailToRestore(null);
              }
            }
          }}
          userId={selectedUserProfile.userId}
          userName={selectedUserProfile.userName}
          avatarUrl={selectedUserProfile.avatarUrl}
        />
      )}

      {/* Plan Preview Modal — shown before joining a city discovery plan */}
      {planPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-6 pointer-events-auto">
          <div
            className="absolute inset-0 bg-black/30 backdrop-blur-sm"
            onClick={() => setPlanPreview(null)}
          />

          {planPreview.promo_video_url ? (
            /* ── VIDEO PLAN: full-bleed portrait card ── */
            <div className="relative z-10 w-full max-w-sm pointer-events-auto flex flex-col gap-3">
              {/* Back arrow */}
              <button
                type="button"
                onClick={() => setPlanPreview(null)}
                className="self-start w-10 h-10 rounded-full bg-black/40 flex items-center justify-center text-white"
                style={{ backdropFilter: "blur(8px)", WebkitBackdropFilter: "blur(8px)" }}
              >
                <ChevronLeft className="w-5 h-5" />
              </button>

              {/* Portrait video card */}
              <button
                type="button"
                onClick={() => setPlanPreviewVideoFullscreen(true)}
                className="relative w-full aspect-[3/4] rounded-2xl overflow-hidden block"
                aria-label="View video fullscreen"
              >
                <video
                  src={planPreview.promo_video_url}
                  autoPlay
                  muted
                  loop
                  playsInline
                  className="absolute inset-0 w-full h-full object-cover"
                />
                {/* Gradient scrim */}
                <div
                  className="absolute inset-0 pointer-events-none"
                  style={{ background: "linear-gradient(to top, rgba(0,0,0,0.72) 0%, rgba(0,0,0,0.18) 45%, transparent 100%)" }}
                />
                {/* Expand icon top-right */}
                <div className="absolute top-3 right-3 w-8 h-8 rounded-full bg-black/40 flex items-center justify-center pointer-events-none">
                  <Play className="w-3.5 h-3.5 text-white fill-white ml-0.5" />
                </div>
                {/* Overlay: creator avatar + title + meta */}
                <div className="absolute bottom-0 left-0 right-0 px-4 pb-4 pointer-events-none">
                  <div className="flex items-end gap-3">
                    {/* Creator avatar — tappable via stopPropagation below */}
                    <div
                      className="w-10 h-10 rounded-full bg-white/20 border border-white/40 overflow-hidden shrink-0 flex items-center justify-center"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (planPreview.user_id) {
                          setPlanPreview(null);
                          setSelectedUserProfile({
                            userId: planPreview.user_id,
                            userName: planPreview.creator_name || null,
                            avatarUrl: planPreview.creator_avatar || null,
                          });
                        }
                      }}
                      style={{ cursor: "pointer", pointerEvents: "auto" }}
                    >
                      {planPreview.creator_avatar ? (
                        <img src={planPreview.creator_avatar} alt={planPreview.creator_name || ""} className="w-full h-full object-cover rounded-full" />
                      ) : (
                        <span className="text-sm font-bold text-white">{planPreview.creator_name?.charAt(0)?.toUpperCase() || "?"}</span>
                      )}
                    </div>
                    {/* Text */}
                    <div className="flex-1 min-w-0" style={{ textShadow: "0 1px 4px rgba(0,0,0,0.6)" }}>
                      <p className="font-bold text-white truncate">
                        {planPreview.note || getActivityLabel(planPreview.activity_type) || t('plans.untitledPlan')}
                      </p>
                      <p className="text-xs text-white/80 mt-0.5 truncate">
                        {planPreview.city}
                        {planPreview.scheduled_for && (() => {
                          const d = parseDbDate(planPreview.scheduled_for);
                          const day = isToday(d) ? t('common.today') : isTomorrow(d) ? t('common.tomorrow') : format(d, "EEE, d MMM");
                          const timeStr = getActivityTimeString(planPreview.activity_type, planPreview.is_auto_generated, d, (dt) => format(dt, "h:mm a"));
                          return timeStr ? ` · ${day} · ${timeStr}` : ` · ${day}`;
                        })()}
                      </p>
                      {(() => {
                        const venue = getVenueForActivity(planPreview.city, planPreview.activity_type);
                        if (!venue) return null;
                        return (
                          <p className="text-xs text-white/70 mt-0.5 truncate">📍 {venue.name}</p>
                        );
                      })()}
                    </div>
                  </div>
                </div>
              </button>

              {/* Enter chat (owner or joined) / JOIN (others) */}
              {(planPreview.user_id === user?.id || planPreview.isJoined) ? (
                <button
                  type="button"
                  onClick={() => {
                    if (planPreview.isCarouselJoin) {
                      setPlanPreview(null); setSelectedCarouselActivity(planPreview); setShowCarouselChatView(true);
                    } else {
                      setPlanPreview(null); setSelectedPlan(planPreview); setShowChatView(true);
                    }
                  }}
                  className="w-full h-12 rounded-full font-semibold text-base text-white transition-all hover:opacity-90"
                  style={{ background: "linear-gradient(to right, rgba(30,64,175,0.9), rgba(37,99,235,0.8))" }}
                >
                  {t('plans.enterChat')}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleConfirmJoinPreview}
                  className="w-full h-12 rounded-full font-semibold text-base text-white transition-all hover:opacity-90"
                  style={{ background: "linear-gradient(to right, rgba(30,64,175,0.9), rgba(37,99,235,0.8))" }}
                >
                  {t('plans.joinBtn')}
                </button>
              )}
            </div>
          ) : (
            /* ── NO-VIDEO PLAN: existing simple modal, untouched ── */
            <div className="relative z-10 w-full max-w-md rounded-3xl bg-white shadow-2xl pointer-events-auto overflow-hidden">
              <div className="px-6 pt-6 pb-4 space-y-4">
                {/* Organizer avatar */}
                <div className="text-center">
                  <div className="w-20 h-20 rounded-full overflow-hidden mx-auto mb-3 border-2 border-white shadow-md flex items-center justify-center bg-blue-100 flex-shrink-0">
                    {planPreview.creator_avatar ? (
                      <img
                        src={planPreview.creator_avatar}
                        alt={planPreview.creator_name || "Organiser"}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <span className="text-2xl font-bold text-blue-700">
                        {planPreview.creator_name?.charAt(0)?.toUpperCase() || "?"}
                      </span>
                    )}
                  </div>
                  <h2 className="text-lg font-display font-bold text-gray-900">
                    {planPreview.note || getActivityLabel(planPreview.activity_type) || t('plans.untitledPlan')}
                  </h2>
                  <p className="text-sm text-gray-500 mt-0.5">
                    {planPreview.activity_type !== "general" && `${getActivityLabel(planPreview.activity_type)} · `}{planPreview.city}
                  </p>
                  <p className="text-sm text-gray-500">
                    {!planPreview.scheduled_for ? t('common.today') : (() => {
                      const d = parseDbDate(planPreview.scheduled_for);
                      const day = isToday(d) ? t('common.today') : isTomorrow(d) ? t('common.tomorrow') : format(d, "EEE, d MMM");
                      const timeStr = getActivityTimeString(planPreview.activity_type, planPreview.is_auto_generated, d, (dt) => format(dt, "h:mm a"));
                      return timeStr ? `${day} · ${timeStr}` : day;
                    })()}
                  </p>
                </div>

                {/* Attendees */}
                {(planPreview.participant_count ?? 0) > 0 && (
                  <div className="flex items-center justify-center gap-2">
                    <div className="flex">
                      {planPreviewAttendees.slice(0, 4).map((attendee, i) => (
                        <div
                          key={i}
                          className="w-8 h-8 rounded-full border-2 border-white overflow-hidden flex items-center justify-center bg-blue-100 flex-shrink-0"
                          style={{ marginLeft: i === 0 ? 0 : -10, zIndex: planPreviewAttendees.length - i }}
                        >
                          {attendee.avatar_url ? (
                            <img src={attendee.avatar_url} alt={attendee.name || ""} className="w-full h-full object-cover" />
                          ) : (
                            <span className="text-xs font-semibold text-blue-700">
                              {attendee.name?.charAt(0)?.toUpperCase() || "?"}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                    <span className="text-sm text-gray-500 font-medium">
                      {(planPreview.participant_count ?? 0) > 4 ? '+' : ''}{t('plans.going', { count: planPreview.participant_count ?? 0 })}
                    </span>
                  </div>
                )}

                {/* Venue info (dinner/brunch/drinks only) */}
                {(() => {
                  const venue = getVenueForActivity(planPreview.city, planPreview.activity_type);
                  if (!venue) return null;
                  return (
                    <div className="flex items-start gap-2 px-4 py-3 rounded-2xl bg-gray-50 border border-gray-100">
                      <span className="text-base mt-0.5">📍</span>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold text-gray-900 truncate">{venue.name}</p>
                        <p className="text-xs text-gray-500 truncate">{venue.address}</p>
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Actions */}
              <div className="px-6 pb-6 space-y-2">
                {(planPreview.user_id === user?.id || planPreview.isJoined) ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (planPreview.isCarouselJoin) {
                        setPlanPreview(null); setSelectedCarouselActivity(planPreview); setShowCarouselChatView(true);
                      } else {
                        setPlanPreview(null); setSelectedPlan(planPreview); setShowChatView(true);
                      }
                    }}
                    className="w-full h-12 rounded-full font-semibold text-base text-white transition-all hover:opacity-90"
                    style={{ background: "linear-gradient(to right, rgba(30,64,175,0.9), rgba(37,99,235,0.8))" }}
                  >
                    {t('plans.enterChat')}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleConfirmJoinPreview}
                    className="w-full h-12 rounded-full font-semibold text-base text-white transition-all hover:opacity-90"
                    style={{ background: "linear-gradient(to right, rgba(30,64,175,0.9), rgba(37,99,235,0.8))" }}
                  >
                    {t('plans.yesImIn')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setPlanPreview(null)}
                  className="w-full text-center text-sm text-muted-foreground hover:text-foreground transition-colors py-2"
                >
                  {t('plans.humBtn', 'Hum!')}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Fullscreen video overlay for video-plan preview */}
      {planPreviewVideoFullscreen && planPreview?.promo_video_url && (
        <div
          className="fixed inset-0 z-[60] bg-black flex items-center justify-center"
          onClick={() => setPlanPreviewVideoFullscreen(false)}
        >
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); setPlanPreviewVideoFullscreen(false); }}
            className="absolute left-4 flex items-center justify-center w-10 h-10 rounded-full bg-white/20 text-white"
            style={{ top: "calc(env(safe-area-inset-top, 0px) + 1rem)" }}
          >
            <ChevronLeft className="w-6 h-6" />
          </button>
          <video
            src={planPreview.promo_video_url}
            autoPlay
            loop
            playsInline
            controls
            onClick={(e) => e.stopPropagation()}
            className="w-full h-full object-contain"
          />
        </div>
      )}

      {/* Paid Activity Detail Dialog */}
      {paidActivityDetail && (
        <ActivityDetailDialog
          open={!!paidActivityDetail}
          onOpenChange={(open) => !open && setPaidActivityDetail(null)}
          activity={paidActivityDetail}
          onCreatorClick={() => {
            // Store activity to restore when profile is closed
            setActivityDetailToRestore(paidActivityDetail);
            setPaidActivityDetail(null);
            setSelectedUserProfile({
              userId: paidActivityDetail.user_id,
              userName: paidActivityDetail.creator_name || null,
              avatarUrl: paidActivityDetail.creator_avatar || null,
            });
          }}
        />
      )}

      {/* ── Swipe feed ─────────────────────────────────────────────────── */}
      {feedOpen && (
        <PlanSwipeFeed
          plans={feedSourceList}
          startIndex={feedStartIndex}
          myCity={selectedCity}
          onClose={() => setFeedOpen(false)}
          onJoinInPlace={(plan) => handleFeedJoin(plan as PlanActivity)}
          onPayForPlan={(plan) => {
            setFeedOpen(false);
            setPaidActivityDetail(plan as PlanActivity);
          }}
          onEnterChat={(plan) => {
            setFeedOpen(false);
            const p = plan as PlanActivity;
            // Carousel-joined plans (dinner/drinks/brunch with no real activity_id)
            // use their own chat view, same as everywhere else in the app.
            if (p.isCarouselJoin) {
              setSelectedCarouselActivity(p);
              setShowCarouselChatView(true);
            } else {
              setSelectedPlan(p);
              setShowChatView(true);
            }
          }}
          onViewProfile={(userId, userName, avatarUrl) => {
            setSelectedUserProfile({ userId, userName, avatarUrl });
          }}
          onPlanDeleted={handlePlanDeleted}
          onPlanBackgroundChanged={handleBackgroundChanged}
        />
      )}

      {/* ── Auto-generated activity details overlay ───────────────────── */}
      {autoGenCardPlan && (() => {
        const alreadyJoined = activities.some(
          a => a.activity_type === autoGenCardPlan.activity_type
            && normalizeCity(a.city) === normalizeCity(autoGenCardPlan.city)
            && a.isJoined
        );
        const matchingActivity = activities.find(
          a => a.activity_type === autoGenCardPlan.activity_type
            && normalizeCity(a.city) === normalizeCity(autoGenCardPlan.city)
            && a.isJoined
        ) ?? autoGenCardPlan;
        const activityObj = ALL_ACTIVITY_TYPES.find(a => a.id === autoGenCardPlan.activity_type);
        const dayName = autoGenCardPlan.scheduled_for
          ? format(parseDbDate(autoGenCardPlan.scheduled_for), 'EEEE')
          : getActivityDay(autoGenCardPlan.activity_type) ?? "";
        const time = autoGenCardPlan.activity_type === 'dinner' ? '7:00 PM'
          : autoGenCardPlan.activity_type === 'drinks' ? '8:00 PM'
          : null;
        const venue = getVenueForActivity(autoGenCardPlan.city, autoGenCardPlan.activity_type);
        return (
          <div className="fixed inset-0 z-50 bg-black/40" onClick={() => setAutoGenCardPlan(null)}>
            <ActivityDetailsCard
              show={true}
              activity={activityObj ? {
                id: activityObj.id,
                label: getActivityLabel(autoGenCardPlan.activity_type),
                emoji: getActivityEmoji(autoGenCardPlan.activity_type),
                icon: getActivityIcon(autoGenCardPlan.activity_type) ?? undefined,
                isProposePlan: false,
              } : null}
              dayName={dayName}
              time={time}
              joinCity={autoGenCardPlan.city}
              venueName={venue?.name}
              carouselJoinCount={autoGenCardPlan.participant_count ?? 0}
              maxGroupSize={MAX_GROUP_CAPACITY}
              hasNoVenue={false}
              showDifferentCity={false}
              confirmLabel={alreadyJoined ? t('plans.joinGroupChat') : undefined}
              onConfirm={() => {
                setAutoGenCardPlan(null);
                if (alreadyJoined) {
                  setSelectedPlan(matchingActivity);
                  setShowChatView(true);
                } else {
                  handleDirectCityJoin(autoGenCardPlan);
                }
              }}
              onClose={() => setAutoGenCardPlan(null)}
            />
          </div>
        );
      })()}

      {/* ── Swipe-feed carousel join prompt — same card, but confirming routes
           through onConfirmActivity so the full Home-carousel "You're in!"
           celebration shows too, not just a silent join. ──────────────── */}
      {swipeCarouselJoinPrompt && (() => {
        const plan = swipeCarouselJoinPrompt;
        const activityObj = ALL_ACTIVITY_TYPES.find(a => a.id === plan.activity_type);
        const dayName = plan.scheduled_for
          ? format(parseDbDate(plan.scheduled_for), 'EEEE')
          : getActivityDay(plan.activity_type) ?? "";
        const time = plan.activity_type === 'dinner' ? '7:00 PM'
          : plan.activity_type === 'drinks' ? '8:00 PM'
          : null;
        const venue = getVenueForActivity(plan.city, plan.activity_type);
        return (
          <div
            className="fixed inset-x-0 top-0 bottom-[calc(5.5rem+env(safe-area-inset-bottom,0px))] z-[60] flex items-center justify-center px-6 backdrop-blur-md"
            style={{ background: timeOfDayGradient }}
            onClick={() => setSwipeCarouselJoinPrompt(null)}
          >
            <div className="relative w-full max-w-sm" onClick={(e) => e.stopPropagation()}>
              <ActivityDetailsCard
                show={true}
                activity={activityObj ? {
                  id: activityObj.id,
                  label: getActivityLabel(plan.activity_type),
                  emoji: getActivityEmoji(plan.activity_type),
                  icon: getActivityIcon(plan.activity_type) ?? undefined,
                  isProposePlan: false,
                } : null}
                dayName={dayName}
                time={time}
                joinCity={plan.city}
                venueName={venue?.name}
                carouselJoinCount={plan.participant_count ?? 0}
                maxGroupSize={MAX_GROUP_CAPACITY}
                hasNoVenue={false}
                showDifferentCity={false}
                onConfirm={() => {
                  setSwipeCarouselJoinPrompt(null);
                  setFeedOpen(false);
                  void (async () => {
                    // onConfirmActivity (IOSAppLayout's handleHomeActivitySelect) owns
                    // the actual join insert — it's a separate pipeline from this
                    // component's own handleFeedJoin/handleDirectCityJoin, which
                    // normally apply the local setActivities/setCityPlans update
                    // themselves. The realtime activity_joins listener explicitly
                    // skips refetching for the current user's own joins (assuming
                    // one of those local updates already happened), so without this
                    // explicit fetchPlans() the newly-joined plan wouldn't show up
                    // here until something else forced a refetch.
                    await onConfirmActivity?.(
                      { id: plan.activity_type, label: getActivityLabel(plan.activity_type), emoji: getActivityEmoji(plan.activity_type) },
                      plan.city,
                    );
                    fetchPlans();
                  })();
                }}
                onClose={() => setSwipeCarouselJoinPrompt(null)}
              />
            </div>
          </div>
        );
      })()}

    </div>
  );
}
