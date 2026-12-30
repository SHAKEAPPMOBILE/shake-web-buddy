import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { supabase } from "@/lib/supabase";

/** Shown when Stripe sends the guest back to /retreats/<slug>?paid=<session>. */
export function RetreatPaidDialog({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const [state, setState] = useState<"checking" | "booked" | "unknown">("checking");

  useEffect(() => {
    let current = true;
    supabase.functions
      .invoke("reserve-retreat", { body: { action: "confirm", sessionId } })
      .then(({ data, error }) => { if (current) setState(!error && data?.status === "reserved" ? "booked" : "unknown"); })
      .catch(() => { if (current) setState("unknown"); });
    return () => { current = false; };
  }, [sessionId]);

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        className="w-[calc(100%-1.5rem)] text-neutral-900"
        style={{ background: "#fff", backdropFilter: "none", WebkitBackdropFilter: "none" }}
      >
        <div className="py-4" aria-live="polite">
          <DialogTitle className="font-display text-2xl font-bold">
            {state === "checking" ? "Confirming your payment…" : state === "booked" ? "You're booked" : "We're checking your payment"}
          </DialogTitle>
          <DialogDescription className="mt-3 text-base leading-relaxed text-neutral-600">
            {state === "checking"
              ? "This takes a few seconds."
              : state === "booked"
                ? "We will email you with the details soon."
                : "Don't pay again. We'll email you once it's confirmed, or write to contact@shakeapp.today."}
          </DialogDescription>
          {state !== "checking" && (
            <button type="button" onClick={onClose} className="mt-6 rounded-full bg-neutral-900 px-6 py-3 font-medium text-white hover:bg-neutral-700">
              Back to retreats
            </button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
