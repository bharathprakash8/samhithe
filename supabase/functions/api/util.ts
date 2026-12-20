// Small helpers shared by the Samhithe Admin API (ported from the Apps Script backend).
export const TZ = "Asia/Kolkata";
export const CFG = {
  PORTAL_URL: "https://www.samhithe.in/admin/",
  SESSION_HOURS: 6, RESET_MINUTES: 30, MAX_FAILS: 5, LOCK_MINUTES: 15, MIN_PASSWORD: 10, HASH_ROUNDS: 1200, PRICE_INR: 1000,
};
export const STATUSES = ["To verify", "Verified", "Problem"];
export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const SETTING_LABELS = ["Session length (minutes)", "Gap between sessions (minutes)", "Minimum notice (hours)", "Booking window (days ahead)"];
export const ENQUIRY_STATUSES = ["New", "Called", "Follow up", "Closed"];
export const STAGES = ["Enquiry", "Intake received", "First session", "Ongoing", "Paused", "Closed"];
export const CLIENT_CATS = [["intake", "1 Intake & hypotheses"], ["notes", "2 Session notes"], ["materials", "3 Materials"], ["reports", "4 Reports & letters"]];
export const SCHOOL_CATS = [["agreements", "Agreements"], ["workshops", "Workshops"], ["invoices", "Invoices"], ["other", "Other"]];
export const SCHOOL_STATUSES = ["Lead", "In talks", "Partner", "Past"];
export const WORKSHOP_STATUSES = ["Planned", "Held", "Report sent", "Cancelled"];
export const POST_STATUSES = ["Planned", "Drafted", "Approved", "Designed", "Posted", "Skipped"];
export const SEED_STATUSES = ["Idea", "Drafting", "Ready", "Used", "Dropped"];
export const SEED_SOURCES = ["Parent talk question", "Consultation theme", "Team idea", "Comment / DM", "Calendar moment", "Other"];
export const MKT_BRANCHES = ["Mirror Stories", "Myth-busters", "Everyday moments", "Feelings and words", "Family and generations", "When to get support", "Teachers", "Principals and owners"];
export const MKT_AUDIENCES = ["Parents", "Teachers", "Principals"];
export const DEFAULT_TEMPLATES: string[][] = [
  ["confirm", "Session confirmed", "Your session with Nidhi is confirmed – {date}",
    "Hi {parent}, this is Nidhi from Samhithe. Your session for {child} is confirmed for {date} at {time} (India time).\n\nGoogle Meet link: {meet}\n\nSee you then!\nNidhi"],
  ["payment_ok", "Payment received", "Payment received – thank you",
    "Hi {parent}, I have received your payment of ₹{fee} for {child}'s session on {date} at {time}. Thank you!\n\nGoogle Meet link: {meet}\n\nNidhi"],
  ["reminder", "Session reminder", "Reminder: your session with Nidhi on {date}",
    "Hi {parent}, a gentle reminder of your session with Nidhi for {child} on {date} at {time} (India time).\n\nGoogle Meet link: {meet}\n\nSee you soon,\nNidhi"],
  ["payment_issue", "Payment issue", "About your payment for {date}",
    "Hi {parent}, I could not find your payment of ₹{fee} for {child}'s session on {date} at {time}. Could you please check and share the UPI transaction ID or a fresh screenshot? Thank you.\n\nNidhi"],
  ["rescheduled", "Session moved", "Your session with Nidhi has moved to {date}",
    "Hi {parent}, your session for {child} has been moved to {date} at {time} (India time). The Google Meet link stays the same: {meet}\n\nAn updated calendar invite is on its way. See you then!\nNidhi"],
  ["cancelled", "Session cancelled", "Your session with Nidhi on {date} is cancelled",
    "Hi {parent}, your session for {child} on {date} at {time} has been cancelled. {reason}\n\nI will be in touch about a new time or a refund. Sorry for the inconvenience.\nNidhi"],
];

