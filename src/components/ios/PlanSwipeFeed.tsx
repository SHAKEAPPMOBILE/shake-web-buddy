/**
 * PlanSwipeFeed — full-screen vertical snap feed (TikTok/Reels style).
 *
 * Receives the already-loaded plans list from PlansTab and the index of the
 * tapped plan. Renders one card per plan, scroll-snapped vertically.
 *
 * Video performance:
 *   An IntersectionObserver watches each card. When ≥60 % visible → play its
 *   video. When it scrolls out → pause + reset. Only one video ever plays.
 *
 * Ordering (applied here, not in the caller):
 *   1. My-city plans soonest first.
 *   2. Other-city plans soonest first.
 */

import { useEffect, useRef, useCallback, useState, useMemo } from "react";
import { PlanGallery, planImages } from "@/components/PlanGallery";
import { GroupPreviewSheet } from "./GroupPreviewSheet";
import { useTranslation } from "react-i18next";
import { format, isToday, isTomorrow } from "date-fns";
import { ChevronLeft, ChevronRight, Volume2, VolumeX, User, Send, Pause, ArrowUpRight, Search, X } from "lucide-react";
import { parseDbDate } from "@/lib/date-utils";
import { getPriceValue, cn } from "@/lib/utils";
import { getActivityIcon, getActivityEmoji, getActivityLabel, ACTIVITY_START_TIMES, joinCutoffIso } from "@/data/activityTypes";
import { getCityPhoto } from "@/data/cityBackgrounds";
import { getPlanEmojis } from "@/lib/activityDetection";
import { useEmojiSearchVersion } from "@/hooks/useEmojiSearchVersion";
import { NO_BACKGROUND_ID, resolvePlanBackground } from "@/data/planBackgrounds";
import { PlanBackgroundFill } from "@/components/PlanBackgroundFill";
import { ShareEventSheet } from "@/components/ShareEventSheet";
import { getTimeOfDayGradient } from "@/lib/timeOfDayGradient";
import { useAuth } from "@/contexts/AuthContext";
import { useQuery } from "@tanstack/react-query";
import { Browser } from "@capacitor/browser";
import { Capacitor } from "@capacitor/core";
import { ReportContentButton } from "@/components/ReportContentButton";
import { PlanOptionsMenu } from "@/components/PlanOptionsMenu";
import { supabase } from "@/integrations/supabase/client";
import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar";
import { getDisplayAvatarUrl } from "@/lib/avatar";
import { ParticipantsListDialog } from "@/components/ParticipantsListDialog";
import { PlanParticipantsDialog } from "@/components/PlanParticipantsDialog";
import { PlanDescriptionDialog } from "@/components/PlanDescriptionDialog";
import { LivingActivityIcon } from "@/components/LivingActivityIcon";
import { toast } from "@/lib/app-toast";
import { useDiscoverEvents } from "@/hooks/useDiscoverEvents";
import { DiscoverInterestsSheet } from "@/components/ios/DiscoverInterestsSheet";
import { CATEGORY_EMOJI, DiscoverCtaCard, DiscoverEventCard, ProposePlanCard } from "@/components/ios/DiscoverCards";
import type { UserActivity } from "@/hooks/useUserActivities";
import type { CohostAvatar } from "@/components/PlanAvatarStack";

/* ── Types (mirror PlansTab's PlanActivity) ───────────────────────────────── */
export interface FeedPlan {
  id: string;
  user_id: string;
  activity_type: string;
  city: string;
  scheduled_for: string | null;
  note?: string | null;
  promo_video_url?: string | null;
  promo_image_url?: string | null;
  /** The extra pictures after the cover. */
  promo_image_urls?: string[] | null;
  description?: string | null;
  creator_name?: string;
  creator_avatar?: string;
  cohosts?: CohostAvatar[];
  participant_count?: number;
  isJoined?: boolean;
  price_amount?: string | null;
  price_tiers?: { label: string; amount: number }[] | null;
  is_auto_generated?: boolean | null;
  is_quick_post?: boolean | null;
  isCarouselJoin?: boolean;
  background_id?: string | null;
}

interface PlanSwipeFeedProps {
  plans: FeedPlan[];
  startIndex: number;
  myCity: string | null;
  /** Called when the feed should close (back button) */
  onClose: () => void;
  /** Called when user taps JOIN on a free plan — joins in-place, stays in feed */
  onJoinInPlace: (plan: FeedPlan) => Promise<{ success: boolean }>;
  /** Called when user taps PAY on a paid plan — exits feed, opens payment flow */
  onPayForPlan: (plan: FeedPlan) => void;
  /** Called when owner taps "Enter chat" or joined user taps "Enter chat" */
  onEnterChat: (plan: FeedPlan) => void;
  /** Called when tapping the creator avatar */
  onViewProfile: (userId: string, name: string | null, avatar: string | null) => void;
  /** When true the feed renders inline (no fixed overlay); back button hidden */
  inline?: boolean;
  /** Called after the viewer deletes one of their OWN plans from within the
   *  feed, so the parent can patch its own plan lists in place — without
   *  this, a deleted plan could keep showing as a ghost row elsewhere once
   *  the parent stops refetching on its own realtime changes (see
   *  PlansTab's handlePlanDeleted). */
  onPlanDeleted?: (planId: string) => void;
  /** Called after the viewer changes the background on one of their OWN
   *  plans — same reasoning as onPlanDeleted, for background_id. */
  onPlanBackgroundChanged?: (planId: string, backgroundId: string | null) => void;
  /** Adds the "Find on the web" card after the last plan, followed by this week's picks. */
  showDiscover?: boolean;
  /** With showDiscover: ends the list (after every plan and pick) with a "Propose a plan" card that calls this. */
  onProposePlan?: () => void;
  /** With showDiscover: jump to the "Find on the web" card and run the search (Home's globe sends people here). */
  autoDiscover?: boolean;
  onAutoDiscoverHandled?: () => void;
}

/* ── Sort helper: my-city first, soonest-scheduled first within each group ── */
function sortFeedPlans(plans: FeedPlan[], myCity: string | null): FeedPlan[] {
  const norm = (s: string) => s.trim().toLowerCase();
  const myNorm = myCity ? norm(myCity) : null;

  const getTime = (p: FeedPlan) =>
    p.scheduled_for ? parseDbDate(p.scheduled_for).getTime() : Infinity;

  return [...plans].sort((a, b) => {
    const aIsMyCity = myNorm ? norm(a.city) === myNorm : false;
    const bIsMyCity = myNorm ? norm(b.city) === myNorm : false;
    if (aIsMyCity !== bIsMyCity) return aIsMyCity ? -1 : 1;
    return getTime(a) - getTime(b);
  });
}

/* Mirrors PlansTab's activityKeyMap so standard activity types render their
   translated, capitalized label ("Dinner") instead of the raw DB value
   ("dinner") in the feed's title. */
