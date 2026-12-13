import { Capacitor } from "@capacitor/core";
import { App as CapApp } from "@capacitor/app";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Haptics, ImpactStyle, NotificationType } from "@capacitor/haptics";
import confetti from "canvas-confetti";
import { Mic, Send, Volume2, VolumeX, X, Loader2, CalendarDays, MapPin } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { cn } from "@/lib/utils";
import { AgentEventSheet } from "@/components/agent/AgentEventSheet";
import { getActivityById } from "@/data/activityTypes";
import { ShakeMascot, type MascotMood } from "./ShakeMascot";
import { openAppStore } from "@/lib/appStoreLinks";

export const AGENT_NAME = "ONE";

type Tab = "home" | "plans" | "chat" | "profile";

type AskPayload = { text?: string; audio?: { base64: string; mime: string } };
interface AgentAction { type: string; [k: string]: unknown }
interface AgentCard { kind: "event" | "plan"; id: string; title: string; when?: string | null; place?: string | null; image?: string | null; url?: string | null }
interface Msg { id: number; role: "user" | "assistant"; text: string; actions?: AgentAction[]; cards?: AgentCard[] }

export interface AgentOffer { type: string; city: string; nonce: number }

/** Every screen he can sit on. The four tabs plus the full-page screens that are not tabs. */
export type AgentPage = "home" | "plans" | "chat" | "profile" | "plan-chat" | "propose-plan" | "edit-profile" | "event-chat";

interface ShakeAgentProps {
  activeTab: string;
  /** A screen that is not one of the four tabs (a full-page chat, the plan composer...). Wins over activeTab. */
  page?: AgentPage;
  city: string | null;
  /** Hide him while a full-screen view (a chat, the plan feed) needs the whole screen. */
  hidden?: boolean;
  /** Just joined a Dinner/Brunch group: he offers to ask people nearby. */
  offer?: AgentOffer | null;
  onOfferHandled?: () => void;
  onNavigateTab: (tab: Tab) => void;
  onJoinGroup: (activity: { id: string; label: string; emoji: string }, city?: string) => void | Promise<void>;
}

// He perches at the top centre of every screen (below the notch) and follows you from page to page. Full size on Home, a
// little smaller elsewhere so he fits the page headers. If the person drags him somewhere, he stays there on every page.
const PAGE_SIZE: Record<AgentPage, number> = { home: 48, plans: 34, chat: 34, profile: 34, "plan-chat": 30, "propose-plan": 34, "edit-profile": 32, "event-chat": 30 };

/** What he says when opened on each screen, and three things worth asking there. The default text is English; other languages fall back to it. */
function pageGuide(page: AgentPage, t: (k: string, d: string) => string): { hello: string; chips: string[] } {
  switch (page) {
    case "plans":
      return {
        hello: t("agent.plansHello", "Hey, I'm {{name}}. This is Plans: swipe up through what people in your city are doing, switch to other cities or your friends' plans, and tap one to see who's going, chat and join. Tap the + to make your own. Want me to find something?"),
        chips: [t("agent.pc.plans1", "What's on this weekend?"), t("agent.pc.plans2", "How do I make a plan?"), t("agent.pc.plans3", "Show me plans with my friends")],
      };
    case "chat":
      return {
        hello: t("agent.chatHello", "Hey, I'm {{name}}. This is Chat: one group chat for every Dinner, Brunch or plan you joined, plus your private chats. Open one to talk before you meet. The ones with new messages go to the top."),
        chips: [t("agent.pc.chat1", "How do group chats work?"), t("agent.pc.chat2", "How do I start a private chat?"), t("agent.pc.chat3", "How do I block someone?")],
      };
    case "profile":
      return {
        hello: t("agent.profileHello", "Hey, I'm {{name}}. This is your profile: your photo, interests, points, friends and settings. Add friends from your contacts, earn points, or change your language here."),
        chips: [t("agent.pc.profile1", "How do points work?"), t("agent.pc.profile2", "How do I add friends?"), t("agent.pc.profile3", "How do I change my language?")],
      };
    case "plan-chat":
      return {
        hello: t("agent.planChatHello", "Hey, I'm {{name}}. This is the group chat. Say hi, ask where to meet, and see who's coming. At the venue, check in to earn points. Want me to help with anything?"),
        chips: [t("agent.pc.pchat1", "Who's going?"), t("agent.pc.pchat2", "How do I check in?"), t("agent.pc.pchat3", "How do I invite a friend?")],
      };
    case "propose-plan":
      return {
        hello: t("agent.proposeHello", "Hey, I'm {{name}}. You're making a plan. Record a short video or add photos, pick the activity, place and time, and post it. You can also just tell me the plan out loud and I'll set it up."),
        chips: [t("agent.pc.prop1", "Can I charge for my plan?"), t("agent.pc.prop2", "Can I add several photos?"), t("agent.pc.prop3", "Make a dinner plan tomorrow at 8")],
      };
    case "edit-profile":
      return {
        hello: t("agent.editProfileHello", "Hey, I'm {{name}}. You're editing your profile. A photo, your interests and a few details help people say yes to you, and you get points for completing it."),
        chips: [t("agent.pc.edit1", "What do I get for completing my profile?"), t("agent.pc.edit2", "Who can see my profile?"), t("agent.pc.edit3", "How do I change my photo?")],
      };
    case "event-chat":
      return {
        hello: t("agent.eventChatHello", "Hey, I'm {{name}}. This is the chat for an event you joined. Meet the others before you go, and check the details and your ticket if it needs one."),
        chips: [t("agent.pc.ev1", "How do I get my ticket?"), t("agent.pc.ev2", "How do I check in?"), t("agent.pc.ev3", "How do I invite a friend?")],
      };
    default:
      return {
        hello: t("agent.hello", "Hey, I'm {{name}}. Tap the mic and just talk. Ask me what's on, how stuff works, or tell me a plan."),
        chips: [t("agent.s1", "What's on this weekend?"), t("agent.s2", "How do points work?"), t("agent.s3", "I want to meet people tonight")],
      };
  }
}
const TOP_GAP = 10; // px under the safe area
// Screens whose top centre is taken (the plan composer's step icons): he waits in the top right corner there, and goes back
// to the centre on every other page. A spot the person dragged him to still wins everywhere.
const RIGHT_ANCHORED: AgentPage[] = ["propose-plan"];
const SIDE_GAP = 14;
const DEFAULT_Y_GUESS = 64; // only for deciding which side the speech bubble opens on
const SPOT_KEY = "shake_agent_spot_v2"; // v2: v1 stored bottom-corner spots, which no longer apply
const VOICE_KEY = "shake_agent_voice_v1";
// 0.1 s of silence as a WAV, used only to unlock sound inside a tap.
const SILENT_WAV = (() => {
  const n = 800, b = new Uint8Array(44 + n * 2), v = new DataView(b.buffer);
  const w = (o: number, str: string) => { for (let i = 0; i < str.length; i++) b[o + i] = str.charCodeAt(i); };
  w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true); v.setUint32(28, 16000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, n * 2, true);
  let bin = ""; for (let i = 0; i < b.length; i++) bin += String.fromCharCode(b[i]);
  return `data:audio/wav;base64,${btoa(bin)}`;
})();
const MAX_UTTERANCE_MS = 25000;
const TURN_SILENCE_MS = 1500; // quiet this long after you spoke = done talking (same as the plan voice note)
const NO_SPEECH_MS = 12000; // nobody spoke at all: stop listening instead of sitting there
const MIN_TURN_MS = 700;

