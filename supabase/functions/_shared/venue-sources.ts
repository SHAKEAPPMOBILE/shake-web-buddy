import { findCalendarLinks, htmlToText, parseIcs, parseJsonLd, type ParsedEvent } from "./event-sources.ts";
import { fetchPage } from "./safe-fetch.ts";
import type { FreeEvent } from "./city-sources.ts";

// Venue crawler: cultural spaces (theatres, museums, galleries, arts centres, music venues, community centres…) are
// listed from OpenStreetMap, and each venue's own public website is read for upcoming events. Many of these places
// never list on Luma, Meetup or Eventbrite. Free end to end: no search API, no AI. Public pages only, robots.txt
// respected, each site visited about once a day at most, and every event links back to the venue's own page.

const UA_TOKEN = "shake-eventcheck";
const HORIZON_DAYS = 30;
const MAX_EVENTS_PER_VENUE = 40;
const MAX_DETAIL_PAGES = 10;
const VENUE_TIMEOUT_MS = 30_000;
const LIST_RADIUS_M = 18_000;
const MAX_VENUES_PER_CITY = 450;
const MAX_PER_HOST = 4;
const OVERPASS = [
  "https://overpass-api.de/api/interpreter",
  "https://lz4.overpass-api.de/api/interpreter",
  "https://z.overpass-api.de/api/interpreter",
  "https://overpass.openstreetmap.fr/api/interpreter",
];