export const iso = (v: unknown) => { if (!v) return ""; const d = new Date(v as string); return isNaN(+d) ? "" : d.toISOString(); };
/** yyyy-MM-dd in India time */
export const ymdIST = (d: Date | string | number = new Date()) => {
  const x = new Date(d as string); if (isNaN(+x)) return "";
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(x);
};
export const ymdStr = (v: unknown) => { if (!v) return ""; const m = String(v).match(/^\d{4}-\d{2}-\d{2}/); return m ? m[0] : ymdIST(v as string); };
export const ymdOk = (s: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || "")) ? String(s) : "";
/** midnight IST of a yyyy-MM-dd as a Date */
export const ymdDate = (s: string) => new Date(s + "T00:00:00+05:30");
export const fmt = (d: Date | string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, ...o }).format(new Date(d));
export const dl = (v: string) => { if (!v) return ""; const d = /^\d{4}-\d{2}-\d{2}$/.test(v) ? ymdDate(v) : new Date(v); return isNaN(+d) ? String(v) : fmt(d, { day: "numeric", month: "short" }); };
export const norm = (s: unknown) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
export const phoneKey = (p: unknown) => String(p || "").replace(/\D/g, "").slice(-10);
export const list = (v: unknown) => String(v || "").split(/\s*[,;\n]\s*/).map((x) => x.trim()).filter(Boolean);
export const esc = (s: string) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" } as Record<string, string>)[c]);
export const first = (s: unknown) => String(s || "").trim().split(/\s+/)[0];
export const emailOk = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
export const rand = () => { const b = new Uint8Array(32); crypto.getRandomValues(b); return [...b].map((x) => x.toString(16).padStart(2, "0")).join(""); };
export const uuid8 = () => crypto.randomUUID().slice(0, 8);
export async function sha(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
/** Same scheme as the Apps Script backend: HMAC-SHA256(pepper) over "salt|password", then 1200 more rounds, base64. */
export async function hashPw(pw: string, salt: string, pepper: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pepper), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  let h = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(salt + "|" + pw)));
  for (let i = 0; i < CFG.HASH_ROUNDS; i++) h = new Uint8Array(await crypto.subtle.sign("HMAC", key, h));
  let bin = ""; h.forEach((c) => bin += String.fromCharCode(c)); return btoa(bin);
}
export function passwordProblem(pw: string) {
  if (pw.length < CFG.MIN_PASSWORD) return "Please use at least " + CFG.MIN_PASSWORD + " characters.";
  if (!/[a-zA-Z]/.test(pw) || !/[0-9]/.test(pw)) return "Please use both letters and numbers.";
  return "";
}
export const mins = (t: unknown) => { const m = String(t || "").match(/^(\d{1,2}):(\d{2})$/); if (!m || +m[1] > 24 || +m[2] > 59) return null; return Math.min(+m[1] * 60 + +m[2], 1440); };
export const ampm = (m: number) => { const h = Math.floor(m / 60), mm = ("0" + (m % 60)).slice(-2); return ((h % 12) || 12) + ":" + mm + " " + (h < 12 || h === 24 ? "AM" : "PM"); };
export const to24 = (s: unknown) => {
  const m = String(s || "").trim().toLowerCase().replace(/\./g, ":").match(/^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(am|pm)?$/);
  if (!m) return ""; let h = +m[1]; const mm = +(m[2] || 0); if (m[3]) h = h % 12 + (m[3] === "pm" ? 12 : 0);
  return ("0" + h).slice(-2) + ":" + ("0" + mm).slice(-2);
};
export function wrapMail(inner: string) {
  return '<div style="background:#FDF8F5;padding:28px 16px;font-family:Helvetica,Arial,sans-serif;color:#2B2622;line-height:1.6">' +
    '<div style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #EADFD4;border-radius:18px;padding:30px">' +
    '<div style="color:#CB5521;font-family:Georgia,serif;font-size:20px;margin-bottom:18px">Samhithe <span style="color:#4D7A2E;font-family:Helvetica,Arial,sans-serif;font-size:11px;letter-spacing:.18em">CHILD AND FAMILY WELLNESS</span></div>' +
    inner + "</div></div>";
}
/** Placeholders that templates may use. Single source of truth for the server, the admin and the AI template writer.
 *  `from` says where the value comes from when a message is filled in. */
