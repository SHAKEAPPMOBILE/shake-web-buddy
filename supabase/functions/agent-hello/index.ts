// ONE's hello when the mic is tapped, in her natural voice. Fixed phrases only (never arbitrary text), signed-in users only
// (verify_jwt is on). The app fetches it once per session, as soon as the panel opens. Also takes the voice trace lines.
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const HELLO: Record<string, string> = {
  en: "Hey! I'm listening.", es: "¡Hola! Te escucho.", pt: "Oi! Tô te ouvindo.", fr: "Salut ! Je t'écoute.", de: "Hey! Ich höre dir zu.",
  it: "Ehi! Ti ascolto.", nl: "Hé! Ik luister.", pl: "Hej! Słucham.", uk: "Привіт! Я слухаю.", ja: "やあ！聞いてるよ。", zh: "嗨！我在听。",
};

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const body = await req.json().catch(() => ({}));
    // Technical trace of a voice turn from the app (stage, loudness, sizes, error names; never audio or words).
    if (body?.diag) { console.log("[voice-diag]", JSON.stringify(body.diag).slice(0, 300)); return json({ success: true }); }
    const lang = String(body?.lang ?? "en").slice(0, 2).toLowerCase();
    const key = Deno.env.get("ELEVENLABS_API_KEY");
    if (!key) return json({ success: true, audio_base64: null });
    const voice = Deno.env.get("AGENT_VOICE_ID") ?? "cgSgspJ2msm6clMCkdW9"; // same voice as her replies
    const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_64`, {
      method: "POST",
      headers: { "xi-api-key": key, "Content-Type": "application/json" },
      body: JSON.stringify({ text: HELLO[lang] ?? HELLO.en, model_id: "eleven_flash_v2_5", voice_settings: { stability: 0.4, similarity_boost: 0.75, style: 0.35, use_speaker_boost: true } }),
    });
    if (!r.ok) { console.error("[agent-hello] TTS", r.status); return json({ success: true, audio_base64: null }); }
    const bytes = new Uint8Array(await r.arrayBuffer());
    let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return json({ success: true, audio_base64: btoa(bin) });
  } catch (e) {
    console.error("[agent-hello]", e);
    return json({ success: true, audio_base64: null });
  }
});
