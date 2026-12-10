// Events found on the web are joined through a shared SHAKE plan (see the join-web-event function). The plan is
// identified by a hash of the event's page address AND its start time, so everyone who joins the same event lands in the
// same plan, while two different events never merge: pages that tell events apart by a query parameter (?event=123) keep
// that parameter, and an event that repeats on one page (a weekly night) gets one plan per date. Tracking parameters
// (utm_*, fbclid...) and the #fragment's absence/presence never split a plan. KEEP IN SYNC with join-web-event.

const TRACKING = /^(utm_|fbclid$|gclid$|msclkid$|mc_|igshid$|ref$|ref_|source$|_hs)/i;

async function sha1(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The page address without tracking parameters, keeping everything that identifies the event. */
export function eventPageKey(url: string): string {
  try {
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
    u.searchParams.sort();
    return u.toString();
  } catch { return url; }
}

/** Plans made before 2026-12-10 were keyed on the address with the whole query string removed. */
async function legacyUid(url: string): Promise<string> {
  let clean = url;
  try { const u = new URL(url); u.search = ""; clean = u.toString(); } catch { /* keep as is */ }
  return `web:${await sha1(clean)}`;
}

export async function webEventUid(url: string, startsAt: string): Promise<string> {
  const when = new Date(startsAt);
  const stamp = isNaN(when.getTime()) ? "" : when.toISOString();
  return `web:${await sha1(`${eventPageKey(url)}|${stamp}`)}`;
}

/** Both keys an event's shared plan can have: the current one, and the old one (only valid if the plan starts at the same time). */
export async function webEventUids(url: string, startsAt: string): Promise<{ current: string; legacy: string }> {
  return { current: await webEventUid(url, startsAt), legacy: await legacyUid(url) };
}

/** Picks the event's plan out of the rows found for its keys: the current key, else an old-key plan at the very same time. */
export function pickWebEventPlan<T extends { external_uid: string; scheduled_for: string | null }>(rows: T[], keys: { current: string; legacy: string }, startsAt: string): T | null {
  const cur = rows.find((r) => r.external_uid === keys.current);
  if (cur) return cur;
  const t = new Date(startsAt).getTime();
  return rows.find((r) => r.external_uid === keys.legacy && r.scheduled_for && new Date(r.scheduled_for).getTime() === t) ?? null;
}
