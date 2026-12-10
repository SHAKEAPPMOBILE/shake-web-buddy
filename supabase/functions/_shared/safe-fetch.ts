// Fetch a public web page without ever touching private networks: https only, public DNS only,
// every redirect re-checked. (Same rules as sync-event-source; kept separate so that function
// does not need redeploying.)

const MAX_BYTES = 1_500_000;
const USER_AGENT = "SHAKE-EventCheck/1.0 (+https://www.shakeapp.today)";

function isPrivateIp(ip: string): boolean {
  if (ip.includes(":")) {
    // Only global unicast (2000::/3) counts as public. That rules out loopback, link-local, unique-local, IPv4-mapped
    // (::ffff:a.b.c.d, in dotted or hex form, which can hide 127.x / 169.254.x) and NAT64 in one test; 6to4 (2002::/16)
    // also embeds an IPv4 address, so it is refused too.
    const l = ip.toLowerCase();
    return !/^[23]/.test(l) || l.startsWith("2002:");
  }
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n))) return true;
  return p[0] === 10 || p[0] === 127 || p[0] === 0 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
    (p[0] === 192 && p[1] === 168) || (p[0] === 169 && p[1] === 254) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127) || p[0] >= 224;
}

async function isPublicHost(u: URL): Promise<boolean> {
  if (u.protocol !== "https:") return false;
  const host = u.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".localhost")) return false;
  if (/^[\d.]+$/.test(host) || host.includes(":")) return false;
  const addrs: string[] = [];
  for (const type of ["A", "AAAA"] as const) {
    try { addrs.push(...await Deno.resolveDns(host, type)); } catch { /* none of this type */ }
  }
  return addrs.length > 0 && !addrs.some(isPrivateIp);
}

export type PageResult =
  | { ok: true; html: string; finalUrl: string }
  | { ok: false; reason: "blocked" | "unreachable" | "denied" | "missing" };

/** Read one page. "denied" = the site refused a robot (401/403/429): the page may well exist. */
export async function fetchPage(url: string, timeoutMs = 8000): Promise<PageResult> {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    let u: URL;
    try { u = new URL(current); } catch { return { ok: false, reason: "blocked" }; }
    if (!(await isPublicHost(u))) return { ok: false, reason: "blocked" };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(u, { redirect: "manual", signal: ctrl.signal, headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5" } });
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        current = new URL(res.headers.get("location")!, u).toString();
        continue;
      }
      if (res.status === 401 || res.status === 403 || res.status === 429) return { ok: false, reason: "denied" };
      if (res.status === 404 || res.status === 410) return { ok: false, reason: "missing" };
      if (!res.ok) return { ok: false, reason: "unreachable" };
      const reader = res.body?.getReader();
      const chunks: Uint8Array[] = []; let total = 0;
      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length; chunks.push(value);
        if (total > MAX_BYTES) { await reader.cancel(); break; }
      }
      const merged = new Uint8Array(Math.min(total, MAX_BYTES));
      let off = 0;
      for (const c of chunks) { const part = c.subarray(0, merged.length - off); merged.set(part, off); off += part.length; if (off >= merged.length) break; }
      return { ok: true, html: new TextDecoder().decode(merged), finalUrl: current };
    } catch {
      return { ok: false, reason: "unreachable" };
    } finally { clearTimeout(timer); }
  }
  return { ok: false, reason: "unreachable" };
}
