import { parseJsonLd } from "./event-sources.ts";
import { fetchPage } from "./safe-fetch.ts";

// Free ways to find what is on in a city: Luma's public discover feed (by coordinates) and Meetup's public search
// pages (read through the same structured-data parser the Import events feature uses). No paid search involved.

export interface FreeEvent {
  title: string;
  description: string | null;
  venue: string | null;
  address: string | null;
  starts: Date;
  url: string;
  image: string | null;
  source: "luma" | "meetup" | "eventbrite" | "ticketmaster" | "bol" | "venue" | "opendata";
  /** The interest whose search found it (null for the general city feed). */
  tag: string | null;
  /** How many people are already going, where the source says (Luma). The "trending" signal. */
  popularity?: number;
  /** Words that describe the kind of event when its title does not ("live music concert"): used only for matching and category. */
  hint?: string;
  /** Eventbrite's list pages give the day only; the time is read from the event's own page after the pick. */
  needsTime?: boolean;
}

/** A small shared cache the caller can provide (see discover-events); Eventbrite is fetched once per city for everyone. */
export interface FreeCache {
  get(key: string): Promise<{ body: unknown; ageMs: number } | null>;
  set(key: string, body: unknown): Promise<void>;
}

/** Cached list: fresh copy if there is one; otherwise fetch live; if the live fetch gives nothing (blocked), fall back to the old copy. */
export async function cachedEvents(cache: FreeCache | undefined, key: string, ttlMs: number, live: () => Promise<FreeEvent[]>): Promise<FreeEvent[]> {
  const revive = (b: unknown) => ((b as (Omit<FreeEvent, "starts"> & { starts: string })[]) ?? []).map((e) => ({ ...e, starts: new Date(e.starts) })).filter((e) => !isNaN(e.starts.getTime()));
  let hit: { body: unknown; ageMs: number } | null = null;
  try { hit = cache ? await cache.get(key) : null; } catch { /* no cache: fetch live */ }
  if (hit && hit.ageMs < ttlMs) return revive(hit.body);
  const fresh = await live().catch(() => [] as FreeEvent[]);
  if (fresh.length > 0) { try { await cache?.set(key, fresh); } catch { /* ignore */ } return fresh; }
  return hit ? revive(hit.body) : [];
}

const UA = "SHAKE-EventCheck/1.0 (+https://www.shakeapp.today)";
const MAX_KM = 80;

const rad = (d: number) => (d * Math.PI) / 180;
export function distanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}

const clean = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const s = v.replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : null;
};
/** Descriptions arrive with markdown marks (**bold**, # headings); show them as plain text. */
const plain = (v: unknown, max: number): string | null => {
  const s = clean(v, max * 2);
  return s ? s.replace(/[*_`#>]+/g, "").replace(/\s+/g, " ").trim().slice(0, max) || null : null;
};
const https = (u: unknown): string | null => {
  if (typeof u !== "string") return null;
  try { const x = new URL(u); return x.protocol === "https:" && u.length <= 600 ? x.toString() : null; } catch { return null; }
};

const US_STATES: Record<string, string> = { alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA", colorado: "CO", connecticut: "CT", delaware: "DE", florida: "FL", georgia: "GA", hawaii: "HI", idaho: "ID", illinois: "IL", indiana: "IN", iowa: "IA", kansas: "KS", kentucky: "KY", louisiana: "LA", maine: "ME", maryland: "MD", massachusetts: "MA", michigan: "MI", minnesota: "MN", mississippi: "MS", missouri: "MO", montana: "MT", nebraska: "NE", nevada: "NV", "new hampshire": "NH", "new jersey": "NJ", "new mexico": "NM", "new york": "NY", "north carolina": "NC", "north dakota": "ND", ohio: "OH", oklahoma: "OK", oregon: "OR", pennsylvania: "PA", "rhode island": "RI", "south carolina": "SC", "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT", vermont: "VT", virginia: "VA", washington: "WA", "west virginia": "WV", wisconsin: "WI", wyoming: "WY", "district of columbia": "DC" };
const CA_PROVINCES: Record<string, string> = { alberta: "AB", "british columbia": "BC", manitoba: "MB", "new brunswick": "NB", "newfoundland and labrador": "NL", "nova scotia": "NS", ontario: "ON", "prince edward island": "PE", quebec: "QC", "québec": "QC", saskatchewan: "SK" };

/** The city as Meetup wants it written: country code, and for the US and Canada the state, plus the city's own local name
 *  (so "Panama City" cannot be read as Panama City, Florida). Looked up with Photon (free, no key), biased to the coordinates. */
/** Open-Meteo's free geocoder: Photon refuses the server's address (403), this one does not. Picks the match nearest to the given point. */
async function openMeteoCity(city: string, lat?: number, lng?: number): Promise<{ name: string; cc: string; country: string; state: string; lat: number; lng: number } | null> {
  try {
    const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=8&language=en&format=json`, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(6000) });
    if (!res.ok) return null;
    const list = ((await res.json())?.results ?? []) as { name?: string; country_code?: string; country?: string; admin1?: string; latitude?: number; longitude?: number; feature_code?: string }[];
    const ok = list.filter((r) => r.name && r.country_code && typeof r.latitude === "number" && typeof r.longitude === "number" && /^PPL/.test(r.feature_code ?? "PPL"));
    if (!ok.length) return null;
    const best = lat != null && lng != null ? ok.sort((a, b) => distanceKm(lat, lng, a.latitude!, a.longitude!) - distanceKm(lat, lng, b.latitude!, b.longitude!))[0] : ok[0];
    if (lat != null && lng != null && distanceKm(lat, lng, best.latitude!, best.longitude!) > 60) return null; // a same-named city somewhere else
    return { name: clean(best.name, 80) ?? "", cc: best.country_code!.toLowerCase(), country: clean(best.country, 60) ?? "", state: (best.admin1 ?? "").toLowerCase(), lat: best.latitude!, lng: best.longitude! };
  } catch { return null; }
}

