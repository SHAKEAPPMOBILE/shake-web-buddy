// Events found on the web are joined through a shared SHAKE plan (see the join-web-event function). The plan is
// identified by a hash of the organizer's page address (a #fragment is kept: venue pages with several events use it
// to tell them apart), so everyone who joins the same event lands in the same plan.

export async function webEventUid(url: string): Promise<string> {
  let clean = url;
  try { const u = new URL(url); u.search = ""; clean = u.toString(); } catch { /* keep as is */ }
  const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(clean));
  return `web:${Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}
