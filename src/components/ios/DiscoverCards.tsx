import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { format } from "date-fns";
import { ArrowUpRight, ChevronUp } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import confetti from "canvas-confetti";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "@/lib/app-toast";
import { webEventUids, pickWebEventPlan } from "@/lib/webEvents";
import type { FeedPlan } from "@/components/ios/PlanSwipeFeed";
import { Browser } from "@capacitor/browser";
import { Capacitor } from "@capacitor/core";
import { DiscoGlobe } from "@/components/DiscoGlobe";
import { useEventAlerts } from "@/hooks/useEventAlerts";
import { AlertsPaywall } from "@/components/AlertsPaywall";
import { getTimeOfDayGradient } from "@/lib/timeOfDayGradient";
import type { DiscoverRun, DiscoverState, DiscoveredEvent } from "@/hooks/useDiscoverEvents";
import globeEurasia from "@/assets/discover-globe-eurasia.jpg";
import globeAmericas from "@/assets/discover-globe-americas.jpg";
import globePacific from "@/assets/discover-globe-pacific.jpg";
import { membershipAllows } from "@/lib/membership";

// The golden disco globe, in three views that together cover the whole planet: Europe/Africa/Asia, the Americas, the Pacific.
const GLOBES: string[] = [globeEurasia, globeAmericas, globePacific];

export const CATEGORY_EMOJI: Record<string, string> = {
  music: "🎵", food: "🍽️", nightlife: "🪩", outdoors: "🌿", art: "🎨",
  sports: "⚽", wellness: "🧘", tech: "💻", social: "🥂", other: "✨",
};

const openExternal = (url: string) => {
  if (Capacitor.isNativePlatform()) void Browser.open({ url });
  else window.open(url, "_blank", "noopener,noreferrer");
};

const cardStyle = (inline: boolean) => ({
  height: inline ? "100%" : "100dvh",
  scrollSnapAlign: "start" as const,
  scrollSnapStop: "always" as const,
});

/* The globe is the three original pictures, shown exactly as they are. It turns from one to the next by swinging
   edge-on (like the planet turning on its axis) and opening again on the next picture; nothing is re-drawn, so
   every picture is perfect while it is shown. Where each picture's disc sits: centre as a fraction of its size. */
const DISC = [
  { cx: 0.498, cy: 0.492 }, // Europe, Africa, Asia
  { cx: 0.5, cy: 0.493 },   // the Americas
  { cx: 0.5, cy: 0.5 },     // the Pacific
];
const DISC_RADIUS = 0.4;    // the part of the picture kept: just inside the globe's edge, so no dark rim shows
const SWING_MS = 520;       // edge-on and back
const HOLD_IDLE_MS = 3200;  // how long each side stays still
const HOLD_BUSY_MS = 1000;  // ...while searching

/** The globe on the cards: a real spinning disco ball (see DiscoGlobe); if that cannot draw, the picture version. */
export function SpinningGlobe({ spinning, className = "w-44 h-44" }: { spinning: boolean; className?: string }) {
  const [fallback, setFallback] = useState(false);
  return fallback ? <FlipGlobe spinning={spinning} className={className} /> : <DiscoGlobe spinning={spinning} className={className} onFail={() => setFallback(true)} />;
}