export async function meetupPlace(city: string, lat: number, lng: number): Promise<string | null> {
  try {
    const u = `https://photon.komoot.io/api/?q=${encodeURIComponent(city)}&lat=${lat}&lon=${lng}&limit=1&osm_tag=place:city`;
    let p: { countrycode?: string; name?: string; state?: string } | null = null;
    const res = await fetch(u, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(6000) }).catch(() => null);
    if (res?.ok) p = (await res.json().catch(() => null))?.features?.[0]?.properties ?? null;
    if (!p) { const m = await openMeteoCity(city, lat, lng); if (m) p = { countrycode: m.cc, name: m.name, state: m.state }; }
    const cc = typeof p?.countrycode === "string" ? p.countrycode.toLowerCase() : null;
    const name = clean(p?.name, 80);
    if (!cc || !name) return null;
    const state = typeof p?.state === "string" ? p.state.toLowerCase() : "";
    if (cc === "us" && US_STATES[state]) return `us--${US_STATES[state]}--${name}`;
    if (cc === "ca" && CA_PROVINCES[state]) return `ca--${CA_PROVINCES[state]}--${name}`;
    return `${cc}--${name}`;
  } catch { return null; }
}

export async function geocodeCity(city: string): Promise<{ lat: number; lng: number } | null> {
  try {
    const res = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(city)}&limit=1`, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(6000) }).catch(() => null);
    const c = res?.ok ? (await res.json().catch(() => null))?.features?.[0]?.geometry?.coordinates : null;
    if (Array.isArray(c) && typeof c[0] === "number") return { lat: c[1], lng: c[0] };
    const m = await openMeteoCity(city);
    return m ? { lat: m.lat, lng: m.lng } : null;
  } catch { return null; }
}

/** Luma's discover feed around a point. */
export async function lumaEvents(lat: number, lng: number, from: Date, to: Date): Promise<FreeEvent[]> {
  try {
    const out: FreeEvent[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 2; page++) {
      const url = `https://api.lu.ma/discover/get-paginated-events?latitude=${lat}&longitude=${lng}&pagination_limit=50${cursor ? `&pagination_cursor=${encodeURIComponent(cursor)}` : ""}`;
      const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(10000) });
      if (!res.ok) break;
      const j = await res.json();
      for (const entry of j?.entries ?? []) {
        const e = entry?.event;
        if (!e || e.visibility !== "public" || e.location_type === "online") continue;
        const title = clean(e.name, 200);
        const slug = typeof e.url === "string" && /^[\w-]{3,40}$/.test(e.url) ? e.url : null;
        const starts = new Date(e.start_at);
        if (!title || !slug || isNaN(starts.getTime()) || starts < from || starts > to) continue;
        const c = e.coordinate;
        if (c && typeof c.latitude === "number" && distanceKm(lat, lng, c.latitude, c.longitude) > MAX_KM) continue;
        const geo = e.geo_address_info ?? {};
        out.push({
          title, description: null, venue: clean(geo.address, 200), address: clean(geo.full_address, 300),
          starts, url: `https://luma.com/${slug}`, image: https(e.cover_url), source: "luma", tag: null,
          popularity: typeof entry.guest_count === "number" ? entry.guest_count : 0,
        });
      }
      if (!j?.has_more || !j?.next_cursor) break;
      cursor = j.next_cursor;
    }
    return out;
  } catch { return []; }
}

