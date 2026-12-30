import { useEffect, useRef, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { ROOM_LABELS, type Retreat, type RetreatRoom } from "@/data/retreats";
import { formatEur } from "@/lib/formatEur";
import { supabase } from "@/lib/supabase";

interface Props {
  retreat: Retreat;
  initialRoom: RetreatRoom;
  onClose: () => void;
}

const FIELD =
  "mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2.5 text-base text-neutral-900 focus:outline-none focus:ring-2 focus:ring-neutral-900";

export function ReserveRetreatDialog({ retreat, initialRoom, onClose }: Props) {
  const [room, setRoom] = useState<RetreatRoom>(initialRoom);
  const [guests, setGuests] = useState(1);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [whatsapp, setWhatsapp] = useState("");
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(false);
  const [result, setResult] = useState<"reserved" | "waitlist" | null>(null);

  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (error) errorRef.current?.scrollIntoView({ block: "center" }); }, [error]);

  const total = retreat.prices[room] * guests;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (sending) return;
    setSending(true);
    setError(false);
    try {
      const { data, error: fnError } = await supabase.functions.invoke("reserve-retreat", {
        body: { retreat: retreat.slug, room, guests, name, email, whatsapp, note },
      });
      if (fnError || !data?.success) throw fnError ?? new Error("Reservation was not saved");
      setResult(data.status === "waitlist" ? "waitlist" : "reserved");
    } catch (err) {
      console.error("[ReserveRetreatDialog] reservation failed:", err);
      setError(true);
    } finally {
      setSending(false);
    }
  };

  // If saving fails, the visitor can send the same details by email with one tap.
  const mailto = `mailto:contact@shakeapp.today?subject=${encodeURIComponent(`Retreat reservation: ${retreat.place}, ${retreat.dates}`)}&body=${encodeURIComponent(
    [
      `Please reserve my spot in ${retreat.place}, ${retreat.dates}.`,
      "",
      `Room: ${ROOM_LABELS[room]}`,
      `People: ${guests}`,
      `Total shown: ${formatEur(total)}`,
      `Name: ${name}`,
      `Email: ${email}`,
      ...(whatsapp ? [`WhatsApp: ${whatsapp}`] : []),
      ...(note ? [`Note: ${note}`] : []),
    ].join("\r\n"),
  )}`;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        className="max-h-[92dvh] w-[calc(100%-1.5rem)] overflow-y-auto text-neutral-900"
        style={{ background: "#fff", backdropFilter: "none", WebkitBackdropFilter: "none" }}
      >
        <DialogClose aria-label="Close" className="absolute right-4 top-4 z-10 rounded-full p-2 text-neutral-600 hover:bg-neutral-100">
          <X className="h-5 w-5" />
        </DialogClose>
        {result ? (
          <div className="py-4">
            <DialogTitle className="font-display text-2xl font-bold">
              {result === "waitlist" ? "You're on the waiting list" : "Your spot is reserved"}
            </DialogTitle>
            <DialogDescription className="mt-3 text-base leading-relaxed text-neutral-600">
              {result === "waitlist"
                ? `${retreat.place} is full right now. We'll email ${email} if a place opens up.`
                : `We'll email ${email} as soon as ${retreat.place} is confirmed, with the programme and payment details. You haven't paid anything.`}
            </DialogDescription>
            <button type="button" onClick={onClose} className="mt-6 rounded-full bg-neutral-900 px-6 py-3 font-medium text-white hover:bg-neutral-700">
              Back to retreats
            </button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <div>
              <DialogTitle className="pr-8 font-display text-2xl font-bold">Reserve {retreat.place}</DialogTitle>
              <DialogDescription className="mt-1 text-base text-neutral-600">{retreat.dates}. Free to reserve, no card needed.</DialogDescription>
            </div>

            <fieldset>
              <legend className="font-medium">Room</legend>
              <div className="mt-1 grid grid-cols-2 gap-2">
                {(Object.keys(ROOM_LABELS) as RetreatRoom[]).map((r) => (
                  <label
                    key={r}
                    className="cursor-pointer rounded-lg border border-neutral-300 px-3 py-2.5 has-[:checked]:border-neutral-900 has-[:checked]:ring-1 has-[:checked]:ring-neutral-900 has-[:focus-visible]:ring-2"
                  >
                    <input type="radio" name="room" value={r} checked={room === r} onChange={() => setRoom(r)} className="sr-only" />
                    <span className="block text-sm">{ROOM_LABELS[r]}</span>
                    <span className="block font-semibold">{formatEur(retreat.prices[r])} each</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <label className="block font-medium">
              People
              <select value={guests} onChange={(e) => setGuests(Number(e.target.value))} className={FIELD}>
                {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
            <label className="block font-medium">
              Name
              <input required maxLength={100} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} className={FIELD} />
            </label>
            <label className="block font-medium">
              Email
              <input required type="email" maxLength={200} autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className={FIELD} />
            </label>
            <label className="block font-medium">
              WhatsApp (optional)
              <input type="tel" maxLength={40} autoComplete="tel" placeholder="+351…" value={whatsapp} onChange={(e) => setWhatsapp(e.target.value)} className={FIELD} />
            </label>
            <label className="block font-medium">
              Anything we should know? (optional)
              <textarea rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} className={FIELD} />
            </label>

            <p className="flex items-baseline justify-between border-t border-neutral-200 pt-4">
              <span>Total, once confirmed</span>
              <span className="font-display text-2xl font-bold">{formatEur(total)}</span>
            </p>

            {error && (
              <div ref={errorRef} role="alert" className="rounded-lg bg-amber-50 p-4 text-amber-950">
                <p>We couldn't save this here. Send it by email instead: your details are already filled in, and we'll confirm by reply.</p>
                <a href={mailto} className="mt-3 inline-block rounded-full bg-neutral-900 px-5 py-2.5 font-medium text-white hover:bg-neutral-700">
                  Reserve by email
                </a>
              </div>
            )}

            <button type="submit" disabled={sending} className="w-full rounded-full bg-neutral-900 px-6 py-3 font-medium text-white hover:bg-neutral-700 disabled:opacity-60">
              {sending ? "Reserving…" : "Reserve"}
            </button>
            <p className="text-sm text-neutral-600">
              We use your details only to organise this retreat. See our <a href="/privacy-policy" target="_blank" className="underline">privacy policy</a>.
            </p>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