export const PLACEHOLDERS: { key: string; label: string; example: string; from: string; audience: "parent" | "school" | "both" }[] = [
  { key: "parent", label: "Parent's first name", example: "Anita", from: "booking / client", audience: "parent" },
  { key: "child", label: "Child's first name", example: "Aarav", from: "booking / client", audience: "parent" },
  { key: "child_age", label: "Child's age", example: "6", from: "booking", audience: "parent" },
  { key: "date", label: "Session date", example: "Monday, 12 January", from: "booking", audience: "parent" },
  { key: "time", label: "Session time", example: "6:00 PM", from: "booking", audience: "parent" },
  { key: "meet", label: "Google Meet link", example: "https://meet.google.com/abc-defg-hij", from: "booking", audience: "parent" },
  { key: "fee", label: "Fee (₹)", example: "1,000", from: "booking fee or workshop fee", audience: "both" },
  { key: "school", label: "School name", example: "Little Oaks Preschool", from: "client or school", audience: "both" },
  { key: "stage", label: "Client stage", example: "Ongoing", from: "client", audience: "parent" },
  { key: "follow_up_date", label: "Follow-up date", example: "Friday, 16 January", from: "client or school", audience: "both" },
  { key: "reason", label: "Reason (cancellations)", example: "Nidhi is unwell", from: "typed when cancelling", audience: "parent" },
  { key: "nidhi_name", label: "Nidhi's name", example: "Nidhi Rao", from: "fixed", audience: "both" },
  { key: "booking_link", label: "Booking page link", example: "https://www.samhithe.in/booking/", from: "fixed", audience: "both" },
  { key: "intake_link", label: "Intake form link (on the booking page)", example: "https://www.samhithe.in/booking/", from: "fixed", audience: "parent" },
  { key: "contact_person", label: "School contact's first name", example: "Priya", from: "school", audience: "school" },
  { key: "workshop_title", label: "Workshop / talk title", example: "Calm Before Exams", from: "workshop", audience: "school" },
  { key: "workshop_date", label: "Workshop / talk date", example: "Saturday, 24 January", from: "workshop", audience: "school" },
];
export const PLACEHOLDER_KEYS = PLACEHOLDERS.map((p) => p.key);
export const FIXED_VALUES: Record<string, string> = {
  nidhi_name: "Nidhi Rao", booking_link: "https://www.samhithe.in/booking/", intake_link: "https://www.samhithe.in/booking/",
};
const longDate = (d: string | Date) => fmt(d, { weekday: "long", day: "numeric", month: "long" }).replace(/^(\w+) (\d+) (\w+)$/, "$1, $2 $3");
/** Values for every placeholder, from a booking-like object (bk) plus optional extra fields (client, school, workshop, reason …). */
export function fillValues(bk: any, extra?: any): Record<string, string> {
  const e = extra || {}, b = bk || {}, st = b.start ? new Date(b.start) : null;
  const map: Record<string, string> = { ...FIXED_VALUES,
    parent: first(b.parent || e.parent), child: first(b.child || e.child), child_age: String(b.age || e.child_age || ""),
    date: st ? longDate(st) : "", time: st ? fmt(st, { hour: "numeric", minute: "2-digit", hour12: true }).replace(/\s?(am|pm)$/i, (x) => " " + x.trim().toUpperCase()) : "",
    meet: b.meet || "", fee: Number(e.fee || CFG.PRICE_INR).toLocaleString("en-IN"), reason: e.reason || "",
    school: e.school || "", stage: e.stage || "", follow_up_date: e.follow_up_date ? longDate(String(e.follow_up_date).length === 10 ? e.follow_up_date + "T12:00:00+05:30" : e.follow_up_date) : "",
    contact_person: first(e.contact_person || ""), workshop_title: e.workshop_title || "",
    workshop_date: e.workshop_date ? longDate(String(e.workshop_date).length === 10 ? e.workshop_date + "T12:00:00+05:30" : e.workshop_date) : "",
  };
  return map;
}
/** Fills {placeholders}. Known placeholders without a value become empty; unknown ones stay visible so mistakes are obvious. */
export const fill = (t: string, bk: any, extra?: any) => {
  const map = fillValues(bk, extra);
  return String(t || "").replace(/\{(\w+)\}/g, (m, k) => k in map ? map[k] : m).replace(/[ \t]+\n/g, "\n");
};
/** Placeholders used in a text that are not in the allowed list. */
export const unknownPlaceholders = (t: string) => [...new Set([...String(t || "").matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((k) => !PLACEHOLDER_KEYS.includes(k)))];
export const SENDER_NAME = "Samhithe – Nidhi Rao";
export const safeName = (s: unknown) => String(s || "").replace(/[\\/:*?"<>|#]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
/** Short code from a key, used in folder names (same as the old sha_(key).slice(0, 4)). */
export const code4 = async (key: string) => (await sha(String(key))).slice(0, 4);
export const b64 = (bytes: Uint8Array) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
export const unb64 = (s: string) => { const bin = atob(String(s || "").replace(/^data:[^,]*,/, "")); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; };
/** MD5 hex of bytes (Web Crypto has no MD5; matches Drive's md5Checksum so duplicates are recognised). */
export function md5(bytes: Uint8Array): string {
  const K = new Int32Array(64), S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;
  const n = bytes.length, total = ((n + 8) >>> 6) + 1, M = new Int32Array(total * 16);
  for (let i = 0; i < n; i++) M[i >> 2] |= bytes[i] << ((i % 4) * 8);
  M[n >> 2] |= 0x80 << ((n % 4) * 8);
  M[total * 16 - 2] = (n * 8) | 0; M[total * 16 - 1] = Math.floor(n / 0x20000000);
  let a0 = 0x67452301, b0 = 0xefcdab89 | 0, c0 = 0x98badcfe | 0, d0 = 0x10325476;
  for (let blk = 0; blk < total * 16; blk += 16) {
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F: number, g: number;
      if (i < 16) { F = (B & C) | (~B & D); g = i; } else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; } else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      F = (F + A + K[i] + M[blk + g]) | 0; A = D; D = C; C = B; B = (B + ((F << S[i]) | (F >>> (32 - S[i])))) | 0;
    }
    a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
  }
  return [a0, b0, c0, d0].map((v) => [0, 8, 16, 24].map((s) => ((v >>> s) & 255).toString(16).padStart(2, "0")).join("")).join("");
}