function FlipGlobe({ spinning, className = "w-44 h-44" }: { spinning: boolean; className?: string }) {
  const [side, setSide] = useState(0);
  const [edgeOn, setEdgeOn] = useState(false);
  const holdMs = useRef(HOLD_IDLE_MS);
  holdMs.current = spinning ? HOLD_BUSY_MS : HOLD_IDLE_MS;

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const turn = () => {
      timer = setTimeout(() => {
        if (!alive) return;
        setEdgeOn(true); // swing edge-on...
        timer = setTimeout(() => {
          if (!alive) return;
          setSide((n) => (n + 1) % GLOBES.length); // ...change side while it is thin...
          setEdgeOn(false); // ...and open out again
          turn();
        }, SWING_MS);
      }, holdMs.current);
    };
    turn();
    return () => { alive = false; clearTimeout(timer); };
  }, []);

  const size = 100 * (0.5 / DISC_RADIUS); // how much larger than the circle the picture is drawn, in %
  return (
    <div className={`${className} relative`} style={{ filter: "drop-shadow(0 25px 25px rgba(0,0,0,0.25))" }}>
      <div
        className="absolute inset-0"
        style={{
          transform: `scaleX(${edgeOn ? 0.03 : 1})`,
          transition: `transform ${SWING_MS}ms ${edgeOn ? "cubic-bezier(0.55, 0, 0.9, 0.6)" : "cubic-bezier(0.1, 0.4, 0.45, 1)"}`,
          filter: edgeOn ? "brightness(0.75)" : "none",
        }}
      >
        {GLOBES.map((src, i) => (
          <img
            key={src}
            src={src}
            alt=""
            draggable={false}
            className="absolute max-w-none"
            style={{
              width: `${size}%`,
              left: `${50 - DISC[i].cx * size}%`,
              top: `${50 - DISC[i].cy * size}%`,
              clipPath: `circle(${DISC_RADIUS * 100}% at ${DISC[i].cx * 100}% ${DISC[i].cy * 100}%)`,
              opacity: i === side ? 1 : 0,
            }}
          />
        ))}
      </div>
    </div>
  );
}

interface CtaProps {
  inline: boolean;
  city: string | null;
  state: DiscoverState;
  run: DiscoverRun | null;
  count: number;
  onSearch: () => void;
  /** Opens the interests editor (shown when the search found little). */
  onUpdateInterests: () => void;
  /** The kind of event chosen in the search panel (null = the top picks). */
  typeFilter?: string | null;
}

