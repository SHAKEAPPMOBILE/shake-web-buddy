import { Capacitor } from "@capacitor/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Haptics, ImpactStyle } from "@capacitor/haptics";
import { Mic, Send, Square, Volume2, VolumeX, X, Loader2, CalendarDays, MapPin } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { cn } from "@/lib/utils";
import { getActivityById } from "@/data/activityTypes";
import { ShakeMascot, type MascotMood } from "./ShakeMascot";

export const AGENT_NAME = "ONE";

type Tab = "home" | "plans" | "chat" | "profile";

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
const MAX_REC_SECONDS = 20;
const VAD_SILENCE_MS = 1100; // quiet this long after speaking = done talking
const VAD_NO_SPEECH_MS = 8000; // nobody spoke at all: close the mic

const blobToBase64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onloadend = () => resolve(((r.result as string) || "").split(",")[1] ?? "");
    r.onerror = reject;
    r.readAsDataURL(blob);
  });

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
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [speaking, setSpeaking] = useState(false);
  const [voiceOn, setVoiceOn] = useState(() => localStorage.getItem(VOICE_KEY) !== "0");
  const [gaze, setGaze] = useState<{ x: number; y: number } | undefined>();
  const recRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number>();
  const vadRef = useRef<{ ctx?: AudioContext; raf?: number }>({});
  const scrollRef = useRef<HTMLDivElement>(null);
  const [bubble, setBubble] = useState<{ text: string; yes?: () => void; no?: () => void; yesLabel?: string; noLabel?: string } | null>(null);

  const mood: MascotMood = recording ? "listening" : busy ? "thinking" : speaking ? "talking" : bubble ? "happy" : "idle";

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

  // ---- talking to the function ----
  const ask = useCallback(async (payload: { text?: string; audio?: { base64: string; mime: string } }) => {
    setBusy(true);
    stopSpeaking();
    const history = msgs.slice(-8).map((m) => ({ role: m.role, content: m.text }));
    try {
      const { data, error } = await supabase.functions.invoke("shake-agent", {
        body: {
          want_audio: voiceOn && !!payload.audio,
          text: payload.text, audio_base64: payload.audio?.base64, mime_type: payload.audio?.mime, history,
          context: { city: city ?? "", tab, lang: i18n.language, name: (user?.user_metadata?.name ?? user?.user_metadata?.full_name ?? "").toString().split(" ")[0] },
        },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      const heard: string = payload.audio ? (data?.transcript ?? "") : (payload.text ?? "");
      setMsgs((m) => {
        const next = [...m];
        if (payload.audio) {
          if (heard) next.push({ id: msgSeq++, role: "user", text: heard });
        }
        if (data?.reply) next.push({ id: msgSeq++, role: "assistant", text: data.reply, actions: data.actions ?? [], cards: data.cards ?? [] });
        return next;
      });
      if (payload.audio && !heard) {
        setMsgs((m) => [...m, { id: msgSeq++, role: "assistant", text: t("agent.didntCatch", "Didn't catch that, say it again?") }]);
      } else if (data?.reply) {
        if (payload.audio && voiceOn) { if (data.audio_base64) playAudio(data.audio_base64); else speak(data.reply); }
      }
    } catch (e) {
      console.error("[agent]", e);
      setMsgs((m) => [...m, { id: msgSeq++, role: "assistant", text: t("agent.error", "Oops, glitch on my side. Try again?") }]);
    } finally {
      setBusy(false);
    }
  }, [msgs, city, tab, i18n.language, user, speak, playAudio, voiceOn, t]);

  const sendText = () => {
    const text = input.trim();
    if (!text || busy) return;
    setInput("");
    setMsgs((m) => [...m, { id: msgSeq++, role: "user", text }]);
    ask({ text });
  };

  const startRecording = async () => {
    if (recording || busy) return;
    stopSpeaking();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported("audio/mp4") ? "audio/mp4" : MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "";
      const rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      chunksRef.current = [];
      rec.ondataavailable = (e) => { if (e.data.size) chunksRef.current.push(e.data); };
      let heardSpeech = false, discard = false;
      rec.onstop = async () => {
        stopVad();
        stream.getTracks().forEach((tr) => tr.stop());
        window.clearInterval(timerRef.current);
        setRecording(false);
        // Nobody said anything (we closed on the silence timeout): don't send an empty clip.
        if (discard) return;
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || mimeType || "audio/webm" });
        if (blob.size < 1200) return;
        ask({ audio: { base64: await blobToBase64(blob), mime: blob.type } });
      };
      recRef.current = rec;
      rec.start();
      // Voice activity detection: send automatically once the person stops talking, no tap needed.
      try {
        const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = new Ctx();
        void ctx.resume().catch(() => {});
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        ctx.createMediaStreamSource(stream).connect(analyser);
        const buf = new Float32Array(analyser.fftSize);
        const startedAt = performance.now();
        let noise = 0, noiseN = 0, lastVoice = startedAt;
        const tick = () => {
          analyser.getFloatTimeDomainData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
          const rms = Math.sqrt(sum / buf.length);
          const now = performance.now();
          if (now - startedAt < 350) {
            // first moments: learn the room's background noise
            noise += rms; noiseN++;
          } else {
            const floor = noiseN ? noise / noiseN : 0.005;
            const threshold = Math.max(floor * 2.5, 0.018);
            if (rms > threshold) { heardSpeech = true; lastVoice = now; }
            if (heardSpeech && now - lastVoice > VAD_SILENCE_MS) { stopRecording(); return; }
            if (!heardSpeech && now - startedAt > VAD_NO_SPEECH_MS) { discard = true; stopRecording(); return; }
          }
          vadRef.current.raf = requestAnimationFrame(tick);
        };
        vadRef.current = { ctx, raf: requestAnimationFrame(tick) };
      } catch {
        // No Web Audio: fall back to tap-to-stop.
      }
      setRecording(true);
      setSeconds(0);
      Haptics.impact({ style: ImpactStyle.Light }).catch(() => {});
      timerRef.current = window.setInterval(() => {
        setSeconds((s) => { if (s + 1 >= MAX_REC_SECONDS) stopRecording(); return s + 1; });
      }, 1000);
    } catch (e) {
      console.error("[agent] mic", e);
      setMsgs((m) => [...m, { id: msgSeq++, role: "assistant", text: t("agent.micBlocked", "I can't use your mic. Allow it for SHAKE in Settings, or just type to me.") }]);
    }
  };
  const stopRecording = () => { try { recRef.current?.state === "recording" && recRef.current.stop(); } catch { /* */ } };
  const stopVad = () => {
    const v = vadRef.current;
    if (v.raf) cancelAnimationFrame(v.raf);
    void v.ctx?.close().catch(() => {});
    vadRef.current = {};
  };
  useEffect(() => () => { window.clearInterval(timerRef.current); stopVad(); stopSpeaking(); }, []);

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
    const say = (text: string) => { setMsgs((m) => [...m, { id: msgSeq++, role: "assistant", text }]); };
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
  }, [city, navigate, onNavigateTab, onJoinGroup, inviteNearby, speak, voiceOn]);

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
          <button className="absolute inset-0 bg-black/35 backdrop-blur-[2px]" aria-label="Close" onClick={() => { setOpen(false); stopSpeaking(); if (recording) stopRecording(); }} />
          <div className="relative mx-auto flex max-h-[82vh] w-full max-w-xl flex-col rounded-t-[28px] bg-white shadow-2xl" style={{ paddingBottom: "max(env(safe-area-inset-bottom), 12px)" }}>
            <div className="flex items-center gap-3 px-5 pt-4">
              <ShakeMascot size={44} mood={mood} />
              <div className="min-w-0 flex-1">
                <div className="text-base font-bold text-gray-900">{AGENT_NAME}</div>
                <div className="truncate text-xs text-gray-500">{recording ? t("agent.listening", "Listening… {{s}}s", { s: seconds }) : busy ? t("agent.thinking", "Thinking…") : t("agent.tagline", "Ask me anything about SHAKE")}</div>
              </div>
              <button
                className="rounded-full p-2 text-gray-500 active:bg-gray-100"
                aria-label={voiceOn ? "Mute voice" : "Unmute voice"}
                onClick={() => { const v = !voiceOn; setVoiceOn(v); localStorage.setItem(VOICE_KEY, v ? "1" : "0"); if (!v) stopSpeaking(); }}
              >{voiceOn ? <Volume2 className="h-5 w-5" /> : <VolumeX className="h-5 w-5" />}</button>
              <button className="rounded-full p-2 text-gray-500 active:bg-gray-100" aria-label="Close" onClick={() => { setOpen(false); stopSpeaking(); if (recording) stopRecording(); }}><X className="h-5 w-5" /></button>
            </div>

            <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto px-5 py-4" style={{ minHeight: 160 }}>
              {msgs.length === 0 && (
                <div className="space-y-3">
                  <p className="text-[15px] text-gray-800">{t("agent.hello", "Hey, I'm {{name}}. Tap the mic and ask me what's on, how stuff works, or just tell me a plan.", { name: AGENT_NAME })}</p>
                  <div className="flex flex-wrap gap-2">
                    {suggestions.map((s) => (
                      <button key={s} onClick={() => { setMsgs((m) => [...m, { id: msgSeq++, role: "user", text: s }]); ask({ text: s }); }}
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
              {recording ? (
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
                  placeholder={t("agent.placeholder", "Type or tap the mic")}
                  className="h-12 min-w-0 flex-1 rounded-full bg-gray-100 px-4 text-[15px] text-gray-900 outline-none placeholder:text-gray-400"
                  maxLength={500}
                />
              )}
              {input.trim() ? (
                <button onClick={sendText} disabled={busy} aria-label="Send" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-black text-white active:scale-95 disabled:opacity-40"><Send className="h-5 w-5" /></button>
              ) : (
                <button
                  onClick={recording ? stopRecording : startRecording} disabled={busy}
                  aria-label={recording ? "Stop" : "Talk"}
                  className={cn("flex h-12 w-12 shrink-0 items-center justify-center rounded-full active:scale-95 disabled:opacity-40", recording ? "bg-red-500 text-white" : "bg-shake-yellow text-gray-900")}
                >{recording ? <Square className="h-5 w-5" fill="currentColor" /> : <Mic className="h-5 w-5" />}</button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
