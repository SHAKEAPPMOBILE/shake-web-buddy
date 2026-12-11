import { Capacitor } from "@capacitor/core";
import { App as CapApp } from "@capacitor/app";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Haptics, ImpactStyle, NotificationType } from "@capacitor/haptics";
import confetti from "canvas-confetti";
import { Mic, MicOff, Send, Volume2, VolumeX, X, Loader2, CalendarDays, MapPin } from "lucide-react";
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

interface ShakeAgentProps {
  activeTab: string;
  city: string | null;
  /** Hide him while a full-screen view (a chat, the plan feed) needs the whole screen. */
  hidden?: boolean;
  /** Just joined a Dinner/Brunch group: he offers to ask people nearby. */
  offer?: AgentOffer | null;
  onOfferHandled?: () => void;
  onNavigateTab: (tab: Tab) => void;
  onJoinGroup: (activity: { id: string; label: string; emoji: string }, city?: string) => void | Promise<void>;
}

// Where he sits on each screen. The sides avoid the Dinner/Brunch circles on Home and the action buttons on the plan feed.
const DEFAULT_SPOT: Record<Tab, { side: "left" | "right"; bottom: number }> = {
  home: { side: "right", bottom: 108 },
  plans: { side: "left", bottom: 108 },
  chat: { side: "right", bottom: 108 },
  profile: { side: "right", bottom: 108 },
};
const SPOT_KEY = "shake_agent_spot_v1";
const VOICE_KEY = "shake_agent_voice_v1";
const SIZE = 62;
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

