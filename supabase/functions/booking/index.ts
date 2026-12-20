// Samhithe – public session booking (www.samhithe.in/booking), on Supabase.
// Same requests and answers as the old Apps Script booking engine (apps-script/booking/Code.gs):
//   GET  ?action=slots           → open slots, date-wise (availability minus time off, calendar events and bookings)
//   POST {action:"book"}         → screenshot to Drive, Calendar event with Meet link, booking row, emails
//   POST {action:"lookup"}       → returning-parent check (email AND phone match an earlier intake)
//   POST {action:"callback"}     → school / preschool call-back request
// The page posts JSON as text/plain (no CORS preflight). Data lives in Supabase tables (RLS, no public
// policies), so everything goes through this function with the service client.
import { db } from "../_shared/db.ts";
import { calendar, drive, sendMail } from "../_shared/gapi.ts";

/* ───────── settings ───────── */
const CONFIG = {
  SESSION_TITLE: "Parent Consultation with Nidhi",
  PRICE_INR: 1000,
  UPI_ID: "nidhirao.1997-2@okaxis",
  UPI_NAME: "Nidhi Rao",
  SESSION_MINUTES: 60, GAP_MINUTES: 15, MIN_NOTICE_HOURS: 12, DAYS_AHEAD: 30,   // defaults; "availability" settings override
  BUFFER_MINUTES: 0,
  NOTIFY_CC: "nidhirao.1997@gmail.com",
  MAX_SCREENSHOT_MB: 8,
  FOLDER_NAME: "Samhithe – Payment Screenshots",
};
type Cfg = typeof CONFIG;
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DEFAULT_AVAILABILITY = [
  ["Monday", "6:00 PM", "9:30 PM"], ["Tuesday", "11:00 AM", "1:15 PM"], ["Tuesday", "4:30 PM", "5:30 PM"], ["Tuesday", "6:00 PM", "9:30 PM"],
  ["Wednesday", "6:00 PM", "9:30 PM"], ["Thursday", "11:00 AM", "1:15 PM"], ["Thursday", "6:00 PM", "9:30 PM"], ["Friday", "6:00 PM", "9:30 PM"],
  ["Saturday", "11:00 AM", "1:15 PM"],
];
const SETTINGS_ROWS: [string, keyof Cfg][] = [
  ["Session length (minutes)", "SESSION_MINUTES"], ["Gap between sessions (minutes)", "GAP_MINUTES"],
  ["Minimum notice (hours)", "MIN_NOTICE_HOURS"], ["Booking window (days ahead)", "DAYS_AHEAD"],
];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
const json = (o: unknown) => new Response(JSON.stringify(o), { headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });

/* ───────── India time helpers (IST = UTC+5:30, no daylight saving) ───────── */
const IST = 330 * 60000;
const ist = (d: Date) => new Date(d.getTime() + IST);                 // read with getUTC*
const pad2 = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => { const x = ist(d); return x.getUTCFullYear() + "-" + pad2(x.getUTCMonth() + 1) + "-" + pad2(x.getUTCDate()); };
const hm12 = (d: Date) => { const x = ist(d), h = x.getUTCHours(); return ((h % 12) || 12) + ":" + pad2(x.getUTCMinutes()) + " " + (h < 12 ? "AM" : "PM"); };
const whenText = (d: Date) => { const x = ist(d); return DAY_NAMES[x.getUTCDay()] + ", " + x.getUTCDate() + " " + MONTHS[x.getUTCMonth()] + " " + x.getUTCFullYear() + " at " + hm12(d); };
/** Midnight (IST) of the day `i` days after the IST day containing `d`. */
const istDay = (d: Date, i = 0) => { const x = ist(d); return new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate() + i) - IST); };
const atMinutes = (day: Date, mins: number) => new Date(day.getTime() + mins * 60000);