/** Meetup's public search for one interest, around a point. */
export async function meetupEvents(place: string, lat: number, lng: number, keyword: string, tz: string, from: Date, to: Date, cityNames: string[] = []): Promise<FreeEvent[]> {
  const url = `https://www.meetup.com/find/?source=EVENTS&keywords=${encodeURIComponent(keyword)}&location=${encodeURIComponent(place)}&lat=${lat}&lon=${lng}`;
  const page = await fetchPage(url, 10000);
  if (!page.ok) return [];
  const horizon = Math.ceil((to.getTime() - from.getTime()) / 86400000) + 1;
  const out: FreeEvent[] = [];
  for (const e of parseJsonLd(page.html, page.finalUrl, { tz, now: from, horizonDays: horizon })) {
    if (e.start < from || e.start > to || !e.url || !/^https:\/\/www\.meetup\.com\//.test(e.url)) continue;
    if (!e.venue && !e.address) continue; // online-only: no place to go to
    if (e.lat != null && e.lng != null) {
      if (distanceKm(lat, lng, e.lat, e.lng) > MAX_KM) continue;
    } else {
      // Interest searches return whole-country results, and most carry no coordinates: then the place must name this city.
      const where = ` ${norm(`${e.venue ?? ""} ${e.address ?? ""}`)} `;
      // A same-named city in another country ("Panama City, Florida"): a US address when the search is not in the US.
      const cc = place.split("--")[0];
      const addr = e.address ?? "";
      const states = Object.values(US_STATES).filter((x) => x.toLowerCase() !== cc).join("|"); // not the searched country's own code (Panama's "PA")
      if (cc !== "us" && (/\b[A-Z]{2} \d{5}\b/.test(addr) || new RegExp(`,\\s*(${states})\\b`).test(addr) || /\b(florida|usa|united states)\b/i.test(addr))) continue;
      const names = cityNames.filter((n) => n.length >= 3);
      if (names.length && !names.some((n) => where.includes(` ${n} `) || where.includes(n))) continue;
    }
    out.push({
      title: e.title.slice(0, 200), description: plain(e.description, 600), venue: clean(e.venue, 200), address: clean(e.address, 300),
      starts: e.start, url: e.url, image: https(e.image), source: "meetup", tag: keyword || null,
    });
  }
  return out;
}

/** Ticketmaster's official Discovery API (free key): concerts, sports and theatre around a point. Not every country is covered. */
export async function ticketmasterEvents(lat: number, lng: number, from: Date, to: Date): Promise<FreeEvent[]> {
  const key = Deno.env.get("TICKETMASTER_API_KEY");
  if (!key) return [];
  try {
    const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
    const url = `https://app.ticketmaster.com/discovery/v2/events.json?apikey=${encodeURIComponent(key)}&latlong=${lat},${lng}&radius=60&unit=km&startDateTime=${iso(from)}&endDateTime=${iso(to)}&size=100&sort=relevance,desc&includeTBA=no&includeTBD=no`;
    const res = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) return [];
    const events = (await res.json())?._embedded?.events ?? [];
    const HINT: Record<string, string> = { Music: "live music concert", "Arts & Theatre": "art theatre show", Sports: "sports game", Film: "film cinema" };
    const seen = new Set<string>();
    const out: FreeEvent[] = [];
    for (const e of events) {
      const title = clean(e?.name, 200);
      const dt = e?.dates?.start?.dateTime;
      const url = https(e?.url);
      const starts = new Date(dt);
      if (!title || !url || typeof dt !== "string" || e?.dates?.start?.timeTBA || isNaN(starts.getTime()) || starts < from || starts > to) continue;
      const nameKey = norm(title); // a long run of the same show: keep its first date only
      if (seen.has(nameKey)) continue;
      seen.add(nameKey);
      const v = e?._embedded?.venues?.[0];
      const vlat = Number(v?.location?.latitude), vlng = Number(v?.location?.longitude);
      if (Number.isFinite(vlat) && Number.isFinite(vlng) && distanceKm(lat, lng, vlat, vlng) > MAX_KM) continue;
      const imgs = ((e?.images ?? []) as { url?: string; width?: number; ratio?: string }[]).filter((i) => i.url);
      const img = imgs.filter((i) => i.ratio === "16_9" && (i.width ?? 0) >= 640).sort((a, b) => (a.width ?? 0) - (b.width ?? 0))[0] ?? imgs.sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0];
      const cls = e?.classifications?.[0];
      const segment = cls?.segment?.name as string | undefined;
      // The genre ("Hip-Hop/Rap", "Latin", "Rock") is what lets a concert be matched to someone's tastes.
      const genres = [cls?.genre?.name, cls?.subGenre?.name].filter((g): g is string => typeof g === "string" && g !== "Undefined" && g !== "Other");
      out.push({
        title, description: plain(e?.info ?? e?.pleaseNote, 600), venue: clean(v?.name, 200),
        address: clean([v?.address?.line1, v?.city?.name].filter(Boolean).join(", "), 300),
        starts, url, image: https(img?.url), source: "ticketmaster", tag: null, hint: [(segment && HINT[segment]) || "", ...genres].filter(Boolean).join(" ") || undefined,
      });
    }
    return out;
  } catch { return []; }
}