/** The last plan's neighbour: a white card with the globe that goes looking on the web. */
export function DiscoverCtaCard({ inline, city, state, run, count, onSearch, onUpdateInterests, typeFilter = null }: CtaProps) {
  const { t } = useTranslation();
  const alerts = useEventAlerts();
  const [paywall, setPaywall] = useState(false);
  const searching = state === "searching";
  const retryReady = !run || Date.now() - new Date(run.ran_at).getTime() > 60 * 60 * 1000;

  let title = t("discover.findBtn", "Find on the web");
  let sub = t("discover.intro", "We look for things happening this week that match your interests");
  let showButton = !!city && retryReady;
  if (searching) {
    title = t("discover.searching", "Searching the web…");
    sub = t("discover.searchingSub", "This takes a moment");
    showButton = false;
  } else if (state === "busy") {
    title = t("discover.searching", "Searching the web…");
    sub = t("discover.busySub", "Check back in a minute");
    showButton = false;
  } else if (state === "error") {
    title = t("discover.error", "Couldn't search right now");
    sub = t("discover.errorSub", "Try again in a bit");
  } else if (run && count > 0) {
    title = t("discover.found", "{{count}} picks for you", { count });
    sub = t("discover.foundSub", "Swipe up. This list expires {{date}}", { date: format(new Date(run.expires_at), "EEE, d MMM") });
    showButton = false;
  } else if (run) {
    title = t("discover.empty", "Nothing new this week yet");
    sub = t("discover.emptySub", "Try again in a bit");
  }
  // Little or nothing found: invite them to add interests, which searches again once saved.
  const low = !searching && state !== "busy" && !!run && count <= 4;
  if (low) {
    sub = count > 0
      ? t("discover.fewSub", "Only a few events match your preferences. Update your interests to see more")
      : t("discover.lowSub", "Add more interests and we'll search again 🧐");
    if (count > 0) showButton = false;
  }

  // A kind chosen: the card says so; the list after it is every saved event of that kind.
  if (typeFilter && !searching && state !== "busy" && run) {
    title = `${CATEGORY_EMOJI[typeFilter] ?? "✨"} ${t(`discover.cat.${typeFilter}`, typeFilter)}`;
    sub = t("discover.foundSub", "Swipe up. This list expires {{date}}", { date: format(new Date(run.expires_at), "EEE, d MMM") });
  }

  return (
    <div className="relative w-full flex-shrink-0 overflow-hidden bg-white" style={cardStyle(inline)}>
      <div
        className="absolute inset-0 flex flex-col items-center justify-center px-8 text-center"
        style={{ background: getTimeOfDayGradient("bottom") }}
      >
        <SpinningGlobe spinning={searching || state === "busy"} />
        <h2 className="mt-6 text-2xl font-bold text-gray-900">{title}</h2>
        <p className="mt-2 text-sm text-gray-600 max-w-[16rem]">{sub}</p>
        {showButton && (
          <button
            type="button"
            onClick={onSearch}
            className={low ? "mt-3 text-sm font-semibold text-gray-700 underline" : "mt-6 px-6 py-3 rounded-full bg-gray-900 text-white text-sm font-semibold shadow-xl active:scale-95 transition-transform"}
          >
            {state === "error" || run ? t("discover.retry", "Try again") : t("discover.findBtn", "Find on the web")}
          </button>
        )}
        {low && (
          <button
            type="button"
            onClick={onUpdateInterests}
            className="mt-6 px-6 py-3 rounded-full bg-gray-900 text-white text-sm font-semibold shadow-xl active:scale-95 transition-transform"
          >
            {t("discover.updateBtn", "Update interests")}
          </button>
        )}
        {run && !searching && alerts.prefs && alerts.canSetCity && (
          alerts.prefs.enabled ? (
            <p className="mt-5 text-xs font-semibold text-emerald-600">{t("discover.alertsOn", "Trending alerts are on")}</p>
          ) : (
            <button
              type="button"
              disabled={alerts.saving}
              onClick={() => (alerts.needsPurchase ? setPaywall(true) : void alerts.save({ enabled: true }))}
              className="mt-5 px-4 py-2 rounded-full border border-gray-300 text-xs font-semibold text-gray-800 active:scale-95 transition-transform disabled:opacity-50"
            >
              🔔 {t("discover.alertsBtn", "Get alerts for events that match your preferences")}
            </button>
          )
        )}
        {run && count > 0 && !searching && <ChevronUp className="mt-6 w-6 h-6 text-gray-500 animate-bounce" />}
        <AlertsPaywall open={paywall} onOpenChange={setPaywall} onSubscribed={() => { void alerts.refreshSubscription(); void alerts.save({ enabled: true }); }} />
      </div>
    </div>
  );
}

/** The very last card: the same "Propose a plan" invitation Home has. */
export function ProposePlanCard({ inline, onPropose }: { inline: boolean; onPropose: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="relative w-full flex-shrink-0 overflow-hidden bg-white" style={cardStyle(inline)}>
      <div
        className="absolute inset-0 flex flex-col items-center justify-center px-8 text-center"
        style={{ background: getTimeOfDayGradient("bottom") }}
      >
        <button
          type="button"
          onClick={onPropose}
          aria-label={t("home.proposePlan", "Propose a plan")}
          className="w-40 h-40 rounded-full bg-white flex items-center justify-center shadow-2xl text-7xl active:scale-95 transition-transform"
        >
          😎
        </button>
        <h2 className="mt-6 text-2xl font-bold text-gray-900">{t("home.proposePlan", "Propose a plan")}</h2>
        <p className="mt-2 text-sm text-gray-600">{t("home.anytimeAnywhere", "Anytime, Anywhere.")}</p>
      </div>
    </div>
  );
}