/** What each kind of place is called in matching ("theatre play" helps a theatre lover's search), and how early it is crawled. */
export const VENUE_KINDS: Record<string, { hint: string; priority: number }> = {
  theatre: { hint: "theatre play performance show", priority: 1 },
  arts_centre: { hint: "arts culture exhibition performance", priority: 1 },
  music_venue: { hint: "live music concert", priority: 1 },
  museum: { hint: "museum exhibition art culture", priority: 2 },
  gallery: { hint: "art gallery exhibition", priority: 2 },
  events_venue: { hint: "events festival", priority: 2 },
  cinema: { hint: "film cinema movie", priority: 3 },
  nightclub: { hint: "party dance club dj nightlife", priority: 3 },
  community_centre: { hint: "community workshop culture", priority: 3 },
  dance: { hint: "dance class", priority: 3 },
  planetarium: { hint: "science astronomy show", priority: 3 },
  library: { hint: "books reading workshop", priority: 4 },
};

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const rad = (d: number) => (d * Math.PI) / 180;
const distKm = (a1: number, o1: number, a2: number, o2: number) => {
  const a = Math.sin(rad(a2 - a1) / 2) ** 2 + Math.cos(rad(a1)) * Math.cos(rad(a2)) * Math.sin(rad(o2 - o1) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
};

export const cityKey = (city: string) => norm(city).slice(0, 60);

// ── 1. which venues exist (OpenStreetMap, via Overpass) ─────────────────────

export interface Venue { id: string; name: string; kind: string; website: string; lat: number | null; lng: number | null; address: string | null }

const SOCIAL = /(^|\.)(facebook|fb|instagram|linktr|linkin|twitter|x|tiktok|youtube|youtu|wa|whatsapp|t|telegram|google|goo|maps|booking|tripadvisor|yelp|wikipedia|wikimedia|eventbrite|meetup|ticketmaster)\.(com|me|ee|be|gl|app|org|co|net)$/i;

function normWebsite(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let s = raw.trim().split(/[;\s]/)[0];
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  s = s.replace(/^http:\/\//i, "https://");
  try {
    const u = new URL(s);
    if (SOCIAL.test(u.hostname.replace(/^www\./, ""))) return null;
    if (!u.hostname.includes(".")) return null;
    u.hash = "";
    return u.toString();
  } catch { return null; }
}

function kindOf(tags: Record<string, string>): string | null {
  if (tags.amenity && VENUE_KINDS[tags.amenity]) return tags.amenity;
  if (tags.tourism && VENUE_KINDS[tags.tourism]) return tags.tourism;
  if (tags.leisure === "dance") return "dance";
  return null;
}

interface RawPlace { id: string; tags: Record<string, string>; lat: number | null; lng: number | null }

/** Turn raw OpenStreetMap places into venues: the right kinds, with a usable website, one per site, a few per network. */
function toVenues(places: RawPlace[]): Venue[] {
  const out: Venue[] = [];
  const seenSite = new Set<string>();
  const perHost = new Map<string, number>();
  const seenId = new Set<string>();
  for (const e of places) {
    if (seenId.has(e.id)) continue; // one Wikidata item can list several websites or classes
    const t = e.tags;
    const kind = kindOf(t);
    const website = normWebsite(t.website ?? t["contact:website"] ?? t.url);
    const name = (t.name ?? "").trim();
    if (!kind || !website || !name) continue;
    const u = new URL(website);
    const siteKey = `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}`;
    if (seenSite.has(siteKey)) continue;
    const hostN = perHost.get(u.hostname) ?? 0;
    if (hostN >= MAX_PER_HOST) continue; // a network with dozens of branches on one site: a few are enough
    seenSite.add(siteKey); seenId.add(e.id); perHost.set(u.hostname, hostN + 1);
    const address = [[t["addr:street"], t["addr:housenumber"]].filter(Boolean).join(" "), t["addr:city"]].filter(Boolean).join(", ") || null;
    out.push({ id: e.id, name: name.slice(0, 120), kind, website, lat: e.lat, lng: e.lng, address: address ? address.slice(0, 160) : null });
  }
  out.sort((a, b) => VENUE_KINDS[a.kind].priority - VENUE_KINDS[b.kind].priority);
  return out.slice(0, MAX_VENUES_PER_CITY);
}

const OSM_HEADERS = { "User-Agent": "SHAKE-EventCheck/1.0 (+https://www.shakeapp.today)" };

/** Overpass: the whole area in one query. The free servers are sometimes full, so each mirror gets a short turn. */
async function overpassPlaces(lat: number, lng: number, log?: string[]): Promise<RawPlace[] | null> {
  // A bounding box with plain tag filters is far cheaper for the free servers than a radius with regex keys.
  const r = LIST_RADIUS_M / 111_000, dl = r / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const types = [
    `[amenity~"^(theatre|arts_centre|cinema|community_centre|events_venue|music_venue|nightclub|library|planetarium)$"]`,
    `[tourism~"^(museum|gallery)$"]`,
    `[leisure=dance]`,
  ];
  const q = `[out:json][timeout:25][bbox:${lat - r},${lng - dl},${lat + r},${lng + dl}];(${types.map((t) => `nwr${t}[website];nwr${t}["contact:website"];`).join("")});out center tags;`;
  for (const [i, endpoint] of OVERPASS.entries()) {
    try {
      const res = await fetch(endpoint, {
        method: "POST", body: `data=${encodeURIComponent(q)}`, signal: AbortSignal.timeout(25_000),
        headers: { ...OSM_HEADERS, "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      });
      if (!res.ok) { log?.push(`overpass ${endpoint.slice(8, 28)}: HTTP ${res.status}`); continue; }
      const els = (await res.json())?.elements as { type: string; id: number; lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Record<string, string> }[] | undefined;
      if (!Array.isArray(els)) { log?.push(`overpass ${endpoint.slice(8, 28)}: no elements`); continue; }
      log?.push(`overpass ${endpoint.slice(8, 28)}: ${els.length} elements`);
      return els.map((e) => ({ id: `${e.type[0]}${e.id}`, tags: e.tags ?? {}, lat: e.lat ?? e.center?.lat ?? null, lng: e.lon ?? e.center?.lon ?? null }));
    } catch (e) { log?.push(`overpass ${endpoint.slice(8, 28)}: ${(e as Error).name}`); }
  }
  return null;
}

/** Wikidata: notable venues with an official website. Works from cloud servers when OpenStreetMap's public servers refuse them. */
const WD_KINDS: Record<string, string> = {
  Q24354: "theatre", Q153562: "theatre", Q1060829: "music_venue", Q33506: "museum", Q207694: "museum", Q1007870: "gallery",
  Q41253: "cinema", Q1329623: "arts_centre", Q622425: "nightclub", Q18674739: "events_venue",
};
async function wikidataPlaces(lat: number, lng: number, log?: string[]): Promise<RawPlace[]> {
  const q = `SELECT ?item ?itemLabel ?website ?coord ?cls WHERE { SERVICE wikibase:around { ?item wdt:P625 ?coord . bd:serviceParam wikibase:center "Point(${lng} ${lat})"^^geo:wktLiteral . bd:serviceParam wikibase:radius "${LIST_RADIUS_M / 1000}" . } ?item wdt:P856 ?website . ?item wdt:P31 ?cls . VALUES ?cls { ${Object.keys(WD_KINDS).map((c) => `wd:${c}`).join(" ")} } SERVICE wikibase:label { bd:serviceParam wikibase:language "[AUTO_LANGUAGE],en,es,pt,fr,de,it" . } }`;
  try {
    const res = await fetch(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(q)}`, { headers: { ...OSM_HEADERS, Accept: "application/sparql-results+json" }, signal: AbortSignal.timeout(14_000) });
    if (!res.ok) { log?.push(`wikidata: HTTP ${res.status}`); return []; }
    const rows = (await res.json())?.results?.bindings as { item: { value: string }; itemLabel?: { value: string }; website: { value: string }; coord?: { value: string }; cls: { value: string } }[] | undefined;
    const out: RawPlace[] = [];
    for (const r of rows ?? []) {
      const kind = WD_KINDS[r.cls.value.split("/").pop() ?? ""];
      const name = r.itemLabel?.value ?? "";
      if (!kind || !name || /^Q\d+$/.test(name)) continue; // no label in any language: skip
      const pt = r.coord?.value.match(/Point\(([-\d.]+) ([-\d.]+)\)/);
      const tags: Record<string, string> = { name, website: r.website.value };
      if (kind === "museum" || kind === "gallery") tags.tourism = kind; else tags.amenity = kind;
      out.push({ id: `wd${r.item.value.split("/").pop()}`, tags, lat: pt ? Number(pt[2]) : null, lng: pt ? Number(pt[1]) : null });
    }
    log?.push(`wikidata: ${out.length} places`);
    return out;
  } catch (e) { log?.push(`wikidata: ${(e as Error).name}`); return []; }
}

/** The city's venues: OpenStreetMap (the long tail of small places, when its public servers answer) and Wikidata (notable ones, reliably). */
export async function listVenues(lat: number, lng: number, log?: string[]): Promise<Venue[]> {
  const [osm, wd] = await Promise.all([overpassPlaces(lat, lng, log), wikidataPlaces(lat, lng, log)]);
  return toVenues([...(osm ?? []), ...wd]);
}

// ── 2. reading one venue's website ──────────────────────────────────────────

export interface CrawlOutcome {
  status: "ok" | "empty" | "unreachable" | "robots";
  strategy: "jsonld" | "ics" | "tribe" | "detail" | null;
  eventsUrl: string | null;
  events: ParsedEvent[];
}

/** robots.txt: may a robot called SHAKE-EventCheck read this path? Longest matching rule wins; no file or no rules = yes. */
async function robotsAllows(origin: string, path: string): Promise<boolean> {
  const r = await fetchPage(`${origin}/robots.txt`, 5000);
  if (!r.ok || /<html[\s>]/i.test(r.html.slice(0, 500))) return true;
  type Group = { agents: string[]; rules: { allow: boolean; path: string }[] };
  const groups: Group[] = [];
  let cur: Group | null = null;
  let lastWasAgent = false;
  for (const raw of r.html.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase(), val = m[2].trim();
    if (key === "user-agent") {
      if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(val.toLowerCase()); lastWasAgent = true;
    } else if ((key === "allow" || key === "disallow") && cur) {
      if (val) cur.rules.push({ allow: key === "allow", path: val });
      lastWasAgent = false;
    } else lastWasAgent = false;
  }
  const mine = groups.find((g) => g.agents.some((a) => a !== "*" && UA_TOKEN.includes(a.replace(/\/.*$/, "")) )) ?? groups.find((g) => g.agents.includes("*"));
  if (!mine) return true;
  let best: { allow: boolean; len: number } | null = null;
  for (const rule of mine.rules) {
    const pattern = rule.path.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$");
    if (new RegExp(`^${pattern}`).test(path) && (!best || rule.path.length > best.len)) best = { allow: rule.allow, len: rule.path.length };
  }
  return best ? best.allow : true;
}

const looksLikeIcs = (text: string) => text.trimStart().startsWith("BEGIN:VCALENDAR");

/** Menu entries that probably lead to the dates (Events, Agenda, Programa, Exposiciones…), plainest first. Same site only. */
export function findEventPages(html: string, baseUrl: string): string[] {
  const WORDS = /\b(events?|eventos?|agenda|calendar|calendario|calendrier|programa|programme|programm|program|programacion|programacao|cartelera|cartaz|em cena|temporada|whats on|what s on|shows?|espectaculos?|espetaculos?|spectacles?|exposicion(?:es)?|exposicoes?|exhibitions?|actividad(?:es)?|atividades?|conciertos?|concerts?|upcoming|veranstaltungen|termine|eventi|spettacoli|mostre|talleres|workshops?)\b/i;
  const base = new URL(baseUrl);
  const found = new Map<string, number>();
  for (const m of html.matchAll(/<a\b[^>]*\bhref="([^"#]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    let u: URL;
    try { u = new URL(m[1].replace(/&amp;/g, "&"), base); } catch { continue; }
    if (u.protocol !== "https:" || u.hostname.replace(/^www\./, "") !== base.hostname.replace(/^www\./, "")) continue;
    if (/\.(pdf|jpe?g|png|gif|webp|svg|zip|mp3|mp4)$/i.test(u.pathname)) continue;
    if (u.pathname === "/" || u.pathname === base.pathname) continue;
    const label = m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    let path = u.pathname; try { path = decodeURIComponent(u.pathname); } catch { /* keep */ }
    const hay = norm(`${path.replace(/[-_/]/g, " ")} ${label.length <= 40 ? label : ""}`);
    if (!WORDS.test(hay)) continue;
    u.hash = "";
    found.set(u.toString(), Math.min(found.get(u.toString()) ?? 99, u.pathname.split("/").filter(Boolean).length));
  }
  return [...found.entries()].sort((a, b) => a[1] - b[1]).map(([u]) => u).slice(0, 4);
}

/** On an events listing: links to the individual events (each usually carries its own structured data). */
export function detailLinks(html: string, pageUrl: string): string[] {
  const base = new URL(pageUrl);
  const basePath = base.pathname.replace(/\/+$/, "");
  const SLUG = /\/(events?|eventos?|evento|agenda|programa|programacion|programacao|shows?|espectaculos?|espetaculos?|espetaculo|cartaz|temporada|calendario|calendar|exposicion(?:es)?|exposicao|exposicoes|exhibitions?|actividad(?:es)?|atividades?|conciertos?|concerts?|talleres|workshops?|whats-on|programme|veranstaltung(?:en)?|termine|evenements?|spectacles?|eventi|spettacoli|mostre)\/[^/?#]+/i;
  const SKIP = /\/(page\/\d+|category|categoria|categorie|tag|tags|feed|ical|cat|author)(\/|$)|[?&](paged|ical|tribe)/i;
  const scored = new Map<string, number>();
  for (const m of html.matchAll(/<a\b[^>]*\bhref="([^"#]+)"/gi)) {
    let u: URL;
    try { u = new URL(m[1].replace(/&amp;/g, "&"), base); } catch { continue; }
    if (u.protocol !== "https:" || u.hostname.replace(/^www\./, "") !== base.hostname.replace(/^www\./, "")) continue;
    if (/\.(pdf|jpe?g|png|gif|webp|svg|zip|mp3|mp4|ics)$/i.test(u.pathname) || SKIP.test(u.pathname + u.search)) continue;
    const path = u.pathname.replace(/\/+$/, "");
    if (!path || path === basePath || path === "") continue;
    const deeper = basePath && path.startsWith(`${basePath}/`) && path.split("/").length > basePath.split("/").length;
    if (!deeper && !SLUG.test(path)) continue;
    u.hash = ""; u.search = "";
    scored.set(u.toString(), (deeper ? 2 : 0) + (SLUG.test(path) ? 1 : 0));
  }
  return [...scored.entries()].sort((a, b) => b[1] - a[1]).map(([u]) => u).slice(0, MAX_DETAIL_PAGES);
}

/** Ticketing sites whose event pages carry proper Event data; a venue's "Tickets" links lead there. */
const TICKET_HOST = /(^|\.)(ticketline\.(pt|com)|bol\.pt|ticketea\.com|ticketmaster\.[a-z.]+|eventbrite\.[a-z.]+|entradium\.com|feverup\.com|dice\.fm|ra\.co|shotgun\.live|passline\.com|tuboleta\.com|eventim\.[a-z.]+|universe\.com|ticketone\.it|entradas\.com|seetickets\.com|etix\.com|eventfrog\.[a-z]+|bandsintown\.com|weezevent\.com|fienta\.com|billetweb\.fr|tickettailor\.com|ticketsource\.[a-z.]+|ticketswap\.[a-z.]+|wegow\.com|oeticket\.com|reservix\.de|ticketcorner\.ch|starticket\.ch|fnacspectacles\.com|francebillet\.com|digitick\.com)$/i;

/** On a venue's page: outbound links to individual events on a ticketing site. */
export function ticketLinks(html: string, pageUrl: string): string[] {
  const base = new URL(pageUrl);
  const found = new Map<string, number>();
  for (const m of html.matchAll(/<a\b[^>]*\bhref="([^"#]+)"/gi)) {
    let u: URL;
    try { u = new URL(m[1].replace(/&amp;/g, "&"), base); } catch { continue; }
    if (u.protocol !== "https:" || u.hostname === base.hostname || !TICKET_HOST.test(u.hostname.replace(/^www\./, ""))) continue;
    if (!/\/(events?|eventos?|evento|e|shows?|tickets?|entradas|bilhetes|billets|biglietti|konzert|concerts?|tickets-?[a-z]+)\/[^/?#]+|\/\d{5,}/i.test(u.pathname)) continue;
    u.hash = ""; u.search = "";
    const k = u.toString();
    found.set(k, (found.get(k) ?? 0) + 1);
  }
  return [...found.keys()].slice(0, MAX_DETAIL_PAGES);
}

/** The Events Calendar (a very common WordPress plugin) publishes its events as public JSON. */
async function tribeEvents(origin: string, now: Date): Promise<ParsedEvent[]> {
  const from = now.toISOString().slice(0, 10);
  const to = new Date(now.getTime() + HORIZON_DAYS * 86400_000).toISOString().slice(0, 10);
  const r = await fetchPage(`${origin}/wp-json/tribe/events/v1/events?per_page=40&start_date=${from}&end_date=${to}`, 8000);
  if (!r.ok) return [];
  try {
    const list = JSON.parse(r.html)?.events as Record<string, unknown>[] | undefined;
    if (!Array.isArray(list)) return [];
    const out: ParsedEvent[] = [];
    for (const e of list) {
      const title = typeof e.title === "string" ? htmlToText(e.title) : "";
      const startRaw = typeof e.utc_start_date === "string" ? e.utc_start_date : null;
      const start = startRaw ? new Date(`${startRaw.replace(" ", "T")}Z`) : null;
      if (!title || !start || isNaN(start.getTime()) || start < now) continue;
      const endRaw = typeof e.utc_end_date === "string" ? new Date(`${e.utc_end_date.replace(" ", "T")}Z`) : null;
      const v = e.venue as { venue?: string; address?: string; city?: string } | undefined;
      const img = e.image && typeof e.image === "object" ? (e.image as { url?: string }).url ?? null : null;
      out.push({
        uid: String(e.id ?? e.url ?? `${title}-${start.toISOString()}`), title: title.slice(0, 120), start,
        end: endRaw && !isNaN(endRaw.getTime()) && endRaw > start ? endRaw : null,
        description: htmlToText(typeof e.description === "string" ? e.description : "").slice(0, 600),
        venue: v?.venue ? String(v.venue) : null, address: [v?.address, v?.city].filter(Boolean).join(", ") || null,
        lat: null, lng: null, url: typeof e.url === "string" ? e.url : null, image: img,
      });
    }
    return out;
  } catch { return []; }
}

interface Found { events: ParsedEvent[]; strategy: NonNullable<CrawlOutcome["strategy"]>; url: string }

/** Everything one page can give: a calendar file, structured data, the WordPress calendar feed, or the pages of the events it lists. */
async function readPage(pageUrl: string, html: string, opts: { tz: string; now: Date; horizonDays: number }): Promise<Found | null> {
  if (looksLikeIcs(html)) {
    const events = parseIcs(html, opts);
    return events.length ? { events, strategy: "ics", url: pageUrl } : null;
  }
  const ld = parseJsonLd(html, pageUrl, opts);
  if (ld.length > 0) return { events: ld, strategy: "jsonld", url: pageUrl };
  const origin = new URL(pageUrl).origin;
  if (/wp-content|wp-json|tribe-events/i.test(html)) {
    const tribe = await tribeEvents(origin, opts.now);
    if (tribe.length > 0) return { events: tribe, strategy: "tribe", url: pageUrl };
  }
  // The events' own pages: first the venue's, then the ticketing sites it links to.
  for (const links of [detailLinks(html, pageUrl), ticketLinks(html, pageUrl)]) {
    if (links.length === 0) continue;
    const events: ParsedEvent[] = [];
    for (let i = 0; i < links.length; i += 4) {
      const pages = await Promise.all(links.slice(i, i + 4).map((l) => fetchPage(l, 7000)));
      for (const p of pages) if (p.ok) events.push(...parseJsonLd(p.html, p.finalUrl, opts));
    }
    if (events.length > 0) return { events, strategy: "detail", url: pageUrl };
  }
  return null;
}

export async function crawlVenue(v: { website: string; events_url?: string | null }, tz: string, now: Date): Promise<CrawlOutcome> {
  const opts = { tz, now, horizonDays: HORIZON_DAYS };
  let home: URL;
  try { home = new URL(v.website); } catch { return { status: "unreachable", strategy: null, eventsUrl: null, events: [] }; }
  if (!(await robotsAllows(home.origin, home.pathname || "/"))) return { status: "robots", strategy: null, eventsUrl: null, events: [] };

  let reached = false;
  let found: Found | null = null;
  // The page that worked last time first; it saves most of the visits.
  if (v.events_url) {
    const p = await fetchPage(v.events_url, 8000);
    if (p.ok) { reached = true; found = await readPage(p.finalUrl, p.html, opts); }
  }
  if (!found) {
    const first = await fetchPage(v.website, 8000);
    if (first.ok) {
      reached = true;
      found = await readPage(first.finalUrl, first.html, opts);
      if (!found) {
        for (const page of findEventPages(first.html, first.finalUrl)) {
          const p = await fetchPage(page, 8000);
          if (!p.ok) continue;
          found = await readPage(p.finalUrl, p.html, opts);
          if (found) break;
        }
      }
      if (!found) {
        // A calendar file the page points to, or the WordPress calendar's own export.
        const wp = /wp-content|tribe-events/i.test(first.html);
        const candidates = [...findCalendarLinks(first.html, first.finalUrl), ...(wp ? [`${new URL(first.finalUrl).origin}/?ical=1`, `${new URL(first.finalUrl).origin}/events/?ical=1`] : [])];
        for (const c of Array.from(new Set(candidates)).slice(0, 3)) {
          const p = await fetchPage(c, 8000);
          if (!p.ok || !looksLikeIcs(p.html)) continue;
          const events = parseIcs(p.html, opts);
          if (events.length > 0) { found = { events, strategy: "ics", url: first.finalUrl }; break; }
        }
      }
    }
  }
  if (!found) return { status: reached ? "empty" : "unreachable", strategy: null, eventsUrl: null, events: [] };

  // Tidy: future only, no duplicates, each with an https page of its own (or the venue's events page).
  const seen = new Set<string>();
  const kept: (ParsedEvent & { own: string | null })[] = [];
  for (const e of found.events.sort((a, b) => a.start.getTime() - b.start.getTime())) {
    if (e.start < now) continue;
    const key = `${e.title}|${e.start.toISOString()}`;
    if (seen.has(key)) continue; seen.add(key);
    kept.push({ ...e, own: e.url && /^https:\/\//i.test(e.url) && e.url.length <= 500 ? e.url.split("#")[0] : null });
    if (kept.length >= MAX_EVENTS_PER_VENUE) break;
  }
  // Joining an event makes a plan keyed by its page address. Events with no page of their own, or sharing one page
  // (a listing), get a fragment so each still has its own plan (the plan key keeps the fragment).
  const uses = new Map<string, number>();
  for (const e of kept) if (e.own) uses.set(e.own, (uses.get(e.own) ?? 0) + 1);
  const events: ParsedEvent[] = kept.map(({ own, ...e }) => {
    const tag = `${norm(e.title).replace(/ /g, "-").slice(0, 40)}-${e.start.toISOString().slice(0, 16).replace(/[-:T]/g, "")}`;
    const url = own ? ((uses.get(own) ?? 0) > 1 ? `${own}#${tag}` : own) : `${found!.url.split("#")[0]}#${tag}`;
    return { ...e, url };
  });
  return { status: events.length ? "ok" : "empty", strategy: found.strategy, eventsUrl: found.url, events };
}

// ── 3. keeping it in the database ───────────────────────────────────────────

export interface VenueCtx { city: string; lat: number; lng: number; tz: string }
// deno-lint-ignore no-explicit-any
type Db = any;
const DAY = 86400_000;

/** List the city's venues from OpenStreetMap once a month; returns how many venues are known. */
export async function ensureListing(db: Db, ctx: VenueCtx): Promise<{ key: string; venues: number; fresh: boolean }> {
  const key = cityKey(ctx.city);
  const now = new Date();
  await db.from("cultural_venue_cities").upsert({ key, city: ctx.city.slice(0, 80), lat: ctx.lat, lng: ctx.lng, tz: ctx.tz, active_at: now.toISOString() });
  const { data: row } = await db.from("cultural_venue_cities").select("listed_at, list_tried_at").eq("key", key).maybeSingle();
  const listedAt = row?.listed_at ? new Date(row.listed_at).getTime() : 0;
  // A failed listing (the free OpenStreetMap servers are sometimes full) is retried at most every 3 hours.
  if (!listedAt && row?.list_tried_at && now.getTime() - new Date(row.list_tried_at).getTime() < 3 * 3600_000) return { key, venues: 0, fresh: false };
  if (listedAt && now.getTime() - listedAt < 30 * DAY) {
    const { count } = await db.from("cultural_venues").select("id", { count: "exact", head: true }).eq("city_key", key);
    return { key, venues: count ?? 0, fresh: false };
  }
  await db.from("cultural_venue_cities").update({ list_tried_at: now.toISOString() }).eq("key", key);
  const list = await listVenues(ctx.lat, ctx.lng);
  if (list.length === 0) return { key, venues: 0, fresh: false };
  for (let i = 0; i < list.length; i += 150) {
    const chunk = list.slice(i, i + 150).map((v) => ({ id: v.id, city_key: key, name: v.name, kind: v.kind, website: v.website, lat: v.lat, lng: v.lng, address: v.address }));
    const { error } = await db.from("cultural_venues").upsert(chunk);
    if (error) throw new Error(`venues: ${error.message}`);
  }
  await db.from("cultural_venue_cities").update({ listed_at: now.toISOString() }).eq("key", key);
  return { key, venues: list.length, fresh: true };
}

/** Is there anything due to crawl for this city? */
export async function venuesDue(db: Db, key: string): Promise<boolean> {
  const { data } = await db.from("cultural_venues").select("id").eq("city_key", key).lte("next_crawl_at", new Date().toISOString()).limit(1);
  return (data?.length ?? 0) > 0;
}

/** Claim a batch of due venues (so two runs never take the same ones), crawl them, and save what they list. Returns how many were left. */
export async function crawlBatch(db: Db, key: string, tz: string, batch: number): Promise<{ crawled: number; withEvents: number; events: number; left: boolean }> {
  const now = new Date();
  const { data: due } = await db.from("cultural_venues").select("id, kind, next_crawl_at").eq("city_key", key).lte("next_crawl_at", now.toISOString()).order("next_crawl_at").limit(120);
  const pick = ((due ?? []) as { id: string; kind: string }[])
    .sort((a, b) => (VENUE_KINDS[a.kind]?.priority ?? 9) - (VENUE_KINDS[b.kind]?.priority ?? 9)).slice(0, batch).map((d) => d.id);
  if (pick.length === 0) { await db.from("cultural_venue_cities").update({ last_run_at: now.toISOString() }).eq("key", key); return { crawled: 0, withEvents: 0, events: 0, left: false }; }
  // Claim: push their next visit 30 minutes out; only the rows this update really changed are ours.
  const { data: claimed } = await db.from("cultural_venues").update({ next_crawl_at: new Date(now.getTime() + 30 * 60_000).toISOString() })
    .in("id", pick).lte("next_crawl_at", now.toISOString()).select("id, website, events_url, fail_count");
  const mine = (claimed ?? []) as { id: string; website: string; events_url: string | null; fail_count: number }[];

  let withEvents = 0, totalEvents = 0;
  const work = async (v: (typeof mine)[number]) => {
    let out: CrawlOutcome;
    try {
      out = await Promise.race([
        crawlVenue(v, tz, now),
        new Promise<CrawlOutcome>((r) => setTimeout(() => r({ status: "unreachable", strategy: null, eventsUrl: null, events: [] }), VENUE_TIMEOUT_MS)),
      ]);
    } catch { out = { status: "unreachable", strategy: null, eventsUrl: null, events: [] }; }
    const fails = out.status === "unreachable" ? v.fail_count + 1 : 0;
    // Visit again: tomorrow if it lists events, in 4 days if it listed none, longer when unreachable or off limits.
    const days = out.status === "ok" ? 1 : out.status === "empty" ? 4 : out.status === "robots" ? 30 : Math.min(2 ** fails, 14);
    if (out.status === "ok" || out.status === "empty") await db.from("cultural_venue_events").delete().eq("venue_id", v.id);
    if (out.status === "ok") {
      const rows = out.events.map((e) => ({
        venue_id: v.id, uid: e.uid.slice(0, 300), title: e.title, description: e.description ? e.description.slice(0, 600) : null,
        starts_at: e.start.toISOString(), ends_at: e.end ? e.end.toISOString() : null, url: e.url!, image_url: e.image && /^https:\/\//i.test(e.image) ? e.image.slice(0, 500) : null,
        address: e.address ? e.address.slice(0, 200) : null, venue: e.venue ? e.venue.slice(0, 120) : null,
      }));
      // The same uid on two dates is two rows; a repeated uid+date would break the primary key.
      const uniq = new Map(rows.map((r) => [`${r.uid}|${r.starts_at}`, r]));
      const { error } = await db.from("cultural_venue_events").insert([...uniq.values()]);
      if (!error) { withEvents++; totalEvents += uniq.size; }
    }
    await db.from("cultural_venues").update({
      status: out.status, strategy: out.strategy, events_url: out.status === "ok" ? out.eventsUrl : (out.status === "empty" ? null : v.events_url),
      event_count: out.events.length, fail_count: fails, last_crawled_at: now.toISOString(), next_crawl_at: new Date(now.getTime() + days * DAY).toISOString(),
    }).eq("id", v.id);
  };
  // A few at a time: gentle on the sites, and easy on this function's CPU budget.
  const queue = [...mine];
  await Promise.all(Array.from({ length: Math.min(7, queue.length) }, async () => { for (let v = queue.shift(); v; v = queue.shift()) await work(v); }));
  const left = await venuesDue(db, key);
  if (!left) await db.from("cultural_venue_cities").update({ last_run_at: new Date().toISOString() }).eq("key", key);
  return { crawled: mine.length, withEvents, events: totalEvents, left };
}

// ── 4. what is on, for the search ───────────────────────────────────────────

/** Upcoming events at venues near a point, as search candidates. */
export async function venueEventsNear(db: Db, lat: number, lng: number, from: Date, to: Date, maxKm = 22): Promise<FreeEvent[]> {
  const dLat = maxKm / 111, dLng = maxKm / (111 * Math.max(0.2, Math.cos(rad(lat))));
  const { data, error } = await db.from("cultural_venue_events")
    .select("uid, title, description, starts_at, url, image_url, address, venue, cultural_venues!inner(name, kind, lat, lng, address)")
    .gte("starts_at", from.toISOString()).lte("starts_at", to.toISOString())
    .gte("cultural_venues.lat", lat - dLat).lte("cultural_venues.lat", lat + dLat).gte("cultural_venues.lng", lng - dLng).lte("cultural_venues.lng", lng + dLng)
    .order("starts_at").limit(500);
  if (error || !data) return [];
  const out: FreeEvent[] = [];
  for (const r of data as { title: string; description: string | null; starts_at: string; url: string; image_url: string | null; address: string | null; venue: string | null; cultural_venues: { name: string; kind: string; lat: number | null; lng: number | null; address: string | null } }[]) {
    const v = r.cultural_venues;
    if (v.lat != null && v.lng != null && distKm(lat, lng, v.lat, v.lng) > maxKm) continue;
    out.push({
      title: r.title, description: r.description, venue: r.venue ?? v.name, address: r.address ?? v.address, starts: new Date(r.starts_at),
      url: r.url, image: r.image_url, source: "venue", tag: null, hint: VENUE_KINDS[v.kind]?.hint,
    });
  }
  return out;
}
