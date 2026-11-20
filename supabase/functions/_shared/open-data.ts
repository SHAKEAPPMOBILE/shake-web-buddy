import { htmlToText, zonedToUtc } from "./event-sources.ts";
import { cachedEvents, distanceKm, type FreeCache, type FreeEvent } from "./city-sources.ts";

// Open-data event calendars: cities that publish their own agenda as a public, keyless feed. They cover the city's
// theatres, museums, libraries, cultural centres and street programme, much of which is on no ticketing site.
//   • Lisbon  AgendaLX (the city's cultural agenda)       https://www.agendalx.pt/wp-json/agendalx/v1/events
//   • Madrid  datos.madrid.es "Agenda de actividades y eventos"
//   • Paris   opendata.paris.fr "Que faire à Paris"
// All free, no key, licensed for reuse (credit the source). Each one is only read for searches in or near that city,
// and kept in the shared cache for a few hours. Barcelona's agenda is a 167 MB file, too big for an edge function.

const UA = "SHAKE-EventCheck/1.0 (+https://www.shakeapp.today)"; // AgendaLX asks for a user agent that names the app
const DAY = 86400_000;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const https = (u: unknown): string | null => {
  if (typeof u !== "string") return null;
  try { const x = new URL(u.replace(/^http:\/\//i, "https://")); return x.protocol === "https:" && u.length <= 500 ? x.toString() : null; } catch { return null; }
};
async function getJson(url: string, timeoutMs = 20_000): Promise<unknown> {
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  // Madrid's file has raw line breaks inside strings, which strict JSON refuses: read them as spaces.
  const text = await res.text();
  // deno-lint-ignore no-control-regex
  try { return JSON.parse(text); } catch { return JSON.parse(text.replace(/[\u0000-\u001f]/g, " ")); }
}

// ── Lisbon ───────────────────────────────────────────────────────────────────

interface LxEvent {
  title?: { rendered?: string }; subject?: string; string_times?: string; description?: string[] | string; link?: string;
  venue?: Record<string, { name?: string }> | unknown[]; categories_name_list?: Record<string, { name?: string }> | unknown[];
  featured_media_large?: string; occurences?: string[];
}

async function lisbonEvents(from: Date, to: Date): Promise<FreeEvent[]> {
  const pages: LxEvent[][] = [];
  // 50 a page, soonest first within the feed's own order; stop at the first short page.
  for (let p = 1; p <= 12; p += 3) {
    const batch = await Promise.all([p, p + 1, p + 2].map((n) => getJson(`https://www.agendalx.pt/wp-json/agendalx/v1/events?per_page=50&page=${n}`).then((j) => (Array.isArray(j) ? j as LxEvent[] : [])).catch(() => [] as LxEvent[])));
    pages.push(...batch);
    if (batch.some((b) => b.length < 50)) break;
  }
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const out: FreeEvent[] = [];
  const seen = new Set<string>();
  for (const e of pages.flat()) {
    const title = htmlToText(e.title?.rendered ?? "");
    const url = https(e.link);
    // The first date of this event inside the search window (a long exhibition is one pick, not one per day).
    const occ = (e.occurences ?? []).find((o) => o >= day(from) && o <= day(to));
    if (!title || !url || !occ || seen.has(url)) continue;
    seen.add(url);
    const t = (e.string_times ?? "").match(/(\d{1,2})h(\d{2})?/);
    const [y, m, d] = occ.split("-").map(Number);
    const starts = zonedToUtc(y, m, d, t ? Number(t[1]) : 12, t?.[2] ? Number(t[2]) : 0, 0, "Europe/Lisbon");
    if (starts < new Date(from.getTime() - 3 * 3600_000) || starts > to) continue;
    const venue = e.venue && !Array.isArray(e.venue) ? Object.values(e.venue)[0]?.name : null;
    const cats = e.categories_name_list && !Array.isArray(e.categories_name_list) ? Object.values(e.categories_name_list).map((c) => c.name).filter(Boolean).join(" ") : "";
    const desc = Array.isArray(e.description) ? e.description.join(" ") : (e.description ?? "");
    out.push({
      title: clip(title, 120), description: desc ? clip(htmlToText(desc), 400) : null, venue: venue ? htmlToText(venue) : null, address: null,
      starts, url, image: https(e.featured_media_large), source: "opendata", tag: null,
      hint: portugueseHint(`${e.subject ?? ""} ${cats}`),
    });
  }
  return out;
}

/** AgendaLX's categories are in Portuguese; add the English words the matching and categories understand. */
function portugueseHint(s: string): string {
  const t = s.toLowerCase();
  const add: string[] = [s];
  if (/m[uú]sica|concert|jazz|fado|ópera|opera/.test(t)) add.push("music concert");
  if (/teatro/.test(t)) add.push("theatre play");
  if (/exposi|museu|arte|fotografia|design/.test(t)) add.push("exhibition art museum");
  if (/cinema|filme/.test(t)) add.push("film cinema");
  if (/dan[cç]a/.test(t)) add.push("dance");
  if (/gastronomia|vinho|comida/.test(t)) add.push("food wine");
  if (/desporto|corrida|caminhada|passeio|visitas? guiada/.test(t)) add.push("outdoor walk");
  if (/ci[êe]ncia|tecnologia|inform[aá]tica/.test(t)) add.push("tech science");
  if (/literatura|livro|leitura|poesia/.test(t)) add.push("books reading poetry");
  return add.join(" ");
}

// ── Madrid ───────────────────────────────────────────────────────────────────

const MADRID_KINDS: [RegExp, string][] = [
  [/musica|concierto/i, "music concert"], [/teatro|performance/i, "theatre play"], [/cine|audiovisual/i, "film cinema"],
  [/danza|baile/i, "dance"], [/exposicion/i, "exhibition art"], [/conferencia|coloquio/i, "talk conference"],
  [/deport|excursion/i, "sport outdoor"], [/fiesta|festival|verbena/i, "festival party"], [/taller|curso/i, "workshop"],
  [/visita/i, "tour"], [/cuentacuentos|titere|infantil/i, "kids family"], [/gastronom/i, "food"], [/literatura|libro/i, "books reading"],
];

async function madridEvents(from: Date, to: Date): Promise<FreeEvent[]> {
  const j = await getJson("https://datos.madrid.es/egob/catalogo/300107-0-agenda-actividades-eventos.json", 30_000) as { "@graph"?: Record<string, unknown>[] };
  const out: FreeEvent[] = [];
  const seen = new Set<string>();
  const parse = (s: unknown) => {
    const m = typeof s === "string" ? s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/) : null;
    return m ? { y: +m[1], mo: +m[2], d: +m[3], h: +m[4], mi: +m[5] } : null;
  };
  for (const it of j["@graph"] ?? []) {
    const s = parse(it.dtstart), e = parse(it.dtend);
    const title = typeof it.title === "string" ? htmlToText(it.title) : "";
    const url = https(it.link);
    if (!s || !title || !url) continue;
    let starts = zonedToUtc(s.y, s.mo, s.d, s.h, s.mi, 0, "Europe/Madrid");
    // A run (an exhibition, a course) that began earlier and is still on: the next time it is on, at its usual time.
    if (starts < from && e) {
      const ends = zonedToUtc(e.y, e.mo, e.d, e.h, e.mi, 0, "Europe/Madrid");
      if (ends < from) continue;
      const tm = typeof it.time === "string" ? it.time.match(/(\d{1,2}):(\d{2})/) : null;
      const today = new Date(from.getTime());
      let cand = zonedToUtc(today.getUTCFullYear(), today.getUTCMonth() + 1, today.getUTCDate(), tm ? +tm[1] : 12, tm ? +tm[2] : 0, 0, "Europe/Madrid");
      if (cand < from) cand = new Date(cand.getTime() + DAY);
      if (cand > ends) continue;
      starts = cand;
    }
    if (starts < from || starts > to) continue;
    if (seen.has(`${url}|${starts.toISOString()}`)) continue;
    seen.add(`${url}|${starts.toISOString()}`);
    const kind = String(it["@type"] ?? "").split("/").pop() ?? "";
    const addr = (it.address as { area?: { locality?: string; "street-address"?: string } } | undefined)?.area;
    const hint = MADRID_KINDS.filter(([re]) => re.test(kind)).map(([, h]) => h).join(" ");
    out.push({
      title: clip(title, 120), description: typeof it.description === "string" && it.description ? clip(htmlToText(it.description), 400) : null,
      venue: typeof it["event-location"] === "string" ? clip(it["event-location"], 100) : null,
      address: addr ? [addr["street-address"], addr.locality].filter(Boolean).join(", ").toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase()) : null,
      starts, url, image: null, source: "opendata", tag: null, hint: `${hint} ${kind}`.trim(),
    });
  }
  return out;
}

// ── Paris ────────────────────────────────────────────────────────────────────

const PARIS_KINDS: [RegExp, string][] = [
  [/concert|musique|jazz|opéra|opera/i, "music concert"], [/théâtre|theatre|spectacle/i, "theatre play"], [/cinéma|cinema|film/i, "film cinema"],
  [/danse/i, "dance"], [/exposition|musée|musee|art/i, "exhibition art museum"], [/conférence|conference|rencontre|débat/i, "talk conference"],
  [/sport|course|randonn|balade/i, "sport outdoor"], [/fête|fete|festival|soirée|soiree/i, "festival party"], [/atelier|stage/i, "workshop"],
  [/gastronomie|cuisine|marché|marche/i, "food"], [/littérature|litterature|livre|lecture/i, "books reading"], [/enfant|famille/i, "kids family"],
];

async function parisEvents(from: Date, to: Date): Promise<FreeEvent[]> {
  const d0 = from.toISOString().slice(0, 10), d1 = to.toISOString().slice(0, 10);
  // What starts this week (about 500 a week), read in parallel, plus a slice of what is already running (exhibitions…).
  const wStart = encodeURIComponent(`date_start >= date'${d0}' AND date_start <= date'${d1}'`);
  const wOngoing = encodeURIComponent(`date_start < date'${d0}' AND date_end >= date'${d0}'`);
  const base = "https://opendata.paris.fr/api/explore/v2.1/catalog/datasets/que-faire-a-paris-/records";
  const urls = [0, 100, 200, 300, 400, 500].map((o) => `${base}?limit=100&offset=${o}&order_by=date_start&where=${wStart}`)
    .concat([`${base}?limit=100&order_by=date_start%20desc&where=${wOngoing}`]);
  const pages = await Promise.all(urls.map((u) => getJson(u, 25_000).catch(() => null) as Promise<{ results?: Record<string, unknown>[] } | null>));
  const out: FreeEvent[] = [];
  const seen = new Set<string>();
  for (const j of pages) {
    for (const r of j?.results ?? []) {
      const title = typeof r.title === "string" ? htmlToText(r.title) : "";
      const url = https(r.url);
      if (!title || !url) continue;
      // Occurrences look like "2026-11-28T20:00:00+02:00_2026-11-28T22:00:00+02:00;…": the first one inside the window.
      const occ = typeof r.occurrences === "string" ? r.occurrences.split(";").map((o) => new Date(o.split("_")[0])).find((d) => !isNaN(d.getTime()) && d >= from && d <= to) : null;
      const first = new Date(String(r.date_start));
      const starts = occ ?? (!isNaN(first.getTime()) && first >= from && first <= to ? first : null);
      if (!starts || seen.has(url)) continue;
      seen.add(url);
      const tags = [r.qfap_tags, r.universe_tags].flat().filter((x) => typeof x === "string").join(" ");
      const hint = PARIS_KINDS.filter(([re]) => re.test(`${tags} ${title}`)).map(([, h]) => h).join(" ");
      out.push({
        title: clip(title, 120), description: typeof r.lead_text === "string" && r.lead_text ? clip(htmlToText(r.lead_text), 400) : null,
        venue: typeof r.address_name === "string" ? clip(r.address_name, 100) : null,
        address: [r.address_street, r.address_zipcode, r.address_city].filter((x) => typeof x === "string" && x).join(" ") || null,
        starts, url, image: https(r.cover_url), source: "opendata", tag: null, hint: `${hint} ${tags}`.trim(),
      });
    }
  }
  return out;
}

// ── which feed for this search ───────────────────────────────────────────────

const FEEDS: { key: string; lat: number; lng: number; km: number; read: (from: Date, to: Date) => Promise<FreeEvent[]> }[] = [
  { key: "lisbon", lat: 38.7223, lng: -9.1393, km: 35, read: lisbonEvents },
  { key: "madrid", lat: 40.4168, lng: -3.7038, km: 30, read: madridEvents },
  { key: "paris", lat: 48.8566, lng: 2.3522, km: 30, read: parisEvents },
];

/** Events from the city's open-data agenda, if the search is in or near a city that publishes one. */
export async function openDataEvents(a: { lat: number; lng: number; from: Date; to: Date; cache?: FreeCache }): Promise<FreeEvent[]> {
  const feed = FEEDS.find((f) => distanceKm(a.lat, a.lng, f.lat, f.lng) <= f.km);
  if (!feed) return [];
  const day = a.from.toISOString().slice(0, 10);
  return cachedEvents(a.cache, `od:${feed.key}:${day}`, 6 * 3600_000, () => feed.read(a.from, a.to));
}