export function ShakeAgent({ activeTab, city, hidden, offer, onOfferHandled, onNavigateTab, onJoinGroup }: ShakeAgentProps) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const navigate = useNavigate();
  const tab: Tab = (["home", "plans", "chat", "profile"].includes(activeTab) ? activeTab : "home") as Tab;

  // ---- position: per-screen default, or wherever the user dragged him (then he stays there) ----
  const [pinned, setPinned] = useState<{ x: number; y: number } | null>(() => {
    try { return JSON.parse(localStorage.getItem(SPOT_KEY) || "null"); } catch { return null; }
  });
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; originX: number; originY: number; moved: boolean } | null>(null);
  const [vw, setVw] = useState(() => window.innerWidth);
  const [vh, setVh] = useState(() => window.innerHeight);
  useEffect(() => {
    const on = () => { setVw(window.innerWidth); setVh(window.innerHeight); };
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);

  const spot = DEFAULT_SPOT[tab];
  const rest = useMemo(() => {
    if (pinned) return { x: Math.min(Math.max(8, pinned.x), vw - SIZE - 8), y: Math.min(Math.max(80, pinned.y), vh - SIZE - 70) };
    // In a browser the "Get the app" pill sits bottom right, so on that side he perches above it (never in the installed app).
    const lift = !Capacitor.isNativePlatform() && spot.side === "right" ? 64 : 0;
    return { x: spot.side === "right" ? vw - SIZE - 10 : 10, y: vh - spot.bottom - lift - SIZE };
  }, [pinned, spot, vw, vh]);
  const pos = drag ?? rest;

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
      const cx = pos.x + SIZE / 2, cy = pos.y + SIZE / 2;
      const dx = (e.clientX - cx) / 160, dy = (e.clientY - cy) / 160;
      setGaze({ x: Math.max(-1, Math.min(1, dx)), y: Math.max(-1, Math.min(1, dy)) });
    };
    const off = () => setGaze(undefined);
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", off, { passive: true });
    return () => { window.removeEventListener("pointermove", onMove); window.removeEventListener("pointerup", off); };
  }, [pos.x, pos.y]);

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
          context: { city: city ?? "", tab, lang: i18n.language, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, now: localNowString(), name: (user?.user_metadata?.name ?? user?.user_metadata?.full_name ?? "").toString().split(" ")[0] },
        },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      const heard: string = payload.audio ? (data?.transcript ?? "") : (payload.text ?? "");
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
      addMsg({ id: msgSeq++, role: "assistant", text: t("agent.error", "Oops, glitch on my side. Try again?") });
    } finally {
      inflightRef.current = false;
      const next = queueRef.current.shift();
      if (next) void askRef.current?.(next); else setBusy(false);
    }
  }, [city, tab, i18n.language, user, speak, playAudio, voiceOn, t, addMsg]);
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

  const startLive = useCallback(async () => {
    if (liveTeardown.current) return;
    const gen = ++liveGen.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (gen !== liveGen.current) { stream.getTracks().forEach((tr) => tr.stop()); return; }
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctx();
      void ctx.resume().catch(() => {});
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const buf = new Float32Array(analyser.fftSize);
      const mimeType = MediaRecorder.isTypeSupported("audio/mp4") ? "audio/mp4" : MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "";

      interface Seg { rec: MediaRecorder; chunks: Blob[]; startedAt: number; lastVoice: number; heard: boolean }
      let alive = true;
      let seg: Seg | null = null;
      let raf = 0;
      let floor = 0.006, calib = 0, calibN = 0, voicedMs = 0, lastTick = performance.now();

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
          if (blob.size < 1200) return;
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
        if (calibN < 20) { calib += rms; calibN++; floor = Math.min(0.02, Math.max(0.003, calib / calibN)); }
        const talking = speakingRef.current;
        // While ONE is talking her own voice can leak into the mic, so cutting in takes a clearly louder, longer voice.
        const thr = Math.max(floor * (talking ? 5 : 2.5), talking ? 0.045 : 0.018);
        const voiced = rms > thr;
        voicedMs = voiced ? voicedMs + dt : Math.max(0, voicedMs - dt * 2);
        if (!voiced && !seg?.heard && calibN >= 20) floor = Math.min(0.02, floor * 0.98 + rms * 0.02);
        const s = seg;
        if (s) {
          if (voiced) s.lastVoice = now;
          if (!s.heard && voicedMs >= (talking ? 260 : 120)) {
            s.heard = true;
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
        void ctx.close().catch(() => {});
      };
      begin();
      raf = requestAnimationFrame(tick);
    } catch (e) {
      if (gen !== liveGen.current) return;
      console.error("[agent] mic", e);
      addMsg({ id: msgSeq++, role: "assistant", text: t("agent.micBlocked", "I can't use your mic. Allow it for SHAKE in Settings, or just type to me.") });
      setMicMuted(true);
    }
  }, [t, addMsg]);

  useEffect(() => {
    const on = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  // Mic is on whenever the panel is open (and the app is in front); it never listens with the panel closed.
  useEffect(() => {
    if (open && !micMuted && visible) void startLive();
    return () => stopLive();
  }, [open, micMuted, visible, startLive, stopLive]);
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
    dragRef.current = { startX: e.clientX, startY: e.clientY, originX: pos.x, originY: pos.y, moved: false };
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
      // snap to the nearest side and remember it
      const x = drag.x + SIZE / 2 < vw / 2 ? 10 : vw - SIZE - 10;
      const y = Math.min(Math.max(80, drag.y), vh - SIZE - 70);
      const p = { x, y };
      setPinned(p);
      try { localStorage.setItem(SPOT_KEY, JSON.stringify(p)); } catch { /* */ }
      setDrag(null);
      Haptics.impact({ style: ImpactStyle.Light }).catch(() => {});
    } else {
      setDrag(null);
      setBubble(null);
      setMicMuted(false);
      pendingJoinRef.current = null;
      setOpen(true);
      Haptics.impact({ style: ImpactStyle.Medium }).catch(() => {});
    }
  };

  if (!user) return null;

  const suggestions = [
    t("agent.s1", "What's on this weekend?"),
    t("agent.s2", "How do points work?"),
    t("agent.s3", "I want to meet people tonight"),
  ];
  const onRight = pos.x + SIZE / 2 > vw / 2;

  return (
    <>
      {/* the character, perched */}
      {!hidden && !open && (
        <div
          className="fixed z-[55] touch-none select-none"
          style={{
            left: pos.x, top: pos.y, width: SIZE,
            transition: drag ? "none" : "left .55s cubic-bezier(.3,1.3,.5,1), top .55s cubic-bezier(.3,1.3,.5,1)",
          }}
        >
          {bubble && (
            <div
              className={cn("absolute bottom-full mb-2 w-64 rounded-2xl bg-white p-3 text-sm text-gray-900 shadow-xl ring-1 ring-black/5", onRight ? "right-0" : "left-0")}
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
            <ShakeMascot size={SIZE} mood={mood} look={gaze} />
          </button>
          <style>{`@keyframes oneBob { 0%,100% { transform: translateY(0) } 50% { transform: translateY(-4px) } }`}</style>
        </div>
      )}

      {/* the conversation */}
      {open && (
        <div className="fixed inset-0 z-[80] flex flex-col justify-end" role="dialog" aria-label={AGENT_NAME}>
          <button className="absolute inset-0 bg-black/35 backdrop-blur-[2px]" aria-label="Close" onClick={() => { setOpen(false); stopSpeaking(); }} />
          <div className="relative mx-auto flex max-h-[82vh] w-full max-w-xl flex-col rounded-t-[28px] bg-white shadow-2xl" style={{ paddingBottom: "max(env(safe-area-inset-bottom), 12px)" }}>
            <div className="flex items-center gap-3 px-5 pt-4">
              <ShakeMascot size={44} mood={mood} />
              <div className="min-w-0 flex-1">
                <div className="text-base font-bold text-gray-900">{AGENT_NAME}</div>
                <div className="truncate text-xs text-gray-500">{hearing ? t("agent.listeningNow", "Listening…") : busy ? t("agent.thinking", "Thinking…") : speaking ? t("agent.talking", "Talking, cut in anytime") : !micMuted ? t("agent.listeningLive", "Listening, just talk") : t("agent.tagline", "Ask me anything about SHAKE")}</div>
              </div>
              <button
                className="rounded-full p-2 text-gray-500 active:bg-gray-100"
                aria-label={voiceOn ? "Mute voice" : "Unmute voice"}
                onClick={() => { const v = !voiceOn; setVoiceOn(v); localStorage.setItem(VOICE_KEY, v ? "1" : "0"); if (!v) stopSpeaking(); }}
              >{voiceOn ? <Volume2 className="h-5 w-5" /> : <VolumeX className="h-5 w-5" />}</button>
              <button className="rounded-full p-2 text-gray-500 active:bg-gray-100" aria-label="Close" onClick={() => { setOpen(false); stopSpeaking(); }}><X className="h-5 w-5" /></button>
            </div>

            <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto px-5 py-4" style={{ minHeight: 160 }}>
              {msgs.length === 0 && (
                <div className="space-y-3">
                  <p className="text-[15px] text-gray-800">{t("agent.hello", "Hey, I'm {{name}}. Just talk, I'm listening. Ask me what's on, how stuff works, or tell me a plan.", { name: AGENT_NAME })}</p>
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

            <div className="flex items-center gap-2 px-4 pt-1">
              {hearing ? (
                // Same bouncing bars the app shows whenever it is listening (plan voice notes).
                <div className="flex h-12 min-w-0 flex-1 items-center justify-center gap-[3px] rounded-full bg-gray-100 px-4" aria-label={t("agent.listeningShort", "Listening")}>
                  {Array.from({ length: 22 }).map((_, i) => (
                    <span key={i} className="w-[3px] rounded-full bg-gray-900" style={{ height: 6, animation: `oneWave ${0.7 + (i % 5) * 0.12}s ease-in-out ${(i % 7) * 0.09}s infinite` }} />
                  ))}
                  <style>{`@keyframes oneWave { 0%, 100% { height: 5px; } 50% { height: 26px; } }`}</style>
                </div>
              ) : (
                <input
                  value={input} onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") sendText(); }}
                  placeholder={micMuted ? t("agent.placeholderMuted", "Type to me") : t("agent.placeholder", "Just talk, or type")}
                  className="h-12 min-w-0 flex-1 rounded-full bg-gray-100 px-4 text-[15px] text-gray-900 outline-none placeholder:text-gray-400"
                  maxLength={500}
                />
              )}
              {input.trim() ? (
                <button onClick={sendText} disabled={busy} aria-label="Send" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-black text-white active:scale-95 disabled:opacity-40"><Send className="h-5 w-5" /></button>
              ) : (
                <button
                  onClick={() => setMicMuted((m) => !m)}
                  aria-label={micMuted ? "Turn the mic on" : "Mute the mic"}
                  className={cn("flex h-12 w-12 shrink-0 items-center justify-center rounded-full active:scale-95", micMuted ? "bg-gray-200 text-gray-500" : "bg-shake-yellow text-gray-900")}
                >{micMuted ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}</button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
