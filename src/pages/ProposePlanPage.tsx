import { useState, useMemo, useEffect, useLayoutEffect, useRef, useCallback } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { startOfDay, format, isToday, isTomorrow, addDays } from "date-fns";
import { Plus, User, Calendar, ChevronLeft, ChevronUp, Play, Mic } from "lucide-react";
import { cn } from "@/lib/utils";
import { useUserActivities, type PlanRecurrence } from "@/hooks/useUserActivities";
import { useAuth } from "@/contexts/AuthContext";
import { useCity } from "@/contexts/CityContext";
import { PremiumDialog } from "@/components/PremiumDialog";
import { SuperHumanIcon } from "@/components/SuperHumanIcon";
import { LoadingSpinner } from "@/components/LoadingSpinner";
import { triggerConfettiWaterfall } from "@/lib/confetti";
import { detectActivityFromText, detectActivityEmojis } from "@/lib/activityDetection";
import { checkProfanity } from "@/lib/profanity-filter";
import { useStripeConnect } from "@/hooks/useStripeConnect";
import { useCreatorVerification } from "@/hooks/useCreatorVerification";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "@/lib/app-toast";
import { getDisplayAvatarUrl } from "@/lib/avatar";
import { FlipAvatar } from "@/components/FlipAvatar";
import { useEmojiSearchVersion } from "@/hooks/useEmojiSearchVersion";
import { StripeCountrySelectorDialog } from "@/components/StripeCountrySelectorDialog";
import { IDVerificationDialog } from "@/components/IDVerificationDialog";
import { MinimalBackButton } from "@/components/MinimalBackButton";
import { useTranslation } from "react-i18next";
import { Capacitor } from "@capacitor/core";
import { NativeSettings, AndroidSettings, IOSSettings } from "capacitor-native-settings";
import { useScrollNudge } from "@/hooks/useScrollNudge";
import { VenueSearchInput, VenuePlace } from "@/components/VenueSearchInput";
import { searchVenuePlaces } from "@/lib/venueSearch";
import { useVenueContext } from "@/contexts/VenueContext";
import { SHAKE_CITIES, getDistanceFromLatLng } from "@/data/cities";
import { normalizeCity } from "@/hooks/useDatabaseVenues";
import { Trash2 } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { captureVideoFrame } from "@/lib/captureVideoFrame";
import { moderateVideo, moderateImage } from "@/lib/contentModeration";

// Set to true to re-enable ID verification gate on the paid-plan create path.
const ID_VERIFICATION_ENABLED = false;

// Set to true to re-enable the payout-method gate on the paid-plan create path.
// When false, users can create a paid plan without completing payout setup.
// A warning banner in ProfileTab nudges them to complete it afterwards.
const PAYOUT_METHOD_GATE_ENABLED = false;

const CURRENCIES = [
  { code: "USD", symbol: "$", name: "US Dollar" },
  { code: "EUR", symbol: "€", name: "Euro" },
  { code: "GBP", symbol: "£", name: "British Pound" },
  { code: "BRL", symbol: "R$", name: "Brazilian Real" },
  { code: "MXN", symbol: "$", name: "Mexican Peso" },
  { code: "AUD", symbol: "A$", name: "Australian Dollar" },
  { code: "CAD", symbol: "C$", name: "Canadian Dollar" },
];

const MAX_CHARACTERS = 50;

type StepName = "name" | "city" | "date" | "time" | "venue" | "price" | "capacity" | "ticket" | "recurrence" | "video" | "audience" | "description" | "cohost" | "preview";
type CameraMode = "prompt" | "idle" | "live" | "recording" | "playback" | "error";

const MAX_CLIP_SECONDS = 10;

// Lightweight, deliberately narrow parsers for the voice-to-plan feature —
// only handle the common phrasings ("tomorrow", "this saturday", "8pm").
// Anything else is left unset so the wizard just asks for it normally,
// matching "if anything mandatory is missing, we ask again."
const WEEKDAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

// Full names first (so "september" doesn't get missed by a check order) plus
// the common 3-letter abbreviations Whisper/the extraction model tends to use.
const MONTH_NAMES = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];
const MONTH_ABBREVIATIONS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11,
};

function findSpokenMonthIndex(s: string): number {
  const byFullName = MONTH_NAMES.findIndex((name) => s.includes(name));
  if (byFullName !== -1) return byFullName;
  for (const [abbr, index] of Object.entries(MONTH_ABBREVIATIONS)) {
    if (new RegExp(`\\b${abbr}\\b`).test(s)) return index;
  }
  return -1;
}

function parseSpokenDate(hint: string | null | undefined): Date | null {
  if (!hint) return null;
  const s = hint.toLowerCase().trim();
  const today = startOfDay(new Date());
  if (s.includes("today")) return today;
  if (s.includes("tomorrow")) return addDays(today, 1);

  // Explicit date — "september 29", "the 29th of september", "sept 29th".
  // The extraction prompt explicitly asks for hints like "september 5th"
  // verbatim, so this has to be handled here rather than assuming every
  // hint is relative ("tomorrow", "this saturday").
  const monthIndex = findSpokenMonthIndex(s);
  if (monthIndex !== -1) {
    const dayMatch = s.match(/\d{1,2}/);
    const day = dayMatch ? parseInt(dayMatch[0], 10) : NaN;
    if (!isNaN(day) && day >= 1 && day <= 31) {
      let candidate = startOfDay(new Date(today.getFullYear(), monthIndex, day));
      // A month/day already passed this year almost always means next year
      // for a spontaneous-plans app (nobody's proposing a plan for last March).
      if (candidate.getTime() < today.getTime()) {
        candidate = startOfDay(new Date(today.getFullYear() + 1, monthIndex, day));
      }
      return candidate;
    }
  }

  const weekdayMatch = WEEKDAY_NAMES.findIndex((name) => s.includes(name));
  if (weekdayMatch !== -1) {
    const currentDay = today.getDay();
    let daysUntil = weekdayMatch - currentDay;
    if (daysUntil <= 0) daysUntil += 7; // "saturday" always means the NEXT one
    return addDays(today, daysUntil);
  }
  return null;
}

function parseSpokenTime(hint: string | null | undefined): string | null {
  if (!hint) return null;
  const s = hint.toLowerCase().trim();
  if (s.includes("noon")) return "12:00";
  if (s.includes("midnight")) return "00:00";
  const match = s.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/);
  if (!match) return null;
  let hour = parseInt(match[1], 10);
  const minute = match[2] ? parseInt(match[2], 10) : 0;
  const meridiem = match[3];
  if (isNaN(hour) || hour > 23 || minute > 59) return null;
  if (meridiem === "pm" && hour !== 12) hour += 12;
  if (meridiem === "am" && hour === 12) hour = 0;
  // No am/pm said — assume evening for any plain hour 1-12, matching the
  // wizard's own 8pm default and how people usually talk about plans
  // ("let's meet at 10" almost always means 10pm, not 10am).
  if (!meridiem && hour >= 1 && hour <= 12) hour += 12;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

// Falls back to the first bare integer in the raw transcript when the AI
// extraction didn't populate a field — e.g. answering "10" to "What time?"
// or "How many can join?" has no context clueing the model in on
// what that number means, so it comes back null even though the transcript
// itself has a perfectly good answer sitting right there.
function extractBareNumber(transcript: string | null | undefined): number | null {
  if (!transcript) return null;
  const match = transcript.match(/\d+/);
  if (!match) return null;
  const n = parseInt(match[0], 10);
  return isNaN(n) ? null : n;
}

// Luma-style card: a soft, neutral page background (see the page wrapper's
// #F3F2F8) with content sitting in crisp white cards with a light shadow,
// instead of a flat colored box blending into the page.
function BotBubble({ message, showAvatar = false, avatarColor = "#facc15", subtext, handwritten = false, wrapperClassName, profileAvatarUrl }: { message: string; showAvatar?: boolean; avatarColor?: string; subtext?: string; handwritten?: boolean; wrapperClassName?: string; profileAvatarUrl?: string }) {
  if (!message) return null;
  return (
    <div className={cn("flex flex-row items-end gap-3 mb-8", wrapperClassName)}>
      {showAvatar && <FlipAvatar color={avatarColor} profileUrl={profileAvatarUrl} />}
      <div
        className="bg-white rounded-2xl px-5 py-4 flex-1"
        style={{
          boxShadow: "0 1px 3px rgba(16,15,40,0.06), 0 4px 16px rgba(16,15,40,0.05)",
          // Always dark on the white card, even when the page's own text goes light over a video background.
          ["--foreground" as string]: "0 0% 9%",
          ["--muted-foreground" as string]: "0 0% 40%",
        }}
      >
        <p className={cn("text-xl leading-snug text-foreground", handwritten ? "font-handwritten text-2xl" : "font-semibold")}>
          {message}
        </p>
        {subtext && <p className="text-sm text-muted-foreground mt-1">{subtext}</p>}
      </div>
    </div>
  );
}

