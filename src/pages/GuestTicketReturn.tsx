import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import logoShake from "@/assets/shake-logo-new.png";
import { LanguagePill } from "@/components/LanguagePill";

// Where Stripe sends a guest after paying: wait for the ticket to exist (the payment confirmation can lag a
// few seconds behind the redirect), then open it. The ticket is also emailed, so nothing here is the only copy.
export default function GuestTicketReturn() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const sessionId = params.get("session_id");
  const [state, setState] = useState<"waiting" | "slow" | "expired" | "problem" | "full">("waiting");

  useEffect(() => {
    if (!sessionId) { navigate("/", { replace: true }); return; }
    let cancelled = false;
    let tries = 0;
    const poll = async () => {
      tries++;
      const { data } = await supabase.functions.invoke("get-guest-join", { body: { session_id: sessionId } }).catch(() => ({ data: null }));
      if (cancelled) return;
      if (data?.success && data.token) { navigate(`/guest/${data.token}`, { replace: true }); return; }
      if (data?.status === "expired") { setState("expired"); return; }
      if (data?.status === "problem") { setState("problem"); return; }
      if (data?.status === "full") { setState("full"); return; }
      if (tries >= 20) { setState("slow"); return; }
      setTimeout(poll, 2000);
    };
    poll();
    return () => { cancelled = true; };
  }, [sessionId, navigate]);

  return (
    <div className="min-h-screen flex flex-col items-center justify-center px-6 py-12 text-center" style={{ background: "#0d0d1a" }}>
      <LanguagePill />
      <img src={logoShake} alt="SHAKE" className="h-10 mb-10 opacity-90" />
      {state === "waiting" ? (
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-2 border-white/20 border-t-white/80 rounded-full animate-spin" />
          <p className="text-white/60 text-sm">Confirming your payment…</p>
        </div>
      ) : (
        <div className="flex max-w-xs flex-col items-center gap-3">
          <span className="text-5xl">{state === "expired" ? "⌛" : state === "full" ? "😕" : "📬"}</span>
          <p className="text-white text-lg font-semibold">
            {state === "expired" ? "That checkout expired" : state === "full" ? "That plan just filled up" : state === "problem" ? "We're sorting out your ticket" : "Your ticket is on its way"}
          </p>
          <p className="text-white/60 text-sm">
            {state === "expired"
              ? "You weren't charged. Open the plan link again to buy a ticket."
              : state === "full"
                ? "Someone took the last spot a moment before your payment went through. We've refunded you in full (it can take 5 to 10 days to show on your card) and emailed you the details. Sorry about that."
                : "Your payment went through. Check your email in a minute: your ticket and QR code are in it. If nothing arrives, write to contact@shakeapp.today with the email you used."}
          </p>
        </div>
      )}
    </div>
  );
}
