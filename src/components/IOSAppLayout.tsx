import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { IOSTabBar } from "./IOSTabBar";
import { ShakeAgent, type AgentOffer } from "./agent/ShakeAgent";
import { NearbyInviteHost } from "./agent/NearbyInviteHost";
import { HomeTab } from "./ios/HomeTab";
import { PlansTab } from "./ios/PlansTab";
import { ChatTab } from "./ios/ChatTab";
import { ProfileTab } from "./ios/ProfileTab";
import { ActivitySelectionDialog } from "./ActivitySelectionDialog";
import { ActivityJoinedConfirmation } from "./ActivityJoinedConfirmation";
import { getShakeActivity } from "@/lib/getShakeActivity";
import { OnboardingScreens } from "./OnboardingScreens";
import { MandatoryPhotoScreen } from "./MandatoryPhotoScreen";
import { LoadingSpinner } from "./LoadingSpinner";

import { PremiumDialog } from "./PremiumDialog";
import { UpdatePrompt } from "./UpdatePrompt";
import { ProximityCheckInPopup } from "./ProximityCheckInPopup";
import { useAuth } from "@/contexts/AuthContext";
import { useAppUpdateCheck } from "@/hooks/useAppUpdateCheck";
import { useReviewPrompt } from "@/hooks/useReviewPrompt";
import { useCity } from "@/contexts/CityContext";
import { useActivityJoins } from "@/hooks/useActivityJoins";
import { usePrivateMessageNotifications } from "@/hooks/usePrivateMessageNotifications";
import { useProximityCheckIn } from "@/hooks/useProximityCheckIn";
import { usePaymentSuccessHandler } from "@/hooks/usePaymentSuccessHandler";
import { useOnboarding } from "@/hooks/useOnboarding";
import { useCapacitorPushNotifications } from "@/hooks/useCapacitorPushNotifications";
import { useTotalUnreadChats } from "@/hooks/useTotalUnreadChats";
import { useNavigate, useLocation } from "react-router-dom";
import { toast } from "@/lib/app-toast";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import { logPostgrestError } from "@/lib/supabaseErrorLog";
import { hasValidAvatarUrl } from "@/lib/avatar";
import { isEmailPrefixName } from "@/lib/profileName";
import { getOrderedActivities, getNextOccurrenceDate, getActivityLabel, joinCutoffIso } from "@/data/activityTypes";
import { triggerConfettiWaterfall } from "@/lib/confetti";
import { getPendingPlanInvite, clearPendingPlanInvite } from "@/lib/pendingPlanInvite";
import EventsPage from "@/pages/EventsPage";

