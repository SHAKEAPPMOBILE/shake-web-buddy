import { useState, useEffect, useMemo, useRef, useCallback, MouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { format, isToday } from "date-fns";
import { useAuth } from "@/contexts/AuthContext";
import { GlobalParticipantsSection } from "../GlobalParticipantsSection";
import { ChevronsUpDown } from "lucide-react";
import { getActivitiesWithDates, joinCutoffIso } from "@/data/activityTypes";
import { getTranslatedActivityLabel, getTranslatedDayName } from "@/lib/activity-translations";
import { useNavigate, Link } from "react-router-dom";
import { cn } from "@/lib/utils";
import shakeLogo from "@/assets/shake-logo-new.png";
import { EventCountdown } from "@/components/ios/EventCountdown";
import { LandingCarousel } from "@/components/LandingCarousel";
import { useCity } from "@/contexts/CityContext";
import { useTranslation } from "react-i18next";
import { CitySelector } from "@/components/CitySelector";
import { CityPickerModal } from "@/components/CityPickerModal";
import { LocationPinEmoji } from "@/components/LocationPinEmoji";
import { REGIONS, SHAKE_CITIES } from "@/data/cities";
import { useVenueContext } from "@/contexts/VenueContext";
import { supabase } from "@/integrations/supabase/client";
import { ActivityDetailsCard } from "./ActivityDetailsCard";
import { MatchMeUpCard, MatchedProfile } from "./MatchMeUpCard";
import { UserProfileDialog } from "@/components/UserProfileDialog";
import { LivingActivityIcon } from "@/components/LivingActivityIcon";
import { SpinningGlobe } from "@/components/ios/DiscoverCards";
import { ShakeGlassDialog } from "@/components/ShakeGlassDialog";
import { EmojiShine } from "@/components/EmojiShine";
import { getDisplayAvatarUrl } from "@/lib/avatar";
import { getTimeOfDayGradient } from "@/lib/timeOfDayGradient";
import { bubbleStyle } from "@/components/PlusBubble";
import { RainbowBurst } from "@/components/RainbowBurst";


// Fixed carousel order mirrors the useMemo fixedOrder inside HomeTab.
// ['dinner'=0, 'brunch'=1, propose-plan appended at end]
const CAROUSEL_FIXED_ORDER = ['dinner', 'brunch'];

// Temporary rollout flag: keep the "Match me up" feature fully built (edge
// function, MatchMeUpCard, etc.) but hidden from the carousel until it's
// ready to ship.
const MATCH_ME_UP_ENABLED = false;

// Hoisted so it can be referenced in state declarations inside the component.
type CarouselItem = {
  id: string;
  label: string;
  emoji: string;
  icon?: string;
  dayNumber: number | null;
  nextDate: Date | null;
  isProposePlan?: boolean;
  isMatchMeUp?: boolean;
  /** "Find on the web": the golden globe that takes you to Plans and starts the search. */
  isDiscover?: boolean;
};

/**
 * Returns the carousel index to show on load based on the current day and time.
 * Indices are looked up dynamically so they stay correct if the order changes.
 *
 * Dinner is Thursday 7 PM; Brunch is Saturday. The default card stays on
 * "Dinner" through Thursday night and all of Friday, switching to "Brunch"
 * a fixed 30 hours after dinner starts — Thu 19:00 + 30h = Sat 01:00 — rather
 * than at midnight, so the card doesn't flip while Thursday's dinner is
 * still realistically in progress.
 */
function getSmartCarouselIndex(): number {
  const now = new Date();
  const day = now.getDay();   // 0=Sun … 6=Sat
  const hour = now.getHours();
  const min = now.getMinutes();
  const isLate = hour > 19 || (hour === 19 && min >= 15); // 19:15+

  const dinnerIndex = CAROUSEL_FIXED_ORDER.indexOf('dinner');
  const brunchIndex = CAROUSEL_FIXED_ORDER.indexOf('brunch');

  // Sunday → propose-plan slide (index 2)
  if (day === 0) return 2;

  // Monday–Wednesday before 19:15 → dinner (anticipation); after → generic default
  if (day >= 1 && day <= 3 && !isLate) return dinnerIndex;

  // Thursday (dinner day) and Friday → dinner all day, including evenings —
  // still within the 30h window before the Brunch cutover.
  if (day === 4 || day === 5) return dinnerIndex;

  // Saturday → dinner until 01:00 (tail end of the 30h window), then brunch
  if (day === 6) {
    const stillDinnerWindow = hour < 1;
    return stillDinnerWindow ? dinnerIndex : brunchIndex;
  }

  return dinnerIndex;
}

interface HomeTabProps {
  onSelectActivity?: (activity: { id: string; label: string; emoji: string }) => void;
  onConfirmActivity?: (activity: { id: string; label: string; emoji: string }, cityOverride?: string) => void | Promise<void>;
  showActivities?: boolean;
  onCloseActivities?: () => void;
  onOpenActivities?: () => void;
  onOpenEvents?: () => void;
  onUpgradeClick?: () => void;
  isActivityJoined?: (activityType: string) => boolean;
  /** Swiping past the carousel's last card (forward) or first card
   *  (backward) hands off to the app's Home ↔ Plans ↔ Chat ↔ Profile swipe
   *  ring instead of wrapping within the carousel forever. */
}

// Separate dialog state for "Propose a plan" flow

// "_v2": TestFlight build 86 wrote the old flag the moment the carousel rendered, which hid the pill for testers who
// never saw it. A new key lets everyone see it once, as intended.
const SWIPE_HINT_KEY = "shake_home_swipe_hint_seen_v2";
// How long the pill stays on screen before it counts as seen even if they haven't swiped yet.
const SWIPE_HINT_SEEN_AFTER_MS = 8000;

export function HomeTab({ onSelectActivity, onConfirmActivity, showActivities = false, onCloseActivities, onOpenActivities, onOpenEvents, onUpgradeClick, isActivityJoined }: HomeTabProps) {
  const { t } = useTranslation();
  const { user, isPremium } = useAuth();
  const navigate = useNavigate();
  const { selectedCity, isLoading: isCityLoading, isCityOutOfRange } = useCity();
  const [isCitySelectorOpen, setIsCitySelectorOpen] = useState(false);
  const [showActivityDetails, setShowActivityDetails] = useState(false);
  const [showMatchDetails, setShowMatchDetails] = useState(false);
  const [matchStatus, setMatchStatus] = useState<"loading" | "found" | "none">("loading");
  const [matchedProfile, setMatchedProfile] = useState<MatchedProfile | null>(null);
  const [myAvatarUrl, setMyAvatarUrl] = useState<string | null>(null);
  const [selectedJoinCity, setSelectedJoinCity] = useState<string | null>(null);
  const [showCityChoices, setShowCityChoices] = useState(false);
  const { getVenueForActivity, isLoading: venuesLoading } = useVenueContext();
  const timeOfDayGradient = useMemo(() => getTimeOfDayGradient(), []);
  // Rotating text for "Meet new..." phrases
  const meetPhrases = useMemo(() => [
    t('home.meetPeople', 'Meet new people.'),
    t('home.meetFriends', 'Meet new friends.'),
    t('home.meetBuddy', 'Meet your buddy.'),
    t('home.meetPartner', 'Meet a partner.'),
    t('home.meetLove', 'Meet a new love.')
  ], [t]);
  
  const [currentPhraseIndex, setCurrentPhraseIndex] = useState(0);
  const [showTapInstruction, setShowTapInstruction] = useState(false);
  const [currentActivityIndex, setCurrentActivityIndex] = useState(() => getSmartCarouselIndex());
  // Which way the card slides in: swiping up brings the next one up from below, swiping down brings the previous one in from above.
  const [slideFrom, setSlideFrom] = useState<"bottom" | "top">("bottom");
  const phraseIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const touchStartY = useRef<number>(0);
  const touchEndY = useRef<number>(0);
  // "Swipe up/down" pill: shown the first time someone lands on Home, gone as soon as they swipe.
  const [showSwipeHint, setShowSwipeHint] = useState(() => {
    try { return localStorage.getItem(SWIPE_HINT_KEY) !== "1"; } catch { return true; }
  });
  // The hint counts as "seen" when they swipe, or once it has been on screen for a while. Not the moment the
  // carousel first renders: the Home tab can be built more than once while the app starts up, and a
  // flag written on the first build hid the pill before anyone saw it.
  const rememberSwipeHintSeen = useCallback(() => {
    try { localStorage.setItem(SWIPE_HINT_KEY, "1"); } catch { /* storage unavailable */ }
  }, []);
  const dismissSwipeHint = useCallback(() => {
    setShowSwipeHint(false);
    rememberSwipeHintSeen();
  }, [rememberSwipeHintSeen]);
  useEffect(() => {
    if (!showActivities || !showSwipeHint) return;
    const id = setTimeout(rememberSwipeHintSeen, SWIPE_HINT_SEEN_AFTER_MS);
    return () => clearTimeout(id);
  }, [showActivities, showSwipeHint, rememberSwipeHintSeen]);
  const tappedActivityRef = useRef<CarouselItem | null>(null);
  const [carouselJoinCount, setCarouselJoinCount] = useState(0);
  const [carouselJoinAvatars, setCarouselJoinAvatars] = useState<{ user_id: string; name: string | null; avatar_url: string | null }[]>([]);
  const [avatarProfileTarget, setAvatarProfileTarget] = useState<{ userId: string; name: string | null; avatarUrl: string | null } | null>(null);
  const [showAlreadyJoinedDialog, setShowAlreadyJoinedDialog] = useState(false);
  const MAX_GROUP_SIZE = 7;

  // Shake quick-confirm state
  const [showShakeConfirm, setShowShakeConfirm] = useState(false);
  // Shake opens this chooser first: join the dinner/brunch of the moment, or
  // run a Match me up. matchFromShake renders the match result in its own
  // fixed overlay, since the inline MatchMeUpCard only exists inside the
  // carousel overlay (which isn't necessarily open when someone shakes).
  const [showShakeChooser, setShowShakeChooser] = useState(false);
  const [matchFromShake, setMatchFromShake] = useState(false);
  const [shakeConfirmActivity, setShakeConfirmActivity] = useState<CarouselItem | null>(null);
  // Ref so the devicemotion listener always calls the latest handler without re-registration.
  const handleShakeGestureRef = useRef<(() => void) | null>(null);

  // One-time shake permission prompt — shown on first mount for logged-in users
  // when permission has never been granted (and not already asked this session).
  const [showShakePermissionPrompt, setShowShakePermissionPrompt] = useState(false);

  useEffect(() => {
    phraseIntervalRef.current = setInterval(() => {
      setCurrentPhraseIndex(prev => (prev + 1) % meetPhrases.length);
    }, 2500);
    return () => {
      if (phraseIntervalRef.current) {
        clearInterval(phraseIntervalRef.current);
      }
    };
  }, [meetPhrases.length]);

  // Show the shake permission prompt exactly once, right after signup. Whatever the person answers (or just closes it),
  // it never comes back by itself; turning shake on later is done in Profile settings.
  useEffect(() => {
    if (!user) return;
    if (localStorage.getItem("shake_motion_permission") === "granted") return;
    if (localStorage.getItem("shake_permission_last_prompted") !== null) return; // asked before
    const timer = setTimeout(() => {
      localStorage.setItem("shake_permission_last_prompted", String(Date.now())); // counts as asked the moment it is shown
      setShowShakePermissionPrompt(true);
    }, 800);
    return () => clearTimeout(timer);
  }, [user]);

  useEffect(() => {
    ['/icons/activities/drinks-icon.jpg', '/icons/activities/dinner-icon.jpg', '/icons/activities/brunch-icon.jpg'].forEach(src => {
      const img = new Image();
      img.src = src;
    });
  }, []);

  // ── Shake detection ─────────────────────────────────────────────────────────
  // Only active when the user has granted motion permission in Profile settings.
  // On shake: call handleShakeGestureRef (defined below after CAROUSEL_ITEMS)
  // which picks the right activity and shows the quick-confirm sheet.
  // The listener is registered once; the ref keeps it current without re-registering.
  useEffect(() => {
    // Register the listener unconditionally so it activates immediately after
    // the user grants permission mid-session (localStorage write doesn't trigger
    // a React re-render, so we can't gate registration on permission state).
    let lastShakeAt = 0;
    const THRESHOLD = 15;   // m/s² — clear shake, not walking vibration
    const DEBOUNCE_MS = 3000;

    let motionSeen = false;
    const handleMotion = (e: DeviceMotionEvent) => {
      motionSeen = true;
      // Check permission here (not at registration time) so granting it mid-session
      // takes effect immediately without re-registering the listener.
      if (localStorage.getItem("shake_motion_permission") !== "granted") return;
      const acc = e.accelerationIncludingGravity;
      if (!acc) return;
      const magnitude = Math.max(
        Math.abs(acc.x ?? 0),
        Math.abs(acc.y ?? 0),
        Math.abs(acc.z ?? 0),
      );
      if (magnitude < THRESHOLD) return;
      const now = Date.now();
      if (now - lastShakeAt < DEBOUNCE_MS) return;
      lastShakeAt = now;
      handleShakeGestureRef.current?.();
    };

    window.addEventListener("devicemotion", handleMotion);

    // iOS can drop the OS-level motion permission (app update, reinstall) while our localStorage flag still says
    // "granted" — the listener then never fires. Clear the stale flag so Profile settings shows shake as off again,
    // but do NOT pop the "Enable Shake to Join" prompt back up: it is shown once at signup only.
    const staleCheck = window.setTimeout(() => {
      if (motionSeen) return;
      if (typeof (DeviceMotionEvent as any)?.requestPermission !== "function") return;
      if (localStorage.getItem("shake_motion_permission") !== "granted") return;
      localStorage.removeItem("shake_motion_permission");
    }, 4000);

    return () => {
      window.clearTimeout(staleCheck);
      window.removeEventListener("devicemotion", handleMotion);
    };
  }, []); // stable — handler is always current via ref

  // FIXED ORDER - Dinner → Brunch → Propose a plan
  // HIDDEN: 'drinks' removed from carousel — uncomment to re-enable: ['drinks', 'dinner', 'brunch']
  const CAROUSEL_ITEMS: CarouselItem[] = useMemo(() => {
    const activities = getActivitiesWithDates();

    // Map in strict fixed order
    const fixedOrder = ['dinner', 'brunch'];
    const orderedItems: CarouselItem[] = fixedOrder.map(id => {
      const activity = activities.find(a => a.id === id)!;
      return {
        id: activity.id,
        label: getTranslatedActivityLabel(t, activity.id),
        emoji: activity.emoji,
        icon: activity.icon,
        dayNumber: activity.dayNumber,
        nextDate: activity.nextDate,
        isProposePlan: false,
      };
    });
    
    // Always add "Propose a plan" as the LAST item
    orderedItems.push({
      id: 'propose-plan',
      label: t('home.proposePlan', 'Propose a plan'),
      emoji: '😎',
      dayNumber: null,
      nextDate: null,
      isProposePlan: true,
    });

    // "Find on the web" sits right after "Propose a plan".
    orderedItems.push({
      id: 'discover-web',
      label: t('discover.findBtn', 'Find on the web'),
      emoji: '🪩',
      dayNumber: null,
      nextDate: null,
      isDiscover: true,
    });

    // "Match me up" — always last, opt-in (nothing happens until tapped).
    if (MATCH_ME_UP_ENABLED) {
      orderedItems.push({
        id: 'match-me-up',
        label: t('home.matchMeUp', 'Match me up'),
        emoji: '🤝',
        dayNumber: null,
        nextDate: null,
        isMatchMeUp: true,
      });
    }

    return orderedItems;
  }, [t]);

  // The idle home's circle keeps coming back to the 🤝, with a kind smile and the cool 😎 between; the disco ball
  // only joins at night. Held still for anyone who asked their phone for less motion.
  const idleFaces = useMemo(() => {
    const hour = new Date().getHours();
    const night = hour >= 19 || hour < 6;
    return ["🤝", "😊", "🤝", "😎", ...(night ? ["🤝", "🪩"] : [])];
  }, []);
  const [idleFace, setIdleFace] = useState(0);
  // Each press re-mounts a rainbow burst (see .rainbow-burst in index.css); the screen change waits a beat so the burst is seen.
  type Burst = { n: number; x: number; y: number };
  const [burst, setBurst] = useState<Burst | null>(null);
  // Where on screen the pressed button is, so the burst radiates from its centre.
  const burstAt = (el: HTMLElement): Burst => { const r = el.getBoundingClientRect(); return { n: Date.now(), x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
  const PRESS_DELAY_MS = 330; // the halo (320ms) is completely gone before the next screen opens
  useEffect(() => {
    if (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const id = setTimeout(() => setIdleFace((i) => (i + 1) % idleFaces.length), idleFaces[idleFace] === "🤝" ? 3200 : 2200);
    return () => clearTimeout(id);
  }, [idleFace, idleFaces]);

  // ── Shake quick-confirm handler ──────────────────────────────────────────────
  // Called by the devicemotion listener via handleShakeGestureRef.
  // Uses getSmartCarouselIndex() to find the right activity for right now.
  const handleShakeGesture = useCallback(() => {
    // Visual feedback that the physical shake was detected — the whole UI
    // wobbles briefly then settles back to rest. Toggled directly on <body>
    // rather than component state so it doesn't depend on HomeTab's own
    // render tree (works the same whether the carousel overlay is open or not).
    document.body.classList.remove("animate-ui-shake-feedback");
    // Force reflow so re-adding the class restarts the animation if a shake
    // is detected again before the previous 4s run finished.
    void document.body.offsetWidth;
    document.body.classList.add("animate-ui-shake-feedback");
    window.setTimeout(() => {
      document.body.classList.remove("animate-ui-shake-feedback");
    }, 4000);

    setShowShakeChooser(true);
  }, []);

  // The original shake-to-join behavior, now run from the chooser's "Join" button.
  const runShakeJoin = useCallback(() => {
    setShowShakeChooser(false);
    const smartIndex = getSmartCarouselIndex();
    const activity = CAROUSEL_ITEMS[smartIndex];

    // Sunday, "Propose a plan", or "Match me up" slot → fall back to the full carousel
    if (!activity || activity.isProposePlan || activity.isMatchMeUp || activity.isDiscover) {
      setCurrentActivityIndex(smartIndex);
      onOpenActivities?.();
      return;
    }

    // Already joined → show the existing already-joined dialog
    if (isActivityJoined?.(activity.id)) {
      setShowShakeChooser(false); setShowAlreadyJoinedDialog(true);
      return;
    }

    // Happy path: show quick-confirm sheet
    setShakeConfirmActivity(activity);
    setShowShakeChooser(false); setShowShakeConfirm(true);
  }, [CAROUSEL_ITEMS, isActivityJoined, onOpenActivities]);

  // Keep the ref current so the stable devicemotion listener always calls the latest version.
  handleShakeGestureRef.current = handleShakeGesture;

  // Reset to closest-by-proximity when activities are shown
  useEffect(() => {
    if (showActivities) {
      setCurrentActivityIndex(getSmartCarouselIndex());
      setShowActivityDetails(false);
      setShowMatchDetails(false);
      setSelectedJoinCity(null);
      setShowCityChoices(false);
    }
  }, [showActivities]);

  // Fetch live join count for the currently visible carousel activity
  useEffect(() => {
    const activityId = CAROUSEL_ITEMS[currentActivityIndex]?.id;
    if (!activityId || activityId === 'propose-plan' || !selectedCity) {
      setCarouselJoinCount(0);
      setCarouselJoinAvatars([]);
      return;
    }
    let cancelled = false;
    supabase
      .from("activity_joins")
      .select("*", { count: "exact", head: true })
      .eq("activity_type", activityId)
      .eq("city", selectedCity)
      .gt("expires_at", joinCutoffIso(activityId))
      .then(({ count }) => {
        if (!cancelled) setCarouselJoinCount(count ?? 0);
      });
    return () => { cancelled = true; };
  }, [CAROUSEL_ITEMS, currentActivityIndex, selectedCity]);

  // Fetch a few attendee avatars for the currently visible carousel activity —
  // shown clustered on the activity circle so you can see (and tap into) who's
  // already in before joining.
  useEffect(() => {
    const activityId = CAROUSEL_ITEMS[currentActivityIndex]?.id;
    // Clear immediately on swipe — otherwise the previous activity's avatars
    // stay on screen for the ~1s the fetch takes, briefly showing the wrong
    // people's faces on the new activity instead of just showing none yet.
    setCarouselJoinAvatars([]);
    if (!activityId || activityId === 'propose-plan' || !selectedCity) {
      return;
    }
    let cancelled = false;
    (async () => {
      const { data: joins } = await supabase
        .from("activity_joins")
        .select("user_id")
        .eq("activity_type", activityId)
        .eq("city", selectedCity)
        .gt("expires_at", joinCutoffIso(activityId))
        .limit(4);
      const userIds = Array.from(new Set((joins ?? []).map((j) => j.user_id).filter(Boolean)));
      if (!userIds.length) {
        if (!cancelled) setCarouselJoinAvatars([]);
        return;
      }
      const { data: profiles } = await supabase
        .from("profiles")
        .select("user_id, name, avatar_url")
        .in("user_id", userIds);
      if (!cancelled) {
        setCarouselJoinAvatars(
          userIds.map((id) => {
            const p = profiles?.find((pr) => pr.user_id === id);
            return { user_id: id, name: p?.name ?? null, avatar_url: p?.avatar_url ?? null };
          })
        );
      }
    })();
    return () => { cancelled = true; };
  }, [CAROUSEL_ITEMS, currentActivityIndex, selectedCity]);

  const handleRequestShakePermission = async () => {
    try {
      if (typeof (DeviceMotionEvent as any).requestPermission === "function") {
        const result = await (DeviceMotionEvent as any).requestPermission();
        if (result === "granted") {
          localStorage.setItem("shake_motion_permission", "granted");
        }
      } else {
        // Non-iOS: permission API not present, grant automatically
        localStorage.setItem("shake_motion_permission", "granted");
      }
    } catch (err) {
      console.warn("[Shake] permission request failed:", err);
    }
    localStorage.setItem("shake_permission_last_prompted", String(Date.now()));
    setShowShakePermissionPrompt(false);
  };

  const handleDismissShakePermission = () => {
    localStorage.setItem("shake_permission_last_prompted", String(Date.now()));
    setShowShakePermissionPrompt(false);
  };

  const handleHandshakeClick = () => {
    setShowTapInstruction(true);
    setTimeout(() => {
      setShowTapInstruction(false);
    }, 4000);
  };

  // My own avatar, shown side-by-side with the match's in MatchMeUpCard.
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    supabase
      .from("profiles")
      .select("avatar_url")
      .eq("user_id", user.id)
      .maybeSingle()
      .then(({ data }) => {
        if (!cancelled) setMyAvatarUrl(data?.avatar_url ?? null);
      });
    return () => { cancelled = true; };
  }, [user]);

  // Opt-in, on-demand: nothing runs until the user taps the "Match me up"
  // circle. Queries find-interest-match live — no persistence, no history,
  // no push notification (that's the original weekly-push idea; this is the
  // simpler pull version actually shipped).
  const handleFindMatch = async (opts?: { standalone?: boolean }) => {
    if (opts?.standalone) setMatchFromShake(true);
    else setShowMatchDetails(true);
    setMatchStatus("loading");
    setMatchedProfile(null);

    const city = selectedJoinCity || selectedCity || "";
    if (!city) {
      setMatchStatus("none");
      return;
    }

    try {
      const { data, error } = await supabase.functions.invoke("find-interest-match", {
        body: { city },
      });
      if (error || !data?.matched) {
        setMatchStatus("none");
        return;
      }
      setMatchedProfile(data.profile as MatchedProfile);
      setMatchStatus("found");
    } catch (err) {
      console.error("[MatchMeUp] find-interest-match failed:", err);
      setMatchStatus("none");
    }
  };

  const handleSayHi = () => {
    if (!matchedProfile) return;
    setShowMatchDetails(false);
    setMatchFromShake(false);
    onCloseActivities?.();
    navigate("/", { state: { activeTab: "chat", other_user_id: matchedProfile.user_id } });
  };

  const handleActivitySelect = () => {
    // A swipe that just paged the carousel can still fire a trailing "click"
    // on whatever card ended up under the finger (WebKit's post-drag ghost
    // click) — without this guard that click fell through to the
    // tappedActivityRef-less branch below, which read the ALREADY-ADVANCED
    // currentActivityIndex and opened/confirmed whatever the swipe had just
    // landed on (e.g. immediately jumping into Propose a Plan instead of
    // just paging to it). A swipe should only ever page the carousel.
    if (didSwipe.current) {
      didSwipe.current = false;
      tappedActivityRef.current = null;
      return;
    }

    // On iOS Safari, `onClick` can fire after touch handlers and state updates.
    // So we lock the chosen activity on pointer/touch start and use it here.
    const activityToSelect = tappedActivityRef.current ?? CAROUSEL_ITEMS[currentActivityIndex];

    if (activityToSelect) {
      // "Propose a plan" isn't a real activity to confirm/join — skip the
      // Yes!/Hum! confirmation card entirely and go straight to the creation
      // flow, same as tapping the "+" tab bar button.
      if (activityToSelect.isProposePlan) {
        onCloseActivities?.();
        navigate("/propose-plan");
        tappedActivityRef.current = null;
        return;
      }
      // "Find on the web": off to the Plans tab, where the search runs and the results appear.
      if (activityToSelect.isDiscover) {
        onCloseActivities?.();
        navigate("/", { state: { activeTab: "plans", discoverSearch: true } });
        tappedActivityRef.current = null;
        return;
      }
      if (activityToSelect.isMatchMeUp) {
        void handleFindMatch();
        tappedActivityRef.current = null;
        return;
      }
      setShowActivityDetails(true);
    }

    tappedActivityRef.current = null;
  };

  const handleConfirmSelection = async () => {
    console.log('[Carousel] handleConfirmSelection fired', {
      currentActivityIndex,
      activityId: currentActivity?.id,
      isProposePlan: currentActivity?.isProposePlan,
      hasNoVenue,
      venuesLoading,
      joinCity,
      selectedJoinCity,
      hasOnConfirmActivity: !!onConfirmActivity,
      hasOnSelectActivity: !!onSelectActivity,
    });

    if (!currentActivity) {
      console.warn('[Carousel] handleConfirmSelection — currentActivity is null, aborting');
      return;
    }
    // Check if user already joined this activity
    if (!currentActivity.isProposePlan && isActivityJoined?.(currentActivity.id)) {
      setShowShakeChooser(false); setShowAlreadyJoinedDialog(true);
      return;
    }
    if (currentActivity.isProposePlan) {
      console.log('[Carousel] → isProposePlan item selected — navigating to /propose-plan');
      onCloseActivities?.();
      navigate("/propose-plan");
      return;
    }
    if (onConfirmActivity) {
      console.log('[Carousel] → JOIN path via onConfirmActivity', {
        activityId: currentActivity.id,
        city: selectedJoinCity || selectedCity,
      });
      await onConfirmActivity(
        {
          id: currentActivity.id,
          label: currentActivity.label,
          emoji: currentActivity.emoji,
        },
        selectedJoinCity || selectedCity || undefined,
      );
      return;
    }

    console.log('[Carousel] → JOIN path via onSelectActivity (fallback)', { activityId: currentActivity.id });
    onSelectActivity?.({
      id: currentActivity.id,
      label: currentActivity.label,
      emoji: currentActivity.emoji,
    });
    onCloseActivities?.();
  };

  // This carousel is self-contained: it only ever cycles between its own
  // cards (Dinner, Brunch, Propose a Plan, …) and wraps at the ends. It does
  // NOT hand off to Chat/Profile/anything else — that ring idea is on hold.
  // These match their arrow icons literally (‹ always goes back, › always
  // goes forward) — that has to stay true regardless of swipe direction, so
  // the swipe-direction flip below is applied only in the gesture handlers,
  // not here.
  const goToPrevious = useCallback(() => {
    setSlideFrom("top");
    setCurrentActivityIndex(prev =>
      prev === 0 ? CAROUSEL_ITEMS.length - 1 : prev - 1
    );
  }, [CAROUSEL_ITEMS.length]);

  const goToNext = useCallback(() => {
    setSlideFrom("bottom");
    setCurrentActivityIndex(prev =>
      prev === CAROUSEL_ITEMS.length - 1 ? 0 : prev + 1
    );
  }, [CAROUSEL_ITEMS.length]);

  const currentActivity = CAROUSEL_ITEMS[currentActivityIndex];
  const currentDayName = currentActivity?.nextDate
    ? getTranslatedDayName(t, currentActivity.nextDate.getDay())
    : "";
  const currentTime = currentActivity?.id === "dinner"
    ? "7:00 PM"
    : currentActivity?.id === "drinks"
      ? "8:00 PM"
      : null;

  const joinCity = selectedJoinCity || selectedCity || "";
  const VENUE_ACTIVITY_IDS = ['dinner', 'drinks', 'brunch', 'lunch'];
  const currentActivityNeedsVenue = VENUE_ACTIVITY_IDS.includes(currentActivity?.id || '');
  const currentVenue =
    currentActivityNeedsVenue && !!joinCity
      ? getVenueForActivity(joinCity, currentActivity?.id || '')
      : null;
  const hasNoVenue =
    currentActivityNeedsVenue &&
    !venuesLoading &&
    !!joinCity &&
    !currentVenue;
  const groupedCities = useMemo(
    () =>
      REGIONS.reduce((acc, region) => {
        acc[region] = SHAKE_CITIES.filter((city) => city.region === region && city.name !== joinCity);
        return acc;
      }, {} as Record<string, typeof SHAKE_CITIES>),
    [joinCity],
  );

  // Swipe handlers — track whether a real move occurred to prevent tap-induced skips
  const didSwipe = useRef(false);

  // Pointer Events cover mouse (desktop web), touch (mobile web/native) and
  // pen with one set of handlers — touch-only handlers never fire for a
  // mouse drag, which is how this was broken on desktop Chrome.
  const isPointerDragging = useRef(false);

  const handlePointerDown = useCallback((e: ReactPointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    touchStartY.current = e.clientY;
    touchEndY.current = e.clientY; // Reset so taps don't use stale value
    didSwipe.current = false;
    isPointerDragging.current = true;
    // No setPointerCapture here: it also redirects the resulting native
    // `click` event to the capturing element, which broke the arrow
    // buttons and the activity circle's own onClick — this overlay is a
    // fullscreen fixed layer anyway, so the pointer can't leave its bounds.
  }, []);

  const handlePointerMove = useCallback((e: ReactPointerEvent) => {
    if (!isPointerDragging.current) return;
    touchEndY.current = e.clientY;
    didSwipe.current = true;
    if (Math.abs(e.clientY - touchStartY.current) > 8) dismissSwipeHint(); // they've started to swipe
  }, [dismissSwipeHint]);

  const handlePointerUp = useCallback(() => {
    isPointerDragging.current = false;
    // Only process if user actually swiped (moved finger/mouse), not just tapped
    if (!didSwipe.current) return;

    // Vertical paging: swipe up (finger moves up) goes to the next card, swipe down to the previous one.
    const dy = touchEndY.current - touchStartY.current;
    const threshold = 50; // minimum swipe distance

    if (Math.abs(dy) > threshold) {
      dismissSwipeHint();
      if (dy < 0) {
        goToNext(); // Swiped up
      } else {
        goToPrevious(); // Swiped down
      }
    }
  }, [goToNext, goToPrevious, dismissSwipeHint]);

  // Trackpad two-finger swipes and mouse wheels arrive as `wheel` events with a vertical
  // deltaY, not pointer events — a click-and-drag and a trackpad swipe are
  // different input mechanisms. Accumulate deltaY across one continuous
  // gesture (a pause resets it) and fire once per gesture past threshold.
  const wheelGesture = useRef({ accumX: 0, accumY: 0, lastTime: 0, firedThisGesture: false });
  const handleWheel = useCallback((e: React.WheelEvent) => {
    if (e.ctrlKey) return; // pinch-zoom, not a swipe
    const state = wheelGesture.current;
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
    if (Math.abs(state.accumY) < 60 || Math.abs(state.accumY) < Math.abs(state.accumX) * 1.5) return;
    state.firedThisGesture = true;
    dismissSwipeHint();
    // Scrolling down (positive deltaY) moves to the next card, scrolling up to the previous one — the
    // same up = next, down = previous feel as the touch swipe above.
    if (state.accumY > 0) {
      goToNext();
    } else {
      goToPrevious();
    }
  }, [goToNext, goToPrevious, dismissSwipeHint]);

  // Handle backdrop click to close activities
  // IMPORTANT: must be declared before any conditional returns to keep hook order stable.
  const handleBackdropClick = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      if (showActivityDetails) {
        setShowActivityDetails(false);
        setShowCityChoices(false);
        return;
      }
      if (showMatchDetails) {
        setShowMatchDetails(false);
        return;
      }

      // Only close if clicking the backdrop itself, not the carousel
      if (e.target === e.currentTarget) {
        onCloseActivities?.();
      }
    },
    [onCloseActivities, showActivityDetails, showMatchDetails]
  );

  // Landing page for logged out users
  if (!user) {
    return (
      <div className="relative flex flex-col items-center justify-center min-h-screen px-6 text-center bg-background pt-[env(safe-area-inset-top,0px)] pb-[env(safe-area-inset-bottom,0px)] overflow-hidden">
        {/* Background carousel */}
        <LandingCarousel />

        {/* Content */}
        <div className="relative z-10 flex flex-col items-center">
          {/* SHAKE Logo - clickable to show instruction */}
          <img
            src={shakeLogo}
            alt="SHAKE"
            onClick={handleHandshakeClick}
            className="w-32 h-32 object-contain mb-4 animate-fade-in opacity-0 cursor-pointer hover:scale-105 transition-transform"
            style={{ animationDelay: "0ms", animationFillMode: "forwards" }}
          />

          {/* SHAKE-SOCIAL text - shows instruction when tapped */}
          <div
            className="mb-6 text-center animate-fade-in opacity-0"
            style={{ animationDelay: "200ms", animationFillMode: "forwards" }}
          >
            <h1 className="text-3xl font-display font-bold text-foreground tracking-wider">
              {showTapInstruction 
                ? t('home.tapInstruction', 'Tap on the blue + below to start shaking.') 
                : 'SHAKE'}
            </h1>
            {!showTapInstruction && (
              <p className="text-lg font-display font-medium text-muted-foreground tracking-[0.3em] mt-1">
                SOCIAL
              </p>
            )}
          </div>

          {/* Tagline */}
          <p
            className="text-2xl text-foreground/80 mb-8 animate-fade-in opacity-0"
            style={{ 
              animationDelay: "250ms", 
              animationFillMode: "forwards",
              fontFamily: "'Sue Ellen Francisco', cursive"
            }}
          >
            {t('home.tagline', 'Connection happens offline.')}
          </p>

          {/* Let's Shake! button */}
          <button
            type="button"
            onClick={() => navigate("/auth")}
            className="px-8 py-3 rounded-full text-white font-medium transition-transform hover:scale-105 animate-gradient-shift"
          >
            {t('home.letsShake', "Let's Shake!")}
          </button>

          {/* Terms and Privacy disclaimer */}
          <div
            className="text-sm text-muted-foreground mt-6 animate-fade-in opacity-0"
            style={{ animationDelay: "450ms", animationFillMode: "forwards" }}
          >
            <p>{t('auth.byContinuing', 'By continuing, you agree to our')}</p>
            <p>
              <Link to="/terms-of-service" className="underline hover:text-foreground">
                {t('common.terms', 'terms')}
              </Link>{" "}
              {t('common.and', 'and')}{" "}
              <Link to="/privacy-policy" className="underline hover:text-foreground">
                {t('common.privacyPolicy', 'privacy policy')}
              </Link>
              .
            </p>
          </div>
        </div>
      </div>
    );
  }

  // Full home tab for logged in users
  return (
    <>
      {/* Carousel Overlay - Fixed fullscreen, no scroll, perfectly centered */}
      {burst && <RainbowBurst key={`home-${burst.n}`} x={burst.x} y={burst.y} />}
      {showActivities && (
        <div
          className="fixed inset-x-0 top-0 bottom-[calc(5.5rem+env(safe-area-inset-bottom,0px))] z-40 flex items-center justify-center backdrop-blur-md"
          onClick={handleBackdropClick}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onWheel={handleWheel}
          style={{ touchAction: 'none', background: timeOfDayGradient }}
        >
          {/* Top bar — SHAKE-SOCIAL wordmark on the left, city pill on the
              right, same pieces as the logged-out splash and the logged-in
              home header, just relocated into the corners for this overlay. */}
          <div
            className="absolute inset-x-0 top-0 pt-[calc(env(safe-area-inset-top,0px)+1rem)] px-5 flex items-start justify-between z-10"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="leading-tight text-left">
              <p className="text-base font-display font-bold text-foreground tracking-wider">SHAKE</p>
              <p className="text-[10px] font-display font-medium text-muted-foreground tracking-[0.3em]">SOCIAL</p>
            </div>
            <button
              type="button"
              onClick={() => setIsCitySelectorOpen(true)}
              className="inline-flex items-center px-3 py-1.5 rounded-full bg-card border border-border text-sm text-foreground hover:border-primary/40 transition-colors"
            >
              <span className="truncate max-w-[120px]">
                {selectedCity && selectedCity.trim() !== "" && selectedCity !== "Loading..."
                  ? selectedCity
                  : t('home.selectYourCity', 'Select your city')}
              </span>
            </button>
          </div>

          <div
            className="flex flex-col items-center justify-center w-full px-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="relative w-full max-w-sm">
              {/* Hard cut, not a cross-fade — animating this against
                  ActivityDetailsCard's own opacity left a brief window where
                  both were semi-visible together, showing this date headline
                  bleeding through the card. */}
              <div className={cn((showActivityDetails || showMatchDetails) ? "opacity-0 pointer-events-none" : "opacity-100")}>
                {/* Only this block changes when paging (the date headline, the circle and its title): it slides in
                    vertically. The page header, the city, the dots and the tab bar stay put. */}
                <div
                  key={currentActivityIndex}
                  className={cn(
                    "animate-in fade-in duration-300",
                    slideFrom === "bottom" ? "slide-in-from-bottom-10" : "slide-in-from-top-10"
                  )}
                >
                {/* Date display - Above the circle (or "Propose a plan" / "Match me up" text) */}
                <div className="mb-8 text-center">
                  {currentActivity?.isProposePlan ? (
                    <div className="text-5xl md:text-6xl font-handwritten text-foreground">
                      {t('home.proposePlan', 'Propose a plan')}
                    </div>
                  ) : currentActivity?.isDiscover ? (
                    <div className="text-5xl md:text-6xl font-handwritten text-foreground">
                      {t('discover.findBtn', 'Find on the web')}
                    </div>
                  ) : currentActivity?.isMatchMeUp ? (
                    <div className="text-5xl md:text-6xl font-handwritten text-foreground">
                      {t('home.matchMeUp', 'Match me up')}
                    </div>
                  ) : (
                    <div className="text-5xl md:text-6xl font-handwritten text-foreground">
                      {currentActivity?.nextDate && isToday(currentActivity.nextDate)
                        ? t('home.itsToday', "Today!")
                        : <>{currentActivity?.dayNumber}{currentActivity?.nextDate ? ` ${format(currentActivity.nextDate, 'MMM')}` : ''}, {currentDayName}</>
                      }
                    </div>
                  )}
                  {/* SHAKE's own Dinner/Brunch: counts down from one day before. Renders nothing for the rest. */}
                  {currentActivity && !currentActivity.isProposePlan && !currentActivity.isDiscover && !currentActivity.isMatchMeUp && currentActivity.nextDate && (
                    <EventCountdown variant="inline" activityType={currentActivity.id} eventDate={currentActivity.nextDate.toISOString()} />
                  )}
                </div>

                {/* Activity circle — paged by swiping up/down (no arrows) */}
                <div className="flex items-center justify-center w-full max-w-sm mx-auto">
                  <div className="relative shrink-0">
                    <div
                      className="rainbow-btn relative w-32 h-32 rounded-full flex items-center justify-center cursor-pointer transition-transform hover:scale-105 animate-float"
                      // Raised like the + in the tab bar: a soft shadow below makes it look lifted off the page.
                      style={bubbleStyle}
                      onPointerDown={(e) => {
                        tappedActivityRef.current = CAROUSEL_ITEMS[currentActivityIndex] ?? null;
                        setBurst(burstAt(e.currentTarget));
                      }}
                      onClick={() => { window.setTimeout(handleActivitySelect, PRESS_DELAY_MS); }}
                    >
                      <span className="press-inner flex h-full w-full items-center justify-center">
                      {currentActivity?.isDiscover ? (
                        <SpinningGlobe spinning={false} className="w-full h-full" />
                      ) : currentActivity?.icon ? (
                        <LivingActivityIcon
                          activityType={currentActivity.id}
                          src={currentActivity.icon}
                          alt={currentActivity.label}
                          variant="bg"
                          className="w-full h-full rounded-full bg-cover bg-center bg-no-repeat"
                        />
                      ) : (
                        <EmojiShine
                          emoji={currentActivity?.emoji ?? ""}
                          className="text-5xl w-full h-full"
                          enabled={currentActivity?.id === "propose-plan"}
                        />
                      )}
                      </span>
                      {/* The same light streak that sweeps across the + in the tab bar */}
                      <span className="glass-glint" aria-hidden="true" />
                      
                    </div>
                  </div>

                </div>

                <div className="mt-8 text-center">
                  <div className="text-xl font-semibold text-foreground">
                    {currentActivity?.isProposePlan
                      ? t('home.anytimeAnywhere', 'Anytime, Anywhere.')
                      : currentActivity?.isDiscover
                        ? t('discover.homeSub', 'Events picked for you')
                      : currentActivity?.isMatchMeUp
                        ? t('home.findYourMatch', 'Find a match')
                        : currentActivity?.label}
                  </div>
                  {/* Attendee avatars — who's already joined this activity, tap to view their profile */}
                  {!currentActivity?.isProposePlan && !currentActivity?.isMatchMeUp && !currentActivity?.isDiscover && carouselJoinAvatars.length > 0 && (
                    <div className="mt-2 flex items-center justify-center">
                      {carouselJoinAvatars.slice(0, 3).map((a, i) => (
                        <button
                          key={a.user_id}
                          type="button"
                          onClick={() => setAvatarProfileTarget({ userId: a.user_id, name: a.name, avatarUrl: a.avatar_url })}
                          className="w-8 h-8 rounded-full border-2 border-background overflow-hidden flex items-center justify-center bg-muted text-xs font-semibold text-foreground shadow first:ml-0 -ml-2"
                          style={{ zIndex: 10 - i }}
                        >
                          {getDisplayAvatarUrl(a.avatar_url) ? (
                            <img src={getDisplayAvatarUrl(a.avatar_url)} alt={a.name || ""} className="w-full h-full object-cover" />
                          ) : (
                            a.name?.charAt(0)?.toUpperCase() || "?"
                          )}
                        </button>
                      ))}
                      {carouselJoinCount > 3 && (
                        <div
                          className="w-8 h-8 rounded-full border-2 border-background flex items-center justify-center bg-muted text-[11px] font-semibold text-muted-foreground shadow -ml-2"
                          style={{ zIndex: 6 }}
                        >
                          +{carouselJoinCount - 3}
                        </div>
                      )}
                    </div>
                  )}
                </div>
                </div>

                <div className="flex justify-center gap-2 mt-6">
                  {CAROUSEL_ITEMS.map((_, index) => (
                    <button
                      key={index}
                      onClick={() => { setSlideFrom(index > currentActivityIndex ? "bottom" : "top"); setCurrentActivityIndex(index); }}
                      className={cn(
                        "h-2.5 rounded-full transition-all",
                        index === currentActivityIndex 
                          ? "bg-primary w-5" 
                          : "bg-muted-foreground/30 w-2.5"
                      )}
                    />
                  ))}
                </div>
              </div>

              {/* First-visit hint: gone as soon as they swipe, and never shown again after that. */}
              {showSwipeHint && !showActivityDetails && !showMatchDetails && (
                <div
                  className="fixed right-4 z-10 pointer-events-none animate-fade-in"
                  // The carousel overlay's blur makes this "fixed" box position against the overlay (which stops above the tab bar).
                  style={{ bottom: "4rem" }}
                  aria-hidden="true"
                >
                  <div className="flex items-center gap-1.5 pl-3 pr-4 py-2 rounded-full bg-card border border-border text-foreground shadow-md animate-bounce-subtle">
                    <ChevronsUpDown className="w-4 h-4" />
                    <span className="text-sm font-semibold whitespace-nowrap">{t('home.swipeUpDown', 'Swipe up/down')}</span>
                  </div>
                </div>
              )}

              <ActivityDetailsCard
                show={showActivityDetails}
                activity={currentActivity ?? null}
                dayName={currentDayName}
                time={currentTime}
                joinCity={joinCity}
                venueName={currentVenue?.name}
                carouselJoinCount={carouselJoinCount}
                maxGroupSize={MAX_GROUP_SIZE}
                hasNoVenue={hasNoVenue}
                showCityChoices={showCityChoices}
                groupedCities={groupedCities}
                isPremium={isPremium}
                onConfirm={handleConfirmSelection}
                onClose={() => { setShowActivityDetails(false); setShowCityChoices(false); }}
                onToggleCityChoices={() => setShowCityChoices((prev) => !prev)}
                onSelectCity={(cityName) => { setSelectedJoinCity(cityName); setShowCityChoices(false); }}
                onUpgradeClick={onUpgradeClick}
              />

              <MatchMeUpCard
                show={showMatchDetails}
                status={matchStatus}
                profile={matchedProfile}
                myAvatarUrl={myAvatarUrl}
                joinCity={joinCity}
                onSayHi={handleSayHi}
                onClose={() => setShowMatchDetails(false)}
              />
            </div>
          </div>
        </div>
      )}

      {/* Profile dialog for tapping an attendee avatar on the activity circle */}
      {avatarProfileTarget && (
        <UserProfileDialog
          open={!!avatarProfileTarget}
          onOpenChange={(open) => { if (!open) setAvatarProfileTarget(null); }}
          userId={avatarProfileTarget.userId}
          userName={avatarProfileTarget.name}
          avatarUrl={avatarProfileTarget.avatarUrl}
        />
      )}

      {/* Main content - hidden when carousel is active */}
      <div className={cn(
        "flex flex-col h-full px-6 text-center pt-[calc(env(safe-area-inset-top,0px)+5.75rem)] overflow-hidden pb-24 relative",
        showActivities && "overflow-hidden"
      )}>
        {/* Welcome Message */}
        <div className="mb-8">
          {/* City pill under the shakers row */}
          {isCityLoading ? (
            <div className="flex justify-center mb-3">
              <div className="inline-flex items-center gap-2 animate-pulse">
                <LocationPinEmoji className="text-xl" />
                <div className="h-4 w-[140px] rounded-xl bg-muted/60" />
              </div>
            </div>
          ) : (
            <div className="flex justify-center mb-3">
              <button
                type="button"
                onClick={() => setIsCitySelectorOpen(true)}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-card border border-border text-sm text-foreground hover:border-primary/40 transition-colors"
              >
                <LocationPinEmoji className="text-xl" />
                <span className="truncate">
                  {selectedCity && selectedCity.trim() !== "" && selectedCity !== "Loading..."
                    ? selectedCity
                    : isCityOutOfRange
                      ? t('home.comingToYourCity', 'Coming to your city soon')
                      : t('home.selectYourCity', 'Select your city')}
                </span>
              </button>
            </div>
          )}
          <h1 className="text-4xl md:text-5xl font-display font-bold leading-tight mb-4">
            <span className="transition-opacity duration-500 block">
              {showTapInstruction ? (
                <span className="flex items-center justify-center gap-2 flex-wrap text-5xl md:text-6xl font-handwritten text-foreground">
                  {t('home.tapOnThe', 'Tap on')} 
                  <span className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-foreground text-background text-lg font-bold">+</span> 
                  {t('home.toStartShaking', 'to start shaking!')}
                </span>
              ) : (
                <span className="font-handwritten font-normal">{meetPhrases[currentPhraseIndex]}</span>
              )}
            </span>
            {!showTapInstruction && (
              <span className="text-gradient block mt-2">{t('home.shakeUpYourLife', 'SHAKE up your life.')}</span>
            )}
          </h1>
        </div>

        {/* Center Area - Circle with Handshake */}
        <div className="relative my-8 flex flex-col items-center justify-center">
          <div
            onClick={() => { window.setTimeout(() => onOpenActivities?.(), PRESS_DELAY_MS); }}
            onPointerDown={(e) => setBurst(burstAt(e.currentTarget))}
            className="rainbow-btn relative w-32 h-32 rounded-full flex items-center justify-center cursor-pointer transition-all hover:scale-105"
            style={bubbleStyle}
          >
            <span className="press-inner absolute inset-0">
            {idleFaces.map((emoji, i) => (
              <span
                key={`${emoji}-${i}`}
                aria-hidden={i !== idleFace}
                className="absolute inset-0 flex items-center justify-center text-5xl transition-all duration-700 ease-out"
                style={{ opacity: i === idleFace ? 1 : 0, transform: i === idleFace ? "scale(1)" : "scale(0.85)" }}
              >
                {emoji}
              </span>
            ))}
            </span>
            <span className="glass-glint" aria-hidden="true" />
            
          </div>
        </div>

        {/* Global participants */}
        <div className="mb-3">
          <GlobalParticipantsSection />
        </div>

        {false && (
        <div className="flex items-center justify-center">
          <button
            type="button"
            onClick={onOpenEvents}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-card border border-border text-sm text-foreground hover:border-primary/40 transition-colors"
          >
            <span>⚡️</span>
            {t('home.eventsNearYou', 'Events near you')}
          </button>
        </div>
        )}

      </div>
      <CityPickerModal open={isCitySelectorOpen} onOpenChange={setIsCitySelectorOpen} title="Choose your city">
        <CitySelector
          variant="picker"
          autoFocusSearch={isCitySelectorOpen}
          onPickerClose={() => setIsCitySelectorOpen(false)}
        />
      </CityPickerModal>

      {/* ── Shake chooser: join the activity of the moment, or match ───────── */}
      {showShakeChooser && !showShakeConfirm && !showAlreadyJoinedDialog && !matchFromShake && (() => {
        const smart = CAROUSEL_ITEMS[getSmartCarouselIndex()];
        const joinable = !!smart && !smart.isProposePlan && !smart.isMatchMeUp && !smart.isDiscover;
        return (
          <ShakeGlassDialog onClose={() => setShowShakeChooser(false)} icon="📳">
              <h2 className="text-xl font-bold text-gray-900">{t("home.shakeChooserTitle", "We're shaking!")}</h2>
              <p className="text-sm text-gray-600 mb-1">{t("home.shakeChooserSubtitle", "What do you feel like?")}</p>
              <button
                type="button"
                onClick={runShakeJoin}
                className="w-full h-12 rounded-full font-semibold text-base text-white bg-[hsl(210,100%,50%)] hover:bg-[hsl(210,100%,45%)] transition-colors"
              >
                {joinable
                  ? t("home.shakeJoinActivity", "Join {{activity}}", { activity: smart.label })
                  : t("home.shakeSeeActivities", "See what's on")}
              </button>
              <button
                type="button"
                onClick={() => { setShowShakeChooser(false); void handleFindMatch({ standalone: true }); }}
                className="w-full h-12 rounded-full font-semibold text-base text-gray-900 border border-gray-300 bg-white hover:bg-gray-50 transition-colors"
              >
                🤝 {t("home.matchMeUp", "Match me up")}
              </button>
              <button
                type="button"
                onClick={() => setShowShakeChooser(false)}
                className="w-full text-sm text-muted-foreground hover:text-foreground transition-colors py-1"
              >
                {t("home.notNow", "Not now")}
              </button>
          </ShakeGlassDialog>
        );
      })()}

      {/* Match result for the shake path — same MatchMeUpCard as the carousel's, in its own overlay */}
      {matchFromShake && !showShakeConfirm && !showAlreadyJoinedDialog && (
        <div className="fixed inset-0 z-[300] flex items-center justify-center p-6 pointer-events-auto">
          <div
            className="absolute inset-0"
            style={{ background: "rgba(0, 0, 0, 0.3)", backdropFilter: "blur(8px)", WebkitBackdropFilter: "blur(8px)" }}
            onClick={() => setMatchFromShake(false)}
          />
          <div
            className="relative z-10 w-full max-w-sm min-h-[420px]"
            style={{
              background: "rgba(255, 255, 255, 0.55)",
              backdropFilter: "blur(20px)",
              WebkitBackdropFilter: "blur(20px)",
              border: "1px solid rgba(255, 255, 255, 0.4)",
              borderRadius: "24px",
              boxShadow: "0 8px 32px rgba(0, 0, 0, 0.12)",
              overflow: "hidden",
            }}
          >
            <MatchMeUpCard
              show
              status={matchStatus}
              profile={matchedProfile}
              myAvatarUrl={myAvatarUrl}
              joinCity={joinCity}
              onSayHi={handleSayHi}
              onClose={() => setMatchFromShake(false)}
            />
          </div>
        </div>
      )}

      {/* ── Shake quick-confirm sheet ──────────────────────────────────────── */}
      {showShakeConfirm && shakeConfirmActivity && !showAlreadyJoinedDialog && (
          <ShakeGlassDialog
            onClose={() => setShowShakeConfirm(false)}
            icon={<>
              {shakeConfirmActivity.icon ? (
                <LivingActivityIcon
                  activityType={shakeConfirmActivity.id}
                  src={shakeConfirmActivity.icon}
                  alt={shakeConfirmActivity.label}
                  className="w-full h-full object-cover"
                  frameClassName="rounded-full overflow-hidden"
                />
              ) : (
                <EmojiShine
                  emoji={shakeConfirmActivity.emoji}
                  className="text-4xl"
                  enabled={shakeConfirmActivity.id === "propose-plan"}
                />
              )}
            </>}
          >
            {/* Title + meta */}
            <div>
              <h2 className="text-xl font-bold text-gray-900">
                Join {shakeConfirmActivity.label}?
              </h2>
              <p className="text-sm text-gray-600 mt-1">
                {shakeConfirmActivity.nextDate
                  ? format(shakeConfirmActivity.nextDate, 'EEE d MMM')
                  : ''}
                {shakeConfirmActivity.id === 'dinner' ? ' · 7:00 PM' : shakeConfirmActivity.id === 'drinks' ? ' · 8:00 PM' : shakeConfirmActivity.id === 'brunch' ? ' · 11:00 AM' : ''}
                {selectedCity ? ` · ${selectedCity}` : ''}
              </p>
            </div>

            {/* Actions */}
            <button
              type="button"
              onClick={async () => {
                setShowShakeConfirm(false);
                await onConfirmActivity?.(
                  {
                    id: shakeConfirmActivity.id,
                    label: shakeConfirmActivity.label,
                    emoji: shakeConfirmActivity.emoji,
                  },
                  selectedCity || undefined,
                );
              }}
              className="w-full h-11 rounded-full font-semibold text-base text-white bg-[hsl(210,100%,50%)] hover:bg-[hsl(210,100%,45%)] transition-colors"
            >
              Join
            </button>
            <button
              type="button"
              onClick={() => setShowShakeConfirm(false)}
              className="w-full text-sm text-muted-foreground hover:text-foreground transition-colors py-1"
            >
              Not now
            </button>
          </ShakeGlassDialog>
      )}

      {/* ── Shake permission prompt ──────────────────────────────────────────── */}
      {showShakePermissionPrompt && !showShakeChooser && !showShakeConfirm && !showAlreadyJoinedDialog && !matchFromShake && (
        <ShakeGlassDialog onClose={handleDismissShakePermission} icon="📳">
            <h2 className="text-xl font-bold text-gray-900">Enable Shake to Join</h2>
            <p className="text-xs text-gray-600 leading-relaxed">
              Shake to join dinner, brunch and more, or get matched with someone who shares your interests.
            </p>
            <p className="text-[11px] text-gray-500 -mt-1">
              You can turn this off anytime in Profile settings.
            </p>
            <button
              type="button"
              onClick={handleRequestShakePermission}
              className="w-full h-11 rounded-full font-semibold text-base text-white animate-gradient-shift"
            >
              Enable Shake
            </button>
            <button
              type="button"
              onClick={handleDismissShakePermission}
              className="w-full text-sm text-muted-foreground hover:text-foreground transition-colors py-1"
            >
              Not now
            </button>
        </ShakeGlassDialog>
      )}

      {/* Already-joined dialog */}
      {showAlreadyJoinedDialog && (
        <ShakeGlassDialog onClose={() => setShowAlreadyJoinedDialog(false)} icon="🐯">
            <h2 className="text-xl font-bold text-gray-900">You're already in!</h2>
            <p className="text-sm text-gray-600 leading-relaxed">
              You already joined this activity. Go to Plans to see it, Tiger.
            </p>
            <button
              type="button"
              onClick={() => { setShowAlreadyJoinedDialog(false); navigate("/", { state: { activeTab: "plans" } }); }}
              className="w-full h-11 rounded-full font-semibold text-base text-white bg-blue-600 hover:bg-blue-700 transition-colors"
            >
              Go to Plans
            </button>
            <button
              type="button"
              onClick={() => setShowAlreadyJoinedDialog(false)}
              className="w-full text-sm text-muted-foreground hover:text-foreground transition-colors py-1"
            >
              Close
            </button>
        </ShakeGlassDialog>
      )}
    </>
  );
}