function clean(v: unknown, max: number) { return String(v == null ? "" : v).replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max); }
function esc(s: unknown) { return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" } as Record<string, string>)[c]); }
const phoneKey = (p: unknown) => String(p || "").replace(/\D/g, "").slice(-10);
function dayIndex(s: unknown) { const k = String(s || "").trim().slice(0, 3).toLowerCase(); return DAY_NAMES.findIndex((d) => d.slice(0, 3).toLowerCase() === k); }
/** "6:00 PM", "6 pm", "18:00", "18.30" → minutes after midnight (null if unreadable). */
function parseTime(s: unknown) {
  const m = String(s || "").trim().toLowerCase().replace(/\./g, ":").match(/^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(am|pm)?$/);
  if (!m) return null;
  let h = +m[1]; const min = +(m[2] || 0);
  if (m[3]) h = h % 12 + (m[3] === "pm" ? 12 : 0);
  if (h > 24 || min > 59) return null;
  return Math.min(h * 60 + min, 24 * 60);
}

/* ───────── data access ───────── */
async function setting<T>(key: string, d: T): Promise<T> {
  const { data, error } = await db.from("app_settings").select("value").eq("key", key).limit(1);
  if (error) throw new Error(error.message);
  return data && data.length ? data[0].value as T : d;
}
async function putSetting(key: string, value: unknown) {
  const { error } = await db.from("app_settings").upsert({ key, value, updated_at: new Date().toISOString() });
  if (error) throw new Error(error.message);
}
async function log(user: string, action: string, detail = "") {
  try { await db.from("audit_log").insert({ username: user.slice(0, 120), action, detail: detail.slice(0, 300) }); } catch (_) { /* never block */ }
}
/** Simple rate limit: how many times `key` did `action` in the last hour (counted in audit_log). */
async function attempts(action: string, key: string) {
  const { count } = await db.from("audit_log").select("id", { count: "exact", head: true })
    .eq("action", action).eq("username", key.slice(0, 120)).gte("at", new Date(Date.now() - 3600000).toISOString());
  return count || 0;
}

/** Availability, time off and settings (written by the admin's Availability screen). */
async function loadAvailability() {
  const a = await setting<any>("availability", null);
  const cfg: Cfg = { ...CONFIG };
  ((a && a.settings) || []).forEach((r: any) => {
    const row = SETTINGS_ROWS.filter((x) => x[0] === r.label)[0], v = Number(r.value);
    if (row && r.value !== "" && r.value != null && isFinite(v) && v >= 0) (cfg as any)[row[1]] = v;
  });
  cfg.SESSION_MINUTES = Math.max(15, cfg.SESSION_MINUTES);
  cfg.DAYS_AHEAD = Math.min(Math.max(1, cfg.DAYS_AHEAD), 90);
  const weekly: Record<number, [number, number][]> = {};
  const rows = a && Array.isArray(a.weekly) ? a.weekly : DEFAULT_AVAILABILITY;
  rows.forEach((r: any) => {
    const d = dayIndex(r[0]), s = parseTime(r[1]), e = parseTime(r[2]);
    if (d < 0 || s == null || e == null || e <= s) return;
    (weekly[d] = weekly[d] || []).push([s, e]);
  });
  const off: Record<string, true> = {};
  ((a && a.timeOff) || []).forEach((r: any) => {
    const s = /^\d{4}-\d{2}-\d{2}/.test(String(r[0] || "")) ? String(r[0]).slice(0, 10) : "";
    if (!s) return;
    const e = /^\d{4}-\d{2}-\d{2}/.test(String(r[1] || "")) ? String(r[1]).slice(0, 10) : s;
    for (let d = new Date(s + "T00:00:00Z"), n = 0; d.toISOString().slice(0, 10) <= e && n < 400; d = new Date(d.getTime() + 86400000), n++) off[d.toISOString().slice(0, 10)] = true;
  });
  return { cfg, weekly, off };
}

type Busy = { s: number; e: number };
/** Calendar events (not all-day, not declined) plus booked sessions in the database. */
async function readBusy(from: Date, to: Date, cfg: Cfg): Promise<Busy[]> {
  const pad = cfg.BUFFER_MINUTES * 60000, busy: Busy[] = [];
  const [events, rows] = await Promise.all([
    calendar.listEvents(from.toISOString(), to.toISOString()),
    db.from("bookings").select("session_start,session_end,booking_status").lt("session_start", to.toISOString()).gt("session_end", from.toISOString()),
  ]);
  (events || []).forEach((ev: any) => {
    if (ev.status === "cancelled" || !ev.start || !ev.start.dateTime) return;          // all-day events don't block
    if ((ev.attendees || []).some((a: any) => a.self && a.responseStatus === "declined")) return;
    busy.push({ s: new Date(ev.start.dateTime).getTime() - pad, e: new Date(ev.end.dateTime).getTime() + pad });
  });
  if (rows.error) throw new Error(rows.error.message);
  (rows.data || []).forEach((r: any) => {
    if (String(r.booking_status || "") === "Cancelled") return;
    busy.push({ s: new Date(r.session_start).getTime() - pad, e: new Date(r.session_end).getTime() + pad });
  });
  return busy;
}
const overlaps = (s: number, e: number, busy: Busy[]) => busy.some((b) => s < b.e && e > b.s);

/* ───────── slots: served from a shared cache (app_settings "cache:slots") so parents get them instantly.
   Fresh for 60 s; after that the stale copy is returned at once and refreshed in the background.
   Cleared when a session is booked and when availability is saved in the admin. ───────── */
const SLOT_KEY = "cache:slots", SLOT_FRESH_MS = 60000;
let SLOTS: { at: number; v: any } | null = null;          // per-instance copy, avoids a DB read on hot instances
let REFRESHING: Promise<any> | null = null;
async function refreshSlots() {
  if (!REFRESHING) REFRESHING = (async () => {
    try {
      const v = await getSlots(), at = Date.now();
      SLOTS = { at, v };
      await db.from("app_settings").upsert({ key: SLOT_KEY, value: { at, payload: v }, updated_at: new Date().toISOString() });
      return v;
    } finally { REFRESHING = null; }
  })();
  return REFRESHING;
}
async function clearSlotCache() {
  SLOTS = null;
  try { await db.from("app_settings").delete().eq("key", SLOT_KEY); } catch (_) { /* next read recomputes */ }
}
/** Slot list for the page: instant from cache, stale-while-revalidate. */
async function cachedSlots() {
  if (SLOTS && Date.now() - SLOTS.at < SLOT_FRESH_MS) return SLOTS.v;
  const row = await setting<any>(SLOT_KEY, null);
  if (row && row.payload && row.at) {
    if (!SLOTS || row.at > SLOTS.at) SLOTS = { at: Number(row.at), v: row.payload };
    if (Date.now() - Number(row.at) >= SLOT_FRESH_MS) later(refreshSlots());
    return row.payload;
  }
  if (SLOTS) { later(refreshSlots()); return SLOTS.v; }
  return await refreshSlots();
}
async function getSlots() {
  const { cfg, weekly, off } = await loadAvailability();
  const now = new Date(), earliest = now.getTime() + cfg.MIN_NOTICE_HOURS * 3600000;
  const rangeStart = istDay(now), rangeEnd = istDay(now, cfg.DAYS_AHEAD + 1);
  const busy = await readBusy(rangeStart, rangeEnd, cfg);
  const len = cfg.SESSION_MINUTES * 60000, step = (cfg.SESSION_MINUTES + cfg.GAP_MINUTES) * 60000;
  const days = [];
  for (let i = 0; i <= cfg.DAYS_AHEAD; i++) {
    const day = istDay(now, i), key = ymd(day), x = ist(day);
    const slots: any[] = [], seen: Record<number, true> = {};
    if (!off[key]) {
      (weekly[x.getUTCDay()] || []).forEach((w) => {
        const ws = atMinutes(day, w[0]).getTime(), we = atMinutes(day, w[1]).getTime();
        for (let t = ws; t + len <= we; t += step) {
          if (seen[t] || t < earliest || overlaps(t, t + len, busy)) continue;
          seen[t] = true;
          slots.push({ start: new Date(t).toISOString(), label: hm12(new Date(t)), t });
        }
      });
    }
    slots.sort((a, b) => a.t - b.t).forEach((s) => delete s.t);
    days.push({ date: key, weekday: DAY_NAMES[x.getUTCDay()].slice(0, 3), day: String(x.getUTCDate()), month: MONTHS[x.getUTCMonth()].slice(0, 3),
      long: DAY_NAMES[x.getUTCDay()] + ", " + x.getUTCDate() + " " + MONTHS[x.getUTCMonth()], slots });
  }
  return { ok: true, title: cfg.SESSION_TITLE, minutes: cfg.SESSION_MINUTES, price: cfg.PRICE_INR, upi: { id: cfg.UPI_ID, name: cfg.UPI_NAME },
    maxScreenshotMb: cfg.MAX_SCREENSHOT_MB, source: "sheet", days };
}

/* ───────── where alerts go and where screenshots are kept ───────── */
async function bookingCfg() {
  const b = await setting<any>("booking", {}), g = await setting<any>("google:oauth", {});
  return { notify: String(b.notifyEmail || g.email || ""), cc: String(b.notifyCc ?? CONFIG.NOTIFY_CC), folderId: String(b.screenshotFolderId || "") };
}
async function screenshotFolder() {
  const b = await setting<any>("booking", {});
  if (b.screenshotFolderId) return String(b.screenshotFolderId);
  const name = CONFIG.FOLDER_NAME.replace(/'/g, "\\'");
  const found = await drive.list("name = '" + name + "' and mimeType = 'application/vnd.google-apps.folder' and trashed = false", "files(id,name)", 5);
  let id = found && found[0] && found[0].id;
  if (!id) { const f: any = await (drive as any).createFolder(CONFIG.FOLDER_NAME); id = f && f.id; }
  if (!id) throw new Error("No screenshot folder");
  await putSetting("booking", { ...b, screenshotFolderId: id });
  return String(id);
}

/* ───────── booking ───────── */
function validate(f: any, shot: any, cfg: Cfg) {
  if (!f.start || isNaN(new Date(f.start).getTime())) return "Please choose a date and time.";
  if (!f.childName) return "Please enter your child's name.";
  if (!f.childAge) return "Please enter your child's age.";
  if (!f.parentName) return "Please enter your name.";
  if (!EMAIL_RE.test(f.email)) return "Please enter a valid email address — your Meet link is sent there.";
  if (f.phone.replace(/\D/g, "").length < 10) return "Please enter a valid phone number.";
  if (!shot || !shot.data) return "Please upload the screenshot of your payment.";
  if (!/^(image\/(png|jpe?g|webp|heic|heif)|application\/pdf)$/i.test(shot.type || "")) return "The payment screenshot must be an image (JPG, PNG) or PDF.";
  if (String(shot.data).length * 0.75 > cfg.MAX_SCREENSHOT_MB * 1024 * 1024) return "The screenshot is too large. Please upload one under " + cfg.MAX_SCREENSHOT_MB + " MB.";
  return "";
}
function b64bytes(s: string) { const bin = atob(String(s).replace(/^data:[^,]*,/, "")); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }

async function book(b: any) {
  if (b.website) return { ok: true, message: "Thank you." };            // honeypot: silently ignore bots
  const { cfg } = await loadAvailability();
  const f = {
    start: String(b.start || ""), childName: clean(b.childName, 80), childAge: clean(b.childAge, 20), parentName: clean(b.parentName, 80),
    email: clean(b.email, 120).toLowerCase(), phone: String(b.phone || "").replace(/[^\d+]/g, "").slice(0, 15),
    payerUpi: clean(b.payerUpi, 80), notes: clean(b.notes, 1000),
  };
  const err = validate(f, b.screenshot, cfg);
  if (err) return { ok: false, message: err };

  // First-time parents must send the intake; returning parents must already have one on file.
  const who = b.who === "returning" ? "returning" : "new";
  const intake = (Array.isArray(b.intake) ? b.intake : []).filter((x: any) => Array.isArray(x) && x[0]).slice(0, 60)
    .map((x: any) => [clean(x[0], 300), clean(x[1], 3000), clean(x[2], 40), Array.isArray(x[3]) ? x[3].slice(0, 30).map((v: any) => clean(v, 300)) : null]);
  if (who === "returning" && !(await intakeMatch(f.email, f.phone)).both)
    return { ok: false, code: "NEED_INTAKE", message: "We couldn't find your earlier intake form with this email and phone number. Please fill in the short form about your child below." };
  if (who === "new" && intake.length < 10) return { ok: false, code: "NEED_INTAKE", message: "Please fill in the details about your child before booking." };

  const rlKey = f.email + "_" + f.phone;
  if (await attempts("booking-attempt", rlKey) >= 3) return { ok: false, message: "Too many booking attempts. Please WhatsApp Nidhi and she will help you." };
  await log(rlKey, "booking-attempt", f.start);

  const start = new Date(f.start), end = new Date(start.getTime() + cfg.SESSION_MINUTES * 60000);
  const taken = { ok: false, code: "SLOT_TAKEN", message: "Sorry, that time was just booked. Please choose another slot." };
  // 1. still offered and free right now (fresh calendar + database read, not the cached list)
  const fresh = await getSlots();
  if (!fresh.days.some((d: any) => d.slots.some((s: any) => s.start === start.toISOString()))) return taken;

  // 2. hold the slot in the database, then make sure no other booking for an overlapping time got in first
  const ins = await db.from("bookings").insert({ booked_at: new Date().toISOString(), session_start: start.toISOString(), session_end: end.toISOString(),
    child_name: f.childName, child_age: f.childAge, parent_name: f.parentName, email: f.email, phone: f.phone, upi: f.payerUpi, notes: f.notes,
    payment_status: "To verify", booking_status: "Booked" }).select("id").single();
  if (ins.error) throw new Error(ins.error.message);
  const id = Number(ins.data.id);
  const clash = await db.from("bookings").select("id,booking_status").lt("session_start", end.toISOString()).gt("session_end", start.toISOString()).neq("id", id).lt("id", id);
  if (clash.error || (clash.data || []).some((r: any) => String(r.booking_status || "") !== "Cancelled")) {
    await db.from("bookings").delete().eq("id", id); return taken;
  }

  const when = whenText(start);
  let file: any, meet = "", event: any;
  try {
    // 3. payment screenshot → Nidhi's private Drive folder
    const ext = (String(b.screenshot.type).split("/")[1] || "jpg").replace("jpeg", "jpg");
    const x = ist(start), name = ymd(start) + " " + pad2(x.getUTCHours()) + pad2(x.getUTCMinutes()) + " – " + f.parentName + " – " + f.childName + "." + ext;
    file = await drive.upload(name, String(b.screenshot.type), b64bytes(b.screenshot.data), await screenshotFolder());

    // 4. calendar event with a Google Meet link, invite sent to the parent
    const description = [
      "Parent consultation booked via samhithe.in", "",
      "Child: " + f.childName + " (age " + f.childAge + ")", "Parent: " + f.parentName, "Phone: " + f.phone, "Email: " + f.email,
      f.notes ? "Notes: " + f.notes : "", "",
      "Fee: ₹" + cfg.PRICE_INR + " by UPI" + (f.payerUpi ? " (paid from " + f.payerUpi + ")" : ""),
      "To reschedule, reply to the confirmation email or WhatsApp Nidhi.",
    ].filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n");
    event = await calendar.insertEvent({
      summary: cfg.SESSION_TITLE + " – " + f.childName, description,
      start: { dateTime: start.toISOString(), timeZone: "Asia/Kolkata" }, end: { dateTime: end.toISOString(), timeZone: "Asia/Kolkata" },
      attendees: [{ email: f.email, displayName: f.parentName }], guestsCanSeeOtherGuests: false,
      reminders: { useDefault: false, overrides: [{ method: "email", minutes: 24 * 60 }, { method: "popup", minutes: 30 }] },
      extendedProperties: { private: { source: "samhithe-booking", screenshot: (file && file.webViewLink) || "", bookingId: String(id) } },
    }, { meet: true, sendUpdates: "all" });
    meet = (event && (event.hangoutLink || ((event.conferenceData && event.conferenceData.entryPoints) || []).filter((e: any) => e.entryPointType === "video").map((e: any) => e.uri)[0])) || "";
    const up = await db.from("bookings").update({ screenshot: (file && file.webViewLink) || "", meet_link: meet, calendar_event_id: (event && event.id) || "" }).eq("id", id);
    if (up.error) throw new Error(up.error.message);
  } catch (e) {
    console.error("booking failed after hold", e);
    if (event && event.id) { try { await calendar.deleteEvent(event.id, { sendUpdates: "all" }); } catch (_) { /* best effort */ } }
    await db.from("bookings").delete().eq("id", id);
    throw e;
  }
  await clearSlotCache();
  later(refreshSlots());

  // 5. the parent is confirmed now; intake row and emails are finished in the background
  later(finishBooking({ id, f, start, when, meet, file, intake, who, cfg }));
  return { ok: true, when, meetLink: meet, email: f.email, message: "Your session is booked for " + when + "." };
}

/** Runs after the reply is sent (waitUntil), so the parent doesn't wait for emails. */
function later(p: Promise<unknown>) {
  const rt = (globalThis as any).EdgeRuntime;
  if (rt && typeof rt.waitUntil === "function") rt.waitUntil(p); else p.catch(() => {});
}
async function finishBooking(job: any) {
  const errs: string[] = [];
  const step = async (name: string, fn: () => Promise<unknown>) => { try { await fn(); } catch (e) { errs.push(name + ": " + (e as Error).message); } };
  await step("intake", async () => { if (job.intake && job.intake.length) await saveIntake(job.f, job.start, job.intake); });
  await step("parent", () => sendParentEmail(job.f, job.when, job.meet, job.cfg));
  await step("nidhi", () => sendNidhiEmail(job.f, job.when, job.meet, job.file, job.intake, job.who, job.cfg));
  if (errs.length) { console.error("Booking follow-up: " + errs.join(" | ")); await log("booking", "booking-followup-failed", "#" + job.id + " " + errs.join(" | ")); }
}

/* ───────── emails ───────── */
function wrap(inner: string) {
  return '<div style="background:#FDF8F5;padding:28px 16px;font-family:Helvetica,Arial,sans-serif;color:#2B2622;line-height:1.6">' +
    '<div style="max-width:560px;margin:0 auto;background:#fff;border:1px solid #EADFD4;border-radius:18px;padding:30px">' +
    '<div style="color:#CB5521;font-family:Georgia,serif;font-size:20px;margin-bottom:18px">Samhithe <span style="color:#4D7A2E;font-family:Helvetica,Arial,sans-serif;font-size:11px;letter-spacing:.18em">CHILD AND FAMILY WELLNESS</span></div>' +
    inner + "</div></div>";
}
const row = (k: string, v: unknown) => '<tr><td style="padding:5px 18px 5px 0;color:#6A5F57;vertical-align:top">' + k + '</td><td style="padding:5px 0">' + esc(v) + "</td></tr>";

async function sendParentEmail(f: any, when: string, meet: string, cfg: Cfg) {
  const { notify } = await bookingCfg();
  const btn = meet
    ? '<p style="margin:24px 0"><a href="' + meet + '" style="background:#CB5521;color:#fff;padding:13px 24px;border-radius:999px;text-decoration:none;font-weight:600">Join on Google Meet</a></p><p style="color:#6A5F57;font-size:14px">Meet link: <a href="' + meet + '" style="color:#CB5521">' + meet + "</a></p>"
    : "<p>Your Google Meet link is in the calendar invite sent to this email.</p>";
  await sendMail({
    to: f.email, replyTo: notify || undefined, fromName: "Samhithe – Nidhi Rao",
    subject: "Your session with Nidhi is booked – " + when,
    html: wrap(
      '<h2 style="font-family:Georgia,serif;font-weight:400;font-size:26px;margin:0 0 14px">You\'re booked, ' + esc(f.parentName.split(" ")[0]) + ".</h2>" +
      "<p>Thank you for booking a parent consultation for <b>" + esc(f.childName) + "</b>.</p>" +
      '<table style="margin:18px 0;border-collapse:collapse;font-size:15px">' +
      row("When", when + " (India time)") + row("Length", cfg.SESSION_MINUTES + " minutes, online") +
      row("Fee", "₹" + cfg.PRICE_INR + " – payment received, Nidhi will verify it") + "</table>" + btn +
      "<p>A calendar invite has also been sent to this email. To reschedule, simply reply to this email.</p>" +
      '<p style="margin-top:22px">See you soon,<br>Nidhi</p>'),
  });
}

async function sendNidhiEmail(f: any, when: string, meet: string, file: any, intake: any[], who: string, cfg: Cfg) {
  const { notify, cc } = await bookingCfg();
  if (!notify) throw new Error("no notify address (set app_settings booking.notifyEmail)");
  const intakeHtml = intake && intake.length
    ? '<h3 style="margin:26px 0 8px">Intake (first session)</h3><table style="border-collapse:collapse;font-size:14px">' +
      intake.map((qa) => row(qa[0], qa[1] || "—")).join("") + "</table>"
    : '<p style="color:#6A5F57">Returning parent – intake already on file (see the family in the admin).</p>';
  const link = (file && file.webViewLink) || "";
  await sendMail({
    to: [notify].concat(String(cc || "").split(",").map((s) => s.trim()).filter(Boolean)), replyTo: f.email,
    subject: "New booking" + (who === "returning" ? " (returning)" : "") + ": " + f.childName + " (" + f.parentName + ") – " + when,
    html: wrap(
      '<h3 style="margin:0 0 12px">New session booked</h3><table style="border-collapse:collapse;font-size:15px">' +
      row("When", when) + row("Child", f.childName + ", age " + f.childAge) + row("Parent", f.parentName) +
      row("Phone", f.phone) + row("Email", f.email) + row("Paid from", f.payerUpi || "—") +
      row("Notes", f.notes || "—") + row("Meet", meet || "—") + "</table>" +
      (link ? '<p><a href="' + link + '" style="color:#CB5521;font-weight:600">View payment screenshot</a>. ' : "<p>") +
      "Please check the ₹" + cfg.PRICE_INR + ' credit and mark the payment as Verified in the admin (Bookings).</p>' + intakeHtml),
  });
}

/* ───────── intake: returning parents & storage ───────── */
async function intakeKeys(): Promise<[string, string][]> {
  const { data, error } = await db.from("intake").select("email,answers");
  if (error) throw new Error(error.message);
  return (data || []).map((r: any) => [String(r.email || (r.answers && r.answers.Email) || "").trim().toLowerCase(), phoneKey(r.answers && r.answers.Phone)]);
}
/** Earlier intake on file? both = email AND phone match one entry; any = either matches. */
async function intakeMatch(email: string, phone: string) {
  const e = String(email || "").trim().toLowerCase(), p = phoneKey(phone), out = { both: false, any: false };
  if (!e && p.length < 10) return out;
  for (const k of await intakeKeys()) {
    const me = !!e && k[0] === e, mp = p.length >= 10 && k[1] === p;
    if (me || mp) out.any = true;
    if (me && mp) { out.both = true; break; }
  }
  return out;
}
async function lookup(b: any) {
  const email = clean(b.email, 120).toLowerCase(), phone = phoneKey(b.phone);
  if (!EMAIL_RE.test(email) || phone.length < 10) return { ok: false, message: "Please enter the email and phone number you used before." };
  if (await attempts("intake-lookup", email) >= 6) return { ok: false, message: "Too many attempts. Please WhatsApp Nidhi and she will help you." };
  await log(email, "intake-lookup");
  const m = await intakeMatch(email, phone);
  return { ok: true, found: m.both, any: m.any };
}
async function saveIntake(f: any, start: Date, intake: any[]) {
  const now = new Date().toISOString();
  const answers: Record<string, string> = { "Submitted At": now, "Parent Name": f.parentName, Email: f.email, Phone: f.phone, "Child Name": f.childName,
    "Child Age": f.childAge, Session: start.toISOString() };
  intake.forEach((qa) => { answers[qa[0]] = qa[1]; });
  answers.Source = "Website";
  const { error } = await db.from("intake").insert({ submitted_at: now, email: f.email, child_name: f.childName, answers });
  if (error) throw new Error(error.message);
}

/* ───────── schools: call-back requests ───────── */
async function callback(b: any) {
  if (b.website) return { ok: true };
  const c = {
    school: clean(b.school, 120), name: clean(b.name, 80), role: clean(b.role, 80),
    phone: String(b.phone || "").replace(/[^\d+]/g, "").slice(0, 15), email: clean(b.email, 120).toLowerCase(),
    city: clean(b.city, 80), kids: clean(b.kids, 120),
    interests: clean(([] as unknown[]).concat(b.interests || []).join(", "), 300), time: clean(b.time, 40), message: clean(b.message, 1500),
  };
  if (!c.school) return { ok: false, message: "Please enter the name of your school." };
  if (!c.name) return { ok: false, message: "Please enter your name." };
  if (c.phone.replace(/\D/g, "").length < 10) return { ok: false, message: "Please enter a valid phone number so Nidhi can call you." };
  if (c.email && !EMAIL_RE.test(c.email)) return { ok: false, message: "Please check the email address." };
  const key = phoneKey(c.phone);
  if (await attempts("callback-request", key) >= 3) return { ok: false, message: "We already have your request. Nidhi will call you soon." };
  await log(key, "callback-request", c.school);

  const { error } = await db.from("school_enquiries").insert({ received_at: new Date().toISOString(), school: c.school, contact_person: c.name, role: c.role,
    phone: c.phone, email: c.email, city: c.city, status: "New",
    extra: { "Children & Ages": c.kids, "Interested In": c.interests, "Best Time to Call": c.time, Message: c.message } });
  if (error) throw new Error(error.message);
  later((async () => {
    try {
      const { notify } = await bookingCfg();
      if (!notify) return;
      await sendMail({
        to: notify, replyTo: c.email || undefined, subject: "Call back request: " + c.school + " (" + c.name + ")",
        html: wrap('<h3 style="margin:0 0 12px">School / preschool call back request</h3><table style="border-collapse:collapse;font-size:15px">' +
          row("School", c.school) + row("Contact", c.name + (c.role ? ", " + c.role : "")) + row("Phone", c.phone) +
          row("Email", c.email || "—") + row("Area / city", c.city || "—") + row("Children & ages", c.kids || "—") +
          row("Interested in", c.interests || "—") + row("Best time to call", c.time || "—") + row("Message", c.message || "—") +
          "</table><p>Saved under School enquiries in the admin.</p>"),
      });
    } catch (e) { console.error("callback email", e); await log(key, "callback-email-failed", (e as Error).message); }
  })());
  return { ok: true };
}

/* ───────── web endpoints ───────── */
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method === "GET") {
    const action = new URL(req.url).searchParams.get("action") || "";
    try {
      if (action === "slots") return json(await cachedSlots());
      return json({ ok: true, service: "Samhithe booking" });
    } catch (e) {
      console.error(e);
      return json({ ok: false, message: "Could not load available times. Please try again shortly." });
    }
  }
  try {
    const body = JSON.parse((await req.text()) || "{}");
    if (body.action === "book") return json(await book(body));
    if (body.action === "lookup") return json(await lookup(body));
    if (body.action === "callback") return json(await callback(body));
    return json({ ok: false, message: "Unknown request." });
  } catch (e) {
    console.error(e);
    return json({ ok: false, message: "Something went wrong while booking. Please try again, or WhatsApp Nidhi." });
  }
});