export function IOSAppLayout() {
  const [activeTab, setActiveTab] = useState("home");
  const [showActivityDialog, setShowActivityDialog] = useState(false);
  const [showJoinedConfirmation, setShowJoinedConfirmation] = useState(false);
  
  const [showPremiumDialog, setShowPremiumDialog] = useState(false);
  const [selectedActivity, setSelectedActivity] = useState("");
  const [showHomeActivities, setShowHomeActivities] = useState(true);
  const [isInFullPageChat, setIsInFullPageChat] = useState(false);
  const [showEvents, setShowEvents] = useState(false);
  const [eventsEntrySource, setEventsEntrySource] = useState<"home" | "plans">("home");
  
  // State for navigating to chat tab with a specific activity
  const [pendingChatActivity, setPendingChatActivity] = useState<{ activityType: string; city: string } | null>(null);
  const [pendingPlanActivityId, setPendingPlanActivityId] = useState<string | null>(null);
  const [pendingPrivateChatUserId, setPendingPrivateChatUserId] = useState<string | null>(null);
  
  // Track the city used for the current activity/chat (for cross-city joins)
  const [activityCity, setActivityCity] = useState<string>("");
  const [showProximityPopup, setShowProximityPopup] = useState(false);
  
  // State for pending paid activity to open after verification
  const [pendingPaidActivityId, setPendingPaidActivityId] = useState<string | null>(null);
  // Set right after creating a plan (see ProposePlanPage's navigate("/", { state })
  // call) so the Plans tab opens the swipe feed directly on the plan the user just
  // created, instead of landing back on whatever tab they created it from.
  const [pendingNewPlanId, setPendingNewPlanId] = useState<string | null>(null);
  // The city that plan is in, when known (imported events can be in another city than the person's own).
  const [pendingNewPlanCity, setPendingNewPlanCity] = useState<string | null>(null);
  // The Dinner/Brunch group the user just joined: Plans opens on it the next time it is shown (within 10 minutes),
  // instead of landing on whatever plan happens to be first in the list.
  const [justJoinedGroup, setJustJoinedGroup] = useState<{ type: string; city: string; at: number } | null>(null);
  // ONE offers to ask people nearby once the "You're in!" celebration for that join has closed.
  const [agentOffer, setAgentOffer] = useState<AgentOffer | null>(null);
  const lastJoinRef = useRef<{ type: string; city: string } | null>(null);
  const wasJoinedConfirmationOpen = useRef(false);
  useEffect(() => {
    if (wasJoinedConfirmationOpen.current && !showJoinedConfirmation && lastJoinRef.current) {
      const j = lastJoinRef.current;
      lastJoinRef.current = null;
      setAgentOffer({ type: j.type, city: j.city, nonce: Date.now() });
    }
    wasJoinedConfirmationOpen.current = showJoinedConfirmation;
  }, [showJoinedConfirmation]);
  // Home's "Find on the web" card sends people to Plans to run the search there.
  const [pendingDiscover, setPendingDiscover] = useState(false);
  const [duplicateActivityBlock, setDuplicateActivityBlock] = useState<{
    activityType: string;
    oldCity: string;
    newCity: string;
  } | null>(null);
  
  // State for opening subscription dropdown from navigation state
  const [openSubscriptionOnMount, setOpenSubscriptionOnMount] = useState(false);
  const [showMandatoryPhoto, setShowMandatoryPhoto] = useState(false);
  const [isCheckingAvatar, setIsCheckingAvatar] = useState(true);
  const [onboardingUserName, setOnboardingUserName] = useState<string | null>(null);
  const pendingProfileCheckTimeoutRef = useRef<number | null>(null);

  const { user, isLoading, didJustSignUp } = useAuth();
  const { selectedCity } = useCity();
  const navigate = useNavigate();
  const location = useLocation();
  const { joinActivity, getActivityJoinCount, activeJoins, hasUserJoined } = useActivityJoins(selectedCity);
  const { showOnboarding, isChecking: isCheckingOnboarding, completeOnboarding } = useOnboarding(user?.id, didJustSignUp);

  const fetchProfileCompletionStatus = useCallback(async () => {
    if (!user) return null;

    const {
      data: { session },
      error: sessionError,
    } = await supabase.auth.getSession();
    if (sessionError) {
      console.warn("[IOSAppLayout] getSession failed during profile completion check", sessionError.message);
    }
    if (!session) {
      return {
        avatarMissing: false,
        needsProfile: false,
        shouldRetry: false,
      };
    }

    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("name, avatar_url, onboarding_completed_at")
      .eq("user_id", user.id)
      .maybeSingle();

    let resolvedProfile = profile;

    if (profileError) {
      logPostgrestError("IOSAppLayout profiles select", profileError);
    }

    if (!profileError && !resolvedProfile) {
      // Bootstrap an empty row — do NOT write name here. A truthy name would
      // make nameMissing=false and bypass the onboarding wizard in Auth.tsx.
      const { data: bootstrappedProfile, error: bootstrapError } = await supabase
        .from("profiles")
        .upsert(
          {
            user_id: user.id,
          },
          { onConflict: "user_id" }
        )
        .select("name, avatar_url, onboarding_completed_at")
        .maybeSingle();

      if (bootstrapError) {
        logPostgrestError("IOSAppLayout profiles upsert bootstrap", bootstrapError);
      } else {
        resolvedProfile = bootstrappedProfile ?? resolvedProfile;
      }
    }

    // Completeness is keyed off onboarding_completed_at (set exactly once by
    // the wizard's own save in Auth.tsx) rather than inferred from name/avatar
    // being present — see profiles migration 20260724000000 for why.
    // isEmailPrefixName is a belt-and-suspenders guard for rows that predate
    // this flag or that acquire a bad name through some other write path.
    const nameMissing = resolvedProfile !== null
      ? !resolvedProfile?.onboarding_completed_at || isEmailPrefixName(resolvedProfile.name, user.email)
      : false;
    const avatarMissing = !hasValidAvatarUrl(resolvedProfile?.avatar_url);
    const needsProfile = nameMissing || avatarMissing;

    return {
      avatarMissing,
      nameMissing,
      needsProfile,
      shouldRetry: Boolean(profileError || !resolvedProfile),
      name: resolvedProfile?.name ?? null,
    };
  }, [user]);

  const applyProfileCompletionStatus = useCallback((status: { avatarMissing: boolean; needsProfile: boolean; nameMissing: boolean; name?: string | null }) => {
    // Never block with the avatar screen if we're about to redirect to onboarding —
    // Auth.tsx wizard collects avatar as its final step.
    setShowMandatoryPhoto(!status.nameMissing && status.avatarMissing);
    if (!status.nameMissing && status.name) {
      setOnboardingUserName(status.name);
    }

    // If name is absent the user hasn't completed onboarding. Send them to
    // Auth.tsx which runs the 8-step wizard and collects name + avatar together.
    // The old guard (nameMissing && avatarMissing) was too narrow: the DB trigger
    // now sets a preset avatar_url for email signups, so avatarMissing was always
    // false for new users — they were never redirected and the wizard was bypassed.
    // Never redirect while the user is on a share landing page.
    if (status.nameMissing && !location.pathname.startsWith('/invite/')) {
      navigate("/auth");
    }
  }, [navigate, location.pathname]);
  
  // Handle payment success from Stripe redirect
  const { isVerifying, wasSuccessful, verifiedActivityId, resetPaymentState } = usePaymentSuccessHandler();
  
  // When payment is verified, navigate to plans tab to open the activity chat
  useEffect(() => {
    if (wasSuccessful && verifiedActivityId) {
      // Switch to plans tab and set the pending activity to open
      setPendingPaidActivityId(verifiedActivityId);
      setActiveTab("plans");
      resetPaymentState();
    }
  }, [wasSuccessful, verifiedActivityId, resetPaymentState]);
  
  // location.state: profile tab + subscription, or Near You (openEvents) after standalone /events
  useEffect(() => {
    const state = location.state as {
      openTab?: string;
      openSubscription?: boolean;
      openEvents?: boolean;
      activeTab?: string;
      activityId?: string;
      other_user_id?: string;
      pendingNewPlanId?: string;
      pendingNewPlanCity?: string;
      discoverSearch?: boolean;
      agentJoin?: { id: string; label: string; emoji: string; city?: string };
    } | null;
    if (!state) return;

    let shouldClear = false;
    if (state.openTab === "profile" && state.openSubscription) {
      setActiveTab("profile");
      setOpenSubscriptionOnMount(true);
      shouldClear = true;
    }
    if (state.activeTab === "plans") {
      setActiveTab("plans");
      shouldClear = true;
    }
    if (state.discoverSearch) {
      setPendingDiscover(true);
      shouldClear = true;
    }
    if (state.pendingNewPlanId) {
      setPendingNewPlanId(state.pendingNewPlanId);
      setPendingNewPlanCity(state.pendingNewPlanCity ?? null);
      shouldClear = true;
    }
    if (state.activeTab === "home") {
      setActiveTab("home");
      shouldClear = true;
    }
    if (state.activeTab === "profile") {
      setActiveTab("profile");
      shouldClear = true;
    }
    if (state.activeTab === "chat") {
      setActiveTab("chat");
      if (state.activityId) {
        setPendingPlanActivityId(state.activityId);
        setPendingPrivateChatUserId(null);
      }
      if (state.other_user_id) setPendingPrivateChatUserId(state.other_user_id);
      shouldClear = true;
    }
    if (state.openEvents) {
      setShowEvents(true);
      shouldClear = true;
    }
    if (state.agentJoin) {
      // ONE was talking to the person on a full-page screen and they said yes to joining: do it here, on Home.
      setActiveTab("home");
      const { city: joinCity, ...joinActivity } = state.agentJoin;
      void handleHomeActivitySelect(joinActivity, joinCity);
      shouldClear = true;
    }
    if (shouldClear) {
      navigate(location.pathname, { replace: true, state: null });
    }
  }, [location.state, navigate, location.pathname]);

  // Redeem a pending email-invite plan once the user is actually signed in —
  // /invite/:activityId (ShareLanding) stores this before sending the visitor
  // here to sign up or log in. Reuses the exact same pendingNewPlanId hand-off
  // ProposePlanPage uses after creating a plan, so it opens the same way.
  useEffect(() => {
    if (isLoading || !user) return;
    const pendingInviteId = getPendingPlanInvite();
    if (!pendingInviteId) return;
    clearPendingPlanInvite();
    navigate(location.pathname, { replace: true, state: { activeTab: "plans", pendingNewPlanId: pendingInviteId } });
  }, [isLoading, user, navigate, location.pathname]);

  // Claim any co-host invite(s) sent to this email before the person had a
  // SHAKE account — RLS only lets a signed-in user claim a pending_signup
  // row that matches their own verified email (see plan_cohosts policies).
  useEffect(() => {
    if (isLoading || !user?.email) return;
    void supabase
      .from("plan_cohosts")
      .update({ user_id: user.id, status: "active" })
      .eq("status", "pending_signup")
      .eq("email", user.email.trim().toLowerCase())
      .then(({ error }) => {
        if (error) console.error("[IOSAppLayout] claim pending cohost failed:", error);
      });
  }, [isLoading, user]);

  // Convert any plans this email guest-joined (no account, via a shared link)
  // into real joins now that they've signed up — see claim-guest-joins.
  useEffect(() => {
    if (isLoading || !user) return;
    void supabase.functions.invoke("claim-guest-joins").then(({ error }) => {
      if (error) console.error("[IOSAppLayout] claim guest joins failed:", error);
    });
  }, [isLoading, user]);

  // Get active activity types the user has joined that are SCHEDULED FOR TODAY (for proximity detection)
  const userActiveActivityTypes = useMemo(() => {
    if (!user) return [];
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    
    return activeJoins
      .filter(join => {
        if (join.user_id !== user.id) return false;
        
        // Check if this activity type is scheduled for today
        const nextOccurrence = getNextOccurrenceDate(join.activity_type);
        const occurrenceDay = new Date(nextOccurrence);
        occurrenceDay.setHours(0, 0, 0, 0);
        
        return occurrenceDay.getTime() === today.getTime();
      })
      .map(join => join.activity_type);
  }, [activeJoins, user]);
  
  // Proximity check-in hook
  const {
    isNearVenue,
    venueName,
    activityType: proximityActivityType,
    distance,
    dismissProximity,
  } = useProximityCheckIn(selectedCity, userActiveActivityTypes);
  
  // Show proximity popup when near a venue
  useEffect(() => {
    if (isNearVenue && venueName && !showProximityPopup) {
      setShowProximityPopup(true);
    }
  }, [isNearVenue, venueName, showProximityPopup]);
  
  // Initialize APNs/FCM push notifications (iOS native)
  useCapacitorPushNotifications();

  // Initialize push notifications for private messages
  usePrivateMessageNotifications();

  // Check for app updates and request in-app review on 3rd launch —
  // only once the user is signed in and past onboarding (Guideline 5.6.3:
  // don't prompt on first launch or during onboarding).
  const { needsUpdate } = useAppUpdateCheck();
  useReviewPrompt(!!user && !isCheckingOnboarding && !showOnboarding);

  // Check if user needs to complete profile (name and avatar required for auth redirect)
  useEffect(() => {
    if (isLoading || !user) {
      if (pendingProfileCheckTimeoutRef.current !== null) {
        window.clearTimeout(pendingProfileCheckTimeoutRef.current);
        pendingProfileCheckTimeoutRef.current = null;
      }
      setIsCheckingAvatar(false);
      setShowMandatoryPhoto(false);
      return;
    }

    let cancelled = false;
    let retryCount = 0;
    const maxRetries = 6;

    const checkProfileCompletion = async () => {
      let scheduledRetry = false;
      try {
        const status = await fetchProfileCompletionStatus();
        if (cancelled) return;
        if (!status) {
          return;
        }

        if (status.shouldRetry && retryCount < maxRetries) {
          retryCount++;
          scheduledRetry = true;
          pendingProfileCheckTimeoutRef.current = window.setTimeout(checkProfileCompletion, 500 * retryCount);
          return;
        }

        if (!status.needsProfile) {
          try {
            sessionStorage.removeItem("shake_profile_just_saved");
          } catch {
            /* ignore */
          }
        }

        if (status.nameMissing && status.avatarMissing) {
          let justSavedTs = 0;
          try {
            justSavedTs = Number(sessionStorage.getItem("shake_profile_just_saved") || 0);
          } catch {
            justSavedTs = 0;
          }
          const inGracePeriod = justSavedTs > 0 && Date.now() - justSavedTs < 20000;
          if (inGracePeriod && retryCount < maxRetries) {
            retryCount++;
            scheduledRetry = true;
            pendingProfileCheckTimeoutRef.current = window.setTimeout(checkProfileCompletion, 450 * Math.min(retryCount, 8));
            return;
          }
        }

        applyProfileCompletionStatus(status);
      } catch (error) {
        console.log("Profile check failed:", error);
      } finally {
        // Do NOT clear the blocking spinner while a retry is pending — that
        // was the bug: it unblocked the home page render after the first
        // attempt even though the real completeness check (and the
        // nameMissing -> /auth redirect) was still running in the
        // background, letting users reach the app before the mandatory
        // profile wizard actually finished.
        if (!cancelled && !scheduledRetry) setIsCheckingAvatar(false);
      }
    };

    setIsCheckingAvatar(true);
    pendingProfileCheckTimeoutRef.current = window.setTimeout(checkProfileCompletion, 300);

    return () => {
      cancelled = true;
      if (pendingProfileCheckTimeoutRef.current !== null) {
        window.clearTimeout(pendingProfileCheckTimeoutRef.current);
        pendingProfileCheckTimeoutRef.current = null;
      }
    };
  }, [user, isLoading, fetchProfileCompletionStatus, applyProfileCompletionStatus]);

  // Global fail-safe: never keep main app blocked indefinitely if the profile
  // completeness check hangs. Set well above the retry chain's worst case
  // (~10.5s) so it only fires for a genuinely stuck check, not normal
  // retry backoff — this used to be 3s, which fired before retries for a
  // fresh signup could finish, letting users into the app before the
  // mandatory profile wizard redirect had a chance to run.
  useEffect(() => {
    if (!user || !isCheckingAvatar) return;

    const timeoutId = window.setTimeout(() => {
      setIsCheckingAvatar(false);
    }, 15000);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [user, isCheckingAvatar]);

  // + tab bar button → propose-plan page
  const handleShakeClick = () => {
    if (!user && !isLoading && !location.pathname.startsWith('/invite/')) {
      navigate("/auth");
      return;
    }

    navigate("/propose-plan");
  };

  // Shakehand circle on home screen → open activity carousel
  const handleOpenActivities = () => {
    setShowEvents(false);
    setActiveTab("home");
    setShowHomeActivities(true);
    navigate("/", { replace: true });
  };

  const { refresh: refreshUnreadCount, markAllAsRead } = useTotalUnreadChats();

  // Clear private chat state whenever the user leaves the chat tab
  useEffect(() => {
    if (activeTab !== "chat") setPendingPrivateChatUserId(null);
  }, [activeTab]);

  // Which end of Plans' own 3-filter ring to land on when arriving there via
  // a swipe rather than a tap — 'friends' when swiping backward in from Chat
  // (the ring's "far" end), 'city' otherwise. Read once by PlansTab on mount.
  const [plansEntryFilter, setPlansEntryFilter] = useState<'city' | 'friends'>('city');
  const lastAdjacentTabAt = useRef(0);

  // Home → Plans(My City) → …[Plans' own 3 filters]… → Plans(Friends) → Chat
  // → Profile → Home — one continuous swipe ring across the bottom tabs.
  // Plans' own filters are handled inside PlansTab; this only fires at the
  // two ends of that: leaving Plans forward from Friends, or backward from
  // My City. 1 = forward/swipe right (go to the next stop), -1 =
  // backward/swipe left (go to the previous stop) — matches the direction
  // convention PlansTab already uses for its own internal cycling.
  const goToAdjacentTab = useCallback((direction: 1 | -1) => {
    // One physical swipe can trigger both the pointer-drag handler and the
    // trackpad-wheel handler, which was calling this twice per gesture and
    // jumping two ring stops instead of one. Collapse to a single step.
    const now = Date.now();
    if (now - lastAdjacentTabAt.current < 400) return;
    lastAdjacentTabAt.current = now;
    const ring = ["home", "plans", "chat", "profile"];
    const idx = ring.indexOf(activeTab);
    if (idx === -1) return;
    const nextTab = ring[(idx + direction + ring.length) % ring.length];
    if (nextTab === "plans") {
      // Entering Plans forward (from Profile, wrapping) lands on My City;
      // entering it backward (from Chat) lands on Friends, its far end.
      setPlansEntryFilter(direction === 1 ? "city" : "friends");
    }
    handleTabChange(nextTab);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- handleTabChange is stable enough in practice; re-deriving it would pull in a much larger dependency set for no behavior change
  }, [activeTab]);

  // Chat, Profile, and Home's idle screen (handshake circle — NOT the
  // Dinner/Brunch/Propose-a-Plan carousel, which stays self-contained per
  // explicit instruction) have no competing horizontal gesture of their own
  // (Chat's own swipe is per-row, to reveal Leave — marked [data-noswipe] so
  // this sits it out; Profile is a plain vertical list) — Plans handles the
  // ring via its own onSwipeBeyondEdge instead, since its horizontal swipe
  // is already spoken for by its My City/All cities/Friends cycling.
  // Pointer Events cover mouse (desktop web), touch (mobile web/native) and
  // pen with one set of handlers — touch-only handlers never fire for a
  // mouse drag, which is why swiping did nothing when tested on desktop
  // Chrome (shakeapp.today) rather than an actual touchscreen.
  const mainSwipeStart = useRef<{ x: number; y: number } | null>(null);
  const mainWheelGesture = useRef({ accumX: 0, accumY: 0, lastTime: 0, firedThisGesture: false });
  const mainSwipeHandlers = activeTab === "chat" || activeTab === "profile" || (activeTab === "home" && !showHomeActivities)
    ? {
        onPointerDown: (e: React.PointerEvent) => {
          if (e.pointerType === "mouse" && e.button !== 0) return;
          if ((e.target as HTMLElement).closest("[data-noswipe]")) { mainSwipeStart.current = null; return; }
          mainSwipeStart.current = { x: e.clientX, y: e.clientY };
          // No setPointerCapture: it also redirects the resulting native
          // `click` to the capturing element, breaking real clicks (Chat
          // rows, Profile buttons) underneath this listener.
        },
        onPointerUp: (e: React.PointerEvent) => {
          const start = mainSwipeStart.current;
          mainSwipeStart.current = null;
          if (!start) return;
          const dx = e.clientX - start.x;
          const dy = e.clientY - start.y;
          if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 2) return;
          // Fingers moving left = forward, matching Plans' own swipe.
          goToAdjacentTab(dx < 0 ? 1 : -1);
        },
        onPointerCancel: () => { mainSwipeStart.current = null; },
        // Trackpad two-finger swipes are `wheel` events, not pointer events
        // — Chrome's native swipe-to-go-back/forward otherwise eats them
        // (blocked via overscroll-behavior-x in index.css) instead of this
        // running at all, which is why swiping used to land on unrelated
        // pages from browser history.
        onWheel: (e: React.WheelEvent) => {
          if (e.ctrlKey) return; // pinch-zoom
          if ((e.target as HTMLElement).closest("[data-noswipe]")) return;
          const state = mainWheelGesture.current;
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
          goToAdjacentTab(state.accumX > 0 ? 1 : -1);
        },
      }
    : {};

  const handleTabChange = (tab: string) => {
    if (tab === "shake") {
      handleShakeClick();
      return;
    }
    setShowEvents(false);
    setShowHomeActivities(false);
    setActiveTab(tab);
    if (tab === "chat") {
      setTimeout(() => markAllAsRead(), 500);
    }
  };

  const actuallyJoinActivity = useCallback(async (activity: string, cityOverride?: string) => {
    // JOIN PATH — plan limit does NOT apply here.
    // Joining an existing activity is always free and unlimited.
    // Only creating a new plan (propose-plan flow) is gated by the plan limit.
    console.log('[Join] actuallyJoinActivity — JOIN path, plan limit bypassed', {
      activity,
      cityOverride,
      targetCity: cityOverride || selectedCity,
    });

    // Close any open dialogs first
    setShowActivityDialog(false);

    // Block joining same activity_type in multiple cities
    if (user?.id) {
      const targetCity = cityOverride || selectedCity || "";
      const { data: existingJoins } = await supabase
        .from("activity_joins")
        .select("city")
        .eq("user_id", user.id)
        .eq("activity_type", activity)
        .or(`expires_at.is.null,expires_at.gt.${joinCutoffIso(activity)}`);
      const conflict = (existingJoins ?? []).find(
        (j: { city: string }) => j.city && j.city.toLowerCase() !== targetCity.toLowerCase()
      );
      if (conflict) {
        setDuplicateActivityBlock({ activityType: activity, oldCity: conflict.city, newCity: targetCity });
        return;
      }
    }

    // Set the selected activity and city
    setSelectedActivity(activity);
    const targetCity = cityOverride || selectedCity;
    setActivityCity(targetCity);

    const result = await joinActivity(activity, cityOverride);
    if (result.success) {
      setJustJoinedGroup({ type: activity, city: targetCity, at: Date.now() });
      lastJoinRef.current = { type: activity, city: targetCity };
      // Confetti + ding are now fired inside ActivityJoinedConfirmation (phase 1)
      // Show the single confirmation modal (celebration phase → venue phase internally)
      setShowJoinedConfirmation(true);
      setShowHomeActivities(false);
    }
  }, [joinActivity, selectedCity]);

  const handleSelectActivity = async (activity: string) => {
    if (!user && !location.pathname.startsWith('/invite/')) {
      toast.error("Please sign in to join an activity");
      setShowActivityDialog(false);
      navigate("/auth");
      return;
    }

    await actuallyJoinActivity(activity);
  };

  const handlePlanCreated = useCallback(() => {
    // Plan created - just close the dialog, no map
  }, []);

  const handleJoinGroupChatFromConfirmation = useCallback(() => {
    // Navigate to chat tab with full-screen view
    setPendingPrivateChatUserId(null);
    setPendingChatActivity({ activityType: selectedActivity, city: activityCity || selectedCity });
    setActiveTab("chat");
    setShowHomeActivities(false);
  }, [selectedActivity, activityCity, selectedCity]);

  const handleHomeActivitySelect = async (activity: { id: string; label: string; emoji: string }, cityOverride?: string) => {
    // JOIN PATH from home carousel — plan limit is never checked here.
    // This is called from HomeTab.handleConfirmSelection via the onConfirmActivity prop.
    console.log('[Join] handleHomeActivitySelect — ENTRY', {
      activity,          // full activity object
      cityOverride,
      selectedCity,
      hasUser: !!user,
      userId: user?.id,
      timestamp: new Date().toISOString(),
    });

    if (!user && !location.pathname.startsWith('/invite/')) {
      console.log('[Join] handleHomeActivitySelect → branch: no user → redirecting to /auth');
      toast.error("Please sign in to join an activity");
      navigate("/auth");
      return;
    }

    console.log('[Join] handleHomeActivitySelect → branch: user present → calling actuallyJoinActivity', {
      activityId: activity.id,
      cityOverride,
    });
    setShowHomeActivities(false);
    await actuallyJoinActivity(activity.id, cityOverride);
  };

  const handleSignOut = useCallback(() => {
    setActiveTab("home");
  }, []);

  const handleChatViewChange = useCallback((isInChat: boolean) => {
    setIsInFullPageChat(isInChat);
  }, []);


  const openNearYou = useCallback((from: "home" | "plans") => {
    try {
      sessionStorage.setItem("eventsEntrySource", from);
    } catch {
      /* ignore */
    }
    setEventsEntrySource(from);
    setShowEvents(true);
  }, []);

  /** Chat tab stays mounted (hidden when inactive) so `isActiveTab` can flip and refetch the list after event join. */
  const renderNonChatTab = () => {
    switch (activeTab) {
      case "chat":
        return null;
      case "home":
        return (
          <HomeTab
            showActivities={showHomeActivities}
            onSelectActivity={handleHomeActivitySelect}
            onConfirmActivity={handleHomeActivitySelect}
            onCloseActivities={() => setShowHomeActivities(false)}
            onOpenActivities={handleOpenActivities}

            onOpenEvents={() => openNearYou("home")}
            onUpgradeClick={() => setShowPremiumDialog(true)}
            isActivityJoined={hasUserJoined}
          />
        );
      case "plans":
        return (
          <PlansTab
            onChatViewChange={handleChatViewChange}
            pendingPaidActivityId={pendingPaidActivityId}
            onPendingPaidActivityHandled={() => setPendingPaidActivityId(null)}
            pendingNewPlanId={pendingNewPlanId}
            pendingNewPlanCity={pendingNewPlanCity}
            onPendingNewPlanHandled={() => { setPendingNewPlanId(null); setPendingNewPlanCity(null); }}
            pendingJoinedGroup={justJoinedGroup && Date.now() - justJoinedGroup.at < 10 * 60 * 1000 ? justJoinedGroup : null}
            onPendingJoinedGroupHandled={() => setJustJoinedGroup(null)}
            pendingDiscover={pendingDiscover}
            onPendingDiscoverHandled={() => setPendingDiscover(false)}
            onOpenEvents={() => openNearYou("plans")}
            onJoinActivity={handleOpenActivities}
            onConfirmActivity={handleHomeActivitySelect}
            initialFilter={plansEntryFilter}
            onSwipeBeyondEdge={goToAdjacentTab}
          />
        );
      case "profile":
        // If user is not logged in, show home tab instead
        if (!user) {
          return (
            <HomeTab
              showActivities={showHomeActivities}
              onSelectActivity={handleHomeActivitySelect}
              onConfirmActivity={handleHomeActivitySelect}
              onCloseActivities={() => setShowHomeActivities(false)}
              onOpenActivities={handleOpenActivities}
  
              onOpenEvents={() => openNearYou("home")}
              onUpgradeClick={() => setShowPremiumDialog(true)}
              isActivityJoined={hasUserJoined}
            />
          );
        }
        return (
          <ProfileTab
            onSignOut={handleSignOut}
            initialOpenSubscription={openSubscriptionOnMount}
            onSubscriptionOpened={() => setOpenSubscriptionOnMount(false)}
          />
        );
      default:
        return (
          <HomeTab
            showActivities={showHomeActivities}
            onSelectActivity={handleHomeActivitySelect}
            onConfirmActivity={handleHomeActivitySelect}
            onCloseActivities={() => setShowHomeActivities(false)}
            onOpenActivities={handleOpenActivities}

            onOpenEvents={() => openNearYou("home")}
            onUpgradeClick={() => setShowPremiumDialog(true)}
            isActivityJoined={hasUserJoined}
          />
        );
    }
  };

  // While checking if user has avatar, avoid flashing main app
  if (user && isCheckingAvatar) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <LoadingSpinner size="lg" />
      </div>
    );
  }

  // Block until profile photo is set (new and existing users)
  if (user && showMandatoryPhoto) {
    return (
      <MandatoryPhotoScreen
        userId={user.id}
        onComplete={async (savedAvatarUrl) => {
          if (!hasValidAvatarUrl(savedAvatarUrl)) {
            toast.error("We couldn't confirm your photo. Please try again.");
            return;
          }

          setIsCheckingAvatar(true);

          try {
            const status = await fetchProfileCompletionStatus();
            if (!status) {
              return;
            }

            applyProfileCompletionStatus(status);

            if (status.avatarMissing) {
              toast.error("We couldn't confirm your photo yet. Please try again.");
            }
          } finally {
            setIsCheckingAvatar(false);
          }
        }}
      />
    );
  }

  // Show onboarding for new users (after signup)
  if (showOnboarding && !isCheckingOnboarding && user) {
    return <OnboardingScreens onComplete={completeOnboarding} userName={onboardingUserName} />;
  }

  return (
    <div className={cn("h-[100dvh] overflow-hidden bg-background flex flex-col", showEvents && "bg-white")}>
      {/* Main content area - fixed height, no scroll */}
      <main
        className={cn(
          "flex-1 overflow-hidden safe-area-top",
          activeTab === "chat" && "bg-white",
          activeTab === "plans" && "bg-white dark:bg-white",
          activeTab === "profile" && "bg-white dark:bg-white",
          showEvents && "bg-white dark:bg-white",
          !isInFullPageChat && "pb-20"
        )}
        {...mainSwipeHandlers}
      >
        <div className="h-full overflow-hidden" style={showEvents ? { background: 'white', backgroundColor: 'white' } : undefined}>
          {showEvents ? (
            <EventsPage
              eventsEntrySource={eventsEntrySource}
              onClose={(tab) => {
                setShowEvents(false);
                setActiveTab(tab);
              }}
            />
          ) : (
            <div className="relative h-full">
              <div className={cn("h-full", activeTab === "chat" && "hidden")}>{renderNonChatTab()}</div>
              <div className={cn("h-full", activeTab !== "chat" && "hidden")}>
                <ChatTab
                  key={activeTab === "chat" ? "chat-active" : "chat-inactive"}
                  onChatViewChange={handleChatViewChange}
                  pendingActivity={pendingChatActivity}
                  onPendingActivityHandled={() => setPendingChatActivity(null)}
                  pendingPlanActivityId={pendingPlanActivityId}
                  onPendingPlanActivityHandled={() => setPendingPlanActivityId(null)}
                  pendingPrivateChatUserId={pendingPrivateChatUserId}
                  onPendingPrivateChatHandled={() => setPendingPrivateChatUserId(null)}
                  isActiveTab={activeTab === "chat"}
                />
              </div>
            </div>
          )}
        </div>
      </main>

      {/* Only hide navigation in full-page chat */}
      {!isInFullPageChat && (
        <IOSTabBar
          activeTab={activeTab}
          onTabChange={handleTabChange}

        />
      )}

      {user && (
        <ShakeAgent
          activeTab={activeTab}
          page={isInFullPageChat ? "plan-chat" : undefined}
          city={selectedCity}
          hidden={showJoinedConfirmation || showActivityDialog}
          offer={agentOffer}
          onOfferHandled={() => setAgentOffer(null)}
          onNavigateTab={(tab) => handleTabChange(tab)}
          onJoinGroup={(a, c) => handleHomeActivitySelect(a, c)}
        />
      )}
      {user && <NearbyInviteHost onJoinGroup={(a, c) => handleHomeActivitySelect(a, c)} />}

      {/* Dialogs */}
      <ActivitySelectionDialog
        open={showActivityDialog}
        onOpenChange={setShowActivityDialog}
        onSelectActivity={handleSelectActivity}
        onPlanCreated={handlePlanCreated}
        city={selectedCity}
      />

      <ActivityJoinedConfirmation
        open={showJoinedConfirmation}
        onOpenChange={setShowJoinedConfirmation}
        activityType={selectedActivity}
        city={activityCity || selectedCity}
        onJoinGroupChat={handleJoinGroupChatFromConfirmation}
        onGoToPlans={() => setActiveTab("plans")}
      />


      <PremiumDialog
        open={showPremiumDialog}
        onOpenChange={setShowPremiumDialog}
      />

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
              <p className="text-xl font-bold text-gray-900">Hold on Tiger! 🐯</p>
              <p className="text-sm text-gray-600 leading-relaxed">
                You're already joined for{" "}
                <span className="font-semibold">{duplicateActivityBlock.activityType}</span>{" "}
                in <span className="font-semibold">{duplicateActivityBlock.oldCity}</span>. Leave that one first before joining in{" "}
                <span className="font-semibold">{duplicateActivityBlock.newCity}</span>.
              </p>
            </div>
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
              Got it
            </button>
          </div>
        </div>
      )}

      {/* App update prompt — non-dismissable, shown when remote version > installed */}
      <UpdatePrompt visible={needsUpdate} />

      {/* Proximity Check-in Popup */}
      {venueName && proximityActivityType && distance !== null && (
        <ProximityCheckInPopup
          open={showProximityPopup}
          onOpenChange={(open) => {
            setShowProximityPopup(open);
            if (!open) dismissProximity();
          }}
          venueName={venueName}
          city={selectedCity}
          activityType={proximityActivityType}
          distance={distance}
        />
      )}
    </div>
  );
}