/** One event found on the web, already filled in, with a way out to its own page. */
export function DiscoverEventCard({ event, inline, onEnterChat }: { event: DiscoveredEvent; inline: boolean; onEnterChat?: (plan: FeedPlan) => void }) {
  const { t } = useTranslation();
  const [imgFailed, setImgFailed] = useState(false);
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [joining, setJoining] = useState(false);
  // Has this person already joined the shared plan for this event?
  const joinKey = ["web-event-joined", user?.id, event.url, event.starts_at];
  const { data: joinInfo } = useQuery({
    queryKey: joinKey,
    enabled: !!user?.id,
    staleTime: 60 * 1000,
    queryFn: async (): Promise<{ planId: string | null; joined: boolean }> => {
      const keys = await webEventUids(event.url, event.starts_at);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: found } = await (supabase as any).from("user_activities").select("id, external_uid, scheduled_for").in("external_uid", [keys.current, keys.legacy]).eq("is_web_event", true);
      const plan = pickWebEventPlan((found ?? []) as { id: string; external_uid: string; scheduled_for: string | null }[], keys, event.starts_at);
      if (!plan?.id) return { planId: null, joined: false };
      const { count } = await supabase.from("activity_joins").select("*", { count: "exact", head: true }).eq("activity_id", plan.id).eq("user_id", user!.id);
      return { planId: plan.id as string, joined: (count ?? 0) > 0 };
    },
  });
  const joined = !!joinInfo?.joined;
  const [opening, setOpening] = useState(false);
  const join = async () => {
    if (joining || joined) return;
    if (!(await membershipAllows())) return;
    setJoining(true);
    try {
      const { data, error } = await supabase.functions.invoke("join-web-event", { body: { event_id: event.id } });
      if (error || !data?.ok) throw error ?? new Error(data?.error ?? "failed");
      queryClient.setQueryData(joinKey, { planId: data.plan_id as string, joined: true });
      void queryClient.invalidateQueries({ queryKey: ["external-url", data.plan_id] });
      confetti({ particleCount: 100, spread: 70, origin: { y: 0.6 }, colors: ["#3b82f6", "#A78BFA", "#C4B5FD", "#FFD700", "#FF69B4"] });
      toast.success(data.already ? t("plans.alreadyJoined", "You already joined this one") : t("discover.joinedToast", "You joined! Tap CHAT to meet the others going."));
    } catch {
      toast.error(t("discover.joinFailed", "Couldn't join right now. Try again."));
    } finally {
      setJoining(false);
    }
  };
  // Once joined, the button is CHAT, like on any plan: it opens the group chat of the shared plan.
  const openChat = async () => {
    const id = joinInfo?.planId;
    if (!id || opening || !onEnterChat) return;
    setOpening(true);
    const { data } = await supabase.from("user_activities").select("*").eq("id", id).maybeSingle();
    setOpening(false);
    if (!data) { toast.error(t("discover.joinFailed", "Couldn't join right now. Try again.")); return; }
    onEnterChat({ ...(data as object), creator_name: "SHAKE Events", isJoined: true } as unknown as FeedPlan);
  };
  const full = joined && !!event.image_url && !imgFailed; // joined: the picture fills the card
  const when = format(new Date(event.starts_at), "EEE, d MMM · h:mm a");
  const where = [event.venue, event.city].filter(Boolean).join(" · ");
  let host = "";
  try { host = new URL(event.url).hostname.replace(/^www\./, ""); } catch { /* keep blank */ }

  return (
    <div className="relative w-full flex-shrink-0 overflow-hidden bg-white" style={cardStyle(inline)}>
      <div className="absolute inset-0" style={{ background: getTimeOfDayGradient("bottom") }}>
        {/* Same spot and size as the globe on the card before it (a touch higher, clear of the title). Once joined, the picture
            opens up to fill the whole card, like on a plan. */}
        <div
          className="absolute bg-white flex items-center justify-center shadow-2xl text-7xl overflow-hidden"
          style={{
            ...(full
              ? { top: 0, left: 0, width: "100%", height: "100%", marginLeft: 0, borderRadius: 0 }
              : { top: "22%", left: "50%", width: 176, height: 176, marginLeft: -88, borderRadius: 9999 }),
            transition: "all 700ms cubic-bezier(0.22, 1, 0.36, 1)",
          }}
        >
          {event.image_url && !imgFailed ? (
            <img src={event.image_url} alt="" className="w-full h-full object-cover" referrerPolicy="no-referrer" onError={() => setImgFailed(true)} />
          ) : (
            CATEGORY_EMOJI[event.category ?? "other"] ?? CATEGORY_EMOJI.other
          )}
        </div>
        {/* Darkens the picture a little so the text stays readable on it */}
        <div
          className="absolute inset-0 pointer-events-none"
          style={{ opacity: full ? 1 : 0, transition: "opacity 700ms ease", background: "linear-gradient(to top, rgba(0,0,0,0.78), rgba(0,0,0,0.12) 55%, rgba(0,0,0,0.22))" }}
        />
      </div>

      {/* Right-side actions, same place as JOIN on a plan: join inside SHAKE, and the organizer's own page for tickets */}
      <div className="absolute right-4 z-10 flex flex-col items-center gap-4" style={{ top: "50%", transform: "translateY(-50%)" }}>
        <button
          type="button"
          onClick={joined ? openChat : join}
          disabled={joining || opening}
          aria-label={joined ? t("plans.enterChat", "Enter chat") : t("plans.joinBtn", "JOIN")}
          className="flex flex-col items-center gap-1.5 disabled:opacity-100"
        >
          <div className="w-14 h-14 rounded-full bg-white flex items-center justify-center shadow-xl">
            {joining || opening ? (
              <div className="w-5 h-5 border-2 border-black/40 border-t-transparent rounded-full animate-spin" />
            ) : (
              <span className="text-sm font-bold tracking-wide animate-gradient-shift" style={{ backgroundClip: "text", WebkitTextFillColor: "transparent" }}>{joined ? "CHAT" : "JOIN"}</span>
            )}
          </div>
        </button>
        <button
          type="button"
          onClick={() => openExternal(event.url)}
          aria-label={t("discover.tickets", "Tickets")}
          className="flex flex-col items-center gap-1.5"
        >
          <div className="w-14 h-14 rounded-full bg-gray-900 flex items-center justify-center shadow-xl">
            <ArrowUpRight className="w-7 h-7 text-white" strokeWidth={2.4} />
          </div>
          <span className={`text-[11px] font-semibold leading-none ${full ? "text-white" : "text-gray-900"}`} style={full ? { textShadow: "0 1px 3px rgba(0,0,0,0.9)" } : undefined}>{t("discover.tickets", "Tickets")}</span>
        </button>
      </div>

      <div
        className="absolute bottom-0 left-0 right-0 px-4"
        style={{ paddingBottom: "calc(64px + env(safe-area-inset-bottom, 0px) + 36px)", zIndex: 5 }}
      >
        <div className="pr-20">
          <span className="inline-block mb-2 px-2.5 py-1 rounded-full bg-white/80 text-[11px] font-semibold text-gray-700">
            {t("discover.fromWeb", "From the web")}{host ? ` · ${host}` : ""}
          </span>
          <p className={`font-bold text-xl leading-tight ${full ? "text-white" : "text-gray-900"}`} style={full ? { textShadow: "0 1px 4px rgba(0,0,0,0.8)" } : undefined}>{event.title}</p>
          <p className={`text-sm mt-1 ${full ? "text-white/90" : "text-gray-700"}`} style={full ? { textShadow: "0 1px 3px rgba(0,0,0,0.8)" } : undefined}>{when}</p>
          {where && <p className={`text-sm mt-0.5 truncate ${full ? "text-white/90" : "text-gray-600"}`} style={full ? { textShadow: "0 1px 3px rgba(0,0,0,0.8)" } : undefined}>{where}</p>}
          {event.description && <p className={`text-sm mt-2 line-clamp-3 ${full ? "text-white/85" : "text-gray-600"}`} style={full ? { textShadow: "0 1px 3px rgba(0,0,0,0.8)" } : undefined}>{event.description}</p>}
        </div>
      </div>
    </div>
  );
}