/** Bol.pt (Portugal's big ticket seller): its category pages carry every event as structured data, with the place and price. Free, no key. */
const BOL_PAGES: { path: string; hint: string }[] = [
  { path: "musica_festivais", hint: "live music concert festival" },
  { path: "teatro_arte", hint: "art theatre show" },
  { path: "desporto_aventura", hint: "sports adventure outdoors" },
  { path: "familia", hint: "family kids" },
];
export async function bolEvents(lat: number, lng: number, from: Date, to: Date): Promise<FreeEvent[]> {
  if (lat < 36.8 || lat > 42.2 || lng < -9.7 || lng > -6.1) return []; // Portugal only
  const pages = await Promise.all(BOL_PAGES.map(async (p) => ({ p, page: await fetchPage(`https://www.bol.pt/${p.path}`, 10000).catch(() => null) })));
  const seen = new Set<string>();
  const out: FreeEvent[] = [];
  for (const { p, page } of pages) {
    if (!page || !page.ok) continue;
    for (const m of page.html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
      let d: unknown;
      try { d = JSON.parse(m[1]); } catch { continue; }
      // deno-lint-ignore no-explicit-any
      for (const e of (Array.isArray(d) ? d : [d]) as any[]) {
        if (e?.["@type"] !== "Event") continue;
        const title = clean(e?.name, 200);
        const url = https(e?.url);
        // Portuguese local time with no zone: read it as Lisbon time (UTC+0 in winter, +1 in summer).
        const raw = typeof e?.startDate === "string" ? e.startDate.slice(0, 19) : "";
        if (!title || !url || seen.has(url) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(raw)) continue;
        const g = e?.location?.geo;
        const elat = Number(g?.latitude), elng = Number(g?.longitude);
        if (!Number.isFinite(elat) || !Number.isFinite(elng) || distanceKm(lat, lng, elat, elng) > MAX_KM) continue;
        const starts = lisbonLocalToDate(raw);
        if (!starts || starts < from || starts > to) continue; // a season-long run: only when its first date falls in the window
        seen.add(url);
        const a = e?.location?.address ?? {};
        out.push({
          title, description: null, venue: clean(e?.location?.name, 200),
          address: clean([a.streetAddress, a.addressLocality].filter(Boolean).join(", "), 300),
          starts, url, image: https(e?.image), source: "bol", tag: null, hint: p.hint,
        });
      }
    }
  }
  return out;
}

