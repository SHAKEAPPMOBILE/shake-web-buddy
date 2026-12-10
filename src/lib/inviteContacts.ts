import { hashContactValues, normalizePhone, sha256Hex } from "@/lib/contactMatching";

/** A phone contact who is not on SHAKE yet, ready to be invited. Lives only on the device (never sent to the server, except an email address the member chooses to invite). */
export interface InvitableContact {
  /** Stable id for "already invited" memory: the hash of the contact's first phone / email. */
  key: string;
  name: string;
  phone: string | null;
  email: string | null;
}

export interface DeviceContact {
  name: string;
  emails: string[];
  phones: string[];
}

const cleanEmail = (e: string) => e.trim().toLowerCase();
const looksLikeEmail = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
/** Same rule the matcher uses: fewer than 7 digits is junk, not a phone number. */
const usablePhone = (p: string) => normalizePhone(p).length >= 7;

/**
 * Contacts none of whose phone numbers / emails matched a member. `matchedHashes` is what the match-contacts function
 * says hit; a contact is "on SHAKE" if any of its values did.
 */
export async function buildInvitable(contacts: DeviceContact[], matchedHashes: Set<string>): Promise<InvitableContact[]> {
  const out: InvitableContact[] = [];
  const seen = new Set<string>();
  for (const c of contacts) {
    const name = c.name.trim();
    const phones = c.phones.filter(usablePhone);
    const emails = c.emails.map(cleanEmail).filter(looksLikeEmail);
    if (!name || (phones.length === 0 && emails.length === 0)) continue;
    const hashes = await hashContactValues([{ emails, phones }]);
    if (hashes.some((h) => matchedHashes.has(h))) continue;
    const key = hashes[0] ?? (await sha256Hex(name));
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, name, phone: phones[0] ?? null, email: emails[0] ?? null });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export const firstName = (full: string) => full.trim().split(/\s+/)[0] ?? "";

/**
 * wa.me needs the number with its country code. A contact saved as "+351 912…" or "00351 912…" has it; one saved as a
 * local number does not, and guessing a country would message a stranger, so that one opens WhatsApp with the text and
 * lets the member pick the chat.
 */
export function whatsappUrl(phone: string | null, text: string): string {
  const raw = (phone ?? "").trim();
  const international = raw.startsWith("+") || raw.startsWith("00");
  const digits = normalizePhone(raw).replace(/^00/, "");
  const q = `text=${encodeURIComponent(text)}`;
  return international && digits.length >= 7 ? `https://wa.me/${digits}?${q}` : `https://wa.me/?${q}`;
}

/** sms: links separate the body with "&" on iOS and "?" on Android. */
export function smsUrl(phone: string, text: string, ios: boolean): string {
  const number = phone.replace(/[^\d+]/g, "");
  return `sms:${number}${ios ? "&" : "?"}body=${encodeURIComponent(text)}`;
}

const INVITED_KEY = "shake_invited_contacts";
export function loadInvited(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(INVITED_KEY) ?? "[]") as string[]); } catch { return new Set(); }
}
export function saveInvited(keys: Set<string>) {
  try { localStorage.setItem(INVITED_KEY, JSON.stringify([...keys].slice(-2000))); } catch { /* storage full or blocked: the check just won't persist */ }
}