const UPDATE_NUDGE_KEY = "shake_update_nudge_v1";
// true when `latest` is a newer version than `installed` (same dotted comparison the forced-update gate uses)
const isNewer = (installed: string, latest: string) => {
  const parse = (v: string) => v.replace(/[^0-9.]/g, "").split(".").map((n) => parseInt(n, 10) || 0);
  const a = parse(installed), b = parse(latest);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((b[i] ?? 0) !== (a[i] ?? 0)) return (b[i] ?? 0) > (a[i] ?? 0);
  }
  return false;
};

const blobToBase64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onloadend = () => resolve(((r.result as string) || "").split(",")[1] ?? "");
    r.onerror = reject;
    r.readAsDataURL(blob);
  });

// "Friday 2026-12-11 19:40" on the person's own clock, so ONE can turn "tomorrow at 8" into a real date.
const localNowString = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.toLocaleDateString("en-US", { weekday: "long" })} ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

let msgSeq = 1;

export function ShakeAgent({ activeTab, page: pageProp, city, hidden, offer, onOfferHandled, onNavigateTab, onJoinGroup }: ShakeAgentProps) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const navigate = useNavigate();
  const tab: Tab = (["home", "plans", "chat", "profile"].includes(activeTab) ? activeTab : "home") as Tab;

  // ---- position: top centre by default, or wherever the user dragged him (then he stays there on every page) ----
  const page: AgentPage = pageProp ?? tab;
  const size = PAGE_SIZE[page];
  const [pinned, setPinned] = useState<{ x: number; y: number } | null>(() => {
    try { return JSON.parse(localStorage.getItem(SPOT_KEY) || "null"); } catch { return null; }
  });
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; originX: number; originY: number; moved: boolean } | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [vw, setVw] = useState(() => window.innerWidth);
  const [vh, setVh] = useState(() => window.innerHeight);
  useEffect(() => {
    const on = () => { setVw(window.innerWidth); setVh(window.innerHeight); };
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  const clampX = (x: number) => Math.min(Math.max(8, x), vw - size - 8);
  const clampY = (y: number) => Math.min(Math.max(8, y), vh - size - 70);
  // Numbers are only for dragging and for choosing the bubble side; the default spot is placed with CSS so it respects the notch.
  const rightAnchored = RIGHT_ANCHORED.includes(page);
  const pos = drag ?? (pinned ? { x: clampX(pinned.x), y: clampY(pinned.y) } : { x: rightAnchored ? vw - size - SIDE_GAP : (vw - size) / 2, y: DEFAULT_Y_GUESS });

  // ---- conversation ----
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [hearing, setHearing] = useState(false);
  const [greeting, setGreeting] = useState(false);
  const [eventSheet, setEventSheet] = useState<string | null>(null);
  const [micMuted, setMicMuted] = useState(false);
  const [visible, setVisible] = useState(() => !document.hidden);
  const [speaking, setSpeaking] = useState(false);
  const [voiceOn, setVoiceOn] = useState(() => localStorage.getItem(VOICE_KEY) !== "0");
  const [gaze, setGaze] = useState<{ x: number; y: number } | undefined>();
  const speakingRef = useRef(false);
  // What ONE asked the person about on the last turn ("want me to put you down for this?"). The server only joins them for a yes to this.
  const pendingJoinRef = useRef<unknown>(null);
  const runActionRef = useRef<(a: AgentAction) => void | Promise<void>>();
  const msgsRef = useRef<Msg[]>([]);
  const inflightRef = useRef(false);
  const supersededRef = useRef(false);
  const queueRef = useRef<AskPayload[]>([]);
  const liveGen = useRef(0);
  const liveTeardown = useRef<(() => void) | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [bubble, setBubble] = useState<{ text: string; yes?: () => void; no?: () => void; yesLabel?: string; noLabel?: string } | null>(null);

  const mood: MascotMood = hearing ? "listening" : busy ? "thinking" : speaking ? "talking" : bubble ? "happy" : "idle";

  // eyes follow the finger
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const r = wrapRef.current?.getBoundingClientRect();
      if (!r) return;
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const dx = (e.clientX - cx) / 160, dy = (e.clientY - cy) / 160;
      setGaze({ x: Math.max(-1, Math.min(1, dx)), y: Math.max(-1, Math.min(1, dy)) });
    };
    const off = () => setGaze(undefined);
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", off, { passive: true });
    return () => { window.removeEventListener("pointermove", onMove); window.removeEventListener("pointerup", off); };
  }, []);

  useEffect(() => { scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" }); }, [msgs, busy, open]);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const clean = (x: string) => x.replace(/[\p{Extended_Pictographic}\u200d\ufe0f]/gu, "").replace(/\s*[\u2014\u2013]\s*/g, ", ").replace(/\s{2,}/g, " ").trim();

  // Natural voice from the server when we have it; otherwise the device voice (best one available, no emojis).
  const speakWatchdog = useRef<number | undefined>(undefined);
  const playAudio = useCallback((base64: string, onDone?: () => void) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.clearTimeout(speakWatchdog.current);
      setSpeaking(false);
      onDone?.();
    };
    try {
      // The same element every time: iPhones only allow sound from an element that was started inside a tap (see unlockAudio).
      const a = audioRef.current ?? new Audio();
      audioRef.current = a;
      a.pause();
      a.onended = finish; a.onerror = finish; a.onpause = null; a.onplay = null;
      a.src = `data:audio/mpeg;base64,${base64}`;
      setSpeaking(true);
      // Never stay "talking" for ever: if sound never starts, or never reports the end, give the mic back.
      window.clearTimeout(speakWatchdog.current);
      speakWatchdog.current = window.setTimeout(finish, 45000);
      void a.play().then(() => {
        window.clearTimeout(speakWatchdog.current);
        const len = Number.isFinite(a.duration) && a.duration > 0 ? a.duration * 1000 : 20000;
        speakWatchdog.current = window.setTimeout(finish, len + 4000);
      }).catch(() => finish());
    } catch { finish(); }
  }, []);

  const speak = useCallback((raw: string, onDone?: () => void) => {
    const text = clean(raw);
    if (!voiceOn || !text || !("speechSynthesis" in window)) { onDone?.(); return; }
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      const lang = (i18n.language || "en").slice(0, 2);
      u.lang = i18n.language || "en";
      const voices = window.speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith(lang));
      const best = voices.find((v) => /premium|enhanced|natural|neural/i.test(v.name)) ?? voices.find((v) => /samantha|ava|allison|google/i.test(v.name)) ?? voices[0];
      if (best) u.voice = best;
      u.pitch = 1.05; u.rate = 1.05;
      let done = false;
      const finish = () => { if (done) return; done = true; window.clearTimeout(speakWatchdog.current); setSpeaking(false); onDone?.(); };
      u.onstart = () => setSpeaking(true);
      u.onend = finish;
      u.onerror = finish;
      setSpeaking(true); // flagged at once so the mic does not open in the gap before her voice starts
      // Safari sometimes never fires the end event: don't let that freeze the conversation.
      window.clearTimeout(speakWatchdog.current);
      speakWatchdog.current = window.setTimeout(finish, Math.min(40000, 3000 + text.length * 90));
      window.speechSynthesis.speak(u);
    } catch { setSpeaking(false); onDone?.(); }
  }, [voiceOn, i18n.language]);

  const stopSpeaking = () => { window.clearTimeout(speakWatchdog.current); try { window.speechSynthesis?.cancel(); audioRef.current?.pause(); } catch { /* */ } setSpeaking(false); };

  useEffect(() => { speakingRef.current = speaking; }, [speaking]);
  const addMsg = useCallback((m: Msg) => { msgsRef.current = [...msgsRef.current, m]; setMsgs(msgsRef.current); }, []);

  // ---- talking to the function ----
  const askRef = useRef<(p: AskPayload) => void | Promise<void>>();
  const ask = useCallback(async (payload: AskPayload) => {
    // Already thinking about something and the person said more: let that finish (we keep what they said), drop its reply,
    // and answer everything together once the new message is in.
    if (inflightRef.current) { queueRef.current.push(payload); supersededRef.current = true; stopSpeaking(); return; }
    inflightRef.current = true;
    supersededRef.current = false;
    setBusy(true);
    stopSpeaking();
    const history = msgsRef.current.slice(-8).map((m) => ({ role: m.role, content: m.text }));
    try {
      const call = supabase.functions.invoke("shake-agent", {
        body: {
          want_audio: voiceOn && !!payload.audio,
          text: payload.text, audio_base64: payload.audio?.base64, mime_type: payload.audio?.mime, history, pending_join: pendingJoinRef.current,
          context: { city: city ?? "", tab: page, lang: i18n.language, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, now: localNowString(), name: (user?.user_metadata?.name ?? user?.user_metadata?.full_name ?? "").toString().split(" ")[0] },
        },
      });
      const { data, error } = await Promise.race([call, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), 40000))]);
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      const heard: string = payload.audio ? (data?.transcript ?? "") : (payload.text ?? "");
      if (payload.audio) {
        dbgState.current.last = heard ? `heard "${heard.slice(0, 28)}"` : "server heard no words";
        // The mic is always on, so no "didn't catch that" for every cough, but never fail without a word: say it once.
        if (!heard && msgsRef.current[msgsRef.current.length - 1]?.text !== t("agent.missed", "I didn't catch that, say it again?")) {
          addMsg({ id: msgSeq++, role: "assistant", text: t("agent.missed", "I didn't catch that, say it again?") });
        }
      }
      if (payload.audio && heard) addMsg({ id: msgSeq++, role: "user", text: heard });
      // A join that already happened is always shown, even if they spoke again meanwhile.
      const dropped = !data?.joined && (supersededRef.current || queueRef.current.length > 0);
      if (data?.joined) pendingJoinRef.current = null;
      else if (!dropped) pendingJoinRef.current = data?.pending_join ?? null;
      const all: AgentAction[] = data?.actions ?? [];
      // Things they already said yes to out loud run straight away; the rest wait behind a tap.
      const auto = all.filter((a) => a.auto);
      const taps = all.filter((a) => !a.auto);
      // Nothing intelligible (a cough, a noise) is ignored quietly: the mic is always on now, so no "didn't catch that" spam.
      if (!dropped && data?.reply && (!payload.audio || heard)) {
        addMsg({ id: msgSeq++, role: "assistant", text: data.reply, actions: taps, cards: data.cards ?? [] });
        if (payload.audio && voiceOn) { if (data.audio_base64) playAudio(data.audio_base64); else speak(data.reply); }
      }
      if (data?.joined) {
        Haptics.notification({ type: NotificationType.Success }).catch(() => {});
        confetti({ particleCount: 90, spread: 70, origin: { y: 0.7 }, zIndex: 200, colors: ["#3b82f6", "#A78BFA", "#C4B5FD", "#FFD700", "#FF69B4"] });
      }
      for (const a of auto) void runActionRef.current?.(a);
    } catch (e) {
      console.error("[agent]", e);
      dbgState.current.last = `error: ${(e as Error)?.message?.slice(0, 40) ?? "unknown"}`;
      addMsg({ id: msgSeq++, role: "assistant", text: t("agent.error", "Oops, glitch on my side. Try again?") });
    } finally {
      inflightRef.current = false;
      const next = queueRef.current.shift();
      if (next) void askRef.current?.(next); else setBusy(false);
    }
  }, [city, page, i18n.language, user, speak, playAudio, voiceOn, t, addMsg]);
  askRef.current = ask;

  const sendText = () => {
    const text = input.trim();
    if (!text || busy) return;
    setInput("");
    addMsg({ id: msgSeq++, role: "user", text });
    ask({ text });
  };

  // ---- voice, one turn at a time (the same way the plan voice note works) ----
  // Tap the mic: ONE says hi, then one recording starts. It ends on its own after you pause (or when you tap the round button),
  // goes to ONE, ONE answers out loud, and the next turn starts. No always-on rolling recorder.
  const stopLive = useCallback(() => {
    liveGen.current++;
    liveTeardown.current?.();
    liveTeardown.current = null;
    setHearing(false);
  }, []);

  // One technical line per voice event in the server log (no audio, no words): a failing phone can be read from there.
  const voiceTrace = useCallback((stage: string, extra: Record<string, unknown> = {}) => {
    void supabase.functions.invoke("agent-hello", { body: { diag: { stage, platform: Capacitor.getPlatform(), ...extra } } }).catch(() => {});
  }, []);
  // A recording is running: the round button is "send".
  const [recording, setRecording] = useState(false);

  // iPhones only let an AudioContext run if it was started inside a tap, so the tap wakes one that is kept as a fallback.
  const audioCtxRef = useRef<AudioContext | null>(null);
  // The browser gave us a mic but nothing but silence comes out of it (wrong input device, muted, or the OS blocking it).
  const [noSound, setNoSound] = useState(false);
  const wavesRef = useRef<HTMLDivElement>(null);
  const dbgState = useRef({ sent: 0, last: "-", peak: 0, heardCount: 0 });
  const turnFinishRef = useRef<(() => void) | null>(null);
  const turnStartedRef = useRef(0);
  const [turnN, setTurnN] = useState(0);
  const getCtx = useCallback(() => {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!audioCtxRef.current || audioCtxRef.current.state === "closed") audioCtxRef.current = new Ctx();
    return audioCtxRef.current;
  }, []);
  const unlockAudio = useCallback(() => {
    // Start a silent sound on the element ONE's replies use, inside this tap. Without it iPhone Safari blocks her answer (it
    // arrives seconds later, outside any tap) and she looks frozen.
    try {
      const a = audioRef.current ?? new Audio();
      audioRef.current = a;
      a.src = SILENT_WAV;
      void a.play().catch(() => {});
    } catch { /* */ }
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    if (!ios) return;
    try { void getCtx().resume().catch(() => {}); } catch { /* */ }
  }, [getCtx]);

  // The little hello when the mic is tapped, in ONE's own natural voice. It is fetched as soon as the panel opens so it is ready
  // for the tap (a browser only lets sound start inside a tap). No natural voice ready: no hello, he just starts listening;
  // the robotic device voice is never used for it. The mic opens when it has finished (the effect waits on `greeting`).
  const helloRef = useRef<{ lang: string; audio: string } | null>(null);
  useEffect(() => {
    if (!open || !voiceOn) return;
    const lang = (i18n.language || "en").slice(0, 2);
    if (helloRef.current?.lang === lang) return;
    let gone = false;
    void supabase.functions.invoke("agent-hello", { body: { lang } }).then(({ data }) => {
      if (!gone && data?.audio_base64) helloRef.current = { lang, audio: data.audio_base64 };
    }).catch(() => { /* no hello, no problem */ });
    return () => { gone = true; };
  }, [open, voiceOn, i18n.language]);
  const sayHello = useCallback(() => {
    const h = helloRef.current;
    if (!voiceOn || !h) return;
    setGreeting(true);
    const done = () => setGreeting(false);
    window.setTimeout(done, 3500); // never let a stuck voice keep the mic shut
    playAudio(h.audio, done);
  }, [voiceOn, playAudio]);

  const startTurn = useCallback(async () => {
    if (liveTeardown.current) return;
    const gen = ++liveGen.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (gen !== liveGen.current) { stream.getTracks().forEach((tr) => tr.stop()); return; }
      const mimeType = MediaRecorder.isTypeSupported("audio/mp4") ? "audio/mp4" : MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "";
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      const chunks: Blob[] = [];
      let ended = false, send = false, hasSpoken = false;
      const startedAt = Date.now();
      turnStartedRef.current = performance.now();
      let lastLoud = startedAt;
      dbgState.current.peak = 0;
      recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
      recorder.onstop = async () => {
        stream.getTracks().forEach((tr) => tr.stop());
        if (!send) return;
        const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || "audio/webm" });
        voiceTrace("recorded", { bytes: blob.size, mime: blob.type });
        if (blob.size < 1200) { dbgState.current.last = `too short (${blob.size}B)`; setTurnN((n) => n + 1); return; }
        dbgState.current.sent++;
        dbgState.current.last = `sent ${Math.round(blob.size / 1024)}KB`;
        void askRef.current?.({ audio: { base64: await blobToBase64(blob), mime: blob.type } });
      };
      recorder.start();
      setRecording(true);
      voiceTrace("mic-open", { mime: recorder.mimeType });

      // A fresh audio engine right after the permission, like the plan voice note. If the browser leaves it asleep, use the one woken in the tap.
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      let ctx = new Ctx();
      try { await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 300))]); } catch { /* */ }
      if (ctx.state !== "running") { void ctx.close().catch(() => {}); ctx = getCtx(); void ctx.resume().catch(() => {}); }
      const ownCtx = ctx !== audioCtxRef.current;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      const source = ctx.createMediaStreamSource(stream);
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      let base = 0.01; // the room's quiet level, so a soft voice on a quiet mic still counts

      const finish = (sendIt: boolean, why = "stopped") => {
        if (ended) return;
        ended = true;
        send = sendIt;
        setRecording(false);
        voiceTrace("turn-end", { why, send: sendIt, ctx: ctx.state, peak: Number(dbgState.current.peak.toFixed(4)), heard: hasSpoken, secs: Math.round((Date.now() - startedAt) / 1000) });
        clearInterval(timer);
        turnFinishRef.current = null;
        if (liveTeardown.current === teardown) liveTeardown.current = null;
        try { source.disconnect(); analyser.disconnect(); } catch { /* */ }
        if (ownCtx) void ctx.close().catch(() => {});
        setHearing(false);
        if (recorder.state === "recording") { try { recorder.stop(); } catch { stream.getTracks().forEach((tr) => tr.stop()); } }
        else stream.getTracks().forEach((tr) => tr.stop());
      };
      const teardown = () => finish(false);

      const timer = window.setInterval(() => {
        analyser.getByteTimeDomainData(data);
        let sumSquares = 0;
        for (let i = 0; i < data.length; i++) { const v = (data[i] - 128) / 128; sumSquares += v * v; }
        const rms = Math.sqrt(sumSquares / data.length);
        const now = Date.now();
        base = Math.min(Math.max(rms, 0.001), base * 1.01);
        const thr = Math.min(0.02, Math.max(0.008, base * 3));
        if (rms > dbgState.current.peak) dbgState.current.peak = rms;
        if (wavesRef.current) {
          const lvl = Math.min(1, Math.sqrt(rms / 0.06));
          const bars = wavesRef.current.children;
          const f = [0.55, 0.85, 1, 0.8, 0.5];
          for (let i = 0; i < bars.length; i++) (bars[i] as HTMLElement).style.height = `${(4 + lvl * 18 * f[i % f.length]).toFixed(0)}px`;
        }
        if (rms > thr) {
          if (!hasSpoken) { hasSpoken = true; dbgState.current.heardCount++; setHearing(true); Haptics.impact({ style: ImpactStyle.Light }).catch(() => {}); }
          lastLoud = now;
        }
        if (dbgState.current.peak >= 0.004) setNoSound(false);
        else if (now - startedAt > 5000) setNoSound(true);
        // Some phones give the loudness meter nothing while the recorder works fine. Then only the person (or the time
        // limit) ends the turn, and whatever was recorded is sent: the server decides whether there are words in it.
        const meterWorks = dbgState.current.peak >= 0.004;
        if (hasSpoken && now - startedAt > MIN_TURN_MS && now - lastLoud > TURN_SILENCE_MS) finish(true, "pause");
        else if (now - startedAt > MAX_UTTERANCE_MS) finish(hasSpoken || !meterWorks, "limit");
        else if (meterWorks && !hasSpoken && now - startedAt > NO_SPEECH_MS) {
          finish(false, "no-speech");
          addMsg({ id: msgSeq++, role: "assistant", text: t("agent.noSpeech", "I didn't hear anything. Tap the mic and try again.") });
          setMicMuted(true);
        }
      }, 80);

      liveTeardown.current = teardown;
      turnFinishRef.current = () => finish(true, "button"); // the round button: "that's all, send it"
    } catch (e) {
      if (gen !== liveGen.current) return;
      console.error("[agent] mic", e);
      voiceTrace("mic-error", { error: `${(e as Error)?.name}: ${(e as Error)?.message}`.slice(0, 120) });
      setRecording(false);
      addMsg({ id: msgSeq++, role: "assistant", text: t("agent.micBlocked", "I can't use your mic. Allow it for SHAKE in Settings, then tap the mic again, or just type to me.") });
      setMicMuted(true);
    }
  }, [t, addMsg, getCtx, voiceTrace]);

  useEffect(() => {
    const on = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  // The mic only opens when the conversation is on and ONE is neither thinking nor talking; it never listens with the panel closed.
  useEffect(() => {
    if (open && !micMuted && visible && !busy && !speaking && !greeting) void startTurn();
    return () => { stopLive(); setNoSound(false); };
  }, [open, micMuted, visible, busy, speaking, greeting, turnN, startTurn, stopLive]);
  useEffect(() => () => { stopSpeaking(); }, []);

  // ---- actions (always behind a tap) ----
  const inviteNearby = useCallback(async (type: string, forCity: string) => {
    try {
      const { data, error } = await supabase.functions.invoke("agent-invite-nearby", { body: { activity_type: type, city: forCity, mode: "send" } });
      if (error) throw error;
      if (data?.error === "daily_limit") return t("agent.inviteLimit", "You've pinged a lot of people today. Hit me up tomorrow.");
      if (!data?.sent) return t("agent.inviteNone", "Nobody nearby to ask right now.");
      return t("agent.inviteDone", "Done, I invited {{count}} people nearby. They'll see it in SHAKE.", { count: data.sent });
    } catch (e) {
      console.error("[agent] invite", e);
      return t("agent.inviteFailed", "Couldn't send that one. Try again?");
    }
  }, [t]);

  const runAction = useCallback(async (a: AgentAction) => {
    Haptics.impact({ style: ImpactStyle.Medium }).catch(() => {});
    const say = (text: string) => { addMsg({ id: msgSeq++, role: "assistant", text }); };
    switch (a.type) {
      case "navigate": setOpen(false); onNavigateTab((a.tab as Tab) ?? "home"); break;
      case "join_group": {
        const def = getActivityById(String(a.activity_type));
        if (!def) return;
        setOpen(false);
        await onJoinGroup({ id: def.id, label: def.label, emoji: def.emoji }, (a.city as string) || city || undefined);
        break;
      }
      case "open_plan": setOpen(false); navigate(`/invite/${encodeURIComponent(String(a.plan_id))}`); break;
      case "open_chat": setOpen(false); navigate("/", { state: { activeTab: "chat", activityId: String(a.plan_id) } }); break;
      case "create_plan": setOpen(false); navigate("/propose-plan", { state: { agentDraft: a } }); break;
      case "invite_nearby": {
        setBusy(true);
        const text = await inviteNearby(String(a.activity_type), (a.city as string) || city || "");
        setBusy(false);
        say(text);
        if (voiceOn) speak(text);
        break;
      }
    }
  }, [city, navigate, onNavigateTab, onJoinGroup, inviteNearby, speak, voiceOn, addMsg]);

  runActionRef.current = runAction;

  const actionLabel = (a: AgentAction): string => {
    const def = a.activity_type ? getActivityById(String(a.activity_type)) : undefined;
    switch (a.type) {
      case "navigate": return String(a.label || t("agent.open", "Open"));
      case "join_group": return t("agent.joinGroup", "Join {{name}}", { name: def?.label ?? String(a.activity_type) });
      case "open_plan": case "open_chat": return String(a.label || t("agent.open", "Open"));
      case "create_plan": return t("agent.createPlan", "Start this plan");
      case "invite_nearby": return t("agent.askNearby", "Ask people nearby to join {{name}}", { name: def?.label ?? String(a.activity_type) });
      default: return t("agent.go", "Go");
    }
  };

  // ---- proactive offer after joining Dinner/Brunch ----
  const offerSeen = useRef(0);
  // The parent passes a new callback every render; read it through a ref so a re-render cannot cancel the offer in flight.
  const onOfferHandledRef = useRef(onOfferHandled);
  onOfferHandledRef.current = onOfferHandled;
  useEffect(() => {
    if (!offer || offer.nonce === offerSeen.current || !user) return;
    offerSeen.current = offer.nonce;
    (async () => {
      try {
        const { data } = await supabase.functions.invoke("agent-invite-nearby", { body: { activity_type: offer.type, city: offer.city, mode: "count" } });
        if (!data?.nearby) { onOfferHandledRef.current?.(); return; }
        const def = getActivityById(offer.type);
        setBubble({
          text: t("agent.offerNearby", "You're in! Want me to get people nearby to join {{name}} too?", { name: def?.label ?? offer.type }),
          yesLabel: t("agent.yesAsk", "Yes, ask them"),
          noLabel: t("agent.noThanks", "Not now"),
          yes: async () => {
            setBubble(null);
            setBusy(true);
            const text = await inviteNearby(offer.type, offer.city);
            setBusy(false);
            setBubble({ text });
            window.setTimeout(() => setBubble((b) => (b?.text === text ? null : b)), 5000);
            onOfferHandledRef.current?.();
          },
          no: () => { setBubble(null); onOfferHandledRef.current?.(); },
        });
      } catch { onOfferHandledRef.current?.(); }
    })();
  }, [offer, user, inviteNearby, t]);

  // ---- proactive nudge when a newer version of the app is out ----
  // The newest released version lives in app_config (latest_app_version_ios / _android), so it can be turned on the day the
  // store release goes live, with no app update. Nudged at most once a day per version; "Not now" waits for the next day.
  const updateChecked = useRef(false);
  useEffect(() => {
    if (!user || !Capacitor.isNativePlatform() || updateChecked.current) return;
    const timer = window.setTimeout(async () => {
      updateChecked.current = true;
      try {
        const key = Capacitor.getPlatform() === "android" ? "latest_app_version_android" : "latest_app_version_ios";
        const [{ data }, info] = await Promise.all([supabase.from("app_config").select("value").eq("key", key).maybeSingle(), CapApp.getInfo()]);
        const latest = data?.value as string | undefined;
        if (!latest || !isNewer(info.version, latest)) return;
        const seen = JSON.parse(localStorage.getItem(UPDATE_NUDGE_KEY) || "null") as { v: string; at: number } | null;
        if (seen && seen.v === latest && Date.now() - seen.at < 24 * 3600 * 1000) return;
        localStorage.setItem(UPDATE_NUDGE_KEY, JSON.stringify({ v: latest, at: Date.now() }));
        setBubble({
          text: t("agent.updateNudge", "There's a new version of SHAKE with fresh stuff. Want to update now?"),
          yesLabel: t("agent.updateYes", "Update"),
          noLabel: t("agent.noThanks", "Not now"),
          yes: () => { setBubble(null); void openAppStore(); },
          no: () => setBubble(null),
        });
      } catch { /* a failed check just means no nudge */ }
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [user, t]);

  // ---- drag / tap ----
  const onPointerDown = (e: React.PointerEvent) => {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const r = wrapRef.current?.getBoundingClientRect();
    dragRef.current = { startX: e.clientX, startY: e.clientY, originX: r?.left ?? pos.x, originY: r?.top ?? pos.y, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.startX, dy = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dx, dy) < 8) return;
    d.moved = true;
    setDrag({ x: d.originX + dx, y: d.originY + dy });
  };
  const onPointerUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;
    if (d.moved && drag) {
      const x = clampX(drag.x), y = clampY(drag.y);
      // Dropped back near his home spot (top centre): forget the custom spot, he goes home and follows the default again.
      if (Math.abs(x - (vw - size) / 2) < 44 && y < 110) {
        setPinned(null);
        try { localStorage.removeItem(SPOT_KEY); } catch { /* */ }
      } else {
        const p = { x, y };
        setPinned(p);
        try { localStorage.setItem(SPOT_KEY, JSON.stringify(p)); } catch { /* */ }
      }
      setDrag(null);
      Haptics.impact({ style: ImpactStyle.Light }).catch(() => {});
    } else {
      setDrag(null);
      setBubble(null);
      setMicMuted(true); // the conversation starts when the person taps the mic pill, not on open
      pendingJoinRef.current = null;
      setOpen(true);
      Haptics.impact({ style: ImpactStyle.Medium }).catch(() => {});
    }
  };

  if (!user) return null;

  const guide = pageGuide(page, (k, d) => t(k, d, { name: AGENT_NAME }) as string);
  const suggestions = guide.chips;
  const onRight = pos.x + size / 2 > vw / 2;
  const centred = !drag && !pinned;
  const bubbleBelow = pos.y < vh / 2;
  const closeConversation = () => { setOpen(false); setEventSheet(null); stopSpeaking(); };

  return (
    <>
      {/* the character, perched */}
      {!hidden && !open && (
        <div
          ref={wrapRef}
          className="fixed z-[55] touch-none select-none"
          style={centred
            ? (rightAnchored
                ? { right: SIDE_GAP, top: `calc(env(safe-area-inset-top, 0px) + ${TOP_GAP}px)`, width: size }
                : { left: "50%", marginLeft: -size / 2, top: `calc(env(safe-area-inset-top, 0px) + ${TOP_GAP}px)`, width: size })
            : { left: pos.x, top: pos.y, width: size, transition: drag ? "none" : "left .55s cubic-bezier(.3,1.3,.5,1), top .55s cubic-bezier(.3,1.3,.5,1)" }}
        >
          {bubble && (
            <div
              className={cn(
                "absolute w-64 rounded-2xl bg-white p-3 text-sm text-gray-900 shadow-xl ring-1 ring-black/5",
                bubbleBelow ? "top-full mt-2" : "bottom-full mb-2",
                centred && !rightAnchored ? "left-1/2 -translate-x-1/2" : onRight ? "right-0" : "left-0",
              )}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <p className="leading-snug">{bubble.text}</p>
              {bubble.yes && (
                <div className="mt-2 flex gap-2">
                  <button onClick={bubble.yes} className="flex-1 rounded-full bg-shake-yellow text-gray-900 px-3 py-2 text-xs font-semibold active:scale-95">{bubble.yesLabel}</button>
                  <button onClick={bubble.no} className="rounded-full bg-gray-100 px-3 py-2 text-xs font-medium text-gray-700 active:scale-95">{bubble.noLabel}</button>
                </div>
              )}
            </div>
          )}
          <button
            aria-label={t("agent.talkTo", "Talk to {{name}}", { name: AGENT_NAME })}
            onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => { dragRef.current = null; setDrag(null); }}
            className="block rounded-full drop-shadow-xl active:scale-95"
            style={{ animation: drag ? undefined : "oneBob 3.2s ease-in-out infinite" }}
          >
            <ShakeMascot size={size} mood={mood} look={gaze} />
          </button>
          <style>{`@keyframes oneBob { 0%,100% { transform: translateY(0) } 50% { transform: translateY(-4px) } }`}</style>
        </div>
      )}

      {/* the conversation */}
      {open && (
        <div className="fixed inset-0 z-[80] flex flex-col justify-end" role="dialog" aria-label={AGENT_NAME}>
          <button className="absolute inset-0 bg-black/35 backdrop-blur-[2px]" aria-label="Close" onClick={closeConversation} />
          <div className="relative mx-auto flex max-h-[82vh] w-full max-w-xl flex-col rounded-t-[28px] bg-white shadow-2xl" style={{ paddingBottom: "max(env(safe-area-inset-bottom), 12px)" }}>
            <div className="flex items-center gap-3 px-5 pt-4">
              <ShakeMascot size={44} mood={mood} />
              <div className="min-w-0 flex-1">
                <div className="text-base font-bold text-gray-900">{AGENT_NAME}</div>
                <div className="flex items-center gap-1.5 truncate text-xs text-gray-500">
                  {recording && noSound ? t("agent.tapWhenDone", "Recording. Tap the arrow when you're done") : hearing ? t("agent.listeningNow", "Listening…") : busy ? t("agent.thinking", "Thinking…") : speaking ? t("agent.talkingNow", "Talking…") : recording ? t("agent.tapWhenDone", "Recording. Tap the arrow when you're done") : t("agent.tagline", "Ask me anything about SHAKE")}
                </div>
              </div>
              <button
                className="rounded-full p-2 text-gray-500 active:bg-gray-100"
                aria-label={voiceOn ? "Mute voice" : "Unmute voice"}
                onClick={() => { const v = !voiceOn; setVoiceOn(v); localStorage.setItem(VOICE_KEY, v ? "1" : "0"); if (!v) stopSpeaking(); }}
              >{voiceOn ? <Volume2 className="h-5 w-5" /> : <VolumeX className="h-5 w-5" />}</button>
              <button className="rounded-full p-2 text-gray-500 active:bg-gray-100" aria-label="Close" onClick={closeConversation}><X className="h-5 w-5" /></button>
            </div>

            <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto px-5 py-4" style={{ minHeight: 160 }}>
              {msgs.length === 0 && (
                <div className="space-y-3">
                  <p className="text-[15px] text-gray-800">{guide.hello}</p>
                  <div className="flex flex-wrap gap-2">
                    {suggestions.map((s) => (
                      <button key={s} onClick={() => { addMsg({ id: msgSeq++, role: "user", text: s }); ask({ text: s }); }}
                        className="rounded-full bg-gray-100 px-3 py-2 text-sm text-gray-800 active:scale-95">{s}</button>
                    ))}
                  </div>
                </div>
              )}
              {msgs.map((m) => (
                <div key={m.id} className={cn("flex flex-col gap-2", m.role === "user" ? "items-end" : "items-start")}>
                  <div className={cn("max-w-[86%] rounded-2xl px-4 py-2.5 text-[15px] leading-snug", m.role === "user" ? "bg-black text-white" : "bg-gray-100 text-gray-900")}>{m.text}</div>
                  {m.cards?.map((c) => (
                    <button key={c.kind + c.id}
                      onClick={() => { if (c.kind === "plan") { setOpen(false); navigate(`/invite/${encodeURIComponent(c.id)}`); } else setEventSheet(c.id); }}
                      className="flex w-full max-w-[92%] items-center gap-3 rounded-2xl bg-white p-2 text-left shadow-sm ring-1 ring-gray-200 active:scale-[.98]">
                      {c.image ? <img src={c.image} alt="" className="h-14 w-14 shrink-0 rounded-xl object-cover" /> : <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-sky-200 to-violet-200 text-xl">{c.kind === "plan" ? "🎉" : "🎟️"}</div>}
                      <div className="min-w-0">
                        <div className="truncate text-sm font-semibold text-gray-900">{c.title}</div>
                        {c.when && <div className="flex items-center gap-1 text-xs text-gray-500"><CalendarDays className="h-3 w-3" />{new Date(c.when).toLocaleString(i18n.language, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</div>}
                        {c.place && <div className="flex items-center gap-1 truncate text-xs text-gray-500"><MapPin className="h-3 w-3" />{c.place}</div>}
                      </div>
                    </button>
                  ))}
                  {m.actions?.map((a, i) => (
                    <button key={i} onClick={() => runAction(a)} className="rounded-full bg-shake-yellow text-gray-900 px-4 py-2.5 text-sm font-semibold shadow active:scale-95">{actionLabel(a)}</button>
                  ))}
                </div>
              ))}
              {busy && <div className="flex items-center gap-2 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" />{t("agent.thinking", "Thinking…")}</div>}
            </div>

            <div className="flex items-center gap-2 px-4 pt-1">
              <input
                value={input} onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") sendText(); }}
                placeholder={micMuted ? t("agent.placeholderMuted", "Type, or tap the mic to talk") : t("agent.placeholder", "Just talk, or type")}
                className="h-12 min-w-0 flex-1 rounded-full bg-gray-100 px-4 text-[15px] text-gray-900 outline-none placeholder:text-gray-400"
                maxLength={500}
              />
              {input.trim() ? (
                <button onClick={sendText} disabled={busy} aria-label="Send" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-black text-white active:scale-95 disabled:opacity-40"><Send className="h-5 w-5" /></button>
              ) : (
                // One pill, two opposite jobs, one at a time. Yellow mic: opens the audio conversation (the tap also wakes the audio
                // engine, which iPhones require). While it is open the pill is a black X: tapping it cuts the conversation.
                micMuted ? (
                  <button
                    onClick={() => { unlockAudio(); setMicMuted(false); sayHello(); }}
                    aria-label={t("agent.startTalking", "Start talking")}
                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-shake-yellow text-gray-900 shadow-md active:scale-90 transition-transform"
                  ><Mic className="h-5 w-5" /></button>
                ) : recording ? (
                  <>
                    <button
                      onClick={() => { setMicMuted(true); stopSpeaking(); }}
                      aria-label={t("agent.stopTalking", "Stop talking")}
                      className="flex h-12 w-10 shrink-0 items-center justify-center rounded-full bg-gray-100 text-gray-600 active:scale-90 transition-transform"
                    ><X className="h-5 w-5" /></button>
                    <button
                      onClick={() => { if (performance.now() - turnStartedRef.current < 600) return; unlockAudio(); turnFinishRef.current?.(); }}
                      aria-label={t("agent.sendTurn", "Send what I said")}
                      className="flex h-12 shrink-0 items-center justify-center gap-2 rounded-full bg-black pl-4 pr-3 text-white shadow-md active:scale-90 transition-transform"
                    >
                      {/* The sound bars of the plan voice note, moving with your voice, and the send arrow. */}
                      <div ref={wavesRef} className="flex h-6 items-center justify-center gap-[3px]" aria-hidden>
                        {[0, 1, 2, 3, 4].map((i) => <span key={i} className="w-[3px] rounded-full bg-white transition-[height] duration-100" style={{ height: 4 }} />)}
                      </div>
                      <Send className="h-5 w-5" />
                    </button>
                  </>
                ) : (
                  <button
                    onClick={() => {
                      // ONE talking: skip her and listen. Otherwise: end the conversation.
                      if (speaking) stopSpeaking();
                      else { setMicMuted(true); stopSpeaking(); }
                    }}
                    aria-label={t("agent.stopTalking", "Stop talking")}
                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-black text-white shadow-md active:scale-90 transition-transform"
                  ><X className="h-5 w-5" /></button>
                )
              )}
            </div>
          </div>
          {eventSheet && <AgentEventSheet eventId={eventSheet} onClose={() => setEventSheet(null)} onCloseAgent={closeConversation} />}
        </div>
      )}
    </>
  );
}