export default function ProposePlanPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useTranslation();

  const BOT_QUESTIONS = useMemo((): Record<StepName, string> => ({
    name: t("createPlan.botName"),
    city: t("createPlan.botCity"),
    date: t("createPlan.botDate"),
    time: t("createPlan.botTime"),
    venue: t("createPlan.botVenue", "Where's it happening? 📍"),
    price: t("createPlan.botPrice"),
    capacity: t("createPlan.botCapacity", "How many can join? (optional)"),
    ticket: t("createPlan.botTicket", "Do attendees need a ticket? 🎟️"),
    recurrence: t("createPlan.botRecurrence", "Does it repeat? 🔁"),
    video: t("createPlan.botVideo"),
    audience: t("createPlan.botAudience"),
    description: t("createPlan.botDescription", "Add a description"),
    cohost: t("createPlan.botCohost", "Add a co-host?"),
    preview: "",
  }), [t]);

  const STEP_AVATAR_COLORS: Partial<Record<StepName, string>> = {
    name:  "#facc15", // yellow-400 — existing default
    city:  "#facc15",
    date:  "#bbf7d0", // green-200
    time:  "#fed7aa", // orange-200
    venue: "#a5f3fc", // cyan-200
    price: "#d9f99d", // lime-200
    capacity: "#fef08a", // yellow-200
    ticket: "#fde68a", // amber-200
    recurrence: "#99f6e4", // teal-200
    video: "#93c5fd", // blue-300
    audience: "#fbcfe8", // pink-200
    description: "#e7e5e4", // stone-200
    cohost: "#bae6fd", // sky-200
  };

  const { user, isPremium } = useAuth();
  const { selectedCity } = useCity();
  const { getVenueForActivity } = useVenueContext();
  const city = selectedCity ?? "";
  // Always-current ref: written synchronously on every render so handleCreate
  // reads the freshest selectedCity even if the closure captured a stale "".
  const selectedCityRef = useRef(selectedCity);
  selectedCityRef.current = selectedCity;

  const { createActivity, updateActivity, isLoading, remainingActivities, fetchMyActivities, lastCreatedActivityIdRef } = useUserActivities(city);

  const [planText, setPlanText] = useState("");
  const [planDescription, setPlanDescription] = useState("");
  // Co-host invites — answered as a wizard step (right before preview); the
  // actual invite-cohost call happens in handleCreate once the activity
  // exists, since the emails collected here need a real activity_id.
  const [cohostEmails, setCohostEmails] = useState<string[]>([]);
  const [cohostEmailInput, setCohostEmailInput] = useState("");
  const [cohostEmailError, setCohostEmailError] = useState<string | null>(null);
  const [showAllCohostsDialog, setShowAllCohostsDialog] = useState(false);
  // Speaking the whole plan at the "video" step's big mic jumps straight past
  // it (see applyVoiceFields) — never giving that user a chance to actually
  // attach a video/photo. Offer it inline on the preview screen instead,
  // right alongside the plan summary, only for that path (a typed-flow user
  // who deliberately tapped Skip already made their choice and shouldn't be
  // asked twice).
  const [usedVoiceForFullPlan, setUsedVoiceForFullPlan] = useState(false);
  // Set when that inline offer's own Skip is tapped — otherwise the camera
  // box would just reappear right after being dismissed, since neither
  // promoVideoUrl nor promoImageUrl ever gets set by skipping.
  const [voiceVideoOfferDismissed, setVoiceVideoOfferDismissed] = useState(false);
  // Set right before jumping BACK to an already-answered step — from the
  // edit-answers recap, or from a past-Q&A history entry while still mid-
  // wizard. Without this, submitting that one field just advanced to the
  // NEXT step in sequence, marching the user forward through every other
  // field all over again instead of returning them to wherever they
  // actually came from (see advanceStep).
  const [stepReturnTo, setStepReturnTo] = useState<number | null>(null);
  // True when the pending return (above) should reopen the edit-answers
  // recap rather than just landing on the plain preview step.
  const [returnToEditAnswers, setReturnToEditAnswers] = useState(false);
  const [priceAmount, setPriceAmount] = useState("");
  const [priceCurrency, setPriceCurrency] = useState("USD");
  // Extra named price tiers beyond the base price/currency above, e.g.
  // "Girls $10 / Boys $15" — base price acts as the first/default tier.
  const [extraPriceTiers, setExtraPriceTiers] = useState<{ label: string; amount: string }[]>([]);
  const [capacityInput, setCapacityInput] = useState("");
  // Attendees get a QR ticket (shown in the plan's chat) that the host scans at the door.
  const [requiresTicket, setRequiresTicket] = useState(false);
  const [recurrence, setRecurrence] = useState<PlanRecurrence | null>(null);
  const [venueName, setVenueName] = useState("");
  const [venuePlace, setVenuePlace] = useState<VenuePlace | null>(null);
  // True when venueName/venuePlace came from an AI suggestion (voice asked
  // "suggest a venue" rather than naming one) rather than the user's own
  // choice — drives the "(Suggested)" label; cleared the moment they touch
  // the venue field themselves.
  const [venueIsSuggested, setVenueIsSuggested] = useState(false);
  // A "suggest a venue" voice request that arrived before any city was
  // known (e.g. "recommend me a rooftop for sunday" on a first-ever plan,
  // with no city picked yet) — retried once a city actually gets set,
  // instead of being silently dropped forever.
  const pendingVenueSuggestionRef = useRef<{ activityType: string | null; searchQuery: string | null } | null>(null);
  const [selectedDate, setSelectedDate] = useState<Date>(() => startOfDay(new Date()));
  const [showPremiumDialog, setShowPremiumDialog] = useState(false);
  const [userAvatarUrl, setUserAvatarUrl] = useState<string | null>(null);
  const [userFirstName, setUserFirstName] = useState<string>("");
  const [audience, setAudience] = useState<"everyone" | "women_only" | "friends_only">("everyone");
  const [showStripeCountrySelector, setShowStripeCountrySelector] = useState(false);
  const [showIDVerification, setShowIDVerification] = useState(false);
  const [profanityError, setProfanityError] = useState<string | null>(null);
  const [dayLimitError, setDayLimitError] = useState(false);
  const [cityInput, setCityInput] = useState("");
  const [showCalendar, setShowCalendar] = useState(false);
  // Tapping anywhere outside the open calendar (or its toggle button) closes it.
  const calendarPopupRef = useRef<HTMLDivElement>(null);
  const calendarToggleRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!showCalendar) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (calendarPopupRef.current?.contains(target) || calendarToggleRef.current?.contains(target)) return;
      setShowCalendar(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [showCalendar]);
  const [selectedTime, setSelectedTime] = useState("20:00"); // default 8:00 PM
  const [pastTimeError, setPastTimeError] = useState(false);

  // Chat flow
  const [currentStep, setCurrentStep] = useState(0);
  const [isEditingAnswers, setIsEditingAnswers] = useState(false);
  // Editing an existing plan (via PlanGroupChatView's "Edit plan" menu item)
  // instead of creating a new one — reuses this whole wizard, just prefilled
  // and dropped straight onto its own edit-answers recap (see the effect
  // below), with handleCreate branching to updateActivity on submit.
  const editActivityId = (location.state as { editActivityId?: string } | null)?.editActivityId ?? null;
  const isEditMode = !!editActivityId;
  const [editLoading, setEditLoading] = useState(isEditMode);
  const [editOriginalActivityType, setEditOriginalActivityType] = useState<string | null>(null);
  const [showPriceInput, setShowPriceInput] = useState(false);
  const [promoVideoUrl, setPromoVideoUrl] = useState<string | null>(null);
  // A static frame grabbed from the video, client-side — the only way a
  // video plan can have a real preview image in the WhatsApp/social share
  // card (og:image can't be a playing video, and there's no server-side
  // frame-extraction step).
  const [promoVideoThumbnailUrl, setPromoVideoThumbnailUrl] = useState<string | null>(null);
  // A local object URL for that same captured frame, available the instant
  // it's captured — well before the upload (and thus promoVideoThumbnailUrl)
  // resolves. Every <video poster> below prefers this over the remote URL so
  // the poster paints immediately instead of waiting on a fresh, likely
  // uncached fetch from storage right after upload.
  const [localVideoThumbnailUrl, setLocalVideoThumbnailUrl] = useState<string | null>(null);
  const posterUrl = localVideoThumbnailUrl || promoVideoThumbnailUrl || undefined;
  const [videoUploading, setVideoUploading] = useState(false);
  const [videoError, setVideoError] = useState<string | null>(null);
  // True only for an actual OS-level permission denial — Try again just
  // re-runs getUserMedia, which the OS won't re-prompt for once denied, so
  // that button alone would be a dead end again. Only shown for this case
  // (not e.g. no camera hardware, or camera in use elsewhere), where
  // deep-linking to Settings wouldn't help anyway.
  const [videoPermissionDenied, setVideoPermissionDenied] = useState(false);
  // A plan has at most one hero media item — a photo instead of a video.
  const [promoImageUrl, setPromoImageUrl] = useState<string | null>(null);
  // More pictures after the cover (promoImageUrl); the plan's gallery is [cover, ...extras].
  const [extraImageUrls, setExtraImageUrls] = useState<string[]>([]);
  const MAX_PLAN_PHOTOS = 8; // cover + 7
  const [imageUploading, setImageUploading] = useState(false);
  // Voice-to-plan: speak the plan instead of typing through every step.
  const [isListening, setIsListening] = useState(false);
  // Which mic is recording — drives the camera box swapping its live preview
  // for the audio-visualizer overlay only when it's the video step's own big
  // mic ("full"), not one of the small per-step mic buttons.
  const [voiceListeningTarget, setVoiceListeningTarget] = useState<StepName | "full" | null>(null);
  const [voiceParsing, setVoiceParsing] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  // Voice recording — MediaRecorder + server-side transcription, works
  // identically on web/Android/iOS (unlike the Web Speech API, which iOS's
  // WKWebView never implements, and unlike @capacitor-community/speech-
  // recognition, which only ships a CocoaPods podspec and can't link into
  // this project's SPM-only iOS build).
  const voiceMediaRecorderRef = useRef<MediaRecorder | null>(null);
  const voiceStreamRef = useRef<MediaStream | null>(null);
  const voiceChunksRef = useRef<Blob[]>([]);
  const voiceTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const voiceTargetStepRef = useRef<StepName | "full">("full");
  // Silence detection — auto-stops recording after a pause, instead of
  // requiring a second tap or waiting out the full MAX_VOICE_SECONDS.
  const voiceAudioContextRef = useRef<AudioContext | null>(null);
  const voiceSilenceIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [cameraMode, setCameraMode] = useState<CameraMode>("idle");
  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
  const [recordedObjectUrl, setRecordedObjectUrl] = useState<string | null>(null);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [playbackProgress, setPlaybackProgress] = useState(0);
  const [videoFullscreen, setVideoFullscreen] = useState(false);
  // Upload — lets a user pick an existing video instead of recording live.
  // Anything over MAX_CLIP_SECONDS is rejected with an error (no trim editor).
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const cityInputElRef = useRef<HTMLInputElement>(null);
  const timeInputRef = useRef<HTMLInputElement>(null);
  const priceInputRef = useRef<HTMLInputElement>(null);
  const descriptionTextareaRef = useRef<HTMLTextAreaElement>(null);
  const liveVideoRef = useRef<HTMLVideoElement>(null);
  const playbackVideoRef = useRef<HTMLVideoElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recordingChunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const countdownIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const chosenMimeTypeRef = useRef<string>("video/mp4");
  const composerRef = useRef<HTMLDivElement>(null);
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const cameraBoxRef = useRef<HTMLDivElement>(null);
  const [keyboardOffset, setKeyboardOffset] = useState(0);
  const [composerHeight, setComposerHeight] = useState(96);

  useScrollNudge(scrollAreaRef);

  const { isConnected: stripeConnected, status: connectStatus, startOnboarding, isLoading: connectLoading } = useStripeConnect();
  const { isVerified, isPending: isVerificationPending } = useCreatorVerification();

  useEffect(() => {
    if (user) {
      fetchMyActivities();
    }
  }, [user, fetchMyActivities]);

  useEffect(() => {
    const fetchUserProfile = async () => {
      if (!user) return;
      const { data } = await supabase
        .from("profiles")
        .select("avatar_url, name")
        .eq("user_id", user.id as any)
        .maybeSingle();
      if (data) {
        setUserAvatarUrl((data as any).avatar_url);
        setUserFirstName((((data as any).name as string | null) ?? "").trim().split(/\s+/)[0] ?? "");
      }
    };
    fetchUserProfile();
  }, [user]);

  const canCreate = remainingActivities > 0;
  const today = startOfDay(new Date());

  // emojiVersion: re-run when another language chunk finishes loading mid-typing.
  const emojiVersion = useEmojiSearchVersion();
  // Every activity named in the title, in order ("surf, tennis, dinner" → 🏄 🎾 🍝).
  const detectedEmojis = useMemo(() => detectActivityEmojis(planText), [planText, emojiVersion]);
  const detectedActivity = useMemo(() => {
    if (!planText.trim()) return null;
    return detectActivityFromText(planText);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planText, emojiVersion]);

  const hasProfanity = useMemo(() => {
    if (!planText.trim()) return false;
    return checkProfanity(planText).hasProfanity;
  }, [planText]);

  const isPaidActivity = priceAmount.trim().length > 0;
  const effectiveCity = city || cityInput.trim();
  // Always-current ref — applyVoiceFieldForStep's useCallback deps are kept
  // deliberately minimal, so it would otherwise read a stale, empty
  // effectiveCity from whenever the callback was first created.
  const effectiveCityRef = useRef(effectiveCity);
  effectiveCityRef.current = effectiveCity;
  const isValid = planText.trim().length > 0 && !hasProfanity && effectiveCity.length > 0 && selectedTime.length > 0;

  // Combine the selected date + time for preview and submission
  const previewDateTime = useMemo(() => {
    const [h, m] = selectedTime.split(":").map(Number);
    const d = new Date(selectedDate);
    d.setHours(isNaN(h) ? 20 : h, isNaN(m) ? 0 : m, 0, 0);
    return d;
  }, [selectedDate, selectedTime]);

  const hasPayoutMethod = stripeConnected && connectStatus === "complete";

  // Ordered steps — insert "city" only when context provides no city.
  // "audience" (who's this plan for) is asked of every creator regardless of
  // their own gender — a man can create a women-only plan just as easily as
  // a woman can, the question isn't gated on who's asking. "cohost" sits
  // right before "preview" — co-hosts are part of finalizing the plan
  // (same as video/description), not an afterthought tacked on once the
  // plan already exists.
  const steps: StepName[] = useMemo(() => {
    const s: StepName[] = ["video", "name"];
    if (!city) s.push("city");
    s.push("date", "time", "venue", "price", "capacity", "ticket", "recurrence", "audience", "description", "cohost", "preview");
    return s;
  }, [city]);

  const currentStepName = steps[currentStep];

  // Edit mode: fetch the full row once and prefill every field, then drop
  // straight onto the edit-answers recap (the same screen "Edit answers"
  // opens to) — its own tap-to-change-media handling and per-field jump
  // targets already do exactly what editing needs, no separate UI required.
  useEffect(() => {
    if (!editActivityId) return;
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from("user_activities")
        .select("activity_type, city, note, description, scheduled_for, price_amount, price_tiers, capacity, venue_name, venue_address, venue_lat, venue_lng, audience, promo_image_url, promo_image_urls, promo_video_url, promo_video_thumbnail_url, requires_ticket, recurrence")
        .eq("id", editActivityId)
        .maybeSingle();
      if (cancelled) return;
      if (error || !data) {
        toast.error(t("editPlan.loadFailed", "Couldn't load this plan"));
        navigate(-1);
        return;
      }
      const row = data as {
        activity_type: string; city: string; note: string | null; description: string | null;
        scheduled_for: string; price_amount: string | null;
        price_tiers: { label: string; amount: number }[] | null; capacity: number | null;
        venue_name: string | null; venue_address: string | null; venue_lat: number | null; venue_lng: number | null;
        audience: "everyone" | "women_only" | "friends_only" | null;
        promo_image_url: string | null; promo_image_urls?: string[] | null; promo_video_url: string | null; promo_video_thumbnail_url: string | null;
        requires_ticket: boolean | null; recurrence: PlanRecurrence | null;
      };
      const d = new Date(row.scheduled_for);
      setEditOriginalActivityType(row.activity_type);
      setCityInput(row.city ?? "");
      setPlanText(row.note ?? "");
      setPlanDescription(row.description ?? "");
      setSelectedDate(startOfDay(d));
      setSelectedTime(format(d, "HH:mm"));
      const tiers = row.price_tiers ?? [];
      const general = tiers.find((tr) => tr.label === "General");
      setPriceAmount(general ? String(general.amount) : row.price_amount ? row.price_amount.replace(/[^\d.]/g, "") : "");
      setExtraPriceTiers(tiers.filter((tr) => tr.label !== "General").map((tr) => ({ label: tr.label, amount: String(tr.amount) })));
      const matchedCurrency = CURRENCIES.find((c) => row.price_amount?.includes(c.code));
      setPriceCurrency(matchedCurrency?.code ?? "USD");
      setCapacityInput(row.capacity ? String(row.capacity) : "");
      setVenueName(row.venue_name ?? "");
      setVenuePlace(
        row.venue_name && typeof row.venue_lat === "number" && typeof row.venue_lng === "number"
          ? { name: row.venue_name, address: row.venue_address ?? "", lat: row.venue_lat, lng: row.venue_lng }
          : null
      );
      setAudience(row.audience ?? "everyone");
      setRequiresTicket(Boolean(row.requires_ticket));
      setRecurrence(row.recurrence ?? null);
      setPromoImageUrl(row.promo_image_url);
      setExtraImageUrls(Array.isArray(row.promo_image_urls) ? row.promo_image_urls : []);
      setPromoVideoUrl(row.promo_video_url);
      setPromoVideoThumbnailUrl(row.promo_video_thumbnail_url);
      setCurrentStep(steps.indexOf("preview"));
      setIsEditingAnswers(true);
      setEditLoading(false);
    })();
    return () => { cancelled = true; };
    // Intentionally runs once on mount only — editActivityId comes from the
    // navigation that opened this page and never changes underneath it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A plan created via the whole-plan voice note skipped the wizard's own
  // video step entirely (see applyVoiceFields), so the preview screen offers
  // it inline instead — right alongside the plan summary — until either
  // media is attached or the offer is explicitly dismissed.
  const showInlineVideoCapture =
    currentStepName === "preview" &&
    usedVoiceForFullPlan &&
    !promoVideoUrl &&
    !promoImageUrl &&
    !voiceVideoOfferDismissed;

  // Description textarea starts compact and grows with content instead of
  // opening at its full 5-line height — a tall box appearing instantly ate
  // most of the composer and pushed the bot question/avatar above it off
  // screen. Caps out and scrolls internally past MAX_DESCRIPTION_TEXTAREA_PX.
  const MAX_DESCRIPTION_TEXTAREA_PX = 160;
  const resizeDescriptionTextarea = useCallback(() => {
    const el = descriptionTextareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_DESCRIPTION_TEXTAREA_PX)}px`;
  }, []);

  const currentStepNameRef = useRef(currentStepName);
  currentStepNameRef.current = currentStepName;
  // Auto-focus input on step change + scroll to bottom
  useEffect(() => {
    if (currentStepName === "name") nameInputRef.current?.focus();
    else if (currentStepName === "city") cityInputElRef.current?.focus();
    else if (currentStepName === "time") timeInputRef.current?.focus();
    else if (currentStepName === "price") priceInputRef.current?.focus();
    else if (currentStepName === "description") resizeDescriptionTextarea();
    // Scroll the history area to the bottom so the new step is always
    // visible. Double rAF — waits one extra frame for the composer's
    // ResizeObserver (which drives the scroll area's bottom padding) to
    // settle on a taller composer (e.g. a step with a multi-line bot
    // question) before measuring scrollHeight, otherwise the scroll lands
    // short and the tail end of a longer question sits under the composer.
    // The confirm ("preview") step is the exception: its picture/video card is taller than the screen, so
    // scrolling to the bottom cut the top of the picture off under the header. It starts at the top.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (scrollAreaRef.current) {
          scrollAreaRef.current.scrollTop = currentStepName === "preview" ? 0 : scrollAreaRef.current.scrollHeight;
        }
      });
    });
  }, [currentStepName, resizeDescriptionTextarea]);

  // Keyboard avoidance: shift composer above the on-screen keyboard. Only
  // relevant to the step-flow's own composer — the edit-answers recap view
  // has no text input, and forcing its scroll position on every
  // visualViewport "scroll" event (which also fires from the user's own
  // manual scrolling, not just the keyboard) made that page feel stuck,
  // snapping back down before it could be read.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv || isEditingAnswers) return;
    const update = () => {
      const offset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      setKeyboardOffset(offset);
      // Keep chat history scrolled to bottom when keyboard opens/closes (not on the confirm step, which stays at the top)
      requestAnimationFrame(() => {
        if (scrollAreaRef.current && currentStepNameRef.current !== "preview") {
          scrollAreaRef.current.scrollTop = scrollAreaRef.current.scrollHeight;
        }
      });
    };
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, [isEditingAnswers]);

  // Track composer height so scroll-area padding stays accurate
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setComposerHeight(entry.contentRect.height);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
    // Re-attach whenever the composer div itself mounts/unmounts (it's hidden on
    // the preview step now), otherwise this would keep watching a stale, detached
    // node after leaving and returning from preview.
  }, [currentStepName !== "preview"]);

  // ── Camera hooks ──────────────────────────────────────────────────────────
  const stopAllTracks = useCallback(() => {
    streamRef.current?.getTracks().forEach(t => t.stop());
    streamRef.current = null;
  }, []);

  const startCamera = useCallback(async () => {
    setVideoError(null);
    setVideoPermissionDenied(false);
    setCameraMode("idle");
    setRecordedBlob(null);
    setRecordedObjectUrl(null);
    setRecordingSeconds(0);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user" },
        audio: true,
      });
      streamRef.current = stream;
      setCameraMode("live");
    } catch (err) {
      setVideoError("Camera access needed to record — you can Skip instead.");
      setVideoPermissionDenied(err instanceof Error && err.name === "NotAllowedError");
      setCameraMode("error");
    }
  }, []);

  const stopRecording = useCallback(() => {
    if (recordingTimerRef.current) { clearTimeout(recordingTimerRef.current); recordingTimerRef.current = null; }
    if (countdownIntervalRef.current) { clearInterval(countdownIntervalRef.current); countdownIntervalRef.current = null; }
    mediaRecorderRef.current?.stop();
  }, []);

  // Start camera when entering the video step (either the wizard's own step,
  // or the inline offer on the preview screen for a plan created by voice);
  // stop tracks when leaving.
  useEffect(() => {
    const cameraStepActive = currentStepName === "video" || showInlineVideoCapture;
    if (!cameraStepActive) {
      stopAllTracks();
      if (recordingTimerRef.current) { clearTimeout(recordingTimerRef.current); recordingTimerRef.current = null; }
      if (countdownIntervalRef.current) { clearInterval(countdownIntervalRef.current); countdownIntervalRef.current = null; }
      if (voiceMediaRecorderRef.current) stopVoiceRecording();
      return;
    }
    // A video or photo was already picked — show the review UI without restarting the camera
    if (promoVideoUrl || promoImageUrl) return;

    let cancelled = false;
    (async () => {
      // Straight to the live camera, no "Add a video or photo?" step first. If access was already granted this is
      // silent; the first time, iOS shows its own camera/mic dialog right here. If it is denied, the camera box
      // shows the usual "Camera access needed" message with Skip and Upload still available.
      try {
        const status = await navigator.permissions?.query({ name: "camera" as PermissionName });
        if (cancelled) return;
        if (status?.state === "granted") {
          void startCamera();
          return;
        }
      } catch {
        // "camera" isn't a recognized permission name in this browser — fall through.
      }
      if (!cancelled) void startCamera();
    })();

    return () => {
      cancelled = true;
      stopAllTracks();
      if (recordingTimerRef.current) { clearTimeout(recordingTimerRef.current); recordingTimerRef.current = null; }
      if (countdownIntervalRef.current) { clearInterval(countdownIntervalRef.current); countdownIntervalRef.current = null; }
    };
  }, [currentStepName, showInlineVideoCapture, promoVideoUrl, promoImageUrl, startCamera, stopAllTracks]);

  // Attach live stream / auto-start playback when cameraMode changes
  useEffect(() => {
    if (cameraMode === "live" && liveVideoRef.current && streamRef.current) {
      liveVideoRef.current.srcObject = streamRef.current;
      liveVideoRef.current.play().catch(() => {});
    }
    if (cameraMode === "playback") {
      setPlaybackProgress(0);
      // DOM is committed before this effect runs, so ref is set
      playbackVideoRef.current?.play().catch(() => {});
    }
  }, [cameraMode]);
  // Auto-scroll: when the video step mounts, scroll so the camera box is in view
  useEffect(() => {
    if (currentStepName !== "video") return;
    // rAF ensures the camera box has been painted before we measure
    const id = requestAnimationFrame(() => {
      if (cameraBoxRef.current) {
        cameraBoxRef.current.scrollIntoView({ block: "end", behavior: "smooth" });
      } else if (scrollAreaRef.current) {
        scrollAreaRef.current.scrollTop = scrollAreaRef.current.scrollHeight;
      }
    });
    return () => cancelAnimationFrame(id);
  }, [currentStepName]);
  // ── End camera hooks ───────────────────────────────────────────────────────

  const selectedCurrencySymbol = CURRENCIES.find((c) => c.code === priceCurrency)?.symbol || "$";

  const getUserAnswer = (step: StepName): string => {
    switch (step) {
      case "name": return planText;
      case "city": return cityInput || city;
      case "date":
        return isToday(selectedDate)
          ? t("common.today")
          : isTomorrow(selectedDate)
          ? t("common.tomorrow")
          : format(selectedDate, "EEE, MMM d");
      case "time": return format(previewDateTime, "h:mm a");
      case "venue": {
        const v = venuePlace?.name || venueName.trim();
        if (!v) return t("createPlan.skipped");
        return venueIsSuggested ? `(Suggested) ${v}` : v;
      }
      case "price": {
        if (!priceAmount.trim()) return t("createPlan.free");
        const base = `${selectedCurrencySymbol}${priceAmount} ${priceCurrency}`;
        const extras = extraPriceTiers.filter((tCur) => tCur.label.trim() && tCur.amount.trim());
        return extras.length > 0 ? `${extras.length + 1} price options` : base;
      }
      case "capacity": return capacityInput.trim() ? `${capacityInput} max` : t("createPlan.skipped");
      case "ticket": return requiresTicket ? t("createPlan.ticketYes", "Ticket required") : t("createPlan.ticketNo", "No ticket");
      case "recurrence":
        return recurrence === "weekly"
          ? t("createPlan.recurrenceWeekly", "Every week")
          : recurrence === "biweekly"
          ? t("createPlan.recurrenceBiweekly", "Every 2 weeks")
          : recurrence === "monthly"
          ? t("createPlan.recurrenceMonthly", "Once a month")
          : t("createPlan.recurrenceOnce", "Just once");
      case "video": return promoVideoUrl ? t("createPlan.videoAdded") : promoImageUrl ? t("createPlan.photoAdded", "Photo added") : t("createPlan.skipped");
      case "audience":
        return audience === "women_only"
          ? t("createPlan.womenOnly")
          : audience === "friends_only"
          ? t("createPlan.friendsOnly", "Only friends")
          : t("createPlan.everyone");
      case "description": return planDescription.trim() ? t("createPlan.descriptionAdded", "Description added") : t("createPlan.skipped");
      case "cohost":
        return cohostEmails.length > 0
          ? t("createPlan.cohostCountAdded", "{{count}} invited", { count: cohostEmails.length })
          : t("createPlan.skipped");
      default: return "";
    }
  };

  // Every step's "submit"/"skip" action funnels through this one function —
  // when a step was reached by jumping BACK to it (see stepReturnTo), this
  // returns to wherever that jump came from instead of blindly advancing to
  // the next step in sequence, which used to march the user forward through
  // every other already-answered field all over again. If that jump came
  // from the edit-answers recap (see returnToEditAnswers), it reopens the
  // recap too — otherwise fixing one field there dumped the user onto the
  // plain preview screen instead of back into the review list they were on.
  const advanceStep = () => {
    if (stepReturnTo !== null) {
      const target = stepReturnTo;
      const reopenRecap = returnToEditAnswers;
      setStepReturnTo(null);
      setReturnToEditAnswers(false);
      jumpToStep(target);
      if (reopenRecap) setIsEditingAnswers(true);
      return;
    }
    setCurrentStep((prev) => Math.min(prev + 1, steps.length - 1));
  };

  const jumpToStep = (stepIndex: number) => {
    setCurrentStep(stepIndex);
    setShowCalendar(false);
    setPastTimeError(false);
    setDayLimitError(false);
    setShowPriceInput(false);
  };

  // Jump to an already-answered (or not-yet-reached) step, remembering where
  // to return once that step's submit/skip fires (see advanceStep).
  // reopenRecap: true when the jump came from the edit-answers recap itself,
  // so finishing this field reopens the recap instead of landing on preview.
  const jumpToStepWithReturn = (targetIndex: number, returnTo: number, reopenRecap = false) => {
    setStepReturnTo(returnTo);
    setReturnToEditAnswers(reopenRecap);
    jumpToStep(targetIndex);
  };

  const handleBack = () => {
    if (currentStep > 0) jumpToStep(currentStep - 1);
  };

  const jumpToVideoStep = (returnTo: number, reopenRecap = false) => {
    jumpToStepWithReturn(steps.indexOf("video"), returnTo, reopenRecap);
  };

  const handleExitFlow = useCallback(() => {
    stopAllTracks();
    if (recordedObjectUrl) URL.revokeObjectURL(recordedObjectUrl);
    setRecordedObjectUrl(null);
    setRecordedBlob(null);
    setPromoVideoUrl(null);
    setPromoVideoThumbnailUrl(null);
    if (localVideoThumbnailUrl) URL.revokeObjectURL(localVideoThumbnailUrl);
    setLocalVideoThumbnailUrl(null);
    setCameraMode("idle");
    navigate(-1);
  }, [stopAllTracks, recordedObjectUrl, localVideoThumbnailUrl, navigate]);

  const handleNameSubmit = () => {
    if (!planText.trim() || hasProfanity) return;
    advanceStep();
  };

  const handleCitySubmit = () => {
    if (!cityInput.trim()) return;
    advanceStep();
  };

  const handleDateSelect = (date: Date) => {
    setSelectedDate(date);
    setShowCalendar(false);
    setPastTimeError(false);
    advanceStep();
  };

  const handleTimeSubmit = () => {
    if (!selectedTime) return;
    advanceStep();
  };

  const [priceError, setPriceError] = useState<string | null>(null);

  const handlePriceSubmit = () => {
    if (!priceAmount.trim()) {
      setPriceError("Please enter an amount, or tap Free to skip.");
      return;
    }
    const parsed = parseFloat(priceAmount.replace(",", "."));
    if (isNaN(parsed) || parsed <= 0) {
      setPriceError("Enter a valid amount greater than 0.");
      return;
    }
    setPriceError(null);
    advanceStep();
  };

  const handleSkipPrice = () => {
    setPriceAmount("");
    advanceStep();
  };

  const startRecording = () => {
    if (!streamRef.current) return;
    recordingChunksRef.current = [];
    // mimeType: prefer mp4 (iOS/Safari), fall back to webm
    const mimeType =
      MediaRecorder.isTypeSupported("video/mp4") ? "video/mp4" :
      MediaRecorder.isTypeSupported("video/webm;codecs=vp9") ? "video/webm;codecs=vp9" :
      "video/webm";
    chosenMimeTypeRef.current = mimeType;
    const recorder = new MediaRecorder(streamRef.current, { mimeType });
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) recordingChunksRef.current.push(e.data);
    };
    recorder.onstop = () => {
      const blob = new Blob(recordingChunksRef.current, { type: chosenMimeTypeRef.current });
      setRecordedBlob(blob);
      const url = URL.createObjectURL(blob);
      setRecordedObjectUrl(url);
      stopAllTracks();
      setCameraMode("playback");
    };
    recorder.start();
    mediaRecorderRef.current = recorder;
    setRecordingSeconds(0);
    setCameraMode("recording");
    countdownIntervalRef.current = setInterval(() => {
      setRecordingSeconds(s => s + 1);
    }, 1000);
    recordingTimerRef.current = setTimeout(stopRecording, 10000);
  };

  const handleRetake = async () => {
    if (recordedObjectUrl) { URL.revokeObjectURL(recordedObjectUrl); }
    setRecordedBlob(null);
    setVideoError(null);
    await startCamera();
  };

  // After recording, "Retake" counts down 5 seconds; if nobody retakes, the video is kept (same as tapping Ok).
  const PLAYBACK_COUNTDOWN_SECONDS = 5;
  const [playbackCountdown, setPlaybackCountdown] = useState(PLAYBACK_COUNTDOWN_SECONDS);
  const handleUseVideoRef = useRef<() => void>(() => {});
  const autoAdvancedFor = useRef<Blob | null>(null); // the countdown fires once per recording, so a failed upload isn't retried in a loop

  const handleUseVideo = async () => {
    if (!recordedBlob) return;
    setVideoUploading(true);
    setVideoError(null);
    try {
      // Plan videos are public and shared widely (feed, share links) —
      // checked before upload so a blocked clip never touches storage.
      const moderation = await moderateVideo(recordedBlob);
      if (!moderation.allowed) {
        setVideoError(moderation.reason || "This video isn't allowed.");
        return;
      }

      const mimeType = recordedBlob.type;
      const ext = mimeType.includes("mp4") ? "mp4" : "webm";
      const timestamp = Date.now();
      const path = `${user!.id}/${timestamp}.${ext}`;

      // Best-effort — a failed/slow thumbnail capture should never block
      // getting the actual video uploaded and the plan created.
      const thumbBlob = await captureVideoFrame(recordedBlob).catch(() => null);
      // Usable immediately, unlike the upload below — no network round trip.
      if (thumbBlob) setLocalVideoThumbnailUrl(URL.createObjectURL(thumbBlob));

      const uploadTasks: Promise<unknown>[] = [
        supabase.storage.from("plan-videos").upload(path, recordedBlob, { contentType: mimeType }),
      ];
      const thumbPath = `${user!.id}/${timestamp}-thumb.jpg`;
      if (thumbBlob) {
        uploadTasks.push(
          supabase.storage.from("plan-videos").upload(thumbPath, thumbBlob, { contentType: "image/jpeg" })
        );
      }
      const [videoUploadResult, thumbUploadResult] = await Promise.all(uploadTasks);
      if ((videoUploadResult as { error: unknown }).error) throw (videoUploadResult as { error: unknown }).error;

      const { data: { publicUrl } } = supabase.storage
        .from("plan-videos")
        .getPublicUrl(path);

      if (thumbBlob && thumbUploadResult && !(thumbUploadResult as { error: unknown }).error) {
        const { data: { publicUrl: thumbUrl } } = supabase.storage
          .from("plan-videos")
          .getPublicUrl(thumbPath);
        setPromoVideoThumbnailUrl(thumbUrl);
      }

      if (recordedObjectUrl) { URL.revokeObjectURL(recordedObjectUrl); setRecordedObjectUrl(null); }
      setPromoImageUrl(null);
      setPromoVideoUrl(publicUrl);
      advanceStep();
    } catch {
      setVideoError("Upload failed. Please try again.");
    } finally {
      setVideoUploading(false);
    }
  };

  const handleOpenAppSettings = () => {
    void NativeSettings.open({
      optionAndroid: AndroidSettings.ApplicationDetails,
      optionIOS: IOSSettings.App,
    });
  };

  const handleSkipVideo = () => {
    stopAllTracks();
    if (recordingTimerRef.current) { clearTimeout(recordingTimerRef.current); recordingTimerRef.current = null; }
    if (countdownIntervalRef.current) { clearInterval(countdownIntervalRef.current); countdownIntervalRef.current = null; }
    if (recordedObjectUrl) { URL.revokeObjectURL(recordedObjectUrl); setRecordedObjectUrl(null); }
    setRecordedBlob(null);
    setPromoVideoUrl(null);
    setPromoVideoThumbnailUrl(null);
    if (localVideoThumbnailUrl) URL.revokeObjectURL(localVideoThumbnailUrl);
    setLocalVideoThumbnailUrl(null);
    setPromoImageUrl(null);
    setExtraImageUrls([]);
    setCameraMode("idle");
    // On the preview screen's inline offer, "Skip" just dismisses it —
    // advanceStep() would no-op there anyway (preview is the last step),
    // but without this flag the offer's own condition stays true (neither
    // promoVideoUrl nor promoImageUrl ever got set) and the camera box
    // would just reappear right after being dismissed.
    if (currentStepName === "preview") {
      setVoiceVideoOfferDismissed(true);
    } else {
      advanceStep();
    }
  };

  // ── Photo — alternative to a video, uploads straight through (no probing/trim needed) ──
  // Checks, moderates and stores one photo; returns its public URL, or null (with the reason shown) when it can't be used.
  const uploadImageToStorage = async (file: File): Promise<string | null> => {
    const MAX_IMAGE_MB = 10;
    if (file.size > MAX_IMAGE_MB * 1024 * 1024) {
      setVideoError(`Image too large. Maximum size is ${MAX_IMAGE_MB}MB.`);
      return null;
    }
    const moderation = await moderateImage(file);
    if (!moderation.allowed) {
      setVideoError(moderation.reason || "This photo isn't allowed.");
      return null;
    }
    const ext = file.name.split(".").pop()?.toLowerCase() || "jpg";
    const path = `${user!.id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    const { error: uploadError } = await supabase.storage
      .from("plan-images")
      .upload(path, file, { contentType: file.type || undefined });
    if (uploadError) throw uploadError;
    const { data: { publicUrl } } = supabase.storage.from("plan-images").getPublicUrl(path);
    return publicUrl;
  };

  // The first photo is the cover (and replaces any video: a plan has one hero item). It stays on the review
  // screen afterwards, so more photos can be added before moving on.
  const uploadPickedImage = async (file: File): Promise<boolean> => {
    setVideoError(null);
    setImageUploading(true);
    try {
      const publicUrl = await uploadImageToStorage(file);
      if (!publicUrl) return false;
      stopAllTracks();
      if (recordedObjectUrl) { URL.revokeObjectURL(recordedObjectUrl); setRecordedObjectUrl(null); }
      setRecordedBlob(null);
      setPromoVideoUrl(null);
      setPromoVideoThumbnailUrl(null);
      if (localVideoThumbnailUrl) URL.revokeObjectURL(localVideoThumbnailUrl);
      setLocalVideoThumbnailUrl(null);
      setPromoImageUrl(publicUrl);
      return true;
    } catch {
      setVideoError("Upload failed. Please try again.");
      return false;
    } finally {
      setImageUploading(false);
    }
  };

  // More photos for the gallery, after the cover. Uploaded one after another; a rejected one doesn't stop the rest.
  const addExtraPhotos = async (files: File[]) => {
    if (!promoImageUrl && files.length === 0) return;
    setVideoError(null);
    setImageUploading(true);
    try {
      const room = Math.max(0, MAX_PLAN_PHOTOS - 1 - extraImageUrls.length);
      if (files.length > room) setVideoError(`A plan can have up to ${MAX_PLAN_PHOTOS} photos.`);
      const added: string[] = [];
      for (const file of files.slice(0, room)) {
        try {
          const url = await uploadImageToStorage(file);
          if (url) added.push(url);
        } catch { setVideoError("Upload failed. Please try again."); }
      }
      if (added.length) setExtraImageUrls((prev) => [...prev, ...added].slice(0, MAX_PLAN_PHOTOS - 1));
    } finally {
      setImageUploading(false);
    }
  };

  // Removes a photo from the gallery; removing the cover promotes the next one.
  const removePhoto = (index: number) => {
    if (index === 0) {
      const [next, ...rest] = extraImageUrls;
      setPromoImageUrl(next ?? null);
      setExtraImageUrls(rest);
    } else {
      setExtraImageUrls((prev) => prev.filter((_, i) => i !== index - 1));
    }
  };

  const handleRetakePhoto = async () => {
    setPromoImageUrl(null);
    setExtraImageUrls([]);
    setVideoError(null);
    await startCamera();
  };

  // Resolves an AI-requested venue suggestion ("suggest a place for lunch",
  // "any ideas for a picnic spot") to a REAL place — never an invented one.
  // Dinner/brunch/drinks go against our own curated venues DB first; any
  // other category falls back to the same free place search VenueSearchInput
  // uses, biased toward the current city.
  const resolveSuggestedVenue = useCallback(async (
    activityType: string | null,
    venueSearchQuery: string | null,
    cityForSearch: string
  ): Promise<VenuePlace | null> => {
    if (activityType === "dinner" || activityType === "brunch" || activityType === "drinks") {
      const dbVenue = getVenueForActivity(cityForSearch, activityType);
      if (dbVenue && typeof dbVenue.latitude === "number" && typeof dbVenue.longitude === "number") {
        return { name: dbVenue.name, address: dbVenue.address, lat: dbVenue.latitude, lng: dbVenue.longitude };
      }
    }
    if (venueSearchQuery && venueSearchQuery.trim()) {
      // Bias the free-text search with the city's real coordinates, not just
      // its name in the query string — a name match alone ("park Austin")
      // still lets Photon return a same-named place on the other side of
      // the world. A generic category word like "park" or "beach" has no
      // other signal tying it to the right city, so this matters here more
      // than it would for a specific place name.
      //
      // Not limited to our own city picker list — a known SHAKE city skips
      // the extra round trip, but any other city name (anywhere, not just
      // our launch markets) gets geocoded the same free way, so this holds
      // as a universal rule rather than one that only works for cities
      // we've hardcoded.
      const known = SHAKE_CITIES.find((c) => normalizeCity(c.name) === normalizeCity(cityForSearch));
      let cityCoords: { lat: number; lng: number } | null = known ? { lat: known.lat, lng: known.lng } : null;
      if (!cityCoords) {
        try {
          const cityMatches = await searchVenuePlaces(cityForSearch, null, 1);
          if (cityMatches[0]) cityCoords = { lat: cityMatches[0].lat, lng: cityMatches[0].lng };
        } catch (err) {
          console.error("[ProposePlanPage] city geocode failed:", err);
        }
      }
      try {
        const matches = await searchVenuePlaces(
          `${venueSearchQuery.trim()} ${cityForSearch}`.trim(),
          cityCoords ? { lat: cityCoords.lat, lng: cityCoords.lng } : null
        );
        const top = matches[0];
        if (top) {
          // Coordinate bias alone doesn't guarantee proximity — Photon can
          // still rank a distant same-name match first. Reject anything
          // implausibly far from the target city rather than hand back a
          // suggestion nowhere near where the user actually is.
          if (cityCoords) {
            const distanceKm = getDistanceFromLatLng(cityCoords.lat, cityCoords.lng, top.lat, top.lng);
            if (distanceKm > 50) return null;
          }
          return top;
        }
      } catch (err) {
        console.error("[ProposePlanPage] suggested venue search failed:", err);
      }
    }
    return null;
  }, [getVenueForActivity]);

  // ── Voice-to-plan — speak the plan instead of typing through every step ──
  // Two consumers of the same record → transcribe → extract pipeline:
  //  - "full" (the camera step's big mic): describe the whole plan in one
  //    go, fills whatever fields it can and jumps to wherever's still needed.
  //  - a specific step name (every other step's small mic): only that
  //    step's own field is pulled out of the extraction and applied via the
  //    same submit path a typed answer would use — anything said that
  //    doesn't answer that step's question is treated as not understood.
  const applyVoiceFields = useCallback((fields: Record<string, unknown>) => {
    setUsedVoiceForFullPlan(true);
    if (typeof fields.note === "string" && fields.note.trim()) setPlanText(fields.note.trim());
    if (typeof fields.description === "string" && fields.description.trim()) setPlanDescription(fields.description.trim());
    if (typeof fields.venue_name === "string" && fields.venue_name.trim()) setVenueName(fields.venue_name.trim());
    if (typeof fields.price_amount === "string" && fields.price_amount.trim()) setPriceAmount(fields.price_amount.trim());
    if (typeof fields.capacity === "number" && fields.capacity > 0) setCapacityInput(String(fields.capacity));
    if (fields.audience === "everyone" || fields.audience === "women_only" || fields.audience === "friends_only") {
      setAudience(fields.audience as "everyone" | "women_only" | "friends_only");
    }
    const spokenCity = typeof fields.city === "string" ? fields.city.trim() : "";
    if (!city && spokenCity) setCityInput(spokenCity);

    const parsedDate = parseSpokenDate(fields.date_hint as string | null | undefined);
    if (parsedDate) setSelectedDate(parsedDate);
    const parsedTime = parseSpokenTime(fields.time_hint as string | null | undefined);
    if (parsedTime) setSelectedTime(parsedTime);

    // They asked for a venue idea rather than naming one — resolve it in the
    // background against a real place (our DB for dinner/brunch/drinks, a
    // free places search otherwise) so it's filled in by the time they reach
    // the review, still clearly marked as our pick rather than theirs.
    const spokenVenue = typeof fields.venue_name === "string" ? fields.venue_name.trim() : "";
    if (!spokenVenue && fields.wants_suggestion === true) {
      const activityType = typeof fields.activity_type === "string" ? fields.activity_type : null;
      const searchQuery = typeof fields.venue_search_query === "string" ? fields.venue_search_query : null;
      const cityForSearch = city || spokenCity;
      if (cityForSearch) {
        resolveSuggestedVenue(activityType, searchQuery, cityForSearch).then((place) => {
          if (place) {
            setVenuePlace(place);
            setVenueName(place.name);
            setVenueIsSuggested(true);
          }
        });
      } else {
        // No city known yet at all (voice didn't give one and none was
        // selected) — hold onto the request and retry once one is set,
        // rather than dropping it silently.
        pendingVenueSuggestionRef.current = { activityType, searchQuery };
      }
    }

    // Jump to wherever the flow still needs the user — city (if no context
    // and voice didn't give one), then name (if voice gave no usable
    // title), else straight to the final review so they can check/adjust
    // everything voice filled in before submitting.
    const needsCity = !city && !spokenCity;
    const needsName = !(typeof fields.note === "string" && fields.note.trim());
    if (needsCity) jumpToStep(steps.indexOf("city"));
    else if (needsName) jumpToStep(steps.indexOf("name"));
    else jumpToStep(steps.indexOf("preview"));
  }, [city, steps, resolveSuggestedVenue]);

  // Retries a venue suggestion that arrived before any city was known, the
  // moment one becomes available — whether typed on the city step or
  // resolved automatically from the device's location.
  useEffect(() => {
    const pending = pendingVenueSuggestionRef.current;
    if (!pending || !effectiveCity) return;
    pendingVenueSuggestionRef.current = null;
    resolveSuggestedVenue(pending.activityType, pending.searchQuery, effectiveCity).then((place) => {
      if (place) {
        setVenuePlace(place);
        setVenueName(place.name);
        setVenueIsSuggested(true);
      }
    });
  }, [effectiveCity, resolveSuggestedVenue]);

  // ONE (the in-app agent) can open this screen with a plan already described: fill it in like a spoken plan.
  const agentDraftAppliedRef = useRef(false);
  const applyVoiceFieldsRef = useRef(applyVoiceFields);
  applyVoiceFieldsRef.current = applyVoiceFields;
  useEffect(() => {
    if (agentDraftAppliedRef.current || editActivityId) return;
    const draft = (location.state as { agentDraft?: Record<string, unknown> } | null)?.agentDraft;
    if (!draft) return;
    const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
    const timer = window.setTimeout(() => {
      agentDraftAppliedRef.current = true;
      applyVoiceFieldsRef.current({
        activity_type: str(draft.activity_type),
        note: str(draft.title) ?? str(draft.activity_type),
        description: str(draft.description),
        venue_name: str(draft.place),
        date_hint: str(draft.when),
        time_hint: str(draft.when),
        city: str(draft.city),
      });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [location.state, editActivityId]);

  const voiceNoAnswerMessage = () => t("createPlan.voiceNoAnswer", "Didn't catch an answer to this question — try again.");

  // Applies just the ONE field this step asked for, via that step's own
  // submit path — so a voice answer behaves exactly like a typed one.
  const applyVoiceFieldForStep = useCallback(async (step: StepName, fields: Record<string, unknown>, transcript: string) => {
    switch (step) {
      case "name": {
        const note = typeof fields.note === "string" ? fields.note.trim() : "";
        if (!note) { setVoiceError(voiceNoAnswerMessage()); return; }
        const result = checkProfanity(note);
        if (result.hasProfanity) {
          setPlanText(note.slice(0, MAX_CHARACTERS));
          setProfanityError(t("createPlan.profanityWarning"));
          return;
        }
        setPlanText(note.slice(0, MAX_CHARACTERS));
        setProfanityError(null);
        advanceStep();
        return;
      }
      case "city": {
        const spokenCity = typeof fields.city === "string" ? fields.city.trim() : "";
        if (!spokenCity) { setVoiceError(voiceNoAnswerMessage()); return; }
        setCityInput(spokenCity);
        advanceStep();
        return;
      }
      case "date": {
        const parsedDate = parseSpokenDate(fields.date_hint as string | null | undefined);
        if (!parsedDate) { setVoiceError(voiceNoAnswerMessage()); return; }
        handleDateSelect(parsedDate);
        return;
      }
      case "time": {
        // A bare number ("10") has no context clueing the model in on
        // what it's an answer to, so time_hint often comes back null even
        // though the transcript itself is a perfectly good time answer.
        const timeHint = (fields.time_hint as string | null | undefined) ?? extractBareNumber(transcript)?.toString() ?? null;
        const parsedTime = parseSpokenTime(timeHint);
        if (!parsedTime) { setVoiceError(voiceNoAnswerMessage()); return; }
        setSelectedTime(parsedTime);
        setPastTimeError(false);
        advanceStep();
        return;
      }
      case "venue": {
        const spokenVenue = typeof fields.venue_name === "string" ? fields.venue_name.trim() : "";
        if (!spokenVenue) {
          // "Suggest a place for X" instead of naming one — resolve a real
          // venue the same way the full-plan path does.
          const cityForSuggestion = effectiveCityRef.current;
          if (fields.wants_suggestion === true && cityForSuggestion) {
            const activityType = typeof fields.activity_type === "string" ? fields.activity_type : null;
            const searchQuery = typeof fields.venue_search_query === "string" ? fields.venue_search_query : null;
            const place = await resolveSuggestedVenue(activityType, searchQuery, cityForSuggestion);
            if (place) {
              setVenuePlace(place);
              setVenueName(place.name);
              setVenueIsSuggested(true);
              advanceStep();
              return;
            }
          }
          setVoiceError(voiceNoAnswerMessage());
          return;
        }
        setVenueName(spokenVenue);
        setVenuePlace(null);
        setVenueIsSuggested(false);
        // Resolve against the same place-search backing the typed venue
        // input, so a spoken venue lands with real coordinates when possible.
        try {
          const matches = await searchVenuePlaces(spokenVenue);
          if (matches[0]) {
            setVenuePlace(matches[0]);
            setVenueName(matches[0].name);
          }
        } catch (err) {
          console.error("[ProposePlanPage] voice venue search failed:", err);
        }
        advanceStep();
        return;
      }
      case "price": {
        const priceStr = typeof fields.price_amount === "string" ? fields.price_amount.trim() : "";
        const parsed = priceStr ? parseFloat(priceStr.replace(",", ".")) : (extractBareNumber(transcript) ?? NaN);
        if (isNaN(parsed) || parsed <= 0) { setVoiceError(voiceNoAnswerMessage()); return; }
        setShowPriceInput(true);
        setPriceAmount(String(parsed));
        setPriceError(null);
        advanceStep();
        return;
      }
      case "capacity": {
        const cap = typeof fields.capacity === "number" ? fields.capacity : (extractBareNumber(transcript) ?? NaN);
        if (!cap || cap <= 0) { setVoiceError(voiceNoAnswerMessage()); return; }
        setCapacityInput(String(cap));
        advanceStep();
        return;
      }
      case "description": {
        const desc =
          typeof fields.description === "string" && fields.description.trim()
            ? fields.description.trim()
            : typeof fields.note === "string"
            ? fields.note.trim()
            : "";
        if (!desc) { setVoiceError(voiceNoAnswerMessage()); return; }
        setPlanDescription(desc.slice(0, 2000));
        requestAnimationFrame(resizeDescriptionTextarea);
        return;
      }
      default:
        return;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t, resizeDescriptionTextarea]);

  const MAX_VOICE_SECONDS = 30;

  const blobToBase64 = (blob: Blob): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(((reader.result as string) || "").split(",")[1] ?? "");
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });

  const handleVoiceRecordingComplete = useCallback(async (blob: Blob) => {
    const target = voiceTargetStepRef.current;
    if (blob.size === 0) {
      setVoiceError(t("createPlan.voiceNoSpeech", "Didn't catch any words — try again."));
      return;
    }
    setVoiceParsing(true);
    try {
      const audio_base64 = await blobToBase64(blob);
      const { data, error } = await supabase.functions.invoke("transcribe-and-parse-plan", {
        body: { audio_base64, mime_type: blob.type },
      });
      if (error) {
        console.error("[ProposePlanPage] transcribe-and-parse-plan invoke error:", error);
        throw error;
      }
      if (!data?.transcript) {
        setVoiceError(t("createPlan.voiceNoSpeech", "Didn't catch any words — try again."));
        return;
      }
      const fields = data.fields ?? {};
      if (target === "full") {
        applyVoiceFields(fields);
      } else {
        await applyVoiceFieldForStep(target, fields, data.transcript);
      }
    } catch (err) {
      console.error("[ProposePlanPage] voice parse failed:", err);
      setVoiceError(t("createPlan.voiceParseFailed", "Heard you, but couldn't turn it into a plan — try again or type it in."));
    } finally {
      setVoiceParsing(false);
    }
  }, [applyVoiceFields, applyVoiceFieldForStep, t]);

  const startVoiceRecording = async (target: StepName | "full") => {
    setVoiceError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      voiceStreamRef.current = stream;
      const mimeType = MediaRecorder.isTypeSupported("audio/mp4")
        ? "audio/mp4"
        : MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : "";
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      voiceChunksRef.current = [];
      voiceTargetStepRef.current = target;
      recorder.ondataavailable = (e) => { if (e.data.size > 0) voiceChunksRef.current.push(e.data); };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        voiceStreamRef.current = null;
        const blob = new Blob(voiceChunksRef.current, { type: recorder.mimeType || mimeType || "audio/webm" });
        void handleVoiceRecordingComplete(blob);
      };
      voiceMediaRecorderRef.current = recorder;
      recorder.start();
      setIsListening(true);
      setVoiceListeningTarget(target);
      voiceTimeoutRef.current = setTimeout(() => stopVoiceRecording(), MAX_VOICE_SECONDS * 1000);

      // Auto-stop after a pause instead of requiring a second tap — waits
      // for actual speech first, then ends the recording once volume has
      // stayed below the noise floor for SILENCE_MS straight.
      const SILENCE_MS = 1500;
      const MIN_RECORDING_MS = 700;
      const SPEECH_THRESHOLD = 0.02;
      try {
        const AudioContextCtor = window.AudioContext || (window as any).webkitAudioContext;
        const audioContext = new AudioContextCtor();
        voiceAudioContextRef.current = audioContext;
        const source = audioContext.createMediaStreamSource(stream);
        const analyser = audioContext.createAnalyser();
        analyser.fftSize = 2048;
        source.connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        const startedAt = Date.now();
        let hasSpoken = false;
        let lastLoudAt = Date.now();
        voiceSilenceIntervalRef.current = setInterval(() => {
          analyser.getByteTimeDomainData(data);
          let sumSquares = 0;
          for (let i = 0; i < data.length; i++) {
            const normalized = (data[i] - 128) / 128;
            sumSquares += normalized * normalized;
          }
          const rms = Math.sqrt(sumSquares / data.length);
          const now = Date.now();
          if (rms > SPEECH_THRESHOLD) {
            hasSpoken = true;
            lastLoudAt = now;
          }
          if (hasSpoken && now - startedAt > MIN_RECORDING_MS && now - lastLoudAt > SILENCE_MS) {
            stopVoiceRecording();
          }
        }, 150);
      } catch (err) {
        // Silence detection is a nicety, not a requirement — the mic tap /
        // MAX_VOICE_SECONDS timeout still stop the recording either way.
        console.error("[ProposePlanPage] silence detection unavailable:", err);
      }
    } catch (err) {
      console.error("[ProposePlanPage] mic access failed:", err);
      setVoiceError(t("createPlan.voiceNotAllowed", "Microphone access is blocked — check your permissions."));
    }
  };

  const stopVoiceRecording = () => {
    if (voiceTimeoutRef.current) { clearTimeout(voiceTimeoutRef.current); voiceTimeoutRef.current = null; }
    if (voiceSilenceIntervalRef.current) { clearInterval(voiceSilenceIntervalRef.current); voiceSilenceIntervalRef.current = null; }
    if (voiceAudioContextRef.current) { voiceAudioContextRef.current.close().catch(() => {}); voiceAudioContextRef.current = null; }
    setIsListening(false);
    setVoiceListeningTarget(null);
    if (voiceMediaRecorderRef.current?.state === "recording") {
      voiceMediaRecorderRef.current.stop();
    }
  };

  const togglePlayback = () => {
    const vid = playbackVideoRef.current;
    if (!vid) return;
    if (vid.paused) {
      vid.play().catch(() => {});
    } else {
      vid.pause();
    }
  };

  // ── Upload + trim ──────────────────────────────────────────────────────────
  const handleUploadClick = () => {
    uploadInputRef.current?.click();
  };

  const handleUploadFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = "";
    const file = picked[0];
    if (!file) return;
    if (file.type.startsWith("image/") && picked.length > 1) {
      // Several photos at once: the first is the cover, the rest follow it into the gallery.
      const rest = picked.slice(1).filter((f) => f.type.startsWith("image/"));
      // Only add the rest when the cover took: gallery photos without a cover leave the plan with no hero image.
      void (async () => { if (await uploadPickedImage(file)) await addExtraPhotos(rest); })();
      return;
    }
    // One picker, either media type — route to whichever upload path fits
    // what was actually picked instead of making the user choose up front.
    if (file.type.startsWith("image/")) {
      void uploadPickedImage(file);
      return;
    }
    if (!file.type.startsWith("video/")) {
      setVideoError("Please choose a photo or video file.");
      return;
    }
    setVideoError(null);
    const url = URL.createObjectURL(file);

    // Probe duration with a throwaway video element before accepting the file —
    // anything over MAX_CLIP_SECONDS is rejected outright (no trim editor; keep
    // upload dead simple and predictable). Appended off-screen (not just
    // detached) and explicitly .load()ed: some browsers only reliably fire
    // loadedmetadata for elements that are actually in the document and have
    // had load() called, and silently never fire loadedmetadata OR error for
    // certain codecs (e.g. HEVC .mov from iPhones on some desktop Chrome
    // builds) — which previously left the user stuck staring at the live
    // camera view with no feedback at all.
    const probe = document.createElement("video");
    probe.preload = "metadata";
    probe.muted = true;
    probe.style.cssText = "position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;";
    document.body.appendChild(probe);

    let settled = false;
    const cleanupProbe = () => {
      probe.onloadedmetadata = null;
      probe.onerror = null;
      probe.onseeked = null;
      probe.remove();
    };
    const safetyTimeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanupProbe();
      URL.revokeObjectURL(url);
      setVideoError("Couldn't read that video (unsupported format). Please try another file.");
    }, 8000);

    const proceedWithDuration = (duration: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(safetyTimeout);
      cleanupProbe();
      if (!isFinite(duration) || duration <= 0) {
        setVideoError("Couldn't read that video's length. Please try another file.");
        return;
      }
      if (duration > MAX_CLIP_SECONDS + 0.25) {
        URL.revokeObjectURL(url);
        setVideoError("Hold on Tiger, try uploading a 10sec video max");
        return;
      }
      stopAllTracks();
      setRecordedBlob(file);
      setRecordedObjectUrl(url);
      setCameraMode("playback");
    };

    probe.onloadedmetadata = () => {
      // Some encodings (notably MediaRecorder-produced webm, occasionally other
      // containers) report duration as Infinity until a seek forces the browser
      // to resolve the real length.
      if (isFinite(probe.duration)) {
        proceedWithDuration(probe.duration);
        return;
      }
      probe.onseeked = () => proceedWithDuration(isFinite(probe.duration) ? probe.duration : probe.currentTime);
      probe.currentTime = 1e9;
    };
    probe.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(safetyTimeout);
      cleanupProbe();
      URL.revokeObjectURL(url);
      setVideoError("Couldn't read that video. Please try another file.");
    };

    probe.src = url;
    probe.load();
  };

  const handleNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const text = e.target.value;
    setDayLimitError(false);
    if (text.length <= MAX_CHARACTERS) {
      setPlanText(text);
      const result = checkProfanity(text);
      setProfanityError(result.hasProfanity ? t("createPlan.profanityWarning") : null);
    }
  };

  const handleStartOnboardingWithCountry = (countryCode: string) => {
    setShowStripeCountrySelector(false);
    startOnboarding(countryCode);
  };

  const handleCreate = async () => {
    if (!isValid || !detectedActivity) return;

    // Editing an already-live plan — it already cleared whatever gates it
    // needed to get created in the first place, so those don't re-trigger
    // here (e.g. adding ID verification requirements after the fact would
    // just be a confusing place to first ask for it).
    if (!isEditMode) {
      if (ID_VERIFICATION_ENABLED && isPaidActivity && !isVerified && !isVerificationPending) {
        setShowIDVerification(true);
        return;
      }

      if (PAYOUT_METHOD_GATE_ENABLED && priceAmount.trim() && !hasPayoutMethod) {
        setShowStripeCountrySelector(true);
        return;
      }
    }

    const selectedCurrency = CURRENCIES.find((c) => c.code === priceCurrency);
    const formattedPrice = priceAmount.trim()
      ? `${selectedCurrency?.symbol || "$"}${priceAmount.trim()} ${priceCurrency}`
      : undefined;

    // Build the full date+time from the two pickers
    const activityDate = previewDateTime;

    // Reject plans in the past — jump back to time step so user can fix
    if (activityDate < new Date()) {
      setPastTimeError(true);
      const timeIdx = steps.indexOf("time");
      if (timeIdx >= 0) jumpToStep(timeIdx);
      return;
    }
    setPastTimeError(false);

    const endOfSelectedDay = new Date(selectedDate);
    endOfSelectedDay.setHours(23, 59, 59, 999);

    // Read city from the ref, not the closure — guarantees we use the value
    // CityContext has resolved to at the moment the user taps submit, not the
    // value captured when the component last rendered before CityContext settled.
    const freshCity = selectedCityRef.current || cityInput.trim() || undefined;

    // Named price tiers: base price (if any) becomes "General" once other
    // labeled tiers exist; otherwise price_tiers stays unset and the base
    // price/currency alone (formattedPrice) is the single price as before.
    const validExtraTiers = extraPriceTiers
      .filter((tierRow) => tierRow.label.trim() && tierRow.amount.trim() && !isNaN(parseFloat(tierRow.amount)))
      .map((tierRow) => ({ label: tierRow.label.trim(), amount: parseFloat(tierRow.amount) }));
    const basePriceNum = priceAmount.trim() ? parseFloat(priceAmount.trim()) : NaN;
    const priceTiersPayload = validExtraTiers.length > 0
      ? [
          ...(!isNaN(basePriceNum) ? [{ label: "General", amount: basePriceNum }] : []),
          ...validExtraTiers,
        ]
      : undefined;

    const venuePayload = venuePlace
      ? { name: venuePlace.name, address: venuePlace.address, lat: venuePlace.lat, lng: venuePlace.lng }
      : venueName.trim()
      ? { name: venueName.trim() }
      : undefined;

    if (isEditMode && editActivityId) {
      const media = promoVideoUrl
        ? { type: "video" as const, url: promoVideoUrl, thumbnailUrl: promoVideoThumbnailUrl }
        : promoImageUrl
        ? { type: "image" as const, url: promoImageUrl, extraUrls: extraImageUrls }
        : { type: "none" as const };

      const success = await updateActivity(editActivityId, {
        activity_type: editOriginalActivityType ?? detectedActivity.type,
        scheduled_for: activityDate,
        note: planText.trim(),
        description: planDescription.trim() || null,
        price_amount: formattedPrice ?? null,
        price_tiers: priceTiersPayload ?? null,
        capacity: capacityInput.trim() ? parseInt(capacityInput.trim(), 10) : null,
        audience,
        requires_ticket: requiresTicket,
        recurrence,
        venue: venuePayload ?? null,
        media,
      });

      if (success) {
        // Same "open the swipe feed on this exact plan" mechanism the
        // create path below uses (see PlansTab's pendingNewPlanId) — a
        // save should land back on the plan itself, not wherever "back"
        // happens to point (the Home carousel, if that's where the ⋮ menu
        // was opened from).
        navigate("/", { state: { activeTab: "plans", pendingNewPlanId: editActivityId } });
      }
      return;
    }

    const success = await createActivity(
      detectedActivity.type,
      activityDate,
      planText.trim(),
      freshCity,
      formattedPrice,
      endOfSelectedDay,
      promoVideoUrl || undefined,
      audience,
      priceTiersPayload,
      capacityInput.trim() ? parseInt(capacityInput.trim(), 10) : undefined,
      venuePayload,
      promoImageUrl || undefined,
      planDescription.trim() || undefined,
      promoVideoThumbnailUrl || undefined,
      undefined,
      { requiresTicket, recurrence, imageUrls: extraImageUrls }
    );

    if (!success) {
      setDayLimitError(true);
      return;
    }
    triggerConfettiWaterfall();

    // Co-hosts are answered pre-creation (the "cohost" step, right before
    // preview), but can only actually be invited once the plan has a real
    // activity_id — so that call happens here, right after creation.
    const activityId = lastCreatedActivityIdRef.current;
    if (cohostEmails.length > 0 && activityId) {
      try {
        const { error } = await supabase.functions.invoke("invite-cohost", {
          body: { activity_id: activityId, emails: cohostEmails },
        });
        if (error) console.error("[ProposePlanPage] invite-cohost failed:", error);
      } catch (err) {
        console.error("[ProposePlanPage] invite-cohost failed:", err);
      }
    }

    navigate("/", { state: { activeTab: "plans", pendingNewPlanId: activityId } });
  };

  // "Post like this" — skips every remaining step (title, date, location,
  // price…) and publishes the captured video/photo as-is: no title, starting
  // now, visible in the poster's city for 24h (createActivity's is_quick_post
  // flag widens the discovery-feed visibility window for this one row — see
  // isActivityVisible in PlansTab.tsx).
  const handleQuickPost = async () => {
    if (isLoading) return;
    if (!promoVideoUrl && !promoImageUrl) return;

    const freshCity = selectedCityRef.current || cityInput.trim() || undefined;
    if (!freshCity) {
      toast.error(t("createPlan.cityRequired", "Set your city first"));
      return;
    }

    const success = await createActivity(
      "general",
      new Date(),
      undefined,
      freshCity,
      undefined,
      undefined,
      promoVideoUrl || undefined,
      "everyone",
      undefined,
      undefined,
      undefined,
      promoImageUrl || undefined,
      undefined,
      promoVideoThumbnailUrl || undefined,
      true
    );

    if (!success) {
      setDayLimitError(true);
      return;
    }
    triggerConfettiWaterfall();
    navigate("/", { state: { activeTab: "plans", pendingNewPlanId: lastCreatedActivityIdRef.current } });
  };

  const COHOST_CAP = 5;
  const COHOST_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  // Splits on comma, semicolon, or any whitespace — covers a typed
  // "email, " as well as a whole pasted block of emails separated any
  // which way, instead of only accepting one at a time.
  const COHOST_EMAIL_SPLIT_RE = /[\s,;]+/;

  // commitTrailing: false while the user is still typing (onChange) — the
  // last token might be a half-finished email, so it stays in the box
  // instead of being flagged invalid on every keystroke. true for
  // paste/blur/Enter/the + button, where whatever's left really is done.
  const processCohostEmailInput = (raw: string, commitTrailing: boolean) => {
    const endsWithDelimiter = raw.length > 0 && COHOST_EMAIL_SPLIT_RE.test(raw.slice(-1));
    const parts = raw.split(COHOST_EMAIL_SPLIT_RE).map((p) => p.trim()).filter(Boolean);
    if (parts.length === 0) {
      setCohostEmailInput("");
      return;
    }
    const trailingIsComplete = endsWithDelimiter || commitTrailing;
    const toCommit = trailingIsComplete ? parts : parts.slice(0, -1);
    const remainder = trailingIsComplete ? "" : parts[parts.length - 1];

    const validNew: string[] = [];
    let invalidCount = 0;
    let capHit = false;
    toCommit.forEach((p) => {
      const email = p.toLowerCase();
      if (COHOST_EMAIL_RE.test(email)) {
        if (cohostEmails.includes(email) || validNew.includes(email)) return;
        if (cohostEmails.length + validNew.length >= COHOST_CAP) {
          capHit = true;
          return;
        }
        validNew.push(email);
      } else {
        invalidCount++;
      }
    });

    if (validNew.length > 0) setCohostEmails((prev) => [...prev, ...validNew]);
    setCohostEmailInput(remainder);
    setCohostEmailError(
      capHit
        ? t("createPlan.cohostCapHit", "Max {{cap}} co-hosts per plan.", { cap: COHOST_CAP })
        : invalidCount > 0
        ? invalidCount === 1
          ? t("createPlan.invalidEmail", "That doesn't look like a valid email.")
          : t("createPlan.someInvalidEmails", "Skipped {{count}} that didn't look like valid emails.", { count: invalidCount })
        : null
    );
  };
  const addCohostEmailFromInput = () => processCohostEmailInput(cohostEmailInput, true);

  // "cohost" composer — same scroll-history + fixed-composer treatment as
  // every other step (see renderComposer's "cohost" case) instead of a
  // separate full-page screen, now that co-hosts are answered pre-creation
  // rather than tacked on after the plan already exists.
  const renderCohostComposer = () => {
    const INLINE_CHIP_LIMIT = 3;
    const overflowCount = cohostEmails.length - INLINE_CHIP_LIMIT;
    return (
      <div className="space-y-3">
        {cohostEmails.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {(overflowCount > 0 ? cohostEmails.slice(0, INLINE_CHIP_LIMIT) : cohostEmails).map((email) => (
              <span
                key={email}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm bg-muted/70 border border-border text-foreground"
              >
                {email}
                <button
                  type="button"
                  onClick={() => setCohostEmails((prev) => prev.filter((e) => e !== email))}
                  className="text-muted-foreground hover:text-foreground"
                  aria-label={`Remove ${email}`}
                >
                  ×
                </button>
              </span>
            ))}
            {overflowCount > 0 && (
              <button
                type="button"
                onClick={() => setShowAllCohostsDialog(true)}
                className="inline-flex items-center px-3 py-1.5 rounded-full text-sm bg-muted border border-border text-foreground font-medium hover:bg-muted/70 transition-colors"
              >
                +{overflowCount} more…
              </button>
            )}
          </div>
        )}
        <div className="flex items-center gap-3">
          <textarea
            value={cohostEmailInput}
            onChange={(e) => { processCohostEmailInput(e.target.value, false); setCohostEmailError(null); }}
            onPaste={(e) => {
              const pasted = e.clipboardData.getData("text");
              if (!pasted) return;
              e.preventDefault();
              processCohostEmailInput(cohostEmailInput + pasted, true);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); addCohostEmailFromInput(); }
            }}
            onBlur={addCohostEmailFromInput}
            placeholder={t("createPlan.cohostEmailPlaceholder", "friend@email.com — paste a whole list at once if you like")}
            rows={2}
            autoFocus
            className="flex-1 min-h-20 max-h-32 rounded-2xl bg-white shadow-[0_1px_3px_rgba(16,15,40,0.06),0_4px_16px_rgba(16,15,40,0.05)] px-5 py-4 text-base leading-snug resize-none focus:outline-none focus:ring-1 focus:ring-black/20 focus:border-black/20"
          />
          <button
            type="button"
            onClick={addCohostEmailFromInput}
            disabled={!cohostEmailInput.trim()}
            className="w-14 h-14 rounded-full flex items-center justify-center text-white shrink-0 transition-opacity hover:opacity-90 bg-muted-foreground/60 disabled:opacity-40"
          >
            <span className="text-xl leading-none">+</span>
          </button>
        </div>
        {cohostEmailError && (
          <p className="text-sm text-destructive">{cohostEmailError}</p>
        )}
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => { setCohostEmails([]); setCohostEmailInput(""); setCohostEmailError(null); advanceStep(); }}
            className="flex-1 py-3 rounded-full text-sm font-semibold bg-muted text-foreground"
          >
            {t("createPlan.skip", "Skip")}
          </button>
          <button
            type="button"
            onClick={() => { addCohostEmailFromInput(); advanceStep(); }}
            className="flex-1 py-3 rounded-full text-sm font-semibold bg-black text-white"
          >
            {t("common.next", "Next")}
          </button>
        </div>

        {/* Full co-host list — same "collapse to a few + open a scrollable
            dialog" pattern used for the Shakers-nearby preview pill. */}
        <Dialog open={showAllCohostsDialog} onOpenChange={setShowAllCohostsDialog}>
          <DialogContent className="sm:max-w-md bg-white">
            <DialogHeader>
              <DialogTitle>{t("createPlan.allCohosts", "Co-hosts")} ({cohostEmails.length})</DialogTitle>
            </DialogHeader>
            <ScrollArea className="max-h-[60vh]">
              <div className="flex flex-col gap-2 pr-3">
                {cohostEmails.map((email) => (
                  <div
                    key={email}
                    className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-muted/50 border border-border"
                  >
                    <span className="text-sm text-foreground truncate">{email}</span>
                    <button
                      type="button"
                      onClick={() => setCohostEmails((prev) => prev.filter((e) => e !== email))}
                      className="text-muted-foreground hover:text-destructive shrink-0"
                      aria-label={`Remove ${email}`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            </ScrollArea>
          </DialogContent>
        </Dialog>
      </div>
    );
  };

  // Date chip data
  const datePills = useMemo(() => {
    const todayDow = today.getDay();
    const tomorrow = new Date(today);
    tomorrow.setDate(today.getDate() + 1);
    const getWeekendDate = (dow: number): Date | null => {
      // Convert JS dow (Sun=0) to ISO week day (Mon=0…Sun=6) so we can
      // correctly detect whether the target day has already passed this week.
      const isoToday = (todayDow + 6) % 7;
      const isoTarget = (dow + 6) % 7;
      if (isoTarget <= isoToday + 1) return null; // passed, today, or tomorrow
      const daysUntil = (dow - todayDow + 7) % 7;
      const d = new Date(today);
      d.setDate(today.getDate() + daysUntil);
      return d;
    };
    const friDate = getWeekendDate(5);
    const satDate = getWeekendDate(6);
    const sunDate = getWeekendDate(0);
    return [
      { label: t("common.today"), date: today },
      { label: t("common.tomorrow"), date: tomorrow },
      ...(friDate ? [{ label: t("createPlan.thisFriday"), date: friDate }] : []),
      ...(satDate ? [{ label: t("createPlan.thisSaturday"), date: satDate }] : []),
      ...(sunDate ? [{ label: t("createPlan.thisSunday"), date: sunDate }] : []),
    ];
  }, [today, t]);

  // Inline calendar helpers — navigable so users can schedule into future
  // months, not just the current one. Can't go earlier than the current
  // month (past dates are meaningless for a new plan).
  const [calMonthOffset, setCalMonthOffset] = useState(0);
  const calCursor = new Date(today.getFullYear(), today.getMonth() + calMonthOffset, 1);
  const calYear = calCursor.getFullYear();
  const calMonth = calCursor.getMonth();
  const firstDayOffset = new Date(calYear, calMonth, 1).getDay();
  const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();

  // The recorded video / chosen photo fills the page down to the Retake / Keep this buttons instead
  // of a fixed 3:4 box that left a gap at the bottom. Measured from where the box starts.
  const reviewBoxRef = useRef<HTMLDivElement | null>(null);
  const [reviewBoxHeight, setReviewBoxHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (currentStepName !== "video" || !(promoVideoUrl || promoImageUrl)) return;
    const measure = () => {
      const el = reviewBoxRef.current;
      if (!el) return;
      const area = scrollAreaRef.current;
      const content = el.closest(".max-w-sm") as HTMLElement | null;
      const top = el.getBoundingClientRect().top;
      const bottom = area ? area.getBoundingClientRect().bottom : window.innerHeight;
      const padBottom = content ? parseFloat(getComputedStyle(content).paddingBottom) || 0 : 0;
      const buttonsRow = 16 + 48; // gap + Retake / Keep this
      setReviewBoxHeight(Math.max(240, Math.round(bottom - top - buttonsRow - padBottom - 2)));
    };
    measure();
    const id = requestAnimationFrame(measure); // once more after the bubble above has settled
    window.addEventListener("resize", measure);
    return () => { cancelAnimationFrame(id); window.removeEventListener("resize", measure); };
  }, [currentStepName, promoVideoUrl, promoImageUrl]);

  handleUseVideoRef.current = handleUseVideo;
  const playbackReady = cameraMode === "playback" && !!recordedBlob && !videoUploading;
  useEffect(() => {
    if (!playbackReady || autoAdvancedFor.current === recordedBlob) { setPlaybackCountdown(PLAYBACK_COUNTDOWN_SECONDS); return; }
    setPlaybackCountdown(PLAYBACK_COUNTDOWN_SECONDS);
    const id = setInterval(() => {
      setPlaybackCountdown((n) => {
        if (n <= 1) { clearInterval(id); autoAdvancedFor.current = recordedBlob; setTimeout(() => handleUseVideoRef.current(), 0); return 0; }
        return n - 1;
      });
    }, 1000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playbackReady, recordedBlob]);

  // fill: on the camera step the box grows to the bottom of the page; inline (the plan preview) it keeps its 3:4 shape.
  const renderCameraCapture = (fill = false) => {
    const circumference = 2 * Math.PI * 28;

    // ── Already captured — review state ─────────────────────────────────────
    if (promoVideoUrl) {
      return (
        <div className="space-y-4">
          {/* Inline thumbnail — tap opens the existing fullscreen modal */}
          <div ref={reviewBoxRef} className="relative w-full aspect-[3/4] rounded-2xl overflow-hidden block" style={reviewBoxHeight ? { height: reviewBoxHeight } : undefined}>
          <button
            type="button"
            onClick={() => setVideoFullscreen(true)}
            className="absolute inset-0 w-full h-full block"
            aria-label="Preview promo video fullscreen"
          >
            <video
              src={promoVideoUrl}
              poster={posterUrl}
              autoPlay
              muted
              loop
              playsInline
              className="absolute inset-0 w-full h-full object-cover"
            />
            {/* Play icon */}
            <div className="absolute top-3 right-3 w-8 h-8 rounded-full bg-black/40 flex items-center justify-center pointer-events-none">
              <Play className="w-3.5 h-3.5 text-white fill-white ml-0.5" />
            </div>

          </button>
          </div>

          {/* Retake / Keep this */}
          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => {
                setPromoVideoUrl(null);
                setPromoVideoThumbnailUrl(null);
                if (localVideoThumbnailUrl) URL.revokeObjectURL(localVideoThumbnailUrl);
                setLocalVideoThumbnailUrl(null);
                handleRetake();
              }}
              className="flex-1 py-3 rounded-full text-sm font-semibold bg-muted text-foreground"
            >
              {t("createPlan.retake")}
            </button>
            <button
              type="button"
              onClick={advanceStep}
              className="flex-1 py-3 rounded-full text-sm font-semibold bg-black text-white"
            >
              {t("createPlan.keepThis")}
            </button>
          </div>
        </div>
      );
    }

    // ── Photo already picked — review state ─────────────────────────────────
    if (promoImageUrl) {
      return (
        <div className="space-y-4">
          <div ref={reviewBoxRef} className="relative w-full aspect-[3/4] rounded-2xl overflow-hidden block" style={reviewBoxHeight ? { height: reviewBoxHeight } : undefined}>
            <img
              src={promoImageUrl}
              alt="Plan photo"
              className="absolute inset-0 w-full h-full object-cover"
            />
          </div>

          {/* More photos: a strip of the gallery with a remove (x) on each, and a button to add more */}
          <div className="flex items-center gap-2 overflow-x-auto">
            {[promoImageUrl, ...extraImageUrls].map((u, i) => (
              <div key={`${u}-${i}`} className="relative h-14 w-14 shrink-0 overflow-hidden rounded-xl">
                <img src={u} alt="" className="h-full w-full object-cover" />
                {(extraImageUrls.length > 0) && (
                  <button type="button" onClick={() => removePhoto(i)} aria-label="Remove photo"
                    className="absolute right-0.5 top-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-black/60 text-xs text-white">×</button>
                )}
              </div>
            ))}
            {extraImageUrls.length < MAX_PLAN_PHOTOS - 1 && (
              <label className="flex h-14 w-14 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-dashed border-muted-foreground/40 text-2xl text-muted-foreground">
                {imageUploading ? "…" : "+"}
                <input type="file" accept="image/*" multiple className="hidden"
                  onChange={(e) => { const fs = Array.from(e.target.files ?? []); e.target.value = ""; if (fs.length) void addExtraPhotos(fs); }} />
              </label>
            )}
          </div>

          {/* Retake / Keep this */}
          <div className="flex gap-3">
            <button
              type="button"
              onClick={handleRetakePhoto}
              className="flex-1 py-3 rounded-full text-sm font-semibold bg-muted text-foreground"
            >
              {t("createPlan.retake")}
            </button>
            <button
              type="button"
              onClick={advanceStep}
              className="flex-1 py-3 rounded-full text-sm font-semibold bg-black text-white"
            >
              {t("createPlan.keepThis")}
            </button>
          </div>
        </div>
      );
    }

    return (
      <div className={fill ? "flex flex-1 flex-col gap-4" : "space-y-4"}>
        <input
          ref={uploadInputRef}
          type="file"
          accept="video/*,image/*"
          multiple
          onChange={handleUploadFileChange}
          className="hidden"
        />

        {/* Camera / playback box — portrait ~3:4 */}
        <div
          ref={cameraBoxRef}
          className={cn("relative w-full rounded-2xl overflow-hidden bg-black", fill && "min-h-[300px] flex-1")}
          style={fill ? undefined : { aspectRatio: "3/4", maxHeight: "68vh" }}
        >
          {/* Ask before requesting camera/mic access at all — nothing has
              touched getUserMedia yet at this point. */}
          {cameraMode === "prompt" && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 p-6" style={{ background: "#0d0d1a" }}>
              <p className="text-white/80 text-center text-sm leading-relaxed">
                {t("createPlan.addVideoPicQuestion", "Add a video or photo?")}
              </p>
              <div className="flex flex-col items-center gap-3 w-full max-w-[220px]">
                <button
                  type="button"
                  onClick={startCamera}
                  className="w-full py-3 rounded-full text-sm font-semibold bg-white text-black"
                >
                  {t("createPlan.recordBtn", "Record")}
                </button>
                <button
                  type="button"
                  onClick={handleUploadClick}
                  className="w-full py-3 rounded-full text-sm font-semibold text-white border border-white/30"
                >
                  {t("createPlan.uploadMedia", "Upload")}
                </button>
                <button
                  type="button"
                  onClick={handleSkipVideo}
                  className="text-sm text-white/60 underline underline-offset-2"
                >
                  {t("createPlan.skipVideo", "Skip")}
                </button>
              </div>
            </div>
          )}

          {/* Live preview (front camera, mirrored so it feels natural) */}
          {(cameraMode === "live" || cameraMode === "recording") && (
            <video
              ref={liveVideoRef}
              autoPlay
              muted
              playsInline
              className="absolute inset-0 w-full h-full object-cover"
              style={{ transform: "scaleX(-1)" }}
            />
          )}

          {/* Recording the whole-plan voice note — replaces the camera
              preview with a full-box audio visualizer, then hands the view
              straight back to the camera the instant recording stops. */}
          {cameraMode === "live" && isListening && voiceListeningTarget === "full" && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-4" style={{ background: "#0d0d1a" }}>
              <div className="flex items-end gap-1.5 h-16">
                {[0, 1, 2, 3, 4, 5, 6].map((i) => (
                  <span
                    key={i}
                    className="w-1.5 rounded-full bg-white"
                    style={{ animation: `voiceWaveBig 0.9s ease-in-out ${i * 0.1}s infinite` }}
                  />
                ))}
              </div>
              <p className="text-white/70 text-sm font-medium">{t("createPlan.voiceListening", "Listening…")}</p>
            </div>
          )}

          {/* Idle / initialising */}
          {cameraMode === "idle" && (
            <div className="absolute inset-0 flex items-center justify-center">
              <LoadingSpinner size="sm" />
            </div>
          )}

          {/* Camera / permission error — was a dead end before: the message
              said "you can Skip instead" but the Skip pill below only
              rendered for cameraMode "live", so denying the permission
              prompt (or the browser blocking it outright) left no way
              forward at all. */}
          {cameraMode === "error" && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 p-6">
              <p className="text-white/80 text-center text-sm leading-relaxed">{videoError}</p>
              <div className="flex items-center gap-3">
                {videoPermissionDenied && Capacitor.isNativePlatform() ? (
                  // Once actually denied, the OS won't show the permission
                  // prompt again just because we call getUserMedia a second
                  // time — "Try again" alone would silently fail forever.
                  // Settings is the only way back in from here.
                  <button
                    type="button"
                    onClick={handleOpenAppSettings}
                    className="px-4 py-2 rounded-full text-sm font-medium text-white border border-white/30"
                  >
                    {t("createPlan.openSettings", "Open Settings")}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={startCamera}
                    className="px-4 py-2 rounded-full text-sm font-medium text-white border border-white/30"
                  >
                    {t("createPlan.tryAgain", "Try again")}
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleSkipVideo}
                  className="px-4 py-2 rounded-full text-sm font-medium text-white"
                  style={{ background: "rgba(255,255,255,0.15)", backdropFilter: "blur(8px)", WebkitBackdropFilter: "blur(8px)" }}
                >
                  {t("createPlan.skipVideo")}
                </button>
              </div>
            </div>
          )}

          {/* Clip playback — tap to play/pause, no native controls */}
          {cameraMode === "playback" && recordedObjectUrl && (
            <video
              ref={playbackVideoRef}
              src={recordedObjectUrl}
              playsInline
              onClick={togglePlayback}
              onTimeUpdate={() => {
                const vid = playbackVideoRef.current;
                if (vid && vid.duration) setPlaybackProgress(vid.currentTime / vid.duration);
              }}
              onEnded={() => setPlaybackProgress(0)}
              className="absolute inset-0 w-full h-full object-contain cursor-pointer"
            />
          )}

          {/* Playback progress ring — sits in the top letterbox area */}
          {cameraMode === "playback" && (() => {
            const r = 15;
            const c = 2 * Math.PI * r;
            return (
              <div className="absolute top-4 left-0 right-0 flex justify-center pointer-events-none">
                <svg width="36" height="36" viewBox="0 0 36 36">
                  {/* Faint track */}
                  <circle cx="18" cy="18" r={r} fill="none" stroke="rgba(255,255,255,0.2)" strokeWidth="2.5" />
                  {/* Fill — no transition so it freezes instantly when paused */}
                  <circle
                    cx="18" cy="18" r={r}
                    fill="none"
                    stroke="white"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeDasharray={c}
                    strokeDashoffset={c * (1 - playbackProgress)}
                    transform="rotate(-90 18 18)"
                  />
                </svg>
              </div>
            );
          })()}

          {/* REC badge */}
          {cameraMode === "recording" && (
            <div className="absolute top-3 left-0 right-0 flex justify-center pointer-events-none">
              <span className="bg-red-500/90 px-3 py-1 rounded-full text-white text-xs font-semibold tracking-wide">
                {t("createPlan.recording")}
              </span>
            </div>
          )}

          {/* Skip pill — top-right, hidden during recording. Upload moved
              down to sit beside the mic button (see below). */}
          {cameraMode === "live" && (
            <>
              <button
                type="button"
                onClick={handleSkipVideo}
                disabled={videoUploading || imageUploading}
                className="absolute top-3 right-3 px-3 py-1.5 rounded-full text-sm font-medium text-white disabled:opacity-50 z-10"
                style={{ background: "rgba(0,0,0,0.4)", backdropFilter: "blur(8px)", WebkitBackdropFilter: "blur(8px)" }}
              >
                {t("createPlan.skipVideo")}
              </button>
            </>
          )}

          {/* REC button (live) / Stop + countdown ring (recording) — always centered */}
          {(cameraMode === "live" || cameraMode === "recording") && (
            <div className="absolute bottom-5 left-0 right-0 flex items-center justify-center">
              {cameraMode === "recording" ? (
                <button
                  type="button"
                  onClick={stopRecording}
                  className="relative w-16 h-16 rounded-full bg-red-500 shadow-xl flex items-center justify-center"
                >
                  <svg className="absolute inset-0 w-full h-full" viewBox="0 0 64 64">
                    <circle cx="32" cy="32" r="28" fill="none" stroke="rgba(255,255,255,0.25)" strokeWidth="3" />
                    <circle
                      cx="32" cy="32" r="28"
                      fill="none"
                      stroke="white"
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeDasharray={circumference}
                      strokeDashoffset={circumference * (recordingSeconds / 10)}
                      transform="rotate(-90 32 32)"
                      style={{ transition: "stroke-dashoffset 1s linear" }}
                    />
                  </svg>
                  <span className="text-white font-bold text-base z-10 leading-none">
                    {10 - recordingSeconds}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={startRecording}
                  className="w-16 h-16 rounded-full border-4 border-white/70 shadow-xl flex items-center justify-center"
                  style={{ background: "rgba(239, 68, 68, 0.9)" }}
                >
                  <div className="w-5 h-5 rounded-full bg-white" />
                </button>
              )}
            </div>
          )}

          {/* Voice-to-plan mic — speak the plan instead of typing it.
              Replaces itself with an animated "listening" waveform while
              active, and a spinner while the AI is parsing what was said.
              Upload sits in the mirror-image spot on the left, same size/
              style/vertical position — the two flank the (bigger, slightly
              lower) record button rather than sitting up in the corners. */}
          {cameraMode === "live" && (
            <div className="absolute bottom-5 left-5 flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={handleUploadClick}
                disabled={videoUploading || imageUploading}
                className="w-12 h-12 rounded-full shadow-xl flex items-center justify-center disabled:opacity-60"
                style={{ background: "rgba(0,0,0,0.45)", backdropFilter: "blur(8px)", WebkitBackdropFilter: "blur(8px)" }}
                aria-label={t("createPlan.uploadMedia", "Upload")}
              >
                {imageUploading ? <LoadingSpinner size="sm" /> : <ChevronUp className="w-5 h-5 text-white" />}
              </button>
              <span className="text-[11px] text-white/80 font-medium" style={{ textShadow: "0 1px 3px rgba(0,0,0,0.6)" }}>
                {imageUploading ? t("createPlan.photoUploading", "Uploading...") : t("createPlan.uploadMedia", "Upload")}
              </span>
            </div>
          )}

          {/* Speak-the-whole-plan mic — hidden once the plan was already
              created that way (see usedVoiceForFullPlan); recording video/
              photo still makes sense here, re-narrating the plan doesn't. */}
          {cameraMode === "live" && !usedVoiceForFullPlan && (
            <div className="absolute bottom-5 right-5 flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={isListening ? stopVoiceRecording : () => startVoiceRecording("full")}
                disabled={voiceParsing}
                className="w-12 h-12 rounded-full shadow-xl flex items-center justify-center disabled:opacity-60"
                style={{ background: isListening ? "rgba(239,68,68,0.9)" : "rgba(0,0,0,0.45)", backdropFilter: "blur(8px)", WebkitBackdropFilter: "blur(8px)" }}
                aria-label={isListening ? "Stop listening" : "Speak your plan"}
              >
                {voiceParsing ? (
                  <LoadingSpinner size="sm" />
                ) : isListening ? (
                  <div className="flex items-end gap-0.5 h-4">
                    {[0, 1, 2, 3].map((i) => (
                      <span
                        key={i}
                        className="w-0.5 rounded-full bg-white"
                        style={{
                          animation: `voiceWave 0.8s ease-in-out ${i * 0.12}s infinite`,
                        }}
                      />
                    ))}
                  </div>
                ) : (
                  <Mic className="w-5 h-5 text-white" />
                )}
              </button>
              <span className="text-[11px] text-white/80 font-medium" style={{ textShadow: "0 1px 3px rgba(0,0,0,0.6)" }}>
                {voiceParsing
                  ? t("createPlan.voiceThinking", "Thinking…")
                  : isListening
                  ? t("createPlan.voiceListening", "Listening…")
                  : t("createPlan.voiceSpeak", "Speak your plan")}
              </span>
            </div>
          )}
          <style>{`
            @keyframes voiceWave {
              0%, 100% { height: 4px; }
              50% { height: 16px; }
            }
            @keyframes voiceWaveBig {
              0%, 100% { height: 12px; }
              50% { height: 64px; }
            }
          `}</style>

          {/* Playback actions */}
          {cameraMode === "playback" && (
            <div className="absolute bottom-4 left-4 right-4 flex gap-3">
              <button
                type="button"
                onClick={handleRetake}
                disabled={videoUploading}
                className="flex-1 py-3 rounded-full text-sm font-semibold bg-black/60 text-white backdrop-blur-sm disabled:opacity-50"
              >
                {t("createPlan.retake")}{playbackReady && autoAdvancedFor.current !== recordedBlob && playbackCountdown > 0 ? ` · ${playbackCountdown}` : ""}
              </button>
              <button
                type="button"
                onClick={handleUseVideo}
                disabled={videoUploading}
                className="flex-1 py-3 rounded-full text-sm font-semibold bg-white text-black flex items-center justify-center gap-2 disabled:opacity-70"
              >
                {videoUploading && <LoadingSpinner size="sm" />}
                {videoUploading ? t("createPlan.videoUploading") : t("createPlan.useThisVideo")}
              </button>
            </div>
          )}
        </div>

        {/* Upload error (outside the camera box) */}
        {videoError && cameraMode !== "error" && (
          <p className="text-sm text-destructive text-center">{videoError}</p>
        )}
        {voiceError && (
          <p className="text-sm text-destructive text-center">{voiceError}</p>
        )}

      </div>
    );
  };

  const renderComposer = () => {
    switch (currentStepName) {
      case "name":
        return (
          <div className="space-y-2">
            {profanityError && (
              <p className="text-sm text-destructive px-1">{profanityError}</p>
            )}
            <div className="flex items-center gap-3">
              <div className="flex-1 relative">
                <input
                  ref={nameInputRef}
                  value={planText}
                  onChange={handleNameChange}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); handleNameSubmit(); } }}
                  placeholder="Type here..."
                  maxLength={MAX_CHARACTERS}
                  className="w-full h-16 rounded-2xl bg-white shadow-[0_1px_3px_rgba(16,15,40,0.06),0_4px_16px_rgba(16,15,40,0.05)] px-5 pr-14 text-base focus:outline-none focus:ring-1 focus:ring-black/20 focus:border-black/20 placeholder:text-muted-foreground"
                />
                <span className="absolute right-5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground pointer-events-none">
                  {planText.length}/{MAX_CHARACTERS}
                </span>
              </div>
              <div className="flex flex-col items-center gap-1.5 shrink-0">
                {renderStepMicButton()}
                <button
                  onClick={handleNameSubmit}
                  disabled={!planText.trim() || hasProfanity}
                  className="w-14 h-14 rounded-full flex items-center justify-center disabled:opacity-40 text-white shrink-0 transition-opacity hover:opacity-90 bg-black"
                >
                  <ChevronUp className="w-5 h-5" />
                </button>
              </div>
            </div>
          </div>
        );

      case "city":
        return (
          <div className="flex items-center gap-3">
            <input
              ref={cityInputElRef}
              value={cityInput}
              onChange={(e) => setCityInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); handleCitySubmit(); } }}
              placeholder="e.g. Paris, New York, São Paulo…"
              className="flex-1 h-16 rounded-2xl bg-white shadow-[0_1px_3px_rgba(16,15,40,0.06),0_4px_16px_rgba(16,15,40,0.05)] px-5 text-base focus:outline-none focus:ring-1 focus:ring-black/20 focus:border-black/20 placeholder:text-muted-foreground"
            />
            <div className="flex flex-col items-center gap-1.5 shrink-0">
              {renderStepMicButton()}
              <button
                onClick={handleCitySubmit}
                disabled={!cityInput.trim()}
                className="w-14 h-14 rounded-full flex items-center justify-center disabled:opacity-40 text-white shrink-0 transition-opacity hover:opacity-90 bg-black"
              >
                <ChevronUp className="w-5 h-5" />
              </button>
            </div>
          </div>
        );

      case "date":
        return (
          <div className="relative">
            <div className="flex items-center gap-3">
              {/* Date pills — inside a unified input-row container matching time/name steps */}
              <div className="flex-1 flex gap-2 items-center overflow-x-auto h-16 rounded-2xl bg-white shadow-[0_1px_3px_rgba(16,15,40,0.06),0_4px_16px_rgba(16,15,40,0.05)] px-4 scrollbar-hide">
                {datePills.map(({ label, date }) => {
                  const isSelected = format(date, "yyyy-MM-dd") === format(selectedDate, "yyyy-MM-dd");
                  return (
                    <button
                      key={label}
                      type="button"
                      onClick={() => handleDateSelect(date)}
                      className={cn(
                        "px-4 py-2 rounded-full text-sm font-medium shrink-0 transition-all",
                        isSelected ? "text-black" : "bg-black text-white hover:bg-black/80"
                      )}
                      // The picked day takes the colour around the avatar emoji for this step.
                      style={isSelected ? { background: STEP_AVATAR_COLORS[currentStepName] ?? "#93c5fd" } : undefined}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
              {/* Calendar icon — circular button, mirrors send button position on time step */}
              <button
                ref={calendarToggleRef}
                type="button"
                onClick={() => setShowCalendar((v) => !v)}
                className={cn(
                  "w-14 h-14 rounded-full flex items-center justify-center shrink-0 transition-all",
                  showCalendar
                    ? "bg-black text-white"
                    : "bg-muted/60 border border-border text-foreground hover:border-primary/50"
                )}
                aria-label="Pick a date"
              >
                <Calendar className="w-5 h-5" />
              </button>
            </div>

            {showCalendar && (
              <div ref={calendarPopupRef} className="absolute bottom-full left-0 right-0 mb-2 z-10 p-3 rounded-xl border border-border bg-background shadow-lg">
                <div className="flex items-center justify-between mb-2">
                  <button
                    type="button"
                    onClick={() => setCalMonthOffset((o) => Math.max(0, o - 1))}
                    disabled={calMonthOffset === 0}
                    className="p-1 rounded-full text-muted-foreground hover:bg-muted disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                    aria-label="Previous month"
                  >
                    <svg width="16" height="16" viewBox="0 0 20 20" fill="none"><path d="M12.5 15L7.5 10L12.5 5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>
                  </button>
                  <p className="text-xs font-medium text-center text-muted-foreground">
                    {format(new Date(calYear, calMonth, 1), "MMMM yyyy")}
                  </p>
                  <button
                    type="button"
                    onClick={() => setCalMonthOffset((o) => Math.min(11, o + 1))}
                    disabled={calMonthOffset === 11}
                    className="p-1 rounded-full text-muted-foreground hover:bg-muted disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                    aria-label="Next month"
                  >
                    <svg width="16" height="16" viewBox="0 0 20 20" fill="none"><path d="M7.5 15L12.5 10L7.5 5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>
                  </button>
                </div>
                <div className="grid grid-cols-7 gap-0.5 text-center">
                  {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((d) => (
                    <div key={d} className="text-muted-foreground font-medium py-1 text-[11px]">{d}</div>
                  ))}
                  {[...Array(firstDayOffset)].map((_, i) => <div key={`e-${i}`} />)}
                  {[...Array(daysInMonth)].map((_, i) => {
                    const dayNum = i + 1;
                    const dayDate = startOfDay(new Date(calYear, calMonth, dayNum));
                    const isPast = dayDate < today;
                    const isDaySelected = format(dayDate, "yyyy-MM-dd") === format(selectedDate, "yyyy-MM-dd");
                    return (
                      <button
                        key={dayNum}
                        type="button"
                        disabled={isPast}
                        onClick={() => handleDateSelect(dayDate)}
                        className={cn(
                          "aspect-square rounded-full text-xs flex items-center justify-center mx-auto w-7 h-7 transition-colors",
                          isPast ? "text-muted-foreground/30 cursor-not-allowed" : "hover:bg-muted cursor-pointer",
                          isDaySelected ? "bg-yellow-400 text-black font-semibold hover:bg-yellow-400" : ""
                        )}
                      >
                        {dayNum}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        );

      case "time":
        return (
          <div className="space-y-2">
            {pastTimeError && (
              <p className="text-sm text-destructive px-1">This time has already passed — pick a future time.</p>
            )}
            <div className="flex items-center gap-3">
              <input
                type="time"
                ref={timeInputRef}
                value={selectedTime}
                onChange={(e) => { setSelectedTime(e.target.value); setPastTimeError(false); }}
                onKeyDown={(e) => { if (e.key === "Enter") handleTimeSubmit(); }}
                className="flex-1 h-16 rounded-2xl bg-white shadow-[0_1px_3px_rgba(16,15,40,0.06),0_4px_16px_rgba(16,15,40,0.05)] px-5 text-base text-gray-900 focus:outline-none focus:ring-1 focus:ring-black/20 focus:border-black/20"
                style={{ colorScheme: "light", color: "#111" }}
              />
              <div className="flex flex-col items-center gap-1.5 shrink-0">
                {renderStepMicButton()}
                <button
                  onClick={handleTimeSubmit}
                  disabled={!selectedTime}
                  className="w-14 h-14 rounded-full flex items-center justify-center disabled:opacity-40 text-white shrink-0 transition-opacity hover:opacity-90 bg-black"
                >
                  <ChevronUp className="w-5 h-5" />
                </button>
              </div>
            </div>
          </div>
        );

      case "venue":
        return (
          <div className="space-y-2">
            <div className="flex items-center gap-3">
              <VenueSearchInput
                className="flex-1"
                value={venueName}
                onChange={(text) => { setVenueName(text); setVenuePlace(null); setVenueIsSuggested(false); }}
                onSelectPlace={(place) => { setVenuePlace(place); setVenueName(place.name); setVenueIsSuggested(false); }}
                placeholder={t("createPlan.venuePlaceholder", "Search a place or type an address")}
              />
              <div className="flex flex-col items-center gap-1.5 shrink-0">
                {renderStepMicButton()}
                <button
                  onClick={advanceStep}
                  className="w-14 h-14 rounded-full flex items-center justify-center text-white shrink-0 transition-opacity hover:opacity-90 bg-black"
                >
                  <ChevronUp className="w-5 h-5" />
                </button>
              </div>
            </div>
            <button
              type="button"
              onClick={() => { setVenueName(""); setVenuePlace(null); setVenueIsSuggested(false); advanceStep(); }}
              className="text-sm text-muted-foreground underline underline-offset-2 w-full text-center"
            >
              {t("createPlan.skip", "Skip")}
            </button>
          </div>
        );

      case "price":
        return (
          <div className="space-y-3">
            {!showPriceInput ? (
              <div className="flex gap-3 justify-center">
                <button
                  type="button"
                  onClick={handleSkipPrice}
                  className="px-6 py-3.5 rounded-full text-base font-medium border transition-all bg-muted/60 text-foreground border-border hover:border-primary/50"
                >
                  {t("createPlan.freeOption")}
                </button>
                <button
                  type="button"
                  onClick={() => setShowPriceInput(true)}
                  className="px-6 py-3.5 rounded-full text-base font-medium border transition-all bg-muted/60 text-foreground border-border hover:border-primary/50"
                >
                  {t("createPlan.pricedOption")}
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                {priceError && (
                  <p className="text-sm text-destructive px-1">{priceError}</p>
                )}
                <div className="flex items-center gap-3">
                  {/* Unified container — currency selector + amount input in one rounded box */}
                  <div className="flex-1 flex items-center h-16 rounded-2xl bg-white shadow-[0_1px_3px_rgba(16,15,40,0.06),0_4px_16px_rgba(16,15,40,0.05)] overflow-hidden">
                    {/* Currency select — fixed ~96px, divider on right */}
                    <select
                      value={priceCurrency}
                      onChange={(e) => setPriceCurrency(e.target.value)}
                      className="w-24 h-full shrink-0 bg-transparent border-r border-border px-3 text-sm focus:outline-none"
                    >
                      {CURRENCIES.map((currency) => (
                        <option key={currency.code} value={currency.code}>
                          {currency.symbol} {currency.code}
                        </option>
                      ))}
                    </select>
                    {/* Amount input — takes remaining space */}
                    <input
                      ref={priceInputRef}
                      autoFocus
                      type="text"
                      inputMode="decimal"
                      value={priceAmount}
                      onChange={(e) => {
                        setPriceAmount(e.target.value);
                        setPriceError(null);
                      }}
                      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); handlePriceSubmit(); } }}
                      placeholder={t("createPlan.amountPlaceholder")}
                      className="flex-1 h-full min-w-0 bg-transparent px-4 text-base focus:outline-none placeholder:text-muted-foreground"
                    />
                  </div>
                  {/* Continue — matches time/date step circular button */}
                  <div className="flex flex-col items-center gap-1.5 shrink-0">
                    {renderStepMicButton()}
                    <button
                      onClick={handlePriceSubmit}
                      className="w-14 h-14 rounded-full flex items-center justify-center text-white shrink-0 transition-opacity hover:opacity-90 bg-black"
                    >
                      <ChevronUp className="w-5 h-5" />
                    </button>
                  </div>
                </div>

                {/* Extra named price tiers — e.g. "Girls $10 / Boys $15". The
                    base price above still applies as "General" once any of
                    these are added. */}
                {extraPriceTiers.length > 0 && (
                  <p className="text-xs text-muted-foreground px-1 pt-1">
                    {t("createPlan.generalTierHint", "The price above applies as \"General\"")}
                  </p>
                )}
                {extraPriceTiers.map((tierRow, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={tierRow.label}
                      onChange={(e) => {
                        const next = [...extraPriceTiers];
                        next[i] = { ...next[i], label: e.target.value };
                        setExtraPriceTiers(next);
                      }}
                      placeholder={t("createPlan.tierLabelPlaceholder", "e.g. Girls, Students")}
                      className="flex-1 h-12 rounded-xl bg-white shadow-[0_1px_3px_rgba(16,15,40,0.06),0_4px_16px_rgba(16,15,40,0.05)] px-4 text-sm focus:outline-none focus:ring-1 focus:ring-black/20"
                    />
                    <input
                      type="text"
                      inputMode="decimal"
                      value={tierRow.amount}
                      onChange={(e) => {
                        const next = [...extraPriceTiers];
                        next[i] = { ...next[i], amount: e.target.value };
                        setExtraPriceTiers(next);
                      }}
                      placeholder={selectedCurrencySymbol}
                      className="w-24 h-12 rounded-xl bg-white shadow-[0_1px_3px_rgba(16,15,40,0.06),0_4px_16px_rgba(16,15,40,0.05)] px-3 text-sm focus:outline-none focus:ring-1 focus:ring-black/20"
                    />
                    <button
                      type="button"
                      onClick={() => setExtraPriceTiers(extraPriceTiers.filter((_, idx) => idx !== i))}
                      className="w-9 h-9 shrink-0 rounded-full flex items-center justify-center text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                      aria-label="Remove price option"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => setExtraPriceTiers([...extraPriceTiers, { label: "", amount: "" }])}
                  className="flex items-center gap-1.5 text-sm font-medium text-foreground hover:text-foreground/70 transition-colors px-1"
                >
                  <Plus className="w-4 h-4" />
                  {t("createPlan.addPriceOption", "Add another price option")}
                </button>
              </div>
            )}
          </div>
        );

      case "capacity":
        return (
          <div className="flex items-center gap-3">
            <input
              type="number"
              inputMode="numeric"
              min={1}
              value={capacityInput}
              onChange={(e) => setCapacityInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") advanceStep(); }}
              placeholder={t("createPlan.capacityPlaceholder", "No limit")}
              className="flex-1 h-14 rounded-2xl bg-white shadow-[0_1px_3px_rgba(16,15,40,0.06),0_4px_16px_rgba(16,15,40,0.05)] px-5 text-base focus:outline-none focus:ring-1 focus:ring-black/20 focus:border-black/20"
              autoFocus
            />
            <div className="flex flex-col items-center gap-1.5 shrink-0">
              {renderStepMicButton()}
              <button
                onClick={advanceStep}
                className="w-14 h-14 rounded-full flex items-center justify-center text-white shrink-0 transition-opacity hover:opacity-90 bg-black"
              >
                <ChevronUp className="w-5 h-5" />
              </button>
            </div>
          </div>
        );

      case "ticket":
        return (
          <div className="flex flex-wrap gap-3 justify-center">
            <button
              type="button"
              onClick={() => { setRequiresTicket(false); advanceStep(); }}
              className="px-6 py-3.5 rounded-full text-base font-medium border transition-all bg-muted/60 text-foreground border-border hover:border-primary/50"
            >
              {t("createPlan.ticketNo", "No ticket")}
            </button>
            <button
              type="button"
              onClick={() => { setRequiresTicket(true); advanceStep(); }}
              className="px-6 py-3.5 rounded-full text-base font-medium border transition-all bg-muted/60 text-foreground border-border hover:border-primary/50"
            >
              🎟️ {t("createPlan.ticketYes", "Ticket required")}
            </button>
          </div>
        );

      case "recurrence":
        return (
          <div className="flex flex-wrap gap-3 justify-center">
            {([
              [null, t("createPlan.recurrenceOnce", "Just once")],
              ["weekly", t("createPlan.recurrenceWeekly", "Every week")],
              ["biweekly", t("createPlan.recurrenceBiweekly", "Every 2 weeks")],
              ["monthly", t("createPlan.recurrenceMonthly", "Once a month")],
            ] as [PlanRecurrence | null, string][]).map(([value, label]) => (
              <button
                key={label}
                type="button"
                onClick={() => { setRecurrence(value); advanceStep(); }}
                className="px-6 py-3.5 rounded-full text-base font-medium border transition-all bg-muted/60 text-foreground border-border hover:border-primary/50"
              >
                {label}
              </button>
            ))}
          </div>
        );

      case "video":
        // Camera UI is rendered inline in the scrollable area via renderCameraCapture()
        return null;

      case "audience":
        return (
          <div className="flex flex-wrap gap-3 justify-center">
            <button
              type="button"
              onClick={() => { setAudience("everyone"); advanceStep(); }}
              className="px-6 py-3.5 rounded-full text-base font-medium border transition-all bg-muted/60 text-foreground border-border hover:border-primary/50"
            >
              {t("createPlan.everyone")}
            </button>
            <button
              type="button"
              onClick={() => { setAudience("women_only"); advanceStep(); }}
              className="px-6 py-3.5 rounded-full text-base font-medium border transition-all bg-muted/60 text-foreground border-border hover:border-primary/50"
            >
              {t("createPlan.womenOnly")}
            </button>
            <button
              type="button"
              onClick={() => { setAudience("friends_only"); advanceStep(); }}
              className="px-6 py-3.5 rounded-full text-base font-medium border transition-all bg-muted/60 text-foreground border-border hover:border-primary/50"
            >
              {t("createPlan.friendsOnly", "Only friends")}
            </button>
          </div>
        );

      case "description":
        return (
          <div className="space-y-3">
            <textarea
              ref={descriptionTextareaRef}
              value={planDescription}
              onChange={(e) => { setPlanDescription(e.target.value); resizeDescriptionTextarea(); }}
              placeholder={t("createPlan.descriptionPlaceholder", "Agenda, what to bring, dress code, anything worth knowing...")}
              rows={2}
              maxLength={2000}
              className="w-full rounded-2xl bg-white shadow-[0_1px_3px_rgba(16,15,40,0.06),0_4px_16px_rgba(16,15,40,0.05)] px-5 py-4 text-base resize-none overflow-y-auto focus:outline-none focus:ring-1 focus:ring-black/20 focus:border-black/20"
              style={{ maxHeight: MAX_DESCRIPTION_TEXTAREA_PX }}
              autoFocus
            />
            <div className="flex items-center gap-3">
              {renderStepMicButton()}
              <button
                type="button"
                onClick={advanceStep}
                className="flex-1 py-3 rounded-full text-sm font-semibold bg-muted text-foreground"
              >
                {t("createPlan.skip", "Skip")}
              </button>
              <button
                type="button"
                onClick={advanceStep}
                className="flex-1 py-3 rounded-full text-sm font-semibold bg-black text-white"
              >
                {t("common.next", "Next")}
              </button>
            </div>
          </div>
        );

      case "cohost":
        return renderCohostComposer();

      case "preview":
        // Rendered inline in the scrollable area via renderPreviewCard() instead of
        // here — this step's content (card + big button + link) is too tall for the
        // fixed bottom composer bar; it was getting squashed against the bottom of
        // the screen with a huge empty gap above it. See renderPreviewCard() below.
        return null;

      default:
        return null;
    }
  };

  // Asked only when something worth keeping was written: a description.
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);
  // One-tap cancel for a plan being created: drops the draft (and any recorded video) and leaves the flow.
  // Not shown when editing an existing plan, where a bin could read as "delete this plan".
  const renderDiscardButton = (className: string, asSpan = false, plain = false) => {
    if (isEditMode) return null;
    const props = {
      "aria-label": t("createPlan.discardPlan", "Discard this plan"),
      // Only the bin (no round background): a 40px touch area around a small icon.
      className: cn("w-10 h-10 flex items-center justify-center text-white active:scale-90 transition-transform", className),
      style: (plain ? undefined : { filter: "drop-shadow(0 1px 3px rgba(0,0,0,0.6))" }) as React.CSSProperties | undefined,
      onClick: (e: React.MouseEvent) => {
        e.stopPropagation();
        if (isLoading) return;
        if (planDescription.trim()) setDiscardConfirmOpen(true);
        else handleExitFlow();
      },
    };
    return asSpan
      ? <span role="button" {...props}><Trash2 className="w-[18px] h-[18px]" strokeWidth={2.2} /></span>
      : <button type="button" {...props}><Trash2 className="w-[18px] h-[18px]" strokeWidth={2.2} /></button>;
  };

  const renderPreviewCard = () => {
    return (
          <div>
          <div className="space-y-5">
            {/* Preview card */}
            {promoVideoUrl ? (
              /* ── Video card: standalone portrait, no text overlay ── */
              <>
                <button
                  type="button"
                  onClick={() => setVideoFullscreen(true)}
                  className="relative w-full aspect-[3/4] rounded-2xl overflow-hidden block"
                  aria-label="Preview promo video fullscreen"
                >
                  {/* Background video */}
                  <video
                    src={promoVideoUrl}
                    poster={posterUrl}
                    autoPlay
                    muted
                    loop
                    playsInline
                    className="absolute inset-0 w-full h-full object-cover"
                  />

                  {/* Play icon — top-right corner */}
                  <div className="absolute top-3 right-3 w-8 h-8 rounded-full bg-black/40 flex items-center justify-center pointer-events-none">
                    <Play className="w-3.5 h-3.5 text-white fill-white ml-0.5" />
                  </div>
                  {renderDiscardButton("absolute bottom-3 right-4", true)}
                </button>

                {/* Text card below video — same style as no-video branch */}
                <div className="rounded-2xl px-5 py-4 bg-muted/70 border border-border/30">
                  <div className="flex items-center gap-3">
                    {/* The one avatar on this screen — it does its hula-sway
                        dance right here next to the title instead of a
                        separate static copy in the header (which doubled
                        it up and put the real one somewhere unrelated). */}
                    <div className="hula-sway w-14 h-14 rounded-full bg-muted flex items-center justify-center overflow-hidden shrink-0">
                      {userAvatarUrl ? (
                        <img
                          src={getDisplayAvatarUrl(userAvatarUrl) ?? userAvatarUrl}
                          alt="Your avatar"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <span className="text-3xl" aria-hidden="true">🕺</span>
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="font-semibold text-foreground truncate">"{planText.trim()}"</p>
                      <p className="text-sm text-muted-foreground mt-0.5">
                        {effectiveCity} · {isToday(selectedDate) ? t("common.today") : isTomorrow(selectedDate) ? t("common.tomorrow") : format(selectedDate, "EEE, MMM d")} · {format(previewDateTime, "h:mm a")}
                        {priceAmount.trim() && (
                          <span className="text-green-500 font-medium ml-1">
                            · {selectedCurrencySymbol}{priceAmount} {priceCurrency}
                          </span>
                        )}
                      </p>
                    </div>
                  </div>
                </div>
              </>
            ) : promoImageUrl ? (
              /* ── Photo card: standalone portrait, no text overlay ── */
              <>
                <div className="relative w-full aspect-[3/4] rounded-2xl overflow-hidden block">
                  <img
                    src={promoImageUrl}
                    alt="Plan photo"
                    className="absolute inset-0 w-full h-full object-cover"
                  />
                  {renderDiscardButton("absolute bottom-3 right-4")}
                </div>

                {/* Text card below photo — same style as no-media branch */}
                <div className="rounded-2xl px-5 py-4 bg-muted/70 border border-border/30">
                  <div className="flex items-center gap-3">
                    {/* The one avatar on this screen — it does its hula-sway
                        dance right here next to the title instead of a
                        separate static copy in the header (which doubled
                        it up and put the real one somewhere unrelated). */}
                    <div className="hula-sway w-14 h-14 rounded-full bg-muted flex items-center justify-center overflow-hidden shrink-0">
                      {userAvatarUrl ? (
                        <img
                          src={getDisplayAvatarUrl(userAvatarUrl) ?? userAvatarUrl}
                          alt="Your avatar"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <span className="text-3xl" aria-hidden="true">🕺</span>
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="font-semibold text-foreground truncate">"{planText.trim()}"</p>
                      <p className="text-sm text-muted-foreground mt-0.5">
                        {effectiveCity} · {isToday(selectedDate) ? t("common.today") : isTomorrow(selectedDate) ? t("common.tomorrow") : format(selectedDate, "EEE, MMM d")} · {format(previewDateTime, "h:mm a")}
                        {priceAmount.trim() && (
                          <span className="text-green-500 font-medium ml-1">
                            · {selectedCurrencySymbol}{priceAmount} {priceCurrency}
                          </span>
                        )}
                      </p>
                    </div>
                  </div>
                </div>
              </>
            ) : (
              /* ── No-video card, optionally with the inline voice-created-
                  plan camera offer sitting right above it (see
                  showInlineVideoCapture) instead of only a small text link. ── */
              <>
                {showInlineVideoCapture && (
                  <div className="space-y-3 mb-5">
                    {renderCameraCapture()}
                  </div>
                )}
                <div className="rounded-2xl px-5 py-4 bg-muted/70 border border-border/30">
                  <div className="flex items-center gap-3">
                    {/* The one avatar on this screen — it does its hula-sway
                        dance right here next to the title instead of a
                        separate static copy in the header (which doubled
                        it up and put the real one somewhere unrelated). */}
                    <div className="hula-sway w-14 h-14 rounded-full bg-muted flex items-center justify-center overflow-hidden shrink-0">
                      {userAvatarUrl ? (
                        <img
                          src={getDisplayAvatarUrl(userAvatarUrl) ?? userAvatarUrl}
                          alt="Your avatar"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <span className="text-3xl" aria-hidden="true">🕺</span>
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="font-semibold text-foreground truncate">"{planText.trim()}"</p>
                      <p className="text-sm text-muted-foreground mt-0.5">
                        {effectiveCity} · {isToday(selectedDate) ? t("common.today") : isTomorrow(selectedDate) ? t("common.tomorrow") : format(selectedDate, "EEE, MMM d")} · {format(previewDateTime, "h:mm a")}
                        {priceAmount.trim() && (
                          <span className="text-green-500 font-medium ml-1">
                            · {selectedCurrencySymbol}{priceAmount} {priceCurrency}
                          </span>
                        )}
                      </p>
                    </div>
                    {renderDiscardButton("shrink-0 text-foreground/70", false, true)}
                  </div>
                </div>
              </>
            )}

            {dayLimitError && (
              <p className="text-sm text-destructive text-center">{t("createPlan.dayLimitError")}</p>
            )}

            {/* Create Plan */}
            <button
              onClick={handleCreate}
              disabled={!isValid || isLoading || connectLoading}
              className="w-full py-4 rounded-full transition-all hover:opacity-90 disabled:opacity-50 flex flex-col items-center justify-center gap-0.5"
              style={{ background: "#000000" }}
            >
              {isLoading || connectLoading ? (
                <>
                  <LoadingSpinner size="sm" />
                  <span className="text-white">
                    {connectLoading ? t("createPlan.checkingPayment") : isEditMode ? t("editPlan.saving", "Saving…") : t("createPlan.creating")}
                  </span>
                </>
              ) : (
                <span className="text-lg font-semibold tracking-wide text-white">{isEditMode ? t("editPlan.saveBtn", "Save changes") : t("createPlan.addPlan")}</span>
              )}
            </button>

            {/* Edit answers — opens recap view */}
            <div className="flex items-center justify-center gap-4">
              <button
                type="button"
                onClick={() => setIsEditingAnswers(true)}
                className="text-sm text-muted-foreground hover:text-foreground transition-colors py-1 text-center"
              >
                {t("createPlan.editAnswers")}
              </button>
              {!promoVideoUrl && !promoImageUrl && !showInlineVideoCapture && (
                <button
                  type="button"
                  onClick={() => jumpToVideoStep(steps.indexOf("preview"))}
                  className="text-sm text-muted-foreground hover:text-foreground transition-colors py-1 text-center"
                >
                  {t("createPlan.addVideoPic", "Add video/pic")}
                </button>
              )}
            </div>
          </div>
          </div>
    );
  };

  // Compact mic button placed above the send button on every step's composer
  // (not just the video step) — unlike the big mic there, this one is scoped
  // to whatever question the current step is asking: it only applies the ONE
  // matching field from the extraction (e.g. time_hint on the time step) and
  // reports "didn't catch an answer" for anything that doesn't actually
  // answer that question, instead of silently doing nothing.
  const renderStepMicButton = () => {
    // The whole plan was already spoken once (see usedVoiceForFullPlan) —
    // offering to speak an individual field again here is redundant and
    // reads as if voice input somehow failed the first time.
    if (usedVoiceForFullPlan) return null;
    return (
    <button
      type="button"
      onClick={isListening ? stopVoiceRecording : () => startVoiceRecording(currentStepName)}
      disabled={voiceParsing}
      // Floats just above the composer bar, at its right edge (the composer's inner column is `relative`),
      // so the send button keeps the row to itself, level with the text box.
      className="absolute right-0 bottom-full mb-5 z-10 w-12 h-12 rounded-full flex items-center justify-center disabled:opacity-60 transition-colors shadow-md"
      style={{ background: isListening ? "rgba(239,68,68,0.9)" : "rgba(255,255,255,0.95)" }}
      aria-label={isListening ? t("createPlan.voiceStop", "Stop listening") : t("createPlan.voiceSpeak", "Speak your plan")}
    >
      {voiceParsing ? (
        <LoadingSpinner size="sm" />
      ) : isListening ? (
        <div className="flex items-end gap-0.5 h-4">
          {[0, 1, 2, 3].map((i) => (
            <span
              key={i}
              className="w-0.5 rounded-full bg-white"
              style={{ animation: `voiceWave 0.8s ease-in-out ${i * 0.12}s infinite` }}
            />
          ))}
        </div>
      ) : (
        <Mic className="w-5 h-5 text-foreground/70" />
      )}
    </button>
    );
  };

  if (editLoading) {
    return (
      <div className="h-screen flex items-center justify-center bg-white">
        <LoadingSpinner size="lg" />
      </div>
    );
  }

  // A video (or photo) added in the first step plays behind the rest of the questions; with none,
  // the page keeps its plain background. Not on the camera step itself or the preview card, which
  // already show the media.
  const hasMedia = Boolean(promoVideoUrl || promoImageUrl);
  const showMediaBackground = hasMedia && !isEditingAnswers && currentStepName !== "video" && currentStepName !== "preview";
  // Light text over the video for the history and back button only. The bottom bar stays light with
  // dark text (its chips, calendar and inputs read the same colors), so it must not get this.
  const lightTextOverMedia = showMediaBackground
    ? ({ ["--foreground" as string]: "0 0% 100%", ["--muted-foreground" as string]: "0 0% 88%", ["--border" as string]: "0 0% 100%" } as React.CSSProperties)
    : undefined;

  // The theme's greys all lean purple (hue 270); on this page everything is plain white and neutral grey.
  const neutralTheme = {
    ["--background" as string]: "0 0% 100%",
    ["--foreground" as string]: "0 0% 9%",
    ["--card" as string]: "0 0% 100%",
    ["--muted" as string]: "0 0% 96%",
    ["--muted-foreground" as string]: "0 0% 45%",
    ["--border" as string]: "0 0% 90%",
    ["--input" as string]: "0 0% 90%",
  } as React.CSSProperties;

  return (
    <div className="relative isolate h-screen flex flex-col overflow-hidden" style={{ background: "#FFFFFF", ...neutralTheme }}>
      {showMediaBackground && (
        <div className="fixed inset-0 -z-10 bg-black" aria-hidden="true">
          {promoVideoUrl ? (
            <video
              src={promoVideoUrl}
              poster={posterUrl}
              muted
              loop
              playsInline
              autoPlay
              className="w-full h-full object-cover"
            />
          ) : (
            <img src={promoImageUrl ?? undefined} alt="" className="w-full h-full object-cover" />
          )}
          <div className="absolute inset-0 bg-black/40" />
        </div>
      )}
      <style>{`
        @keyframes voiceWave {
          0%, 100% { height: 4px; }
          50% { height: 16px; }
        }
      `}</style>
      {/* Header — back arrow on native (phone); hidden on web except on the video step, which keeps its question up here */}
      {(Capacitor.isNativePlatform() || currentStepName === "video") && !isEditingAnswers && (
        <div className="sticky top-0 z-10 border-b border-border/40 bg-background/95 backdrop-blur px-4 py-3 pt-[calc(env(safe-area-inset-top,0px)+0.75rem)] relative flex items-center">
          <MinimalBackButton
            onClick={() => currentStep > 0 ? handleBack() : Capacitor.isNativePlatform() ? navigate(-1) : handleExitFlow()}
            onLongPress={handleExitFlow}
            className="text-foreground/80 hover:text-foreground"
            aria-label="Back"
          />
          {/* Video step: avatar and question sit in the header so the camera gets the whole screen. The right side stays
              free for ONE. */}
          {currentStepName === "video" && user && canCreate && BOT_QUESTIONS.video && (
            <div className="ml-2 mr-12 flex min-w-0 flex-1 items-center gap-2">
              <FlipAvatar
                small
                color={STEP_AVATAR_COLORS.video ?? "#93c5fd"}
                profileUrl={userAvatarUrl ? (getDisplayAvatarUrl(userAvatarUrl) ?? userAvatarUrl) : undefined}
              />
              <p className={cn("truncate leading-snug text-foreground", stepReturnTo === null ? "font-handwritten text-2xl" : "text-lg font-semibold")}>
                {stepReturnTo === null
                  ? BOT_QUESTIONS.video
                  : userFirstName
                    ? t("createPlan.whatsUpName", "What's up {{name}}?", { name: userFirstName })
                    : t("createPlan.whatsUp", "What's up?")}
              </p>
            </div>
          )}
          {/* Three copies of the detected activity's own emoji (🏖️ for
              "Beach time", ☕ for "Coffee on Sunday", …) — skipped for
              "general"/unmatched text, same as the swipe-feed scatter
              pattern, since the default 📍 pin isn't tied to anything. */}
          {currentStepName === "preview" && detectedEmojis.length > 0 && (
            <div className="absolute left-1/2 -translate-x-1/2 flex items-center gap-2 text-xl" aria-hidden="true">
              {(detectedEmojis.length === 1 ? [detectedEmojis[0], detectedEmojis[0], detectedEmojis[0]] : detectedEmojis).map((e, i) => (
                <span key={i}>{e}</span>
              ))}
            </div>
          )}
        </div>
      )}

      {!user ? (
        <div className="flex-1 flex items-center justify-center">
          <p className="text-muted-foreground text-sm">{t("createPlan.signInToCreate")}</p>
        </div>
      ) : !canCreate ? (
        <div className="flex-1 flex items-center justify-center px-4">
          <div className="text-center space-y-4">
            <div
              className="w-16 h-16 mx-auto rounded-full flex items-center justify-center"
              style={{ background: "linear-gradient(to right, rgba(30,64,175,0.6), rgba(37,99,235,0.5))" }}
            >
              <SuperHumanIcon size={32} className="text-white" />
            </div>
            <div>
              <p className="font-semibold text-foreground">{t("createPlan.usedFreePlanTitle")}</p>
              <p className="text-sm text-muted-foreground mt-1">{t("createPlan.becomeForUnlimited")}</p>
            </div>
            <button
              onClick={() => setShowPremiumDialog(true)}
              className="px-4 py-2 rounded-full font-medium text-white hover:opacity-90 transition-all flex items-center gap-2 mx-auto"
              style={{ background: "linear-gradient(to right, rgba(30,64,175,0.8), rgba(37,99,235,0.7))" }}
            >
              <SuperHumanIcon size={16} />
              {t("premium.becomeSuperHuman")}
            </button>
          </div>
        </div>
      ) : isEditingAnswers ? (
        /* ── Edit-answers recap view ── */
        <div className="flex-1 flex flex-col overflow-hidden">
          {/* Non-scrolling back button — top-left, matches profile page pattern.
              This view has no sticky native header of its own (see the main
              header's `!isEditingAnswers` guard), so it needs the safe-area
              padding itself or the notch/Dynamic Island sits on top of it. */}
          <div className="px-6 pb-2 flex items-center" style={{ paddingTop: "calc(env(safe-area-inset-top, 0px) + 1rem)" }}>
            <MinimalBackButton
              onClick={() => setIsEditingAnswers(false)}
              className="text-foreground/80 hover:text-foreground"
            />
          </div>
          <div ref={scrollAreaRef} className="flex-1 overflow-y-auto">
            <div
              className="w-full max-w-sm mx-auto px-6 pb-6 space-y-6"
              style={{ paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 1.5rem)" }}
            >
              {/* Full-width portrait video — same size as final preview page */}
              {promoVideoUrl && (
                <button
                  type="button"
                  onClick={() => { jumpToVideoStep(steps.indexOf("preview"), true); setIsEditingAnswers(false); }}
                  className="relative w-full aspect-[3/4] rounded-2xl overflow-hidden block"
                  aria-label="Edit promo video"
                >
                  <video
                    src={promoVideoUrl}
                    poster={posterUrl}
                    autoPlay
                    muted
                    loop
                    playsInline
                    className="absolute inset-0 w-full h-full object-cover"
                  />
                  <div className="absolute top-3 right-3 w-8 h-8 rounded-full bg-black/40 flex items-center justify-center pointer-events-none">
                    <Play className="w-3.5 h-3.5 text-white fill-white ml-0.5" />
                  </div>
                </button>
              )}

              {/* Full-width portrait photo — same size as final preview page */}
              {promoImageUrl && (
                <button
                  type="button"
                  onClick={() => { jumpToVideoStep(steps.indexOf("preview"), true); setIsEditingAnswers(false); }}
                  className="relative w-full aspect-[3/4] rounded-2xl overflow-hidden block"
                  aria-label="Edit plan photo"
                >
                  <img
                    src={promoImageUrl}
                    alt="Plan photo"
                    className="absolute inset-0 w-full h-full object-cover"
                  />
                </button>
              )}

              {/* No media yet — offer to add one instead of just hiding the option */}
              {!promoVideoUrl && !promoImageUrl && (
                <button
                  type="button"
                  onClick={() => { jumpToVideoStep(steps.indexOf("preview"), true); setIsEditingAnswers(false); }}
                  className="w-full text-left space-y-0.5 hover:opacity-80 transition-opacity"
                >
                  <p className="text-sm text-muted-foreground">{BOT_QUESTIONS.video}</p>
                  <p className="text-xl font-semibold text-foreground">{t("createPlan.addVideoPic", "Add video/pic")}</p>
                </button>
              )}

              {/* All answered Q&As — uniform size, full opacity, no crescendo */}
              {steps
                .slice(0, steps.length - 1)
                .filter(step => step !== "video")
                .map(step => {
                  const stepIndex = steps.indexOf(step);
                  return (
                    <button
                      key={step}
                      type="button"
                      onClick={() => { jumpToStepWithReturn(stepIndex, steps.indexOf("preview"), true); setIsEditingAnswers(false); }}
                      className="w-full text-left space-y-0.5 hover:opacity-80 transition-opacity"
                    >
                      <p className="text-sm text-muted-foreground">{BOT_QUESTIONS[step]}</p>
                      <p className="text-xl font-semibold text-foreground">{getUserAnswer(step)}</p>
                    </button>
                  );
                })
              }

              {/* Add Plan — same action/guard as the preview card's own
                  button, so finishing a review here doesn't require going
                  back to preview first just to tap it again. */}
              {dayLimitError && (
                <p className="text-sm text-destructive text-center">{t("createPlan.dayLimitError")}</p>
              )}
              <button
                onClick={handleCreate}
                disabled={!isValid || isLoading || connectLoading}
                className="w-full py-4 rounded-full transition-all hover:opacity-90 disabled:opacity-50 flex flex-col items-center justify-center gap-0.5"
                style={{ background: "#000000" }}
              >
                {isLoading || connectLoading ? (
                  <>
                    <LoadingSpinner size="sm" />
                    <span className="text-white">
                      {connectLoading ? t("createPlan.checkingPayment") : isEditMode ? t("editPlan.saving", "Saving…") : t("createPlan.creating")}
                    </span>
                  </>
                ) : (
                  <span className="text-lg font-semibold tracking-wide text-white">{isEditMode ? t("editPlan.saveBtn", "Save changes") : t("createPlan.addPlan")}</span>
                )}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex-1 flex flex-col overflow-hidden relative">
          {currentStepName !== "preview" && steps.indexOf("date") >= 0 && currentStep >= steps.indexOf("date") && renderDiscardButton("absolute top-3 right-4 z-30")}
          {/* Back button — web only (native has sticky header); same flush
              top-left position for every step, preview included — it used
              to render its own indented copy inside the centered content
              column instead of sitting flush with the page edge. */}
          {!Capacitor.isNativePlatform() && currentStepName !== "video" && (
            <div className="px-6 pt-4 pb-2 relative flex items-center" style={lightTextOverMedia}>
              <MinimalBackButton
                onClick={() => currentStep > 0 ? handleBack() : handleExitFlow()}
                onLongPress={handleExitFlow}
                className="text-foreground/80 hover:text-foreground"
                aria-label="Back"
              />
              {currentStepName === "preview" && detectedEmojis.length > 0 && (
                <div className="absolute left-1/2 -translate-x-1/2 flex items-center gap-2 text-xl" aria-hidden="true">
                  {(detectedEmojis.length === 1 ? [detectedEmojis[0], detectedEmojis[0], detectedEmojis[0]] : detectedEmojis).map((e, i) => (
                    <span key={i}>{e}</span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Scrollable chat history + inline current question */}
          <div ref={scrollAreaRef} className={cn("flex-1 overflow-y-auto", currentStepName === "video" && "flex flex-col")} style={lightTextOverMedia}>
            {/* spacer: 8vh on step 0 for centering; video step skips it (camera fills the space) */}
            <div className={currentStep === 0 && currentStepName !== "video" ? "min-h-[8vh]" : "min-h-1"} />
            <div
              className={cn("w-full mx-auto", currentStepName === "video" ? "flex max-w-md flex-1 flex-col px-2 pt-2" : "max-w-sm px-6 pt-4")}
              style={{
                paddingBottom: currentStepName === "video"
                  ? "calc(env(safe-area-inset-bottom, 0px) + 4px)"
                  : composerHeight + keyboardOffset + 64,
              }}
            >
              {/* Past Q&A — oldest (top) faintest/smallest, most-recent (bottom) clearer */}
              {currentStep > 0 && currentStepName !== "preview" && (
                <div className="space-y-4 mb-6">
                  {steps.slice(0, currentStep).map((step, i) => {
                    const stepsBack = currentStep - i; // 1 = most recent, higher = older
                    // Crescendo: most recent is largest and most opaque; older = smaller + more faded.
                    // Floor at opacity-60 so even the oldest answer stays clearly legible.
                    const opacity =
                      stepsBack === 1 ? "opacity-80"
                      : stepsBack === 2 ? "opacity-70"
                      : "opacity-60";
                    const labelSize =
                      stepsBack === 1 ? "text-sm"
                      : stepsBack === 2 ? "text-xs"
                      : "text-[11px]";
                    const answerSize =
                      stepsBack === 1 ? "text-xl"
                      : stepsBack === 2 ? "text-base"
                      : stepsBack === 3 ? "text-sm"
                      : "text-xs";
                    return (
                      <button
                        key={step}
                        type="button"
                        onClick={() => jumpToStepWithReturn(i, currentStep)}
                        className={cn(
                          "w-full text-left space-y-0.5 transition-all hover:opacity-90 active:opacity-100",
                          opacity
                        )}
                      >
                        {BOT_QUESTIONS[step] && step !== "video" && (
                          <p className={cn("text-muted-foreground leading-tight", labelSize)}>
                            {BOT_QUESTIONS[step]}
                          </p>
                        )}
                        {step === "video" && (promoVideoUrl || promoImageUrl) ? (
                          <div className="flex items-center gap-3">
                            {promoVideoUrl ? (
                              <video
                                src={promoVideoUrl}
                                poster={posterUrl}
                                muted
                                loop
                                playsInline
                                autoPlay
                                className="w-16 h-20 rounded-xl object-cover shrink-0"
                              />
                            ) : (
                              <img
                                src={promoImageUrl}
                                alt="Plan photo"
                                className="w-16 h-20 rounded-xl object-cover shrink-0"
                              />
                            )}
                            {/* Post right from here. On the first question (nothing typed yet) it posts the video/photo on its
                                own; once the date and time are answered it posts the plan as answered so far. In between, the
                                bottom send button carries on with the questions. */}
                            {!isEditMode && ((stepsBack === 1 && currentStepName === "name" && !planText.trim()) || (steps.indexOf("time") >= 0 && currentStep > steps.indexOf("time") && isValid)) && (
                              <span
                                role="button"
                                aria-label={t("createPlan.postLikeThis")}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (isLoading) return;
                                  // Past the date/time questions: post the plan with what has been answered so far
                                  // (the rest keep their defaults); on the first question there is only the video.
                                  if (!planText.trim()) void handleQuickPost();
                                  else void handleCreate();
                                }}
                                className="w-11 h-11 rounded-full bg-black text-white ring-2 ring-white/80 flex items-center justify-center shrink-0 shadow-md active:scale-95 transition-transform"
                              >
                                {isLoading ? <LoadingSpinner size="sm" /> : <ChevronUp className="w-5 h-5" />}
                              </span>
                            )}
                          </div>
                        ) : (
                          <p className={cn("font-semibold text-foreground leading-tight", answerSize)}>
                            {getUserAnswer(step)}
                          </p>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Divider separating history from active step */}
              {currentStep > 0 && currentStepName !== "preview" && <div className="border-t border-border/20 mb-8" />}

              {/* Current question — inline after history. Shown for every step,
                  each step but the video one gets the bot-question
                  treatment on every step but the video one, whose question lives in the header. */}
              {BOT_QUESTIONS[currentStepName] && currentStepName !== "video" && (
                <div key={currentStep} className="animate-in fade-in slide-in-from-bottom-2 duration-300">
                  <BotBubble
                    message={BOT_QUESTIONS[currentStepName]}
                    showAvatar={true}
                    avatarColor={STEP_AVATAR_COLORS[currentStepName] ?? "#93c5fd"}
                    subtext={currentStepName === "name" ? t("createPlan.soOthersCanJoin") : undefined}
                    profileAvatarUrl={userAvatarUrl ? (getDisplayAvatarUrl(userAvatarUrl) ?? userAvatarUrl) : undefined}
                  />
                </div>
              )}

              {/* Camera recorder — only step that needs inline scroll space */}
              {currentStepName === "video" && (
                <div className="flex flex-1 flex-col animate-in fade-in slide-in-from-bottom-2 duration-300">
                  {renderCameraCapture(true)}
                </div>
              )}

              {/* Preview card — rendered in-flow (not the fixed composer) since its
                  content (card + button + link) is too tall to live in a bottom bar.
                  Vertically centered in the available space. The looping "hula"
                  sway on the user's own avatar now lives in the sticky header
                  above (not here) — centered in scrollable content, it could
                  get cut off or scroll out of view depending on card height. */}
              {currentStepName === "preview" && (
                <div className="animate-in fade-in slide-in-from-bottom-2 duration-300 min-h-[65vh] flex flex-col items-center justify-center">
                  <div className="w-full">
                    {renderPreviewCard()}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Composer — fixed above the keyboard. Hidden on the preview step, since
              its content now renders in-flow via renderPreviewCard() above instead. */}
          {currentStepName !== "preview" && currentStepName !== "video" && (
            <div
              ref={composerRef}
              className={cn(
                "fixed left-0 right-0 z-20 px-4 pt-3",
                // Over the looping video the bar has no background of its own: the box and buttons sit on the video.
                showMediaBackground ? "" : "bg-background/95 backdrop-blur border-t border-border/40"
              )}
              style={{
                bottom: keyboardOffset,
                paddingBottom: `max(env(safe-area-inset-bottom, 0px), 0.75rem)`,
              }}
            >
              <div className="relative w-full max-w-sm mx-auto">
                {renderComposer()}
              </div>
            </div>
          )}
        </div>
      )}

      <PremiumDialog open={showPremiumDialog} onOpenChange={setShowPremiumDialog} />

      <StripeCountrySelectorDialog
        open={showStripeCountrySelector}
        onOpenChange={setShowStripeCountrySelector}
        onSelectCountry={handleStartOnboardingWithCountry}
        isLoading={connectLoading}
        isReset={false}
      />

      <IDVerificationDialog
        open={showIDVerification}
        onOpenChange={setShowIDVerification}
        onVerificationComplete={() => {}}
      />

      {/* "Discard this plan?" — only asked when a description was written (see renderDiscardButton) */}
      <AlertDialog open={discardConfirmOpen} onOpenChange={setDiscardConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("createPlan.discardConfirmTitle", "Discard this plan?")}</AlertDialogTitle>
            <AlertDialogDescription>{t("createPlan.discardConfirmBody", "You wrote a description. If you discard the plan, it is gone.")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("createPlan.discardKeep", "Keep editing")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => { setDiscardConfirmOpen(false); handleExitFlow(); }}>{t("createPlan.discardYes", "Discard")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Promo video fullscreen overlay — z-50, above the composer bar (z-20) */}
      {videoFullscreen && promoVideoUrl && (
        <div
          className="fixed inset-0 z-50 bg-black flex items-center justify-center"
          onClick={() => setVideoFullscreen(false)}
        >
          {/* Back button — notch-safe */}
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); setVideoFullscreen(false); }}
            className="absolute left-4 z-10 w-10 h-10 rounded-full bg-white/20 backdrop-blur-sm flex items-center justify-center"
            style={{ top: "calc(env(safe-area-inset-top, 0px) + 1rem)" }}
            aria-label="Close"
          >
            <ChevronLeft className="w-5 h-5 text-white" />
          </button>

          {/* Full video — stopPropagation so tapping controls doesn't close the overlay;
              tapping the letterbox area (black bg) falls through to the outer div */}
          <video
            src={promoVideoUrl}
            poster={posterUrl}
            controls
            autoPlay
            loop
            playsInline
            className="w-full h-full object-contain"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  );
}