/** "2026-11-26T21:00:00" as Europe/Lisbon wall-clock time to a real instant. */
function lisbonLocalToDate(local: string): Date | null {
  const asUtc = new Date(`${local}Z`);
  if (isNaN(asUtc.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Lisbon", hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(asUtc);
  const g = (t: string) => Number(parts.find((x) => x.type === t)?.value);
  const shown = Date.UTC(g("year"), g("month") - 1, g("day"), g("hour") % 24, g("minute"), g("second"));
  return new Date(asUtc.getTime() - (shown - asUtc.getTime()));
}

/** The ways Eventbrite might write this city in its page addresses (country--city, or state--city in the US), best guess first. */
export async function eventbriteSlugs(city: string, lat: number, lng: number): Promise<string[]> {
  const slug = (x: string) => encodeURIComponent(x.toLowerCase().replace(/['’.]/g, "").trim().replace(/\s+/g, "-"));
  const out: string[] = [];
  for (const lang of ["", "&lang=en"]) {
    try {
      const u = `https://photon.komoot.io/api/?q=${encodeURIComponent(city)}&lat=${lat}&lon=${lng}&limit=1&osm_tag=place:city${lang}`;
      const res = await fetch(u, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(6000) });
      if (!res.ok) continue;
      const p = (await res.json())?.features?.[0]?.properties;
      const name = clean(p?.name, 80);
      const country = clean(p?.country, 60);
      if (!name) continue;
      const cc = typeof p?.countrycode === "string" ? p.countrycode.toLowerCase() : "";
      const state = typeof p?.state === "string" ? p.state.toLowerCase() : "";
      const s = cc === "us" && US_STATES[state] ? `${US_STATES[state].toLowerCase()}--${slug(name)}` : country ? `${slug(country)}--${slug(name)}` : null;
      if (s && !out.includes(s)) out.push(s);
    } catch { /* next */ }
  }
  if (!out.length) {
    const m = await openMeteoCity(city, lat, lng);
    if (m) { const s = m.cc === "us" && US_STATES[m.state] ? `${US_STATES[m.state].toLowerCase()}--${slug(m.name)}` : m.country ? `${slug(m.country)}--${slug(m.name)}` : null; if (s) out.push(s); }
  }
  return out;
}

/** Eventbrite's public "this week" listing for a city (structured data on the page; day only, the time comes later). */
export async function eventbriteEvents(slugs: string[], lat: number, lng: number, from: Date, to: Date): Promise<FreeEvent[]> {
  for (const slug of slugs.slice(0, 2)) {
    const out: FreeEvent[] = [];
    for (const pageNo of [1, 2]) {
      const page = await fetchPage(`https://www.eventbrite.com/d/${slug}/events--this-week/${pageNo > 1 ? `?page=${pageNo}` : ""}`, 10000).catch(() => null);
      if (!page || !page.ok) break;
      let found = 0;
      for (const m of page.html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
        let d: unknown;
        try { d = JSON.parse(m[1]); } catch { continue; }
        // deno-lint-ignore no-explicit-any
        for (const it of ((d as any)?.itemListElement ?? []) as any[]) {
          const e = it?.item ?? it;
          const title = clean(e?.name, 200);
          const url = https(e?.url)?.split("?")[0] ?? null;
          const day = typeof e?.startDate === "string" ? e.startDate.slice(0, 10) : "";
          const g = e?.location?.geo;
          const elat = Number(g?.latitude), elng = Number(g?.longitude);
          if (!title || !url || !/^https:\/\/www\.eventbrite\.[a-z.]+\/e\//.test(url) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
          if (e?.eventAttendanceMode?.includes?.("Online") || e?.location?.["@type"] === "VirtualLocation") continue;
          // Needs a known place inside the city's range: a wrong guess at the page address must not slip other cities in.
          if (!Number.isFinite(elat) || !Number.isFinite(elng) || distanceKm(lat, lng, elat, elng) > MAX_KM) continue;
          const dayStart = new Date(`${day}T12:00:00Z`);
          if (dayStart.getTime() < from.getTime() - 36 * 3600_000 || dayStart > to) continue;
          found++;
          const a = e?.location?.address ?? {};
          out.push({
            title, description: plain(e?.description, 600), venue: clean(e?.location?.name, 200),
            address: clean([a.streetAddress, a.addressLocality].filter(Boolean).join(", "), 300),
            starts: dayStart, url, image: https(e?.image), source: "eventbrite", tag: null, needsTime: true,
          });
        }
      }
      if (!found) break;
    }
    if (out.length) return out; // this address worked
  }
  return [];
}

/** Eventbrite's own search for one interest ("salsa", "jazz") in the city. A keyword it has nothing for comes back as the city's
 *  general list, so only events that really mention the keyword are kept. Its list pages give the day only (time is read later). */
export async function eventbriteInterestEvents(slugs: string[], keywords: string[], lat: number, lng: number, from: Date, to: Date): Promise<FreeEvent[]> {
  const out: FreeEvent[] = [];
  let slug: string | null = null;
  for (const kw of keywords.slice(0, 3)) {
    const k = norm(kw).replace(/ /g, "-");
    if (!k) continue;
    const tryOrder = slug ? [slug] : slugs.slice(0, 2);
    for (const sl of tryOrder) {
      const page = await fetchPage(`https://www.eventbrite.com/d/${sl}/${k}/`, 10000).catch(() => null);
      if (!page || !page.ok) continue; // 404 / blocked: try the next address
      slug = sl;
      const words = norm(kw).split(" ").filter((w) => w.length >= 3);
      for (const m of page.html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
        let d: unknown;
        try { d = JSON.parse(m[1]); } catch { continue; }
        // deno-lint-ignore no-explicit-any
        for (const it of ((d as any)?.itemListElement ?? []) as any[]) {
          const e = it?.item ?? it;
          const title = clean(e?.name, 200);
          const url = https(e?.url)?.split("?")[0] ?? null;
          const day = typeof e?.startDate === "string" ? e.startDate.slice(0, 10) : "";
          const g = e?.location?.geo;
          const elat = Number(g?.latitude), elng = Number(g?.longitude);
          if (!title || !url || !/^https:\/\/www\.eventbrite\.[a-z.]+\/e\//.test(url) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
          if (e?.eventAttendanceMode?.includes?.("Online") || e?.location?.["@type"] === "VirtualLocation") continue;
          if (!Number.isFinite(elat) || !Number.isFinite(elng) || distanceKm(lat, lng, elat, elng) > MAX_KM) continue;
          const text = ` ${norm(`${title} ${plain(e?.description, 600) ?? ""}`)} `;
          if (words.length && !words.every((w) => text.includes(w))) continue; // the keyword is not about this event
          const dayStart = new Date(`${day}T12:00:00Z`);
          if (dayStart.getTime() < from.getTime() - 36 * 3600_000 || dayStart > to) continue;
          const a = e?.location?.address ?? {};
          out.push({
            title, description: plain(e?.description, 600), venue: clean(e?.location?.name, 200),
            address: clean([a.streetAddress, a.addressLocality].filter(Boolean).join(", "), 300),
            starts: dayStart, url, image: https(e?.image), source: "eventbrite", tag: kw, needsTime: true,
          });
        }
      }
      break;
    }
    await new Promise((r) => setTimeout(r, 700)); // be gentle: Eventbrite rate-limits quick bursts
  }
  return out;
}

/** Reads each picked Eventbrite event's real start time from its own page; an event whose time can't be read is left out. */
export async function addEventbriteTimes(picked: FreeEvent[], now: Date): Promise<FreeEvent[]> {
  const done = await Promise.all(picked.map(async (e) => {
    if (!e.needsTime) return e;
    try {
      const page = await fetchPage(e.url, 8000);
      if (!page.ok) return null;
      const m = page.html.match(/"startDate":"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2}))"/);
      const starts = m ? new Date(m[1]) : null;
      if (!starts || isNaN(starts.getTime()) || starts < now) return null;
      return { ...e, starts, needsTime: false };
    } catch { return null; }
  }));
  return done.filter((e): e is FreeEvent => !!e);
}

const norm = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

const CATEGORY_BY_INTEREST: Record<string, string> = {};
const add = (cat: string, list: string[]) => list.forEach((i) => (CATEGORY_BY_INTEREST[norm(i)] = cat));
add("music", ["Rock", "Hip-Hop", "Electronic", "Jazz", "Latin", "Pop", "Indie", "Classical", "Live Music", "Concerts", "Festivals", "Podcasts"]);
add("food", ["Food", "Cooking", "Wine", "Coffee", "Brunch", "Cocktails", "Vegan", "Street Food", "Fine Dining", "Sushi", "BBQ", "Baking"]);
add("nightlife", ["Parties", "Bars", "Beach", "Clubbing", "Karaoke", "Rooftop", "Dancing"]);
add("outdoors", ["Travel", "Outdoors", "Hiking", "Surf", "Adventure", "Climbing", "Cycling", "Running"]);
add("art", ["Art", "Photography", "Film", "Books", "Design", "Writing", "Reading"]);
add("tech", ["Tech", "Gaming", "Science", "AI", "Startups", "Crypto", "Finance"]);
add("wellness", ["Yoga", "Fitness", "Meditation", "Mental Health", "Nutrition", "Gym", "Wellness", "Sleep", "Mindfulness"]);

const CATEGORY_BY_WORD: [RegExp, string][] = [
  [/\b(?:concert|live music|dj|djs|band|jazz|salsa|bachata|festival|orchestra|choir|gig|recital|singer|karaoke night|sinfon|musica|music)/, "music"],
  [/\b(?:yoga|meditat|mindful|wellness|breathwork|sound bath|retreat|pilates|fitness|wellbeing|well being|bem estar|sauna|ice bath)/, "wellness"],
  [/\b(?:startups?|founders?|tech|ai|a i|gpt|llm|claude|chatgpt|developers?|devs?|hackathons?|hack|crypto|web3|blockchain|data|software|coding|code|program(?:ming|mers?)|python|javascript|react|saas|cloud|cyber|robot\w*|machine learning|engineer\w*|no code|product (?:managers?|builders?|club|meetup)|innovation|fintech|vc|venture|pitch)\b/, "tech"],
  [/\b(?:food|dinner|brunch|wine|tasting|cook\w*|chef|cocktail|coffee|market|breakfast|lunch|pizza|vegan|gastro|degusta|jantar|almoco)/, "food"],
  [/\b(?:party|parties|club|clubbing|nightlife|rooftop|karaoke|dance|dancing|social night|after ?party|festa|noite)/, "nightlife"],
  [/\b(?:hike|hiking|run|running|cycling|bike|surf|climb\w*|outdoors?|trail|kayak|beach|sunset walk|walk|padel|sup|snorkel|dive|diving|sail\w*)\b/, "outdoors"],
  [/\b(?:art|arts|gallery|exhibit\w*|film|cinema|photo\w*|books?|poetry|design\w*|theatre|theater|teatro|opera|ballet|museum|museu|exposi\w*|cultur\w*|writing|reading|craft|workshop)\b/, "art"],
];

export function categoryFor(e: FreeEvent): string {
  // What the event says about itself first; the interest that found it only if the title is silent.
  const t = ` ${norm(`${e.title} ${e.hint ?? ""}`)} `;
  for (const [re, cat] of CATEGORY_BY_WORD) if (re.test(t)) return cat;
  if (e.tag) { const c = CATEGORY_BY_INTEREST[norm(e.tag)]; if (c) return c; }
  return "social";
}

/** One Meetup search per kind of event, run for everyone so every type filter has something to show. */
// Specific enough that a hit for the search is that kind of event; "tech", "art" and "food" are too loose, so those are filed by what the title says.
const SEED_HINTS = new Set(["yoga", "hiking", "live music"]);
const KIND_SEEDS = ["tech", "yoga", "hiking", "live music", "art", "food", "language exchange"];

/** Gather the free candidates: Luma's city feed, Ticketmaster and Eventbrite listings, plus one Meetup search per (a few of) the person's interests. */
/** An extra place to look (the venue crawler's saved events): given the search, returns more candidates. */
export type ExtraSource = (a: { city: string; lat: number; lng: number; tz: string; from: Date; to: Date }) => Promise<FreeEvent[]>;

export async function gatherFree(opts: { city: string; lat: number; lng: number; tz: string; interests: string[]; from: Date; to: Date; cache?: FreeCache; extra?: ExtraSource[] }): Promise<FreeEvent[]> {
  const { city, lat, lng, tz, interests, from, to, cache, extra } = opts;
  const firstPlace = await meetupPlace(city, lat, lng);
  const keywords = interests.slice(0, 7);
  // The city as the person calls it and as the place itself does ("Lisbon" / "Lisboa"), for events that carry no coordinates.
  const cityNames = Array.from(new Set([norm(city), norm(firstPlace?.split("--").pop() ?? "")].filter(Boolean)));
  // Meetup knows some cities only by one spelling (it reads "pt--Lisboa" as Porto, "pt--Lisbon" as Lisbon): try both, keep the one that returns this city's events.
  let place = firstPlace;
  let general: FreeEvent[] = [];
  if (firstPlace) {
    const parts = firstPlace.split("--");
    const alt = norm(parts[parts.length - 1]) !== norm(city) ? [...parts.slice(0, -1), city].join("--") : null;
    const [a, b] = await Promise.all([
      meetupEvents(firstPlace, lat, lng, "", tz, from, to, cityNames).catch(() => [] as FreeEvent[]),
      alt ? meetupEvents(alt, lat, lng, "", tz, from, to, cityNames).catch(() => [] as FreeEvent[]) : Promise.resolve([] as FreeEvent[]),
    ]);
    if (alt && b.length > a.length) { place = alt; general = b; } else general = a;
  }
  const jobs: Promise<FreeEvent[]>[] = [
    Promise.resolve(general),
    lumaEvents(lat, lng, from, to),
    ticketmasterEvents(lat, lng, from, to),
    bolEvents(lat, lng, from, to).catch(() => []),
    ...(extra ?? []).map((x) => x({ city, lat, lng, tz, from, to }).catch(() => [] as FreeEvent[])),
    eventbriteSlugs(city, lat, lng).then(async (slugs) => {
      const cityKey = `${slugs[0] ?? norm(city)}`;
      const day = from.toISOString().slice(0, 10);
      const general = await cachedEvents(cache, `eb:${cityKey}:general:${day}`, 6 * 3600_000, () => eventbriteEvents(slugs, lat, lng, from, to));
      // One search per interest, each cached for the city on its own, so a city's "salsa" is fetched once for everyone who likes salsa.
      const per = await Promise.all(keywords.slice(0, 3).map((k, i) => new Promise<void>((r) => setTimeout(r, i * 900)).then(() =>
        cachedEvents(cache, `eb:${cityKey}:kw:${norm(k)}:${day}`, 12 * 3600_000, () => eventbriteInterestEvents(slugs, [k], lat, lng, from, to)))));
      return [...general, ...per.flat()];
    }).catch(() => []),
  ];
  if (place) {
    keywords.forEach((k, i) => jobs.push(new Promise((r) => setTimeout(r, i * 250)).then(() => meetupEvents(place!, lat, lng, k, tz, from, to, cityNames).catch(() => []))));
    // So the type filter is never empty just because someone never listed that interest: one search per kind they did not cover.
    // These are not "their" interests, so they carry no tag (no ranking boost); the kind word rides in the hint so they are filed correctly.
    const have = new Set(keywords.map(norm));
    KIND_SEEDS.filter((k) => !have.has(norm(k))).forEach((k, i) => jobs.push(
      new Promise((r) => setTimeout(r, (keywords.length + i) * 250)).then(() =>
        meetupEvents(place!, lat, lng, k, tz, from, to, cityNames).then((list) => list.map((e) => ({ ...e, tag: null, hint: SEED_HINTS.has(k) ? [e.hint, k].filter(Boolean).join(" ") : e.hint }))).catch(() => [] as FreeEvent[])),
    ));
  }
  return (await Promise.all(jobs)).flat();
}

/** Keep the best, most varied: interest searches first, the general feed ranked by how much it echoes the interests. */
export function pickFree(all: FreeEvent[], interests: string[], max: number): FreeEvent[] {
  const words = Array.from(new Set(interests.flatMap((i) => norm(i).split(" ")).filter((w) => w.length >= 4)));
  const seen = new Set<string>();
  const unique: FreeEvent[] = [];
  // A weekly class or a long run is one pick, not one per date: keep its first date only.
  for (const e of [...all].sort((a, b) => a.starts.getTime() - b.starts.getTime())) {
    const k = `${norm(e.title).slice(0, 28)}|${norm(e.venue ?? "")}`; // same show at the same place, titles that differ only at the end (a date, a "Tue")
    if (seen.has(k) || seen.has(e.url)) continue;
    seen.add(k); seen.add(e.url);
    unique.push(e);
  }
  const score = (e: FreeEvent) => {
    const t = norm(`${e.title} ${e.description ?? ""} ${e.hint ?? ""}`);
    const hits = words.filter((w) => t.includes(w)).length;
    return (e.tag ? 3 : 0) + Math.min(hits, 3) + (e.image ? 0.3 : 0);
  };
  const ranked = unique.map((e) => ({ e, s: score(e) })).sort((a, b) => b.s - a.s || a.e.starts.getTime() - b.e.starts.getTime());
  const perTag = new Map<string, number>();
  const picked: FreeEvent[] = [];
  const rest: FreeEvent[] = [];
  // A couple of places each for the big listings (concerts, Eventbrite, Luma), so the interest searches don't fill the whole list.
  const taken = new Set<FreeEvent>();
  // Venues first, up to three: they are the places no other listing covers.
  for (const src of ["venue", "opendata", "ticketmaster", "bol", "eventbrite", "luma"] as const) {
    let n = 0;
    for (const { e, s } of ranked) {
      if (n >= (src === "venue" ? 3 : 2) || picked.length >= Math.floor(max / 2)) break;
      if (e.source !== src || s < 1) continue;
      picked.push(e); taken.add(e); perTag.set(src, (perTag.get(src) ?? 0) + 1); n++;
    }
  }
  for (const { e, s } of ranked) {
    if (taken.has(e)) continue;
    if (picked.length >= max) break;
    if (s < 1) { rest.push(e); continue; } // nothing about it echoes this person's interests
    const key = e.tag ?? e.source;
    if ((perTag.get(key) ?? 0) >= 3) continue;
    perTag.set(key, (perTag.get(key) ?? 0) + 1);
    picked.push(e);
  }
  // Too few that echo their tastes: top up with what is simply on this week.
  for (const e of rest) { if (picked.length >= Math.min(max, 8)) break; picked.push(e); }
  return picked;
}

/** A wider pool for the type filter: the soonest, best-matching few of every kind of event (not already picked). */
export function pickByCategory(all: FreeEvent[], interests: string[], exclude: Set<string>, perCategory = 8): FreeEvent[] {
  const words = Array.from(new Set(interests.flatMap((i) => norm(i).split(" ")).filter((w) => w.length >= 4)));
  const seen = new Set<string>();
  const groups = new Map<string, { e: FreeEvent; s: number }[]>();
  for (const e of [...all].sort((a, b) => a.starts.getTime() - b.starts.getTime())) {
    if (e.needsTime || exclude.has(e.url)) continue; // Eventbrite days without a time can't be shown
    const k = `${norm(e.title).slice(0, 28)}|${norm(e.venue ?? "")}`;
    if (seen.has(k) || seen.has(e.url)) continue;
    seen.add(k); seen.add(e.url);
    const t = norm(`${e.title} ${e.description ?? ""} ${e.hint ?? ""}`);
    const s = (e.tag ? 3 : 0) + Math.min(words.filter((w) => t.includes(w)).length, 3) + (e.image ? 0.5 : 0);
    const cat = categoryFor(e);
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat)!.push({ e, s });
  }
  const out: FreeEvent[] = [];
  for (const list of groups.values()) {
    // Best match first, then soonest; keep a few per source so one listing can't be the whole kind.
    const perSource = new Map<string, number>();
    for (const { e } of list.sort((a, b) => b.s - a.s || a.e.starts.getTime() - b.e.starts.getTime())) {
      if (perSource.size >= 0 && (perSource.get(e.source) ?? 0) >= Math.ceil(perCategory * 0.6)) continue;
      out.push(e); perSource.set(e.source, (perSource.get(e.source) ?? 0) + 1);
      if ([...perSource.values()].reduce((a, b) => a + b, 0) >= perCategory) break;
    }
  }
  return out;
}
