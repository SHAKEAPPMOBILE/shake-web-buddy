import { useEffect, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { Check } from "lucide-react";
import { RETREATS, ROOM_LABELS, type Retreat, type RetreatRoom, type RetreatVenue } from "@/data/retreats";
import { RetreatPaidDialog } from "@/components/RetreatPaidDialog";
import { ReserveRetreatDialog } from "@/components/ReserveRetreatDialog";
import { useScrollNudge } from "@/hooks/useScrollNudge";
import { formatEur } from "@/lib/formatEur";
import logoShake from "@/assets/shake-logo-new.png";

const FAQ = [
  {
    q: "Do I pay now?",
    a: "Yes, by card on Stripe's secure page. Your spot is confirmed as soon as the payment goes through.",
  },
  {
    q: "What if not enough people join?",
    a: "Each retreat needs about 10 people to go ahead. If a retreat doesn't go ahead, we refund you in full.",
  },
  {
    q: "Can I come on my own?",
    a: "Yes, most of the point is meeting people. In a shared room we'll pair you with someone, or you can take a private room.",
  },
  {
    q: "What will we do all day?",
    a: "We're planning yoga, time to work together, workshops and shared meals, with plenty of it optional. We'll email you the full programme before the retreat.",
  },
];

export default function Retreats() {
  const { slug } = useParams<{ slug?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const paidSession = searchParams.get("paid");
  const scrollRef = useRef<HTMLElement>(null);
  useScrollNudge(scrollRef);
  const [booking, setBooking] = useState<{ retreat: Retreat; room: RetreatRoom } | null>(null);

  useEffect(() => {
    const previous = document.title;
    document.title = "Retreats 2027 | SHAKE";
    return () => { document.title = previous; };
  }, []);

  const scrollTo = (id: string) => document.getElementById(id)?.scrollIntoView({ block: "start" });

  // /retreats/koh-lanta opens the page at that retreat, so each post can link to its own.
  useEffect(() => {
    if (!slug || !RETREATS.some((r) => r.slug === slug)) return;
    // After useScrollNudge's frame, which would otherwise cancel this scroll.
    const timer = setTimeout(() => document.getElementById(slug)?.scrollIntoView({ block: "start", behavior: "instant" }), 50);
    return () => clearTimeout(timer);
  }, [slug]);

  return (
    <div className="h-[100dvh] bg-background flex flex-col overflow-hidden safe-area-top">
      <main ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto motion-safe:scroll-smooth">
        {/* Fills exactly one screen, so all three retreats are visible without scrolling. The pictures take whatever height is left. */}
        <div className="mx-auto max-w-6xl px-5 sm:px-8 h-full min-h-[540px] max-h-[800px] flex flex-col pt-4 pb-5">
          <header>
            <Link to="/" className="inline-flex items-center gap-2 rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-foreground">
              <img src={logoShake} alt="" className="h-8 w-auto" />
              <span className="font-display text-lg font-bold text-foreground">shake social</span>
            </Link>
          </header>

          <h1 className="mt-4 sm:mt-5 font-display font-bold text-foreground text-3xl sm:text-4xl lg:text-5xl leading-[1.04] tracking-tight text-balance">
            Bring your laptop. Leave with friends.
          </h1>
          <p className="mt-2 text-muted-foreground leading-snug">
            Small retreats for digital nomads, founders and creatives in spring 2027. Book your spot online.
          </p>

          <ul className="mt-4 sm:mt-5 flex-1 min-h-0 grid grid-rows-3 sm:grid-rows-1 sm:grid-cols-3 gap-3 sm:gap-6">
            {RETREATS.map((r) => (
              <li key={r.slug} className="min-h-0">
                <button
                  type="button"
                  onClick={() => scrollTo(r.slug)}
                  className="h-full w-full flex sm:flex-col items-center sm:items-stretch gap-4 sm:gap-3 text-left rounded-lg focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-4 focus-visible:outline-foreground"
                >
                  <span className="relative block h-full w-28 shrink-0 sm:h-auto sm:w-full sm:flex-1 sm:min-h-0 overflow-hidden rounded-t-full">
                    <img src={`/images/retreats/${r.slug}-tall.webp`} alt="" className="absolute inset-0 h-full w-full object-cover object-[50%_88%]" />
                  </span>
                  <span className="block">
                    <span className="block font-display text-lg lg:text-xl font-bold leading-tight text-foreground">{r.place}, {r.country}</span>
                    <span className="block text-muted-foreground">{r.dates}</span>
                    <span className="block text-foreground">From {formatEur(r.prices.shared)} per person</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>

        <div className="mt-6 sm:mt-10 flex flex-col gap-16 sm:gap-24">
          {RETREATS.map((r) => (
            <RetreatSection key={r.slug} retreat={r} onReserve={(room) => setBooking({ retreat: r, room })} />
          ))}
        </div>

        <section className="mx-auto max-w-6xl px-5 sm:px-8 mt-20 sm:mt-28">
          <h2 className="font-display text-3xl sm:text-4xl font-bold text-foreground">Before you book</h2>
          <dl className="mt-8 grid gap-x-12 gap-y-8 sm:grid-cols-2">
            {FAQ.map((f) => (
              <div key={f.q}>
                <dt className="text-lg font-semibold text-foreground">{f.q}</dt>
                <dd className="mt-1.5 max-w-prose leading-relaxed text-muted-foreground">{f.a}</dd>
              </div>
            ))}
          </dl>
        </section>

        <footer className="mx-auto max-w-6xl px-5 sm:px-8 mt-20 pb-[calc(env(safe-area-inset-bottom,0px)+3rem)] flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted-foreground">
          <a href="mailto:contact@shakeapp.today" className="underline hover:text-foreground">contact@shakeapp.today</a>
          <Link to="/terms-of-service" className="underline hover:text-foreground">Terms</Link>
          <Link to="/privacy-policy" className="underline hover:text-foreground">Privacy policy</Link>
        </footer>
      </main>

      {paidSession && <RetreatPaidDialog sessionId={paidSession} onClose={() => setSearchParams({}, { replace: true })} />}
      {booking && (
        <ReserveRetreatDialog retreat={booking.retreat} initialRoom={booking.room} onClose={() => setBooking(null)} />
      )}
    </div>
  );
}

function RetreatSection({ retreat: r, onReserve }: { retreat: Retreat; onReserve: (room: RetreatRoom) => void }) {
  return (
    // Dark text on the tint in both themes: the tint is always light.
    <section id={r.slug} aria-labelledby={`${r.slug}-title`} className="text-neutral-900" style={{ background: r.tint }}>
      <div className="mx-auto max-w-6xl px-5 sm:px-8 pt-5 sm:pt-8">
        <div className="grid grid-cols-2 gap-2 sm:gap-3 sm:grid-cols-3 sm:grid-rows-2">
          {r.photos.map((p, i) => (
            <img
              key={p.src}
              src={p.src}
              alt={p.alt}
              loading="lazy"
              className={`w-full h-full aspect-[3/2] object-cover rounded-lg ${i === 0 ? "col-span-2 sm:row-span-2" : ""}`}
            />
          ))}
        </div>
        <p className="mt-2 text-xs text-neutral-700">
          Photos of the area, cropped:{" "}
          {r.photos.map((p, i) => (
            <span key={p.src}>
              {i > 0 && ", "}
              <a href={p.credit.source} target="_blank" rel="noopener noreferrer" className="underline">{p.credit.author}</a>{" ("}
              <a href={p.credit.licenseUrl} target="_blank" rel="noopener noreferrer" className="underline">{p.credit.license}</a>)
            </span>
          ))}
        </p>
      </div>
      <div className="mx-auto max-w-6xl px-5 sm:px-8 py-10 sm:py-14 grid gap-10 lg:grid-cols-[1fr_360px] lg:gap-16">
        <div>
          <h2 id={`${r.slug}-title`} className="font-display text-4xl sm:text-5xl font-bold tracking-tight">{r.place}</h2>
          <p className="mt-2 text-lg">{r.region}</p>
          <p className="mt-5 max-w-prose text-lg leading-relaxed">{r.summary}</p>

          <div className="mt-8 grid gap-8 sm:grid-cols-2">
            <div>
              <h3 className="font-semibold">Included</h3>
              <ul className="mt-2 space-y-2">
                {r.included.map((item) => (
                  <li key={item} className="flex gap-2 leading-snug">
                    <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                    {item}
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h3 className="font-semibold">Not included</h3>
              <ul className="mt-2 space-y-2 leading-snug">
                {r.notIncluded.map((item) => <li key={item}>{item}</li>)}
              </ul>
              <h3 className="mt-6 font-semibold">Getting there</h3>
              <p className="mt-2 leading-snug">{r.gettingThere}</p>
            </div>
          </div>
        </div>

        <div className="self-start bg-white rounded-2xl p-6">
          <p className="font-display text-2xl font-bold">{r.dates}</p>
          <p className="mt-1 text-neutral-600">{r.nights} nights, around 10–16 people. We're finalising these dates with the venue.</p>
          <div className="mt-5 divide-y divide-neutral-200 border-y border-neutral-200">
            {(Object.keys(ROOM_LABELS) as RetreatRoom[]).map((room) => (
              <div key={room} className="flex items-center justify-between gap-4 py-3.5">
                <div>
                  <p>{ROOM_LABELS[room]}</p>
                  <p className="font-display text-2xl font-bold">{formatEur(r.prices[room])}</p>
                </div>
                <button
                  type="button"
                  onClick={() => onReserve(room)}
                  aria-label={`Book a ${ROOM_LABELS[room].toLowerCase()} in ${r.place}`}
                  className="rounded-full bg-neutral-900 px-6 py-2.5 font-medium text-white hover:bg-neutral-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900"
                >
                  Book
                </button>
              </div>
            ))}
          </div>
          <p className="mt-4 text-sm text-neutral-600">Price per person for the whole stay.</p>
        </div>
      </div>

      <div className="mx-auto max-w-6xl px-5 sm:px-8 pb-10 sm:pb-14 grid gap-8 lg:grid-cols-2 lg:gap-16">
        <div>
          <h3 className="font-display text-2xl sm:text-3xl font-bold tracking-tight">Where we plan to stay: {r.venue.name}</h3>
          <p className="mt-3 max-w-prose text-lg leading-relaxed">{r.venue.about}</p>
          <ul className="mt-4 space-y-2">
            {r.venue.facts.map((fact) => (
              <li key={fact} className="flex gap-2 leading-snug">
                <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                {fact}
              </li>
            ))}
          </ul>
          <a href={r.venue.website} target="_blank" rel="noopener noreferrer" className="mt-5 inline-block font-medium underline underline-offset-4">
            Visit the {r.venue.name} website
          </a>
        </div>
        <VenueMedia venue={r.venue} />
      </div>
    </section>
  );
}

function VenueMedia({ venue }: { venue: RetreatVenue }) {
  if (venue.media.kind === "youtube") {
    return (
      <iframe
        src={`https://www.youtube-nocookie.com/embed/${venue.media.id}?rel=0`}
        title={`Video tour of ${venue.name}`}
        loading="lazy"
        allow="encrypted-media; picture-in-picture; fullscreen"
        allowFullScreen
        referrerPolicy="strict-origin-when-cross-origin"
        className="w-full aspect-video self-start rounded-lg border-0 bg-black"
      />
    );
  }
  return (
    <iframe
      src={`https://www.instagram.com/${venue.media.handle}/embed/`}
      title={`Photos from ${venue.name} on Instagram`}
      loading="lazy"
      className="w-full h-[470px] sm:h-[600px] rounded-lg border-0 bg-white"
    />
  );
}