const ACTIVITY_TRANSLATION_KEYS: Record<string, string> = {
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

/* ── Scattered emoji pattern — decorates a plain gradient background with
   lots of faint copies of the activity's own emoji (coffee, cocktail,
   yoga, …), like a wallpaper print. Seeded by the plan id (a simple
   string hash, not Math.random) so the layout is stable across
   re-renders instead of reshuffling every time React repaints. ── */
function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function EmojiScatterPattern({ emojis, seed }: { emojis: string[]; seed: string }) {
  const items = useMemo(() => {
    const rand = mulberry32(hashSeed(seed));
    const COUNT = 28;
    return Array.from({ length: COUNT }, (_, n) => {
      const duration = 16 + rand() * 18; // 16-34s — slow, and each emoji its own speed
      return {
        // Several activities share the card evenly, in turn (positions are random, so they still mix).
        emoji: emojis[n % emojis.length],
        top: `${rand() * 100}%`,
        left: `${rand() * 100}%`,
        size: 20 + rand() * 32, // px
        rotate: rand() * 360,
        opacity: 0.3 + rand() * 0.3,
        duration,
        // Negative delay starts the animation already mid-cycle, at a
        // different point for each emoji — without this every emoji
        // would begin its drift from the same pose and briefly move in
        // unison before desyncing, which reads as a stutter on load.
        delay: -rand() * duration,
        fx: 24 + rand() * 48, // drift amplitude, px
        fy: 24 + rand() * 48,
        frot: (rand() - 0.5) * 50, // degrees of extra spin while drifting
      };
    });
  }, [emojis.join(""), seed]);
  return (
    <div className="absolute inset-0 overflow-hidden pointer-events-none" aria-hidden="true">
      {items.map((it, i) => (
        <span
          key={i}
          className="absolute emoji-float"
          style={{
            top: it.top,
            left: it.left,
            animationDuration: `${it.duration}s`,
            animationDelay: `${it.delay}s`,
            ["--fx" as string]: `${it.fx}px`,
            ["--fy" as string]: `${it.fy}px`,
            ["--frot" as string]: `${it.frot}deg`,
          }}
        >
          <span
            style={{
              display: "block",
              fontSize: it.size,
              opacity: it.opacity,
              transform: `translate(-50%, -50%) rotate(${it.rotate}deg)`,
              lineHeight: 1,
            }}
          >
            {it.emoji}
          </span>
        </span>
      ))}
    </div>
  );
}

/* ── Single card ──────────────────────────────────────────────────────────── */
interface FeedCardProps {
  plan: FeedPlan;
  isOwn: boolean;
  inline?: boolean;
  /** The swipe feed's own scroll container — used only as a `scrollend`
   * backstop for closing a stuck-open description sheet (see below). */
  scrollContainerRef?: React.RefObject<HTMLDivElement>;
  onJoinInPlace: () => Promise<{ success: boolean }>;
  onPayForPlan: () => void;
  onEnterChat: () => void;
  onViewProfile: () => void;
  onViewParticipantProfile: (userId: string, userName: string | null, avatarUrl: string | null) => void;
  /** Closes the whole feed — used after the owner deletes this plan mid-swipe. */
  onClose: () => void;
  /** Bubbles up to the parent's own plan-list state — see PlanSwipeFeedProps. */
  onPlanDeleted?: (planId: string) => void;
  onPlanBackgroundChanged?: (planId: string, backgroundId: string | null) => void;
}

// Hold a finger on a plan's video this long and it pauses; let go and it plays on.
const HOLD_TO_PAUSE_MS = 2000;
// Moving further than this while holding means they're scrolling, not holding.
const HOLD_MOVE_TOLERANCE_PX = 12;

function FeedCard({ plan, isOwn, inline, scrollContainerRef, onJoinInPlace, onPayForPlan, onEnterChat, onViewProfile, onViewParticipantProfile, onClose, onPlanDeleted, onPlanBackgroundChanged }: FeedCardProps) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const videoRef = useRef<HTMLVideoElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [muted, setMuted] = useState(true);
  // Hold-to-pause: the timer that fires after HOLD_TO_PAUSE_MS, where the finger went down, whether
  // we paused the video, and a flag so the lift-off that follows a hold doesn't also count as a tap
  // (which would toggle the sound).
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdStart = useRef<{ x: number; y: number } | null>(null);
  const heldPaused = useRef(false);
  const ignoreNextTap = useRef(false);
  const [holdPaused, setHoldPaused] = useState(false);
  const [joinedLocally, setJoinedLocally] = useState(false);
  const [joining, setJoining] = useState(false);
  const [lowRes, setLowRes] = useState(false);
  const [smallImage, setSmallImage] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [previewAvatars, setPreviewAvatars] = useState<{ user_id: string; name: string | null; avatar_url: string | null }[]>([]);
  // An event imported from an organizer's own website sends people back there to register.
  const { data: externalInfo } = useQuery({
    queryKey: ["external-url", plan.id],
    enabled: !plan.is_auto_generated && /^[0-9a-f-]{36}$/i.test(plan.id),
    staleTime: 10 * 60 * 1000,
    queryFn: async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data } = await (supabase as any).from("user_activities").select("external_url, is_web_event").eq("id", plan.id).maybeSingle();
      const row = data as { external_url?: string | null; is_web_event?: boolean | null } | null;
      return { url: row?.external_url ?? null, web: !!row?.is_web_event };
    },
  });
  // A web event is joined inside SHAKE (the link is its ticket link); any other imported event sends people to the organizer to register.
  const isWebEvent = !!externalInfo?.web;
  const ticketUrl = externalInfo?.url ?? null;
  const externalUrl = isWebEvent ? null : ticketUrl;
  const openExternal = (url: string) => {
    if (Capacitor.isNativePlatform()) void Browser.open({ url });
    else window.open(url, "_blank", "noopener,noreferrer");
  };
  const [participantsOpen, setParticipantsOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [joinCount, setJoinCount] = useState<number | null>(null);
  const [showDescription, setShowDescription] = useState(false);
  // Local override so picking a new background from the options menu reflects
  // immediately without waiting on a refetch of the `plan` prop.
  const [localBackgroundId, setLocalBackgroundId] = useState<string | null | undefined>(plan.background_id);
  const hasPromoMedia = Boolean(plan.promo_video_url || plan.promo_image_url);
  // Not while the first-pass placeholder is up: it doesn't know yet whether the plan has media or a chosen colour.
  const selectedBackground = plan.creator_name === "..." ? undefined : resolvePlanBackground(localBackgroundId, hasPromoMedia);
  // The host picked "None": a plain white card with dark text.
  const whiteCard = localBackgroundId === NO_BACKGROUND_ID && !plan.is_auto_generated && !hasPromoMedia;
  const cityPhoto = plan.is_auto_generated ? getCityPhoto(plan.city) : undefined;
  // Every activity the plan names, as emojis: its type's, plus whatever its title says ("Ping pong" → 🏓; "surf, tennis, dinner" → 🏄 🎾 🍝).
  useEmojiSearchVersion(); // recompute when another language chunk lands
  const planEmojis = getPlanEmojis(plan.activity_type, plan.note);
  // The Plans tab paints a quick first pass (host name "...", no photo, no background) before the real
  // data arrives. Without this, that pass fell through to the activity icon stretched across a black card.
  const stillLoading = !plan.is_auto_generated && plan.creator_name === "...";
  // Text over the card's bottom edge is light on anything dark: every user plan, and a standing
  // plan once it sits on a city photo. Only a standing plan on the pale time-of-day wash gets dark text.
  const lightText = (!plan.is_auto_generated || !!cityPhoto) && !whiteCard;

  const handleLoadedMetadata = useCallback((e: React.SyntheticEvent<HTMLVideoElement>) => {
    const { videoWidth, videoHeight } = e.currentTarget;
setLowRes(Math.max(videoWidth, videoHeight) < 600);
  }, []);

  const priceValue = getPriceValue(plan.price_amount);
  const isPaid = priceValue > 0;
  const isJoined = plan.isJoined || joinedLocally;

  /* IntersectionObserver: play muted when ≥60 % visible; pause+reset mute when not */
  useEffect(() => {
    const el = cardRef.current;
    const vid = videoRef.current;
    if (!el || !vid) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.intersectionRatio >= 0.6) {
          vid.muted = true;
          setMuted(true);
          vid.play().catch(() => {});
        } else {
          vid.pause();
          vid.currentTime = 0;
          vid.muted = true;
          setMuted(true);
        }
      },
      { threshold: 0.6 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /* Left open, a card's description sheet would otherwise stay mounted and
     visible while scrolled mostly out of view — it reads as the wrong
     plan's text bleeding into the next card. Separate from the video
     observer above since photo-only cards have no videoRef to gate on.
     Multiple thresholds (not just 0.6) so a fast scroll-snap swipe — which
     can jump this card's visibility from ~1 straight to 0 in one paint —
     still reports an intermediate sample instead of relying on catching
     the single 0.6 crossing exactly. */
  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.intersectionRatio < 0.6) setShowDescription(false);
      },
      { threshold: [0, 0.2, 0.4, 0.6, 0.8, 1] }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  /* Backstop for the observer above: once the feed's own scroll fully
     settles (not mid-swipe), directly re-check this card's own visibility
     via a synchronous DOM measurement and force-close if it's not the one
     in view. Catches the case an async, browser-throttled
     IntersectionObserver callback could still miss or lag behind on a fast
     swipe — this runs exactly when the user has stopped scrolling, so
     there's no "mid-transition" ambiguity to race against. */
  useEffect(() => {
    const scrollEl = scrollContainerRef?.current;
    const cardEl = cardRef.current;
    if (!scrollEl || !cardEl) return;
    const handleScrollEnd = () => {
      const rect = cardEl.getBoundingClientRect();
      const visibleHeight = Math.max(0, Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0));
      const ratio = rect.height > 0 ? visibleHeight / rect.height : 0;
      if (ratio < 0.6) setShowDescription(false);
    };
    scrollEl.addEventListener("scrollend", handleScrollEnd, { passive: true });
    return () => scrollEl.removeEventListener("scrollend", handleScrollEnd);
  }, [scrollContainerRef]);

  /* Sync muted state → video DOM (handles tap-toggle path) */
  useEffect(() => {
    if (videoRef.current) videoRef.current.muted = muted;
  }, [muted]);

  /* Hold a finger on the video to pause it; lift to carry on */
  // Measured directly rather than trusting the visibility observer: at least 60% of the card inside
  // its scroll container (or the screen), the same bar the observer uses to start playback.
  const cardMostlyOnScreen = useCallback(() => {
    const el = cardRef.current;
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const box = scrollContainerRef?.current?.getBoundingClientRect();
    const top = Math.max(r.top, box ? box.top : 0);
    const bottom = Math.min(r.bottom, box ? box.bottom : window.innerHeight);
    return r.height > 0 && (bottom - top) / r.height >= 0.6;
  }, [scrollContainerRef]);

  const endHold = useCallback(() => {
    if (holdTimer.current) { clearTimeout(holdTimer.current); holdTimer.current = null; }
    holdStart.current = null;
    if (heldPaused.current) {
      heldPaused.current = false;
      setHoldPaused(false);
      // The tap event that follows the lift-off arrives straight away; if none does (scrolling took
      // over), don't let the leftover flag swallow the next real tap.
      setTimeout(() => { ignoreNextTap.current = false; }, 400);
      // Only carry on if the card is still the one on screen (they may have scrolled away mid-hold).
      if (cardMostlyOnScreen()) videoRef.current?.play().catch(() => {});
    }
  }, [cardMostlyOnScreen]);

  const handleHoldStart = useCallback((e: React.PointerEvent) => {
    endHold();
    holdStart.current = { x: e.clientX, y: e.clientY };
    holdTimer.current = setTimeout(() => {
      holdTimer.current = null;
      const vid = videoRef.current;
      if (!vid || vid.paused) return;
      vid.pause();
      heldPaused.current = true;
      ignoreNextTap.current = true;
      setHoldPaused(true);
    }, HOLD_TO_PAUSE_MS);
  }, [endHold]);

  const handleHoldMove = useCallback((e: React.PointerEvent) => {
    const start = holdStart.current;
    if (!start || heldPaused.current) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > HOLD_MOVE_TOLERANCE_PX) {
      if (holdTimer.current) { clearTimeout(holdTimer.current); holdTimer.current = null; }
      holdStart.current = null;
    }
  }, []);

  useEffect(() => () => { if (holdTimer.current) clearTimeout(holdTimer.current); }, []);

  /* Fetch up to 3 participant avatars for the stack preview */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let userIds: string[] = [];
      if (plan.is_auto_generated) {
        // Carousel group: all joiners for this activity_type + city
        const { data: joins, count } = await supabase
          .from("activity_joins")
          .select("user_id", { count: "exact" })
          .eq("activity_type", plan.activity_type)
          .eq("city", plan.city)
          .gt("expires_at", joinCutoffIso(plan.activity_type))
          .limit(3);
        userIds = joins?.map((j: { user_id: string }) => j.user_id) ?? [];
        if (!cancelled) setJoinCount(count ?? 0);
      } else {
        // User-created plan: joiners for this specific activity_id
        const { data: joins, count } = await supabase
          .from("activity_joins")
          .select("user_id", { count: "exact" })
          .eq("activity_id", plan.id)
          .limit(3);
        userIds = joins?.map((j: { user_id: string }) => j.user_id) ?? [];
        if (!cancelled) setJoinCount(count ?? 0);
      }
      if (cancelled || !userIds.length) return;
      const profiles = await Promise.all(
        userIds.map((uid) =>
          supabase.from("profiles").select("name, avatar_url").eq("user_id", uid).maybeSingle()
        )
      );
      if (!cancelled) {
        setPreviewAvatars(profiles.map((r, i) => ({
          user_id: userIds[i],
          name: r.data?.name ?? null,
          avatar_url: r.data?.avatar_url ?? null,
        })));
      }
    })();
    return () => { cancelled = true; };
  }, [plan.id, plan.activity_type, plan.city, plan.is_auto_generated]);

  const handleJoin = async () => {
    if (joining) return;
    setJoining(true);
    try {
      const result = await onJoinInPlace();
      if (result.success) {
        setJoinedLocally(true);
        setJoinCount(prev => (prev ?? 0) + 1);
      }
    } finally {
      setJoining(false);
    }
  };

  const planTitle = !plan.isCarouselJoin && plan.note
    ? plan.note
    : t(
        `activities.${ACTIVITY_TRANSLATION_KEYS[plan.activity_type] ?? ""}`,
        getActivityLabel(plan.activity_type)
      );

  const dateLabel = (() => {
    if (!plan.scheduled_for) return null;
    const d = parseDbDate(plan.scheduled_for);
    const day = isToday(d) ? t('common.today', 'Today') : isTomorrow(d) ? t('common.tomorrow', 'Tomorrow') : format(d, "EEE, d MMM");
    // Auto-generated (carousel) plans carry a synthetic noon scheduled_for —
    // it only encodes which DAY the card is for, never a real time of day.
    // Show the activity type's actual start time instead of formatting that
    // placeholder noon straight out of scheduled_for.
    const time = plan.is_auto_generated
      ? ACTIVITY_START_TIMES[plan.activity_type]
      : format(d, "h:mm a");
    return time ? `${day} · ${time}` : day;
  })();

  // Opens the in-app share sheet (card preview, recent contacts, Instagram / Messages / Mail)
  // instead of going straight to the OS share sheet — see ShareEventSheet.
  const handleShare = () => setShareOpen(true);

  /* ── Derive action button props ── */
  const actionButton = (() => {
    if (isOwn) {
      return { label: t('plans.enterChat', 'Enter chat'), handler: onEnterChat, disabled: false };
    }
    if (isJoined) {
      return { label: t('plans.enterChat', 'Enter chat'), handler: onEnterChat, disabled: false };
    }
    if (externalUrl) {
      return { label: t('plans.registerBtn', 'Register'), handler: () => openExternal(externalUrl), disabled: false };
    }
    if (isPaid) {
      // Looks and reads like a free plan's JOIN; tapping it opens the price + payment screen instead of joining directly.
      return { label: t('plans.joinBtn', 'JOIN'), handler: onPayForPlan, disabled: false };
    }
    return {
      label: joining ? t('plans.joiningBtn', 'Joining…') : t('plans.joinBtn', 'JOIN'),
      handler: handleJoin,
      disabled: joining,
    };
  })();

  return (
    <div
      ref={cardRef}
      className={cn("relative w-full flex-shrink-0 overflow-hidden", plan.is_auto_generated ? "bg-white" : "bg-black")}
      style={{ height: inline ? "100%" : "100dvh", scrollSnapAlign: "start", scrollSnapStop: "always" }}
    >
      {plan.promo_video_url ? (
        /* ── Video card ── */
        <>
          {/* Tap to toggle mute — onClick only fires on taps, not swipes */}
          <button
            type="button"
            onClick={() => {
              // The lift-off after a hold-to-pause isn't a tap.
              if (ignoreNextTap.current) { ignoreNextTap.current = false; return; }
              setMuted((m) => !m);
            }}
            onPointerDown={handleHoldStart}
            onPointerMove={handleHoldMove}
            onPointerUp={endHold}
            onPointerCancel={endHold}
            onPointerLeave={endHold}
            onContextMenu={(e) => e.preventDefault()}
            className="absolute inset-0 w-full h-full cursor-pointer bg-transparent border-0 p-0 select-none"
            style={{ zIndex: 1, WebkitTouchCallout: "none", WebkitUserSelect: "none" }}
            aria-label={muted ? "Unmute video" : "Mute video"}
          >
            <video
              ref={videoRef}
              src={plan.promo_video_url}
              playsInline
              muted
              loop
              onLoadedMetadata={handleLoadedMetadata}
              className={cn("w-full h-full", lowRes ? "object-contain" : "object-cover")}
            />
          </button>

          {/* Gradient scrim */}
          <div
            className="absolute inset-0 pointer-events-none"
            style={{
              background:
                "linear-gradient(to top, rgba(0,0,0,0.75) 0%, rgba(0,0,0,0.15) 45%, transparent 100%)",
              zIndex: 2,
            }}
          />

          {/* Shown while a finger is holding the video paused */}
          {holdPaused && (
            <div
              className="absolute inset-0 flex items-center justify-center pointer-events-none"
              style={{ zIndex: 3 }}
              aria-hidden="true"
            >
              <div className="w-16 h-16 rounded-full flex items-center justify-center bg-black/40 backdrop-blur-sm">
                <Pause className="w-7 h-7 text-white" fill="white" />
              </div>
            </div>
          )}

          {/* Speaker indicator — subtle, top-right */}
          <div
            className="absolute top-14 right-4 w-8 h-8 rounded-full flex items-center justify-center pointer-events-none"
            style={{
              background: "rgba(0,0,0,0.35)",
              backdropFilter: "blur(6px)",
              WebkitBackdropFilter: "blur(6px)",
              zIndex: 3,
            }}
          >
            {muted
              ? <VolumeX className="w-3.5 h-3.5 text-white/70" />
              : <Volume2 className="w-3.5 h-3.5 text-white" />
            }
          </div>
        </>
      ) : plan.promo_image_url ? (
        /* ── Photo card — creator-uploaded, takes priority over every
             other fallback below (same rank as video, just a still). ── */
        <>
          <PlanGallery
            images={planImages(plan.promo_image_url, plan.promo_image_urls)}
            alt={plan.note || getActivityLabel(plan.activity_type)}
            className="absolute inset-0"
            dotsClassName="top-24"
          />
          <div
            className="absolute inset-0 pointer-events-none"
            style={{
              background:
                "linear-gradient(to top, rgba(0,0,0,0.75) 0%, rgba(0,0,0,0.15) 45%, transparent 100%)",
              zIndex: 2,
            }}
          />
        </>
      ) : (
        /* ── No promo media card ──
             Fallback chain:
             1. is_auto_generated        → activity-type image (never a face)
             2. creator's chosen background (if they picked one) → that, full-bleed
             3. creator_avatar           → full-bleed creator photo
             4. getActivityIcon          → activity-type image
             5. last resort              → purple gradient + name initial
             A deliberately-picked background used to sit at the very bottom of
             this chain — behind creator_avatar AND the activity's own stock
             image — so picking one could never actually show for any activity
             type that has a stock image (Dinner, Drinks, …). It's now tier 2:
             below only the fixed auto-generated treatment, above everything
             else, since picking a background is an explicit, deliberate
             choice that should win over any default.
        ── */
        <>
          {plan.is_auto_generated ? (
            /* Auto-generated plan: carousel-style circle over a photo of the
               city (these used to sit on black-and-white landmark
               illustrations), on top of the soft time-of-day wash Home uses
               for any city without a photo yet. */
            <div
              className="absolute inset-0 flex items-center justify-center"
              style={{ background: getTimeOfDayGradient("bottom") }}
            >
              {cityPhoto && <PlanBackgroundFill bg={cityPhoto} />}
              {/* Tap the Dinner/Brunch circle for a preview: when, where, who is in. `relative` keeps it above the photo. */}
              <button type="button" onClick={() => setPreviewOpen(true)} aria-label={t("plans.preview", "See details")}
                className="relative w-40 h-40 rounded-full bg-card flex items-center justify-center shadow-2xl active:scale-95 transition-transform">
                {getActivityIcon(plan.activity_type) ? (
                  <LivingActivityIcon
                    activityType={plan.activity_type}
                    src={getActivityIcon(plan.activity_type)!}
                    alt={plan.activity_type}
                    variant="bg"
                    className="w-full h-full rounded-full bg-cover bg-center bg-no-repeat"
                  />
                ) : (
                  <span className="text-5xl flex items-center justify-center w-full h-full">
                    {getActivityEmoji(plan.activity_type)}
                  </span>
                )}
              </button>
            </div>
          ) : whiteCard ? (
            <div className="absolute inset-0 bg-white" />
          ) : selectedBackground ? (
            /* Creator deliberately picked a background — it wins over the
               activity's own stock image and even over their avatar photo,
               full-bleed, same as the "last resort" render below used to
               look when nothing else was available. A scattered print of
               the activity's own emoji on top (coffee cups, cocktails, …)
               when there's a real match — skipped for "general"/unmatched
               plans, which would otherwise just scatter the generic 📍, and
               skipped on photo backgrounds (the city shots), where floating
               emoji just sit on top of a picture that already says enough. */
            <>
              <PlanBackgroundFill bg={selectedBackground} />
              {!selectedBackground.image && planEmojis.length > 0 && (
                <EmojiScatterPattern emojis={planEmojis} seed={plan.id} />
              )}
            </>
          ) : stillLoading ? (
            /* First paint, host's photo and chosen background not here yet: show the same gradient the
               framed-avatar card sits on (and the activity's floating emoji), so the real card just
               fills in instead of flashing something else. */
            <>
              <div className="absolute inset-0" style={{ background: "linear-gradient(135deg, #0ea5e9 0%, #2563eb 35%, #14b8a6 70%, #22c55e 100%)" }} />
              {planEmojis.length > 0 && <EmojiScatterPattern emojis={planEmojis} seed={plan.id} />}
            </>
          ) : plan.creator_avatar ? (
            /* User-created with avatar: full-bleed, or framed on the same
               purple/pink/blue gradient used behind the chat header if
               small — a flat bg-white (and, before that, a blurred copy of
               the avatar itself) behind it used to read as a stark cutout
               box or a muddy blob instead of blending in. */
            <div
              className="absolute inset-0 flex items-center justify-center overflow-hidden"
              style={smallImage ? { background: "linear-gradient(135deg, #0ea5e9 0%, #2563eb 35%, #14b8a6 70%, #22c55e 100%)" } : undefined}
            >
              {smallImage && planEmojis.length > 0 && (
                <EmojiScatterPattern emojis={planEmojis} seed={plan.id} />
              )}
              <img
                src={plan.creator_avatar}
                alt={plan.creator_name || ""}
                onLoad={(e) => {
                  const { naturalWidth, naturalHeight } = e.currentTarget;
                  setSmallImage(Math.max(naturalWidth, naturalHeight) < 600);
                }}
                className={cn(
                  smallImage
                    ? "relative max-w-[92%] max-h-[92%] object-contain rounded-lg shadow-2xl"
                    : "absolute inset-0 w-full h-full object-cover"
                )}
              />
            </div>
          ) : getActivityIcon(plan.activity_type) ? (
            /* User-created, no avatar: fall back to activity-type image */
            <div className="absolute inset-0">
              <LivingActivityIcon
                activityType={plan.activity_type}
                src={getActivityIcon(plan.activity_type)!}
                alt={plan.activity_type}
                className="w-full h-full object-cover"
              />
            </div>
          ) : (
            /* Last resort: no background was picked (that's tier 2, above) and
               there's no avatar or stock image either — default purple
               gradient + name initial. */
            <>
              <div
                className="absolute inset-0"
                style={{ background: "linear-gradient(135deg, rgba(30,64,175,0.9) 0%, rgba(37,99,235,0.85) 50%, rgba(30,64,175,0.8) 100%)" }}
              />
              {planEmojis.length > 0 && (
                <EmojiScatterPattern emojis={planEmojis} seed={plan.id} />
              )}
              <div className="absolute inset-0 flex items-center justify-center">
                <div className="w-28 h-28 rounded-full overflow-hidden border-4 border-white/30 shadow-xl flex items-center justify-center bg-white/10">
                  <span className="text-5xl font-bold text-white">
                    {plan.creator_name?.charAt(0)?.toUpperCase() || "?"}
                  </span>
                </div>
              </div>
            </>
          )}
          {/* Gradient scrim for bottom overlay — skipped for an auto-generated
              card on the plain light time-of-day wash (a black scrim there just
              muddies the color into gray), but needed once that card has a
              city photo behind its text. */}
          {(!plan.is_auto_generated || cityPhoto) && !whiteCard && (
            <div
              className="absolute inset-0 pointer-events-none"
              style={{ background: "linear-gradient(to top, rgba(0,0,0,0.65) 0%, transparent 50%)" }}
            />
          )}
        </>
      )}

      {/* ── Right-side action column: avatar stack + CHAT/JOIN button ── */}
      <div
        className="absolute right-4 z-10 flex flex-col items-center gap-4"
        style={{ top: "50%", transform: "translateY(-50%)", pointerEvents: "auto" }}
      >
        {/* Avatar stack — each avatar independently tappable to that person's
            profile; the "+N" (when there are more than shown) opens the full
            participant list instead. */}
        {previewAvatars.length > 0 && (
          <div className="flex flex-col items-center gap-1">
            <div className="flex flex-col items-center -space-y-2">
              {previewAvatars.slice(0, 3).map((a, i) => (
                <button
                  key={a.user_id || i}
                  type="button"
                  onClick={() => onViewParticipantProfile(a.user_id, a.name, a.avatar_url)}
                  className="transition-opacity hover:opacity-80"
                >
                  <Avatar className="w-8 h-8 border-2 border-white/60 shadow-md">
                    <AvatarImage src={getDisplayAvatarUrl(a.avatar_url)} />
                    <AvatarFallback className="bg-white/20 text-white">
                      <User className="w-3 h-3" />
                    </AvatarFallback>
                  </Avatar>
                </button>
              ))}
            </div>
            {((joinCount ?? plan.participant_count ?? 0) > 3) && (
              <button
                type="button"
                onClick={() => setParticipantsOpen(true)}
                className="text-white text-[11px] font-semibold mt-1 leading-none transition-opacity hover:opacity-80"
                style={{ textShadow: "0 1px 3px rgba(0,0,0,0.9)" }}
              >
                +{(joinCount ?? plan.participant_count ?? 0) - 3}
              </button>
            )}
          </div>
        )}

        {/* Tickets: the organizer's own page, for an event found on the web */}
        {isWebEvent && ticketUrl && (
          <button
            type="button"
            onClick={() => openExternal(ticketUrl)}
            aria-label={t('discover.tickets', 'Tickets')}
            className="flex flex-col items-center gap-1 transition-opacity hover:opacity-80"
          >
            <ArrowUpRight className="w-6 h-6 text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.9)]" strokeWidth={2.4} />
            <span className="text-white text-[10px] font-semibold leading-none" style={{ textShadow: "0 1px 3px rgba(0,0,0,0.9)" }}>{t('discover.tickets', 'Tickets')}</span>
          </button>
        )}

        {/* CHAT / JOIN button */}
        <button
          type="button"
          onClick={actionButton.handler}
          disabled={actionButton.disabled}
          aria-label={actionButton.label}
          className="flex flex-col items-center gap-1.5 transition-all hover:opacity-90 disabled:opacity-60"
        >
          {/* Circle */}
          <div
            className="w-14 h-14 rounded-full flex items-center justify-center shadow-xl"
            style={{
              background: "#ffffff",
              backdropFilter: "blur(4px)",
              WebkitBackdropFilter: "blur(4px)",
            }}
          >
            {(isOwn || isJoined) ? (
              <span className="text-sm font-bold tracking-wide animate-gradient-shift" style={{ backgroundClip: "text", WebkitTextFillColor: "transparent" }}>CHAT</span>
            ) : externalUrl ? (
              <ArrowUpRight className="w-7 h-7 text-gray-900" strokeWidth={2.4} />
            ) : joining ? (
              <div className="w-5 h-5 border-2 border-black/40 border-t-transparent rounded-full animate-spin" />
            ) : (
              <span className="text-sm font-bold tracking-wide animate-gradient-shift" style={{ backgroundClip: "text", WebkitTextFillColor: "transparent" }}>JOIN</span>
            )}
          </div>
          {/* Label beneath circle — shown while joining, and for an organizer's own sign-up link */}
          {!isOwn && !isJoined && externalUrl && (
            <span className="text-white text-[11px] font-semibold leading-none" style={{ textShadow: "0 1px 3px rgba(0,0,0,0.9)" }}>
              {t('plans.registerBtn', 'Register')}
            </span>
          )}
          {joining && (
            <span
              className="text-white text-[11px] font-semibold leading-none"
              style={{ textShadow: "0 1px 3px rgba(0,0,0,0.9)" }}
            >
              Joining…
            </span>
          )}
        </button>

        {/* Share to a friend — below the CHAT / JOIN button */}
        <button
          type="button"
          onClick={handleShare}
          aria-label={t('plans.sharePlan', 'Share this plan')}
          className="flex items-center justify-center p-1 transition-opacity hover:opacity-80"
        >
          <Send className="w-6 h-6 text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.9)]" />
        </button>

        {/* Options menu — own plan only, replaces where a report flag would
            otherwise sit for the owner */}
        {isOwn && (
          <PlanOptionsMenu
            activity={plan}
            isCreator
            otherParticipantsCount={joinCount ?? plan.participant_count ?? 0}
            isPaidPlan={isPaid}
            onDeleted={() => { onClose(); onPlanDeleted?.(plan.id); }}
            onBackgroundChange={(bg) => { setLocalBackgroundId(bg); onPlanBackgroundChanged?.(plan.id, bg); }}
            triggerClassName="flex items-center justify-center p-1 transition-opacity hover:opacity-80"
            iconClassName="w-6 h-6 text-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.9)]"
          />
        )}
      </div>

      {/* ── Bottom overlay: avatar + title + meta ──
           paddingBottom = 64px (tab bar) + safe-area-inset-bottom + 36px breathing room
           zIndex: 5 — must sit above the video mute-button (z:1), scrim (z:2), speaker (z:3) */}
      <div
        className="absolute bottom-0 left-0 right-0 px-4 pointer-events-none"
        style={{ paddingBottom: "calc(64px + env(safe-area-inset-bottom, 0px) + 36px)", zIndex: 5 }}
      >
        <div className="flex items-end gap-3">
          {/* Creator avatar — tappable. Auto-generated open groups (e.g. the standard
              Dinner/Brunch overflow slots) don't have a meaningful single "creator" —
              the user_id on the row is just whoever's join happened to spin up that
              slot, not an owner. Hide it here the same way the plans list already does
              (see the "!plan.is_auto_generated" check there) instead of misleadingly
              crediting/linking to that person. */}
          {!plan.is_auto_generated && (
            <div className="flex items-center shrink-0" style={{ pointerEvents: "auto", visibility: stillLoading ? "hidden" : undefined }}>
              <button
                type="button"
                onClick={onViewProfile}
                className="w-12 h-12 rounded-full overflow-hidden border-2 border-white/50 shadow-lg shrink-0 flex items-center justify-center bg-white/10"
              >
                {plan.creator_avatar ? (
                  <img
                    src={plan.creator_avatar}
                    alt={plan.creator_name || ""}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <span className="text-lg font-bold text-white">
                    {plan.creator_name?.charAt(0)?.toUpperCase() || "?"}
                  </span>
                )}
              </button>
              {/* Co-hosts — tappable, same as the creator avatar */}
              {plan.cohosts?.slice(0, 5).map((cohost) => (
                <button
                  key={cohost.user_id}
                  type="button"
                  onClick={() => onViewParticipantProfile(cohost.user_id, cohost.name ?? null, cohost.avatar_url ?? null)}
                  className="w-9 h-9 rounded-full overflow-hidden border-2 border-white/50 shadow-lg shrink-0 flex items-center justify-center bg-white/10"
                  style={{ marginLeft: -10 }}
                >
                  {cohost.avatar_url ? (
                    <img src={cohost.avatar_url} alt={cohost.name || ""} className="w-full h-full object-cover" />
                  ) : (
                    <span className="text-sm font-bold text-white">
                      {(cohost.name || "?").charAt(0).toUpperCase()}
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}

          {/* Dark text on the light auto-generated wash (no black scrim behind
              it), white text with a shadow everywhere else (photo/video/color
              backgrounds of unpredictable brightness). */}
          <div
            className="flex-1 min-w-0"
            style={lightText ? { textShadow: "0 1px 4px rgba(0,0,0,0.7)" } : undefined}
          >
            {/* "Post like this" quick posts have no title at all — just the
                media plus the creator's name and city/date below. */}
            {plan.is_quick_post ? null : plan.description?.trim() ? (
              <button
                type="button"
                onClick={() => setShowDescription(true)}
                className={cn(
                  "block w-full font-bold text-base leading-tight truncate text-left underline underline-offset-2",
                  lightText ? "text-white decoration-white/40" : "text-gray-900 decoration-gray-400"
                )}
                style={{ pointerEvents: "auto" }}
              >
                {/* Discovery-carousel entries (other cities' open groups) store a day
                    hint like "This Saturday" in `note` — never a real title — so
                    always show the activity type label for those. Same gate the
                    Plans list already uses (isCarouselJoin), not is_auto_generated:
                    a user's OWN joined auto-generated slot has no note at all, but a
                    discovery-carousel card's note is a day hint, not a title. */}
                {planTitle}
              </button>
            ) : (
              <p className={cn("font-bold text-base leading-tight truncate", lightText ? "text-white" : "text-gray-900")}>
                {planTitle}
              </p>
            )}
            {!plan.is_auto_generated && plan.creator_name && (
              <button
                type="button"
                onClick={onViewProfile}
                className="block w-full text-white/80 text-sm mt-0.5 truncate text-left"
                style={{ pointerEvents: "auto", visibility: stillLoading ? "hidden" : undefined }}
              >
                {plan.creator_name}
              </button>
            )}
            <p className={cn("text-sm mt-0.5 truncate", lightText ? "text-white/80" : "text-gray-500")}>
              {plan.city}{dateLabel ? ` · ${dateLabel}` : ""}
            </p>
          </div>

          {/* Report button — never shown on your own plan */}
          {!isOwn && !plan.is_auto_generated && (
            <div style={{ pointerEvents: "auto" }}>
              <ReportContentButton contentId={plan.id} contentType="post" iconOnly />
            </div>
          )}
        </div>

      </div>

      {shareOpen && <ShareEventSheet plan={plan} onClose={() => setShareOpen(false)} />}

      {previewOpen && (
        <GroupPreviewSheet
          activityType={plan.activity_type}
          city={plan.city}
          title={planTitle}
          dateLabel={dateLabel}
          icon={getActivityIcon(plan.activity_type)
            ? <img src={getActivityIcon(plan.activity_type)!} alt="" className="h-full w-full object-cover" />
            : <span className="flex h-full w-full items-center justify-center text-3xl">{getActivityEmoji(plan.activity_type)}</span>}
          actionLabel={actionButton.label}
          actionDisabled={actionButton.disabled}
          onAction={() => void actionButton.handler?.()}
          onClose={() => setPreviewOpen(false)}
        />
      )}

      {/* Description dialog — same header treatment as the paid-plan
          ActivityDetailDialog (avatar + emoji + title + tappable "by
          {name}"), just with the description text as the body instead of
          the join/payment details. */}
      {plan.description?.trim() && (
        <PlanDescriptionDialog
          open={showDescription}
          onOpenChange={setShowDescription}
          activity={{
            activity_type: plan.activity_type,
            title: planTitle,
            description: plan.description,
            creator_name: plan.creator_name,
            creator_avatar: plan.creator_avatar,
          }}
          onCreatorClick={() => {
            // Only one dialog on screen at a time — close this one as the
            // profile dialog takes over, instead of stacking on top of it.
            setShowDescription(false);
            onViewProfile();
          }}
        />
      )}

      {/* Participants dialog — portal-rendered, not constrained by scroll container */}
      {plan.is_auto_generated ? (
        <ParticipantsListDialog
          open={participantsOpen}
          onOpenChange={setParticipantsOpen}
          activityType={plan.activity_type}
          city={plan.city}
          onViewProfile={onViewParticipantProfile}
        />
      ) : (
        <PlanParticipantsDialog
          open={participantsOpen}
          onOpenChange={setParticipantsOpen}
          activity={{
            id: plan.id,
            user_id: plan.user_id,
            activity_type: plan.activity_type,
            city: plan.city,
            scheduled_for: plan.scheduled_for || '',
            created_at: '',
            updated_at: '',
            is_active: true,
            note: plan.note,
            price_amount: plan.price_amount,
            creator_name: plan.creator_name,
            creator_avatar: plan.creator_avatar,
            participant_count: plan.participant_count,
          } as UserActivity}
          onViewProfile={onViewParticipantProfile}
        />
      )}
    </div>
  );
}

/* ── Feed ──────────────────────────────────────────────────────────────────── */
export function PlanSwipeFeed({
  plans,
  startIndex,
  myCity,
  onClose,
  onJoinInPlace,
  onPayForPlan,
  onEnterChat,
  onViewProfile,
  inline = false,
  onPlanDeleted,
  onPlanBackgroundChanged,
  showDiscover = false,
  onProposePlan,
  autoDiscover = false,
  onAutoDiscoverHandled,
}: PlanSwipeFeedProps) {
  const { user } = useAuth();
  const { t: tr } = useTranslation();
  const discover = useDiscoverEvents(showDiscover, myCity);
  const [interestsOpen, setInterestsOpen] = useState(false);
  // Type filter for the "Find on the web" cards: null = the top picks; otherwise every saved event of that kind.
  const [typeFilter, setTypeFilter] = useState<string | null>(null);
  const topPicks = useMemo(() => discover.events.filter((e) => e.featured !== false), [discover.events]);
  const typeCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of discover.events) m.set(e.category ?? "other", (m.get(e.category ?? "other") ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count }));
  }, [discover.events]);
  // Every kind of event is always offered in the search row (those with saved events first, the rest dimmed after them).
  const kindChips = useMemo(() => {
    const ORDER = ["music", "food", "nightlife", "outdoors", "art", "sports", "wellness", "tech", "social", "other"];
    const counts = new Map(typeCounts.map((c) => [c.name, c.count]));
    const names = [...typeCounts.map((c) => c.name), ...ORDER.filter((k) => !counts.has(k))];
    return names.map((name) => ({ name, count: counts.get(name) ?? 0 }));
  }, [typeCounts]);
  // Search over every saved event (top picks and the wider pool), by title, place, kind and description.
  const [searchOpen, setSearchOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  // While the search is open the keyboard shrinks the screen; the card the person was on must stay where it is.
  const anchorIdxRef = useRef<number | null>(null);
  // The feed's height is frozen while the search is open: the keyboard shrinks the screen, and cards that follow it
  // (the globe card re-centres its content) visibly jump twice.
  const feedRootRef = useRef<HTMLDivElement>(null);
  const [frozenH, setFrozenH] = useState<number | null>(null);
  const [anchorOn, setAnchorOn] = useState(false);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  useEffect(() => {
    const id = setTimeout(() => setDebouncedQuery(query.trim()), 250);
    return () => clearTimeout(id);
  }, [query]);
  const shownEvents = useMemo(() => {
    // A kind chosen in the search panel shows every saved event of that kind; otherwise the top picks.
    const base = typeFilter ? discover.events.filter((e) => (e.category ?? "other") === typeFilter) : (debouncedQuery ? discover.events : topPicks);
    if (debouncedQuery) {
      const fold = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
      const words = fold(debouncedQuery).split(/\s+/).filter(Boolean);
      return base.filter((e) => {
        const hay = fold(`${e.title} ${e.venue ?? ""} ${e.address ?? ""} ${e.description ?? ""} ${tr(`discover.cat.${e.category ?? "other"}`, e.category ?? "")}`);
        return words.every((w) => hay.includes(w));
      });
    }
    return base;
  }, [debouncedQuery, typeFilter, discover.events, topPicks, tr]);
  // The filter belongs to the list it was chosen on: a new search or another city starts at the top picks again.
  useEffect(() => { setTypeFilter(null); setQuery(""); setDebouncedQuery(""); }, [myCity, discover.run?.ran_at]);
  const scrollRef = useRef<HTMLDivElement>(null);

  /* Re-sort whenever plans or myCity changes so enriched data (e.g. promo_video_url)
     is reflected without remounting the feed. */
  const sorted = useMemo(() => sortFeedPlans(plans, myCity), [plans, myCity]);

  /* Infinite loop: prepend a duplicate render of the last plan and append a
     duplicate render of the first plan (same underlying plan object — only the
     React key differs, so participant counts/join state/actions all stay
     correct even while a duplicate is on screen). Reaching either duplicate
     snaps the *real* card into view a moment later (see the scroll-settle
     effect below), so swiping past the last plan lands on the first one and
     vice versa instead of dead-ending. Real indices in `looped` are offset by
     +1 because of the leading duplicate. Skipped when there's only one plan —
     looping a single card to itself is meaningless. */
  type FeedItem =
    | { key: string; kind: "plan"; plan: FeedPlan }
    | { key: string; kind: "discover-cta" }
    | { key: string; kind: "propose" }
    | { key: string; kind: "discover-event"; event: import("@/hooks/useDiscoverEvents").DiscoveredEvent };
  const itemId = (item: FeedItem) => (item.kind === "plan" ? item.plan.id : item.key.replace(/__loop-(head|tail)$/, ""));
  const base = useMemo<FeedItem[]>(() => {
    const items: FeedItem[] = sorted.map((plan) => ({ key: plan.id, kind: "plan", plan }));
    if (showDiscover && sorted.length > 0) {
      items.push({ key: "discover-cta", kind: "discover-cta" });
      for (const event of shownEvents) items.push({ key: `discover-${event.id}`, kind: "discover-event", event });
      // Only reached by scrolling through everything else.
      if (onProposePlan) items.push({ key: "propose-plan", kind: "propose" });
    }
    return items;
  }, [sorted, showDiscover, shownEvents, onProposePlan]);
  const looped = useMemo<FeedItem[]>(() => {
    if (base.length <= 1) return base;
    // Scrolling back past the first card wraps to the last one, but never onto "Propose a plan": that card is
    // only ever reached by scrolling forward through everything.
    const last = base[base.length - 1];
    const head = last.kind === "propose" ? base[base.length - 2] : last;
    const tail = base[0];
    return [{ ...head, key: `${head.key}__loop-head` }, ...base, { ...tail, key: `${tail.key}__loop-tail` }];
  }, [base]);
  const isLooping = looped.length > base.length;
  const realOffset = isLooping ? 1 : 0;

  /* Re-anchor on the same plan when the underlying list refreshes (e.g. right
     after joining, or after changing a plan's background — either writes to
     the DB, which the realtime subscription picks up and re-fetches, giving
     `looped` a new array identity with fresh data). Without this, scroll
     position is a raw pixel offset with nothing tying it back to a specific
     plan, so a refetch mid-view silently lands the viewer on whatever plan
     now happens to sit at that same pixel range — which reads as "that
     action scrolled me to the next plan" even though no scroll gesture
     happened.
     The tracking listener is registered ONCE (mount) and reads `looped` via
     a ref, not a dependency — it used to re-subscribe whenever `looped`
     changed, and that re-subscribe's own immediate read ran BEFORE the
     re-anchor effect below on every such change, overwriting
     visiblePlanIdRef with "whatever plan the stale scroll position now
     points at in the NEW array" right before the re-anchor effect needed
     the OLD, correct value to find where that plan went. Keeping the
     listener stable means visiblePlanIdRef only ever updates from a real
     scroll event, never from a data refresh. */
  const visiblePlanIdRef = useRef<string | null>(null);
  const loopedForTrackingRef = useRef(looped);
  loopedForTrackingRef.current = looped;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const track = () => {
      const clientHeight = el.clientHeight;
      if (!clientHeight) return;
      const idx = Math.round(el.scrollTop / clientHeight);
      const it = loopedForTrackingRef.current[idx];
      visiblePlanIdRef.current = it ? itemId(it) : null;
    };
    track();
    el.addEventListener("scroll", track, { passive: true });
    return () => el.removeEventListener("scroll", track);
  }, []);

  const goToDiscover = useCallback((kind: "discover-event" | "discover-cta") => {
    requestAnimationFrame(() => {
      const el = scrollRef.current;
      const idx = loopedForTrackingRef.current.findIndex((it) => it.kind === kind);
      if (el && el.clientHeight && idx >= 0) { anchorIdxRef.current = idx; el.scrollTo({ top: idx * el.clientHeight }); }
    });
  }, []);

  // Keep the anchored card in view while the keyboard slides in or out (and for a moment after the search closes).
  useEffect(() => {
    if (searchOpen) { setAnchorOn(true); return; }
    if (!anchorOn) return;
    const id = setTimeout(() => setAnchorOn(false), 800);
    return () => clearTimeout(id);
  }, [searchOpen, anchorOn]);
  useEffect(() => { if (!searchOpen && !anchorOn) setFrozenH(null); }, [searchOpen, anchorOn]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!anchorOn || !el) { anchorIdxRef.current = null; return; }
    if (anchorIdxRef.current == null) anchorIdxRef.current = Math.round(el.scrollTop / (el.clientHeight || 1));
    const ro = new ResizeObserver(() => {
      const a = anchorIdxRef.current;
      if (a != null && el.clientHeight) el.scrollTop = a * el.clientHeight;
    });
    ro.observe(el);
    // A swipe by the person while searching moves the anchor to where they land.
    const onTouchEnd = () => setTimeout(() => { if (el.clientHeight) anchorIdxRef.current = Math.round(el.scrollTop / el.clientHeight); }, 400);
    el.addEventListener("touchend", onTouchEnd, { passive: true });
    return () => { ro.disconnect(); el.removeEventListener("touchend", onTouchEnd); };
  }, [anchorOn]);
  useEffect(() => {
    if (searchOpen && (debouncedQuery || typeFilter)) goToDiscover("discover-event");
  }, [searchOpen, debouncedQuery, typeFilter, goToDiscover]);
  // Open: the feed's height is frozen first (the keyboard shrinks the screen), then the field takes focus in the same tap.
  const openSearch = () => {
    if (!searchOpen) { setFrozenH(feedRootRef.current?.offsetHeight ?? null); setSearchOpen(true); }
    searchInputRef.current?.focus();
  };
  // "N events found" was tapped: close the search but keep the filter, and go to the first of those events in the feed.
  const applySearch = () => { searchInputRef.current?.blur(); setSearchOpen(false); goToDiscover("discover-event"); };
  const filterActive = !!(debouncedQuery || typeFilter);
  const filterLabel = [typeFilter ? tr(`discover.cat.${typeFilter}`, typeFilter) : "", debouncedQuery].filter(Boolean).join(" · ");
  const closeSearch = () => { searchInputRef.current?.blur(); setSearchOpen(false); setQuery(""); setDebouncedQuery(""); setTypeFilter(null); goToDiscover("discover-cta"); };

  const loopedRef = useRef(looped);
  useEffect(() => {
    if (loopedRef.current === looped) return;
    const prevLooped = loopedRef.current;
    loopedRef.current = looped;
    const el = scrollRef.current;
    const clientHeight = el?.clientHeight;
    if (!el || !clientHeight || !visiblePlanIdRef.current) return;
    const newIdx = looped.findIndex((item) => itemId(item) === visiblePlanIdRef.current);
    if (newIdx === -1) return;
    const oldIdx = Math.round(el.scrollTop / clientHeight);
    // Only the real card that occupied `oldIdx` in the previous array moved —
    // re-anchor only if its position actually changed, so this never fights
    // an in-progress swipe gesture for a case where nothing shifted.
    if ((prevLooped[oldIdx] ? itemId(prevLooped[oldIdx]) : null) === visiblePlanIdRef.current && oldIdx === newIdx) return;
    el.scrollTop = newIdx * clientHeight;
  }, [looped]);

  /* Find where the tapped plan lands in the sorted array */
  const resolvedStart = (() => {
    const tappedId = plans[startIndex]?.id;
    if (!tappedId) return 0;
    const idx = sorted.findIndex((p) => p.id === tappedId);
    return idx >= 0 ? idx : 0;
  })();

  /* Scroll to the starting card on mount (instant, no animation), then apply a
     touch-scroll "wake up" nudge — the same WKWebView fix used elsewhere in the
     app (useScrollNudge). Jumping scrollTop via JS on a freshly-mounted overflow
     container can leave WKWebView's momentum-scroll engine in a state where the
     card renders in the right place but subsequent touch/swipe gestures don't
     register until the OS "catches up" on its own — which is exactly why opening
     the feed on any card other than the first (e.g. a plan sorted to the bottom
     of the list) used to make the feed feel stuck on that single card. A
     synchronous 1px scroll-and-back right after the jump forces it to recognize
     scrollability immediately, regardless of where we start. */
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const startTarget = resolvedStart + realOffset;
    // Use requestAnimationFrame so the DOM is fully painted before we scroll
    // The feed can mount before it has a height (clientHeight 0), which used to leave it on the wrap-around copy at
    // the very top; wait until it has laid out before placing it.
    let id = 0;
    let tries = 0;
    const place = () => {
      if (!el.clientHeight && tries++ < 40) { id = requestAnimationFrame(place); return; }
      if (startTarget !== 0) {
        el.scrollTop = startTarget * el.clientHeight;
      }
      const prev = el.scrollTop;
      el.scrollTop = prev + 1;
      el.scrollTop = prev;
    };
    id = requestAnimationFrame(place);
    return () => cancelAnimationFrame(id);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /* Wraparound: once scrolling settles on a clone card (the loop-head clone at
     index 0, or the loop-tail clone at the very end), silently jump to the
     matching real card at the opposite end of the list — same index arithmetic,
     no animation, so it reads as a seamless loop instead of a visible reset.
     Each jump gets the same WKWebView "wake up" nudge as the initial mount
     scroll: a raw JS scrollTop assignment (not a native scroll/snap gesture)
     can leave the touch-scroll engine frozen right after — the card lands in
     the right spot, but the next swipe doesn't register at all. Without this,
     looping worked once (visually landing back on the first card) and then
     went dead, which is exactly what going all the way around back to the
     first card and getting stuck there looked like. */
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !isLooping) return;
    let settleTimer: ReturnType<typeof setTimeout>;
    const lastIndex = looped.length - 1;
    const wake = () => {
      const prev = el.scrollTop;
      el.scrollTop = prev + 1;
      el.scrollTop = prev;
    };
    const handleScroll = () => {
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        const clientHeight = el.clientHeight;
        if (!clientHeight) return;
        const currentIndex = Math.round(el.scrollTop / clientHeight);
        if (currentIndex === 0) {
          // Landed on the loop-head clone (visually = last plan) — jump to the real last plan.
          const headKey = loopedForTrackingRef.current[0]?.key.replace(/__loop-head$/, "");
          const target = loopedForTrackingRef.current.findIndex((it, i) => i > 0 && it.key === headKey);
          el.scrollTop = (target > 0 ? target : lastIndex - 1) * clientHeight;
          requestAnimationFrame(wake);
        } else if (currentIndex === lastIndex) {
          // Landed on the loop-tail clone (visually = first plan) — jump to the real first plan.
          el.scrollTop = 1 * clientHeight;
          requestAnimationFrame(wake);
        }
      }, 120); // let scroll-snap settle before checking
    };
    el.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", handleScroll);
      clearTimeout(settleTimer);
    };
  }, [isLooping, looped.length]);

  /* Arrived from Home's globe: scroll to the "Find on the web" card and start the search there. The plans list is
     still settling right after arriving (it refetches and re-sorts, and this feed wraps round at its ends), which
     used to push the scroll position onto the wrong card. So for a couple of seconds the feed is held on the
     globe card, unless the person touches it first. */
  const autoDiscoverStarted = useRef(false);
  const pinTimers = useRef<{ iv?: ReturnType<typeof setInterval>; stop?: ReturnType<typeof setTimeout> }>({});
  useEffect(() => {
    if (!autoDiscover || !showDiscover || autoDiscoverStarted.current) return;
    const el = scrollRef.current;
    if (!el || !el.clientHeight || !myCity || !looped.some((item) => item.kind === "discover-cta")) return;
    autoDiscoverStarted.current = true;
    let touched = false;
    const touch = () => { touched = true; };
    el.addEventListener("touchstart", touch, { passive: true });
    el.addEventListener("wheel", touch, { passive: true });
    const pin = () => {
      if (touched) return;
      const idx = loopedForTrackingRef.current.findIndex((item) => item.kind === "discover-cta");
      if (idx < 0 || !el.clientHeight) return;
      const target = idx * el.clientHeight;
      if (Math.abs(el.scrollTop - target) > 2) el.scrollTop = target;
      visiblePlanIdRef.current = "discover-cta";
    };
    pin();
    pinTimers.current.iv = setInterval(pin, 100);
    pinTimers.current.stop = setTimeout(() => {
      clearInterval(pinTimers.current.iv);
      el.removeEventListener("touchstart", touch);
      el.removeEventListener("wheel", touch);
    }, 2500);
    void discover.search();
    onAutoDiscoverHandled?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoDiscover, showDiscover, looped, myCity]);
  useEffect(() => () => { clearInterval(pinTimers.current.iv); clearTimeout(pinTimers.current.stop); }, []);

  const handleViewProfile = useCallback(
    (plan: FeedPlan) => {
      onViewProfile(plan.user_id, plan.creator_name ?? null, plan.creator_avatar ?? null);
    },
    [onViewProfile]
  );

  return (
    <>
      {/* Full-screen overlay (or inline fill when inline=true) */}
      <div ref={feedRootRef} className={inline ? "relative w-full h-full bg-black" : "fixed inset-0 z-50 bg-black"} style={frozenH ? { height: frozenH, minHeight: frozenH, maxHeight: frozenH } : undefined}>
        {/* Back arrow — closes the feed, which reveals whatever was showing
            underneath (list or map), since neither view's own state changes
            while the feed is open. */}
        {!inline && (
          <button
            type="button"
            onClick={onClose}
            className="absolute top-0 left-4 z-20 w-10 h-10 rounded-full bg-black/40 flex items-center justify-center text-white"
            style={{
              top: "calc(env(safe-area-inset-top, 0px) + 0.75rem)",
              backdropFilter: "blur(8px)",
              WebkitBackdropFilter: "blur(8px)",
            }}
          >
            <ChevronLeft className="w-6 h-6" />
          </button>
        )}

        {/* Search the saved "Find on the web" events. A small glass pill at the top right (it does not scroll with the cards):
            tap it and it unfolds into the text field. Tapping outside cancels; tapping "N events found" (or Return)
            closes the search and keeps the filter, so the feed shows only those events. */}
        {showDiscover && discover.events.length > 0 && (
          <>
            {searchOpen && (
              <div
                className="absolute inset-0 z-20"
                onClick={closeSearch}
                aria-hidden="true"
                style={{ background: "rgba(0,0,0,0.28)", backdropFilter: "blur(10px)", WebkitBackdropFilter: "blur(10px)" }}
              />
            )}
            <div
              className="absolute right-3 z-30"
              style={{ top: inline ? "0.5rem" : "calc(env(safe-area-inset-top, 0px) + 4rem)", width: searchOpen ? "calc(100% - 1.5rem)" : filterActive ? "9.5rem" : "6.25rem", transition: "width 220ms ease" }}
            >
              <div
                className="flex items-center overflow-hidden rounded-full"
                role={searchOpen ? undefined : "button"}
                aria-label={searchOpen ? undefined : tr("discover.searchLabel", "Search events")}
                onClick={openSearch}
                style={{
                  background: searchOpen ? "rgba(28,28,30,0.78)" : "rgba(60,60,67,0.42)",
                  backdropFilter: "blur(18px) saturate(1.4)", WebkitBackdropFilter: "blur(18px) saturate(1.4)",
                  border: searchOpen ? "1.5px solid rgba(255,255,255,0.85)" : "1px solid rgba(255,255,255,0.4)",
                  boxShadow: "0 4px 16px rgba(0,0,0,0.22), inset 0 1px 0 rgba(255,255,255,0.3)",
                  height: searchOpen ? 44 : 34,
                  transition: "background 220ms ease, border-color 220ms ease, height 220ms ease",
                }}
              >
                <span className="flex shrink-0 items-center justify-center text-white" style={{ height: searchOpen ? 44 : 34, width: searchOpen ? 44 : 34 }}>
                  <Search className={searchOpen ? "h-[22px] w-[22px]" : "h-[16px] w-[16px]"} strokeWidth={2.3} />
                </span>
                {!searchOpen && (
                  <span className="min-w-0 flex-1 truncate pr-3 text-[13px] font-medium text-white" style={{ textShadow: "0 1px 2px rgba(0,0,0,0.35)" }}>
                    {filterActive ? filterLabel : tr("discover.searchShort", "Search")}
                  </span>
                )}
                <input
                  ref={searchInputRef}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (shownEvents.length > 0) applySearch(); } }}
                  placeholder={tr("discover.searchPlaceholder", "Search events")}
                  enterKeyHint="search"
                  tabIndex={searchOpen ? 0 : -1}
                  aria-hidden={!searchOpen}
                  className="h-full min-w-0 bg-transparent text-[16px] text-white caret-white outline-none placeholder:text-white/70"
                  style={{ flex: searchOpen ? 1 : "0 0 0px", width: searchOpen ? undefined : 0, padding: searchOpen ? "0 16px 0 0" : 0, opacity: searchOpen ? 1 : 0, pointerEvents: searchOpen ? "auto" : "none", transition: "opacity 160ms ease" }}
                />
              </div>
              {searchOpen && (
                <>
                  {kindChips.length >= 2 && (
                    <div
                      className="mt-3 flex w-full min-w-0 flex-nowrap gap-2 overflow-x-auto overflow-y-hidden pb-1 pr-6 [&::-webkit-scrollbar]:hidden"
                      // The swipe stays inside this row (the cards behind it must not take it), and the right edge fades to show there is more.
                      onTouchStart={(e) => e.stopPropagation()}
                      onTouchMove={(e) => e.stopPropagation()}
                      onPointerDown={(e) => e.stopPropagation()}
                      style={{
                        scrollbarWidth: "none", WebkitOverflowScrolling: "touch", touchAction: "pan-x", overscrollBehaviorX: "contain",
                        WebkitMaskImage: "linear-gradient(to right, #000 88%, transparent)", maskImage: "linear-gradient(to right, #000 88%, transparent)",
                      }}
                    >
                      {[{ name: null as string | null, count: 1 }, ...kindChips].map((c) => {
                        const active = (c.name ?? null) === typeFilter;
                        return (
                          <button
                            key={c.name ?? "all"}
                            type="button"
                            onClick={() => setTypeFilter(c.name)}
                            className={`shrink-0 whitespace-nowrap px-3 py-1.5 rounded-full text-xs font-semibold shadow-md active:scale-95 transition-transform ${active ? "bg-black text-white" : c.count === 0 ? "bg-white/70 text-gray-500" : "bg-white text-gray-900"}`}
                          >
                            {c.name ? `${CATEGORY_EMOJI[c.name] ?? "✨"} ${tr(`discover.cat.${c.name}`, c.name)}` : tr("discover.cat.all", "All")}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {filterActive && (
                    shownEvents.length > 0 ? (
                      <button
                        type="button"
                        onClick={applySearch}
                        className="mx-auto mt-2 flex w-fit max-w-full items-center gap-1 rounded-full bg-black/75 px-4 py-2 text-sm font-semibold text-white shadow-lg active:scale-95 transition-transform"
                      >
                        {tr("discover.searchCount", "{{count}} events found", { count: shownEvents.length })}
                        <ChevronRight className="h-4 w-4" />
                      </button>
                    ) : (
                      <p className="mx-auto mt-2 w-fit max-w-full rounded-full bg-black/60 px-3 py-1 text-center text-xs font-semibold text-white">
                        {debouncedQuery
                          ? tr("discover.searchNone", "No events match. Try another word")
                          : tr("discover.noneOfKind", "No saved events of this kind this week")}
                      </p>
                    )
                  )}
                </>
              )}
            </div>
          </>
        )}

        {/* Snap scroll container */}
        <div
          ref={scrollRef}
          className="w-full h-full overflow-y-scroll"
          style={{ scrollSnapType: "y mandatory" }}
        >
          {looped.map((item) => {
            if (item.kind === "discover-cta") {
              return (
                <DiscoverCtaCard
                  key={item.key}
                  inline={inline}
                  city={myCity}
                  state={discover.state}
                  run={discover.run}
                  count={topPicks.length}
                  typeFilter={typeFilter}
                  onSearch={() => void discover.search()}
                  onUpdateInterests={() => setInterestsOpen(true)}
                />
              );
            }
            if (item.kind === "propose") {
              return <ProposePlanCard key={item.key} inline={inline} onPropose={() => onProposePlan?.()} />;
            }
            if (item.kind === "discover-event") {
              return <DiscoverEventCard key={item.key} event={item.event} inline={inline} onEnterChat={(plan) => onEnterChat(plan)} />;
            }
            const { key, plan } = item;
            return (
            <FeedCard
              key={key}
              plan={plan}
              isOwn={plan.user_id === user?.id && !plan.is_auto_generated}
              inline={inline}
              scrollContainerRef={scrollRef}
              onJoinInPlace={() => onJoinInPlace(plan)}
              onPayForPlan={() => onPayForPlan(plan)}
              onEnterChat={() => onEnterChat(plan)}
              onViewProfile={() => handleViewProfile(plan)}
              onViewParticipantProfile={onViewProfile}
              onClose={onClose}
              onPlanDeleted={onPlanDeleted}
              onPlanBackgroundChanged={onPlanBackgroundChanged}
            />
            );
          })}
        </div>
      </div>
      {showDiscover && (
        <DiscoverInterestsSheet open={interestsOpen} onOpenChange={setInterestsOpen} onSaved={() => void discover.search(true)} />
      )}
    </>
  );
}
