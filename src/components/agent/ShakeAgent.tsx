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
const PAGE_SIZE: Record<AgentPage, number> = { home: 62, plans: 46, chat: 46, profile: 46, "plan-chat": 38, "propose-plan": 38, "edit-profile": 40, "event-chat": 38 };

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
const MAX_UTTERANCE_MS = 20000;
const VAD_SILENCE_MS = 1100; // quiet this long after speaking = done talking
const PREROLL_MS = 1500; // how much quiet we keep before a voice starts (so the first word is never clipped)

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
  const playAudio = useCallback((base64: string) => {
    try {
      audioRef.current?.pause();
      const a = new Audio(`data:audio/mpeg;base64,${base64}`);
      audioRef.current = a;
      a.onplay = () => setSpeaking(true);
      a.onended = () => setSpeaking(false);
      a.onerror = () => setSpeaking(false);
      void a.play().catch(() => setSpeaking(false));
    } catch { setSpeaking(false); }
  }, []);

  const speak = useCallback((raw: string) => {
    const text = clean(raw);
    if (!voiceOn || !text || !("speechSynthesis" in window)) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      const lang = (i18n.language || "en").slice(0, 2);
      u.lang = i18n.language || "en";
      const voices = window.speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith(lang));
      const best = voices.find((v) => /premium|enhanced|natural|neural/i.test(v.name)) ?? voices.find((v) => /samantha|ava|allison|google/i.test(v.name)) ?? voices[0];
      if (best) u.voice = best;
      u.pitch = 1.05; u.rate = 1.05;
      u.onstart = () => setSpeaking(true);
      u.onend = () => setSpeaking(false);
      u.onerror = () => setSpeaking(false);
      window.speechSynthesis.speak(u);
    } catch { /* speech is a bonus */ }
  }, [voiceOn, i18n.language]);

  const stopSpeaking = () => { try { window.speechSynthesis?.cancel(); audioRef.current?.pause(); } catch { /* */ } setSpeaking(false); };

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
      const { data, error } = await supabase.functions.invoke("shake-agent", {
        body: {
          want_audio: voiceOn && !!payload.audio,
          text: payload.text, audio_base64: payload.audio?.base64, mime_type: payload.audio?.mime, history, pending_join: pendingJoinRef.current,
          context: { city: city ?? "", tab: page, lang: i18n.language, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, now: localNowString(), name: (user?.user_metadata?.name ?? user?.user_metadata?.full_name ?? "").toString().split(" ")[0] },
        },
      });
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

  // ---- always-on listening while the panel is open ----
  // One mic stream stays open. A recorder runs on a short rolling window; when a voice shows up the recording is kept, and when it
  // goes quiet it is sent. Talking over ONE (even while she speaks) cuts her off and starts the next message.
  const stopLive = useCallback(() => {
    liveGen.current++;
    liveTeardown.current?.();
    liveTeardown.current = null;
    setHearing(false);
  }, []);

  // iPhones only let an AudioContext run if it was started inside a tap, so it is made (and resumed) when the person taps
  // him, kept for the whole session, and reused every time the mic starts. A context made later, after the mic permission
  // await, stays "suspended" and reads pure silence, which is exactly "nothing was being listened".
  const audioCtxRef = useRef<AudioContext | null>(null);
  const [needsTap, setNeedsTap] = useState(false);
  // The browser gave us a mic but nothing but silence comes out of it (wrong input device, muted, or the OS blocking it).
  const [noSound, setNoSound] = useState(false);
  // Small live readout of the voice pipeline (mic level, what it needs, recordings sent, what came back), so a silent
  // failure shows which step stopped. Written straight to the DOM so it costs no re-renders.
  const dbgRef = useRef<HTMLDivElement>(null);
  // Two ways to open the mic. "processed" (the browser's echo cancel + noise suppression) is what worked before; on some laptops it
  // squashes a voice to almost nothing, so if the level stays near zero ONE switches itself to "raw" (gain only) and remembers it.
  const micModeRef = useRef<"processed" | "raw">((() => { try { return localStorage.getItem("shake_agent_mic_mode") === "raw" ? "raw" : "processed"; } catch { return "processed"; } })());
  const [micTry, setMicTry] = useState(0);
  const wavesRef = useRef<HTMLDivElement>(null);
  const dbgState = useRef({ sent: 0, last: "-", peak: 0, heardCount: 0, track: "" });
  const getCtx = useCallback(() => {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!audioCtxRef.current || audioCtxRef.current.state === "closed") audioCtxRef.current = new Ctx();
    return audioCtxRef.current;
  }, []);
  // Only iPhones and iPads need the engine woken inside the tap; everywhere else a pre-made one is just one more thing in the way.
  const unlockAudio = useCallback(() => {
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    if (!ios) return;
    try { void getCtx().resume().catch(() => {}); } catch { /* */ }
  }, [getCtx]);

  const startLive = useCallback(async () => {
    if (liveTeardown.current) return;
    const gen = ++liveGen.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: micModeRef.current === "raw"
        ? { echoCancellation: false, noiseSuppression: false, autoGainControl: true }
        : { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (gen !== liveGen.current) { stream.getTracks().forEach((tr) => tr.stop()); return; }
      // Exactly what worked before: a fresh audio engine made right after the mic permission. Only if the browser leaves it
      // asleep (iPhones do that outside a tap) do we fall back to the one woken inside the person's tap.
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      let ctx = new Ctx();
      try { await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 300))]); } catch { /* */ }
      if (gen !== liveGen.current) { void ctx.close().catch(() => {}); stream.getTracks().forEach((tr) => tr.stop()); return; }
      if (ctx.state !== "running") { void ctx.close().catch(() => {}); ctx = getCtx(); void ctx.resume().catch(() => {}); }
      const ownCtx = ctx !== audioCtxRef.current;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      const source = ctx.createMediaStreamSource(stream);
      source.connect(analyser);
      const track = stream.getAudioTracks()[0];
      dbgState.current.track = track ? `${(track.label || "no label").slice(0, 28)} · ${track.muted ? "MUTED" : "live"} · ${track.readyState}` : "no track";
      // Still asleep (the tap that woke it was too long ago)? Wake it on the very next touch and keep trying meanwhile.
      const wake = () => { void ctx.resume().catch(() => {}); };
      const onState = () => setNeedsTap(ctx.state !== "running");
      ctx.addEventListener("statechange", onState);
      onState();
      window.addEventListener("pointerdown", wake);
      window.addEventListener("touchend", wake);
      const buf = new Float32Array(analyser.fftSize);
      const mimeType = MediaRecorder.isTypeSupported("audio/mp4") ? "audio/mp4" : MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "";

      interface Seg { rec: MediaRecorder; chunks: Blob[]; startedAt: number; lastVoice: number; heard: boolean }
      let alive = true;
      let seg: Seg | null = null;
      let raf = 0;
      let floor = 0.002, voicedMs = 0, lastTick = performance.now(), lastWake = 0;
      const liveSince = performance.now();
      let heardAnything = false;
      dbgState.current.peak = 0;

      const begin = () => {
        const rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
        const s: Seg = { rec, chunks: [], startedAt: performance.now(), lastVoice: 0, heard: false };
        rec.ondataavailable = (e) => { if (e.data.size) s.chunks.push(e.data); };
        rec.start();
        seg = s;
      };
      const finish = (send: boolean) => {
        const s = seg;
        seg = null;
        if (!s) return;
        s.rec.onstop = async () => {
          if (!send) return;
          const blob = new Blob(s.chunks, { type: s.rec.mimeType || mimeType || "audio/webm" });
          if (blob.size < 1200) { dbgState.current.last = `too short (${blob.size}B)`; return; }
          dbgState.current.sent++;
          dbgState.current.last = `sent ${Math.round(blob.size / 1024)}KB`;
          void askRef.current?.({ audio: { base64: await blobToBase64(blob), mime: blob.type } });
        };
        try { if (s.rec.state !== "inactive") s.rec.stop(); } catch { /* */ }
        setHearing(false);
        if (alive) begin();
      };

      const tick = () => {
        if (!alive) return;
        const now = performance.now();
        const dt = Math.min(now - lastTick, 100);
        lastTick = now;
        analyser.getFloatTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        const rms = Math.sqrt(sum / buf.length);
        if (rms > dbgState.current.peak) dbgState.current.peak = rms;
        if (ctx.state !== "running" && now - lastWake > 1000) { lastWake = now; void ctx.resume().catch(() => {}); }
        if (micModeRef.current === "processed" && now - liveSince > 4500 && dbgState.current.peak < 0.02) {
          micModeRef.current = "raw";
          dbgState.current.last = "level too low, switching to raw mic";
          setMicTry((n) => n + 1);
          return; // this stream is being replaced; the effect starts a new one
        }
        if (rms > 0.004 && !heardAnything) { heardAnything = true; setNoSound(false); }
        else if (!heardAnything && now - liveSince > 5000) setNoSound(true);
        if (wavesRef.current) {
          const lvl = Math.min(1, Math.sqrt(rms / 0.03));
          const bars = wavesRef.current.children;
          const f = [0.55, 0.85, 1, 0.8, 0.5];
          for (let i = 0; i < bars.length; i++) (bars[i] as HTMLElement).style.height = `${(4 + lvl * 18 * f[i % f.length]).toFixed(0)}px`;
        }
        const talking = speakingRef.current;
        // While ONE is talking her own voice can leak into the mic, so cutting in takes a clearly louder, longer voice.
        const thr = Math.max(floor * (talking ? 5 : 2), talking ? (micModeRef.current === "raw" ? 0.12 : 0.045) : 0.0015);
        if (dbgRef.current) dbgRef.current.textContent = `mic ${rms.toFixed(3)} · peak ${dbgState.current.peak.toFixed(3)} · needs ${thr.toFixed(3)} · ${ctx.state} · ${seg?.heard ? "hearing" : "waiting"} · voice ${dbgState.current.heardCount}x · ${micModeRef.current} · ${dbgState.current.track} · sent ${dbgState.current.sent} · ${dbgState.current.last}`;
        const voiced = rms > thr;
        voicedMs = voiced ? voicedMs + dt : Math.max(0, voicedMs - dt * 2);
        // The floor drops to the room's quiet quickly and creeps up slowly, only while nobody is talking, and ignores spikes.
        if (rms < floor) floor = Math.max(0.0005, floor * 0.9 + rms * 0.1);
        else if (rms < floor * 1.5 && !seg?.heard) floor = Math.min(0.02, floor + (rms - floor) * 0.01); // only noise-sized wobble moves it up, never a voice
        const s = seg;
        if (s) {
          if (voiced) s.lastVoice = now;
          if (!s.heard && voicedMs >= (talking ? 260 : 90)) {
            s.heard = true;
            dbgState.current.heardCount++;
            try { localStorage.setItem("shake_agent_mic_mode", micModeRef.current); } catch { /* */ }
            if (talking) stopSpeaking();
            setHearing(true);
            Haptics.impact({ style: ImpactStyle.Light }).catch(() => {});
          }
          if (s.heard) {
            if (now - s.lastVoice > VAD_SILENCE_MS || now - s.startedAt > MAX_UTTERANCE_MS) finish(true);
          } else if (now - s.startedAt > PREROLL_MS && voicedMs === 0) {
            finish(false); // nobody spoke: roll the window forward
          }
        }
        raf = requestAnimationFrame(tick);
      };

      liveTeardown.current = () => {
        alive = false;
        cancelAnimationFrame(raf);
        const s = seg;
        seg = null;
        if (s) { s.rec.onstop = null; try { if (s.rec.state !== "inactive") s.rec.stop(); } catch { /* */ } }
        stream.getTracks().forEach((tr) => tr.stop());
        window.removeEventListener("pointerdown", wake);
        window.removeEventListener("touchend", wake);
        ctx.removeEventListener("statechange", onState);
        try { source.disconnect(); analyser.disconnect(); } catch { /* */ }
        if (ownCtx) void ctx.close().catch(() => {});
        setNeedsTap(false);
        setNoSound(false);
      };
      begin();
      raf = requestAnimationFrame(tick);
    } catch (e) {
      if (gen !== liveGen.current) return;
      console.error("[agent] mic", e);
      addMsg({ id: msgSeq++, role: "assistant", text: t("agent.micBlocked", "I can't use your mic. Allow it for SHAKE in Settings, then tap the mic again, or just type to me.") });
      setMicMuted(true);
    }
  }, [t, addMsg, getCtx]);

  useEffect(() => {
    const on = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  // Mic is on whenever the panel is open (and the app is in front); it never listens with the panel closed.
  useEffect(() => {
    if (open && !micMuted && visible) void startLive();
    return () => stopLive();
  }, [open, micMuted, visible, micTry, startLive, stopLive]);
  useEffect(() => () => { stopSpeaking(); }, []);

  // ---- actions (always behind a tap) ----
  const inviteNearby = useCallback(async (type: string, forCity: string) => {
    try {
      const { data, error } = await supabase.functions.invoke("agent-invite-nearby", { body: { activity_type: type, city: forCity, mode: "send" } });
      if (error) throw error;
      if (data?.error === "daily_limit") return t("agent.inviteLimit", "You've pinged a lot of people today. Hit me up tomorrow.");
      if (!data?.sent) return t("agent.inviteNone", "Nobody nearby to ask right now.");
      return t("agent.inviteDone", "Done, {{count}} people nearby just got the invite.", { count: data.sent });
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
  const closeConversation = () => { setOpen(false); stopSpeaking(); };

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
                  {needsTap ? t("agent.tapToWake", "Tap anywhere so I can hear you") : noSound ? t("agent.noSound", "I hear nothing. Check your mic input in your browser or system settings") : hearing ? t("agent.listeningNow", "Listening…") : busy ? t("agent.thinking", "Thinking…") : speaking ? t("agent.talking", "Talking, cut in anytime") : !micMuted ? t("agent.listeningLive", "Listening, just talk") : t("agent.tagline", "Ask me anything about SHAKE")}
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
                      onClick={() => { if (c.kind === "plan") { setOpen(false); navigate(`/invite/${encodeURIComponent(c.id)}`); } else if (c.url) window.open(c.url, "_blank", "noopener"); }}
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

            {!micMuted && <div ref={dbgRef} className="px-5 pt-1 text-[10px] leading-tight text-gray-400" aria-hidden />}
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
                    onClick={() => { unlockAudio(); setMicMuted(false); }}
                    aria-label={t("agent.startTalking", "Start talking")}
                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-shake-yellow text-gray-900 shadow-md active:scale-90 transition-transform"
                  ><Mic className="h-5 w-5" /></button>
                ) : (
                  <button
                    onClick={() => { setMicMuted(true); stopSpeaking(); }}
                    aria-label={t("agent.endConversation", "End the conversation")}
                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-black text-white shadow-md active:scale-90 transition-transform"
                  >
                    {/* The sound bars of the plan voice note, but only here, in the round button, moving with your voice. */}
                    <div ref={wavesRef} className="flex h-6 items-center justify-center gap-[3px]" aria-hidden>
                      {[0, 1, 2, 3, 4].map((i) => <span key={i} className="w-[3px] rounded-full bg-white transition-[height] duration-100" style={{ height: 4 }} />)}
                    </div>
                  </button>
                )
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
