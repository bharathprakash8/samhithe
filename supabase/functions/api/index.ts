// Samhithe Admin API on Supabase. Same requests as the old Apps Script backend ({ action, token, ... } as JSON),
// so the admin page only changes its server address. Google jobs (Calendar, Meet, Drive, Docs) are called directly
// with the connected Google account; email goes through Resend. No Apps Script.
import { db, q, getSetting, setSetting, audit, Ctx, publicBooking, famGet, aliasesOf, clientFor, stageOf, clientView, saveClientRow,
  notesFor, addNoteRow, templates, enquiries, todayIST, schoolRowOut } from "./core.ts";
import * as U from "./util.ts";

import { geminiGenerate } from "./google.ts";
import * as G from "./gwork.ts";
import * as A from "./activity.ts";
import * as B from "./blog.ts";
import { analytics } from "./analytics.ts";
import * as AI from "./ai.ts";
import * as O from "./outreach.ts";
import * as P from "./push.ts";
import * as VID from "./videos.ts";
import * as C from "./custom.ts";
import { GoogleNotConnected } from "../_shared/gapi.ts";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "POST, GET, OPTIONS" };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });

import { MODULES, PRACTICE, roles, rolePerms, can, V, E, type Need, session, login, forgot, reset, changePassword, usersList, saveUser, saveRole, deleteRole } from "./auth.ts";

/* ───────── Practice: data, family, notes, bookings, availability ───────── */
export async function data(_b: any, s: any) {
  const ctx = new Ctx(s), bk = await ctx.bookings(), fam = await ctx.families();
  const ev = await G.events();
  const out: any = { ok: true, user: s, now: new Date().toISOString(), fee: U.CFG.PRICE_INR, bookings: bk.map(publicBooking),
    families: fam.list, events: ev || [], templates: await templates(), enquiries: await enquiries() };
  if (s.role === "admin") { const t = await ctx.tIndex(); out.transcriptCount = t.length; out.unlinkedTranscripts = t.filter((x: any) => !x.fam && !x.dismissed).length; }
  return out;
}
export function dataFilter(o: any, s: any) {
  if (!o || !o.ok || s.role === "admin") return o;
  const r = { ...o, user: { ...s } };
  if (!PRACTICE.some((m) => can(s, m, "view"))) { r.bookings = []; r.families = []; r.events = []; r.templates = []; }
  if (!can(s, "enquiries", "view")) r.enquiries = [];
  return r;
}
async function setStatus(b: any, s: any) {
  const st = String(b.status || ""); if (!U.STATUSES.includes(st)) return { ok: false, message: "Unknown status." };
  const r = await q<any[]>(db.from("bookings").update({ payment_status: st }).eq("id", Number(b.row)).select("id"));
  if (!r.length) return { ok: false, message: "Booking not found." };
  await audit(s.u, "payment-status", "row " + b.row + " → " + st); return { ok: true, status: st };
}
async function family(b: any, s: any) {
  const ctx = new Ctx(s), bk = await ctx.bookings(), fam = await ctx.families(), f = famGet(fam, b.key);
  if (!f) return { ok: false, message: "Family not found." };
  const out: any = { ok: true, family: f, bookings: bk.filter((x: any) => x.fam === f.key).map(publicBooking), notes: await notesFor(f.key, aliasesOf(fam, f.key)) };
  const famTr = (await ctx.tIndex()).filter((t: any) => t.fam === f.key);
  const cr = clientFor(await ctx.clients(), f);
  out.crm = clientView(cr, f, famTr.map((t: any) => t.when).sort().pop() || "");
  if (s.role === "admin") {
    out.intakes = (await ctx.intake()).filter((x: any) => f.intakes.indexOf(x.row) >= 0);
    out.transcripts = famTr;
    out.files = await G.ownerFiles(ctx, f.key, cr).catch(() => null) ?? ownerFilesFromIndex(await ctx.files(), f.key, cr);
    await audit(s.u, "view-family", f.key);
  }
  return out;
}
function ownerFilesFromIndex(files: any[], owner: string, row: any) {
  return files.filter((x) => x.owner === owner && !x.status).map((m) => ({ id: m.id, title: m.title, url: "https://drive.google.com/open?id=" + m.id, mime: m.mime, cat: m.cat,
    session: m.session, at: m.at, updated: m.at, by: m.by, note: m.note, source: m.source, template: m.template, size: m.size })).sort((a, b) => a.at < b.at ? 1 : -1);
}
async function addNote(b: any, s: any) {
  const text = String(b.text || "").trim().slice(0, 4000), key = String(b.key || "");
  if (!text || !key) return { ok: false, message: "Please write a note." };
  await addNoteRow(key, b.row ? Number(b.row) : null, s.u, text); await audit(s.u, "add-note", key);
  return { ok: true, notes: await notesFor(key) };
}
async function availability() {
  const a = await getSetting<any>("availability", { weekly: [], timeOff: [], settings: [] });
  return { ok: true, weekly: a.weekly || [], timeOff: a.timeOff || [], settings: a.settings || [] };
}
async function saveAvailability(b: any, s: any) {
  const weekly = (b.weekly || []).map((r: any) => {
    const day = String(r[0]), a = U.mins(r[1]), z = U.mins(r[2]);
    if (!U.DAY_NAMES.includes(day) || a == null || z == null || z <= a) throw new Error("bad-row");
    return [day, U.to24(U.ampm(a)), U.to24(U.ampm(z))];
  });
  const off = (b.timeOff || []).map((r: any) => {
    const a = U.ymdOk(r[0]), z = r[1] ? U.ymdOk(r[1]) : "";
    if (!a || (r[1] && !z) || (z && z < a)) throw new Error("bad-date");
    return [a, z || "", String(r[2] || "").slice(0, 120)];
  });
  const cur = await getSetting<any>("availability", { weekly: [], timeOff: [], settings: [] });
  const limits: Record<string, number[]> = { "Session length (minutes)": [15, 240], "Gap between sessions (minutes)": [0, 120], "Minimum notice (hours)": [0, 336], "Booking window (days ahead)": [1, 90] };
  const sets = b.settings || {};
  const settings = (cur.settings || []).map((x: any) => { const v = Number(sets[x.label]), lim = limits[x.label]; return lim && isFinite(v) && v >= lim[0] && v <= lim[1] ? { ...x, value: Math.round(v) } : x; });
  await setSetting("availability", { weekly, timeOff: off, settings });
  await db.from("app_settings").delete().eq("key", "cache:slots");   // booking page shows the new hours right away
  await audit(s.u, "save-availability", weekly.length + " weekly blocks, " + off.length + " time-off rows");
  return availability();
}
async function setEnquiry(b: any, s: any) {
  const st = String(b.status || ""); if (!U.ENQUIRY_STATUSES.includes(st)) return { ok: false, message: "Unknown status." };
  const r = await q<any[]>(db.from("school_enquiries").update({ status: st }).eq("id", Number(b.row)).select("id"));
  if (!r.length) return { ok: false, message: "Enquiry not found." };
  await audit(s.u, "enquiry-status", "row " + b.row + " → " + st); return { ok: true };
}
const DEFAULT_KEYS = () => U.DEFAULT_TEMPLATES.map((t) => t[0]);
/** Saves templates. Existing ones are updated; new keys (custom templates) are added; `remove` deletes custom templates. */
async function saveTemplates(b: any, s: any) {
  const cur = await templates(), keys = cur.map((t) => t.key), lst = (b.templates || []) as any[];
  if (!Array.isArray(lst) || !lst.length) return { ok: false, message: "Nothing to save." };
  if (keys.some((k) => !lst.some((t: any) => t && t.key === k))) return { ok: false, message: "Something is missing. Please reload and try again." };
  const rows: any[] = [];
  for (const t of lst) {
    const key = String(t.key || "").trim();
    if (!/^[a-z0-9_]{2,40}$/.test(key)) return { ok: false, message: "Template keys can only use small letters, numbers and _." };
    if (rows.some((r) => r.key === key)) return { ok: false, message: "Two templates have the same key." };
    rows.push({ key, name: String(t.name || key).slice(0, 60), subject: String(t.subject || "").slice(0, 200), message: String(t.body || "").slice(0, 3000) });
  }
  if (rows.length > 60) return { ok: false, message: "That's too many templates (max 60)." };
  if (rows.some((r) => !r.subject.trim() || !r.message.trim())) return { ok: false, message: "Every template needs a subject and a message." };
  const bad = [...new Set(rows.flatMap((r) => U.unknownPlaceholders(r.subject + " " + r.message)))];
  if (bad.length) return { ok: false, message: "Unknown placeholder" + (bad.length > 1 ? "s" : "") + ": " + bad.map((k) => "{" + k + "}").join(", ") + ". Use the chips to insert placeholders." };
  const remove = (Array.isArray(b.remove) ? b.remove : []).map(String).filter((k: string) => keys.includes(k) && !DEFAULT_KEYS().includes(k) && !rows.some((r) => r.key === k));
  await q(db.from("message_templates").upsert(rows));
  if (remove.length) await q(db.from("message_templates").delete().in("key", remove));
  await audit(s.u, "save-templates", rows.length + " templates" + (remove.length ? ", removed " + remove.join(", ") : ""));
  return { ok: true, templates: await templates() };
}
function templatesMeta() {
  return { ok: true, placeholders: U.PLACEHOLDERS, defaults: DEFAULT_KEYS() };
}
/** Gemini writes a template with placeholders only. Only purpose / audience / tone / channel and the placeholder names are sent –
 *  never any client, child, booking or school data. */
async function aiTemplate(b: any, s: any) {
  const g = await getSetting<any>("gemini", {});
  if (!g.key) return { ok: false, message: "Add a Gemini API key first (Marketing → Create → Settings)." };
  const purpose = String(b.purpose || "").replace(/\s+/g, " ").trim().slice(0, 500);
  if (purpose.length < 5) return { ok: false, message: "Describe what the message is for." };
  const audience = b.audience === "school" ? "school" : "parent", channel = b.channel === "whatsapp" ? "whatsapp" : "email";
  const tone = String(b.tone || "warm").replace(/[^\w ,-]/g, "").slice(0, 40) || "warm";
  const allowed = U.PLACEHOLDERS.filter((p) => p.audience === "both" || p.audience === audience);
  const prompt = [
    "You write message TEMPLATES for Samhithe – Child and Family Wellness, a child psychology practice in Bengaluru run by Nidhi Rao.",
    "Write one " + (channel === "whatsapp" ? "WhatsApp message" : "email") + " to " + (audience === "school" ? "a school principal / owner / coordinator" : "a parent") + ".",
    "Purpose: " + purpose,
    "Tone: " + tone + ". Plain, warm Indian English. Short sentences. No jargon.",
    "Rules: never claim to diagnose or cure; no made-up testimonials, numbers or results; no promises; no emojis in emails (at most one in WhatsApp); sign off as Nidhi.",
    "IMPORTANT: Do not invent names, dates, links or amounts. Wherever a real detail is needed, use ONLY these placeholders exactly, in curly braces:",
    allowed.map((p) => "{" + p.key + "} = " + p.label).join("; "),
    "Do not use any other {placeholder}. " + (channel === "whatsapp" ? "Keep the message under 90 words. The subject is a short label for the template list." : "Keep the email under 160 words; subject under 70 characters."),
    'Reply with JSON only: {"name": "short template name (max 40 chars)", "subject": "...", "body": "..."}',
  ].join("\n");
  const res = await geminiGenerate(g.key, g.model || "gemini-2.5-flash", prompt);
  const out: any = await res.json().catch(() => ({}));
  if (res.status === 429) return { ok: false, message: "Gemini's free limit is used up for the moment. Try again in a minute." };
  if (res.status !== 200) return { ok: false, message: "Gemini said: " + String((out.error && out.error.message) || res.status).slice(0, 200) };
  const text = (((out.candidates || [])[0] || {}).content || { parts: [] }).parts.map((x: any) => x.text || "").join("");
  let t: any; try { t = JSON.parse(text.replace(/^```(json)?|```$/g, "").trim()); } catch (_) { return { ok: false, message: "Gemini's answer couldn't be read. Please try again." }; }
  const clean = (v: unknown, n: number) => String(v || "").replace(/\r/g, "").trim().slice(0, n);
  const tpl = { name: clean(t.name, 60) || "New template", subject: clean(t.subject, 200), body: clean(t.body, 3000) };
  if (!tpl.subject || !tpl.body) return { ok: false, message: "Gemini returned an empty draft. Please try again." };
  const flagged = U.unknownPlaceholders(tpl.subject + " " + tpl.body);
  // Unknown placeholders become visible [[brackets]] so they can't be sent by mistake and are easy to spot.
  for (const k of flagged) { const re = new RegExp("\\{" + k + "\\}", "g"); tpl.subject = tpl.subject.replace(re, "[[" + k + "]]"); tpl.body = tpl.body.replace(re, "[[" + k + "]]"); }
  await audit(s.u, "ai-template", audience + "/" + channel + ": " + purpose.slice(0, 80));
  return { ok: true, template: tpl, flagged, placeholders: allowed.map((p) => p.key) };
}
async function linkTranscript(b: any, s: any) {
  const id = String(b.id || ""), key = String(b.key || "");
  if (!(await G.transcriptList()).some((x: any) => x.id === id)) return { ok: false, message: "Transcript not found." };
  await db.from("transcript_links").delete().eq("doc_id", id);
  if (key) await q(db.from("transcript_links").insert({ doc_id: id, family_key: key, linked_by: s.u }));
  await audit(s.u, "link-transcript", id + " → " + (key || "auto")); return { ok: true };
}

/* ───────── CRM ───────── */
async function crm(_b: any, s: any) {
  const ctx = new Ctx(s), bk = await ctx.bookings(), fam = await ctx.families(), today = todayIST(), nowIso = new Date().toISOString();
  const files = (await ctx.files()).filter((x: any) => !x.status), clients0 = await ctx.clients();
  const trAll = await ctx.tIndex(), tr = s.role === "admin" ? trAll : [], trBy: Record<string, string[]> = {};
  trAll.forEach((t: any) => { if (t.fam) (trBy[t.fam] = trBy[t.fam] || []).push(t.when); });
  const intakeAt: Record<number, string> = {}; (await ctx.intake()).forEach((x: any) => intakeAt[x.row] = x.at);
  const clients = fam.list.map((f: any) => {
    const ts = (trBy[f.key] || []).sort(), lastTr = ts.length ? ts[ts.length - 1] : "", cr = clientFor(clients0, f), v = clientView(cr, f, lastTr);
    return { key: f.key, child: f.children.join(", "), parent: f.parents.join(", "), stage: v.stage, followUp: v.followUp, followNote: v.followNote, school: v.school, tags: v.tags,
      last: (f.last > lastTr ? f.last : lastTr) || "", next: f.next, sessions: Math.max(f.bookings.length, ts.length), transcripts: ts.length, intake: f.intakes.length > 0,
      intakeAt: f.intakes.map((r: number) => intakeAt[r] || "").sort().pop() || "", files: files.filter((x: any) => x.owner === f.key).length, manual: !!f.manual };
  });
  let nudges: any[] = []; const add = (o: any) => nudges.push(o);
  clients.forEach((cl: any) => {
    if (cl.stage === "Closed") return;
    const who = (cl.child || cl.parent || "Client") + (cl.child && cl.parent ? " · " + cl.parent : "");
    if (cl.followUp && cl.followUp <= today) add({ kind: cl.followUp < today ? "bad" : "wait", icon: "clock", key: cl.key, title: "Follow up: " + who, sub: (cl.followNote || "Follow-up") + " · " + (cl.followUp < today ? "overdue since " : "due ") + U.dl(cl.followUp), act: "Open", href: "#family/" + encodeURIComponent(cl.key), sort: 0 });
    if (s.role !== "admin") return;
    const mine = files.filter((x: any) => x.owner === cl.key);
    const recentIntake = cl.intakeAt && (Date.now() - new Date(cl.intakeAt).getTime()) < 21 * 86400000;
    if (cl.intake && (cl.next || recentIntake) && !mine.some((x: any) => x.cat === "intake" && x.template !== "prep") && ["Enquiry", "Intake received", "First session"].includes(cl.stage))
      add({ kind: "wait", icon: "doc", key: cl.key, title: "No hypotheses yet for " + (cl.child || cl.parent), sub: "Intake form received" + (cl.next ? " · first session " + U.dl(cl.next) : ""), act: "Start hypotheses", href: "#family/" + encodeURIComponent(cl.key) + "/new-hypotheses", sort: 2 });
    const quiet = cl.last ? (Date.now() - new Date(cl.last).getTime()) / 86400000 : 0;
    if (cl.stage === "Ongoing" && !cl.next && cl.last && quiet > 30 && quiet < 120)
      add({ kind: "blue", icon: "alert", key: cl.key, title: (cl.child || cl.parent) + " has had no session in " + Math.round(quiet) + " days", sub: "Nothing booked yet. Check in, or mark Paused / Closed.", act: "Check in", href: "#family/" + encodeURIComponent(cl.key), sort: 4 });
  });
  if (s.role === "admin") {
    const seen: Record<string, number> = {};
    bk.forEach((x: any) => {
      if (x.state === "Cancelled" || !x.fam || x.end > nowIso || (Date.now() - new Date(x.start).getTime()) > 21 * 86400000) return;
      const d = U.ymdIST(x.start), k = x.fam + d; if (seen[k]) return; seen[k] = 1;
      const hasNotes = files.some((y: any) => y.owner === x.fam && y.cat === "notes" && y.session === d);
      const hasTr = tr.some((t: any) => t.fam === x.fam && U.ymdIST(t.when) === d);
      if (!hasNotes) add({ kind: "wait", icon: "note", key: x.fam, title: "Session notes missing for " + x.child, sub: "Session on " + U.dl(d) + (hasTr ? " has a transcript" : "") + " but no session-notes doc", act: "Create notes", href: "#family/" + encodeURIComponent(x.fam) + "/new-session/" + d, sort: 1 });
    });
  }
  bk.forEach((x: any) => {
    if (x.state === "Cancelled" || (x.status || "To verify") !== "To verify" || !x.bookedAt) return;
    if (Date.now() - new Date(x.bookedAt).getTime() > 48 * 3600000) add({ kind: "bad", icon: "rupee", title: "Payment unverified · " + x.child, sub: "Booked " + U.dl(x.bookedAt) + " – still “To verify”", act: "Verify", href: "#booking/" + x.row, sort: 3 });
  });
  const schools = await ctx.schools(), ws = await ctx.workshops();
  schools.forEach((sc: any) => { if (sc.followUp && sc.followUp <= today) add({ kind: sc.followUp < today ? "bad" : "wait", icon: "schools", title: "Follow up: " + sc.name, sub: (sc.followNote || "Follow-up") + " · " + (sc.followUp < today ? "overdue since " : "due ") + U.dl(sc.followUp), act: "Open school", href: "#school/" + sc.key, sort: 0 }); });
  ws.forEach((w: any) => {
    const sc = schools.filter((x: any) => x.key === w.school)[0]; if (!sc) return;
    if (w.status === "Held" && w.date && (Date.now() - U.ymdDate(w.date).getTime()) > 7 * 86400000) add({ kind: "blue", icon: "schools", title: sc.name + ": workshop report not sent", sub: w.title + " · held " + U.dl(w.date), act: "Open school", href: "#school/" + sc.key, sort: 5 });
    if (w.status !== "Cancelled" && w.fee && !w.paid && w.date && w.date < today && (Date.now() - U.ymdDate(w.date).getTime()) > 14 * 86400000) add({ kind: "bad", icon: "rupee", title: sc.name + ": ₹" + w.fee.toLocaleString("en-IN") + " unpaid", sub: w.title + " · " + U.dl(w.date), act: "Open school", href: "#school/" + sc.key, sort: 3 });
  });
  const gone = await getSetting<Record<string, number>>("dismissed", {});
  for (const n of nudges) n.id = (await U.sha(n.title + "|" + n.sub)).slice(0, 12);
  nudges = nudges.filter((n) => !gone[n.id]).sort((a, b) => a.sort - b.sort || (a.kind === "bad" ? -1 : 1));
  const crmC = await getSetting<any>("cache:crm", {}), inbox = await getSetting<any>("cache:inbox", { pending: [] });
  return { ok: true, stages: U.STAGES, clients, nudges: nudges.slice(0, 40), schools: schools.map((x: any) => ({ key: x.key, name: x.name, status: x.status, followUp: x.followUp, city: x.city })),
    toFile: s.role === "admin" ? (inbox.pending || []).length : 0, unlinkedTranscripts: tr.filter((x: any) => !x.fam && !x.dismissed).length,
    lastSync: crmC.lastSync || "", crmUrl: s.role === "admin" ? crmC.crmUrl || G.folderUrlOf((await G.folderIds()).root || "") : "" };
}
async function saveClient(b: any, s: any) {
  const ctx = new Ctx(s), fam = await ctx.families(), f = famGet(fam, b.key);
  if (!f) return { ok: false, message: "Client not found." };
  const fields: any = {};
  if (b.stage != null) { if (b.stage && !U.STAGES.includes(b.stage)) return { ok: false, message: "Unknown stage." }; fields.stage = b.stage; }
  if (b.followUp != null) { if (b.followUp && !U.ymdOk(b.followUp)) return { ok: false, message: "Please pick a date." }; fields.follow_up = b.followUp ? U.ymdOk(b.followUp) : null; }
  if (b.followNote != null) fields.follow_up_note = String(b.followNote).slice(0, 300);
  if (b.school != null) fields.school = String(b.school).slice(0, 120);
  if (b.tags != null) fields.tags = U.list(b.tags).slice(0, 12).join(", ");
  const c = await saveClientRow(ctx, f, fields);
  if (b.done) await addNoteRow(f.key, null, s.u, "Follow-up done" + (b.doneNote ? ": " + String(b.doneNote).slice(0, 500) : ""));
  await audit(s.u, "save-client", f.key + " " + JSON.stringify(fields).slice(0, 200));
  return { ok: true, crm: clientView(c, f), notes: await notesFor(f.key, aliasesOf(fam, f.key)) };
}
async function newClient(b: any, s: any) {
  const child = String(b.child || "").trim().slice(0, 60), parent = String(b.parent || "").trim().slice(0, 80);
  const email = String(b.email || "").trim().toLowerCase(), phone = String(b.phone || "").trim();
  if (!child && !parent) return { ok: false, message: "Please add the child’s or parent’s name." };
  if (email && !U.emailOk(email)) return { ok: false, message: "That email address doesn’t look right." };
  if (!email && U.phoneKey(phone).length < 10) return { ok: false, message: "Please add a phone number or email, so the client can be matched later." };
  const ctx = new Ctx(s), fam = await ctx.families(), p = U.phoneKey(phone);
  const same = fam.list.filter((f: any) => (email && f.emails.includes(email)) || (p.length >= 10 && f.phones.map(U.phoneKey).includes(p)))[0];
  if (same) return { ok: true, key: same.key, existing: true, message: "This family is already in the CRM – opening it." };
  const key = "m:" + U.uuid8();
  await q(db.from("clients").insert({ key, child, parents: parent, emails: email, phones: phone, stage: U.STAGES.includes(b.stage) ? b.stage : "Enquiry",
    follow_up: U.ymdOk(b.followUp) || null, follow_up_note: String(b.followNote || "").slice(0, 300), school: String(b.school || "").slice(0, 120) }));
  if (b.note) await addNoteRow(key, null, s.u, String(b.note).slice(0, 4000));
  await audit(s.u, "new-client", key + " " + (child || parent));
  return { ok: true, key };
}
async function dismiss(b: any, s: any) {
  const id = String(b.id || "").slice(0, 12); if (!/^[a-f0-9]{12}$/.test(id)) return { ok: false, message: "Unknown reminder." };
  const d = await getSetting<Record<string, number>>("dismissed", {}); d[id] = Date.now();
  const keep: Record<string, number> = {}; Object.keys(d).sort((a, z) => d[z] - d[a]).slice(0, 250).forEach((k) => keep[k] = d[k]);
  await setSetting("dismissed", keep); await audit(s.u, "dismiss-reminder", id); return { ok: true };
}
async function search(b: any, s: any) {
  const qs = String(b.q || "").trim().slice(0, 80), nq = U.norm(qs);
  if (nq.length < 2) return { ok: true, results: [] };
  const words = nq.split(" "), has = (txt: unknown) => { const t = U.norm(txt); return words.every((w) => t.includes(w)); };
  const ctx = new Ctx(s), fam = await ctx.families(), clients = await ctx.clients(); let res: any[] = []; const famName: Record<string, string> = {};
  fam.list.forEach((f: any) => {
    const cr = clientFor(clients, f), name = (f.children.join(", ") || "—") + " · " + (f.parents.join(", ") || f.emails[0] || ""); famName[f.key] = name;
    const hay = [f.children.join(" "), f.parents.join(" "), f.emails.join(" "), f.phones.join(" "), cr ? cr.school + " " + cr.tags.join(" ") : ""].join(" ");
    if (has(hay) || (U.phoneKey(qs).length >= 6 && f.phones.some((p: string) => U.phoneKey(p).includes(U.phoneKey(qs)))))
      res.push({ type: "Client", title: name, sub: stageOf(f, cr), href: "#family/" + encodeURIComponent(f.key) });
  });
  (await ctx.schools()).forEach((sc: any) => {
    if (has(sc.name + " " + sc.city + " " + sc.contacts.map((c: any) => c.name + " " + c.phone + " " + c.email).join(" ") + " " + sc.notes))
      res.push({ type: "School", title: sc.name, sub: sc.status + (sc.city ? " · " + sc.city : ""), href: "#school/" + sc.key });
  });
  if (s.role === "admin") {
    (await q<any[]>(db.from("family_notes").select("*").order("id"))).forEach((r) => {
      const txt = String(r.note); if (!has(txt)) return; const f = famGet(fam, r.family_key); if (!f) return;
      const i = txt.toLowerCase().indexOf(words[0]);
      res.push({ type: "Note", title: "Note · " + U.fmt(r.at, { day: "numeric", month: "short", year: "numeric" }) + " · " + (f.children[0] || f.parents[0] || ""), sub: (i > 40 ? "…" : "") + txt.slice(Math.max(0, i - 40), i + 120), href: "#family/" + encodeURIComponent(f.key), at: U.iso(r.at) });
    });
    (await ctx.intake()).forEach((x: any) => {
      const hit = x.answers.filter((qa: string[]) => has(qa[1]) || has(qa[0] + " " + qa[1]))[0]; if (!hit) return;
      const f = fam.list.filter((ff: any) => ff.intakes.includes(x.row))[0]; if (!f) return;
      res.push({ type: "Intake", title: "Intake · " + (x.child || x.parent || ""), sub: hit[0] + ": " + String(hit[1]).slice(0, 140), href: "#family/" + encodeURIComponent(f.key) });
    });
    const files = (await ctx.files()).filter((x: any) => !x.status), byId: Record<string, any> = {}; files.forEach((x: any) => byId[x.id] = x);
    const hitIds: Record<string, string> = {}; files.forEach((x: any) => { if (has(x.title + " " + x.note)) hitIds[x.id] = "title"; });
    let driveHits: any = { files: [], transcripts: [] };
    try { driveHits = await G.searchDrive(qs); } catch (_) { /* text-inside search is a bonus */ }
    (driveHits.files || []).forEach((id: string) => { if (byId[id] && !hitIds[id]) hitIds[id] = "text"; });
    const catName: Record<string, string> = {}; U.CLIENT_CATS.concat(U.SCHOOL_CATS).forEach((c) => catName[c[0]] = c[1].replace(/^\d /, ""));
    const schools = await ctx.schools();
    Object.keys(hitIds).forEach((id) => {
      const x = byId[id], isS = x.owner.startsWith("school:"), sc = isS ? schools.filter((z: any) => z.key === x.owner.slice(7))[0] : null;
      res.push({ type: "Document", title: x.title, sub: (isS ? (sc ? sc.name : "School") : (famName[x.owner] || famName[(fam.alias || {})[x.owner]] || "Client")) + " · " + (catName[x.cat] || x.cat) + (hitIds[id] === "text" ? " · match inside" : ""),
        href: "https://drive.google.com/open?id=" + id, external: true, owner: isS ? "#school/" + x.owner.slice(7) : "#family/" + encodeURIComponent(x.owner) });
    });
    const tHits: Record<string, number> = {}; (driveHits.transcripts || []).forEach((id: string) => tHits[id] = 1);
    const later: any[] = [];
    (await ctx.tIndex()).forEach((t: any) => {
      if (!(tHits[t.id] || has(t.meeting))) return;
      const o = { type: "Transcript", title: t.meeting, sub: U.fmt(t.when, { day: "numeric", month: "short", year: "numeric" }) + (t.fam ? " · " + (famName[t.fam] || "") : t.dismissed ? " · not a client session" : " · not filed"), href: "#transcript/" + encodeURIComponent(t.id) };
      (t.dismissed ? later : res).push(o);
    });
    res = res.concat(later);
  }
  await audit(s.u, "search", qs);
  return { ok: true, q: qs, results: res.slice(0, 120) };
}

/* ───────── Schools ───────── */
async function schoolOut(ctx: Ctx, sc: any) {
  const ws = (await ctx.workshops()).filter((w: any) => w.school === sc.key);
  const o: any = { ...sc, folderUrl: sc.folderId ? "https://drive.google.com/drive/folders/" + sc.folderId : "",
    workshops: ws.length, invoiced: ws.reduce((a: number, w: any) => a + w.fee, 0), outstanding: ws.filter((w: any) => !w.paid && w.status !== "Cancelled").reduce((a: number, w: any) => a + w.fee, 0),
    lastWorkshop: ws.map((w: any) => w.date).sort().pop() || "" };
  delete o.folders; return o;
}
async function schoolsList(_b: any, s: any) { const ctx = new Ctx(s), out = []; for (const sc of await ctx.schools()) out.push(await schoolOut(ctx, sc)); return { ok: true, schools: out, statuses: U.SCHOOL_STATUSES, custom: await C.forPages() }; }
async function school(b: any, s: any) {
  const ctx = new Ctx(s), sc = (await ctx.schools()).filter((x: any) => x.key === String(b.key))[0];
  if (!sc) return { ok: false, message: "School not found." };
  const fam = await ctx.families(), n = U.norm(sc.name);
  const kids = (await ctx.clients()).filter((c: any) => c.school && U.norm(c.school) === n).map((c: any) => { const f = famGet(fam, c.key); return f ? { key: f.key, name: (f.children[0] || "") + " · " + (f.parents[0] || "") } : null; }).filter(Boolean);
  return { ok: true, school: await schoolOut(ctx, sc), workshops: (await ctx.workshops()).filter((w: any) => w.school === sc.key).sort((a: any, b2: any) => a.date < b2.date ? 1 : -1),
    files: s.role === "admin" ? (await G.ownerFiles(ctx, "school:" + sc.key, sc, true).catch(() => null) ?? ownerFilesFromIndex(await ctx.files(), "school:" + sc.key, sc)) : [], children: kids, workshopStatuses: U.WORKSHOP_STATUSES, custom: await C.forPages() };
}
async function saveSchool(b: any, s: any) {
  const name = String(b.name || "").trim().slice(0, 120); if (!name) return { ok: false, message: "Please enter the school’s name." };
  if (b.status && !U.SCHOOL_STATUSES.includes(b.status)) return { ok: false, message: "Unknown status." };
  const ctx = new Ctx(s), all = await ctx.schools(), cur = b.key ? all.filter((x: any) => x.key === String(b.key))[0] : null;
  if (b.key && !cur) return { ok: false, message: "School not found." };
  const same = all.filter((x: any) => U.norm(x.name) === U.norm(name) && (!cur || x.key !== cur.key))[0];
  if (same) return cur ? { ok: false, message: "Another school already has that name." } : { ok: true, key: same.key, existing: true, message: "This school is already in the CRM – opening it." };
  const contacts = (b.contacts || []).filter((c: any) => c && (c.name || c.phone || c.email)).slice(0, 10).map((c: any) => ({ name: String(c.name || "").slice(0, 60), role: String(c.role || "").slice(0, 60), phone: String(c.phone || "").slice(0, 30), email: String(c.email || "").slice(0, 80) }));
  const row: any = { name, type: String(b.type || "").slice(0, 60), city: String(b.city || "").slice(0, 60), status: b.status || (cur ? cur.status : "Lead"), contacts, notes: String(b.notes || "").slice(0, 2000) };
  if (b.since != null) row.since = U.ymdOk(b.since) || null;
  if (b.followUp != null) row.follow_up = U.ymdOk(b.followUp) || null;
  if (b.followNote != null) row.follow_up_note = String(b.followNote).slice(0, 300);
  const cv = await C.formValues(b, cur ? cur.custom : {}); if (cv && cv.message) return { ok: false, message: cv.message };
  if (cv) row.custom = cv.out;
  const key = cur ? cur.key : U.uuid8();
  if (cur) await q(db.from("schools").update(row).eq("key", key));
  else await q(db.from("schools").insert({ ...row, key, enquiry_row: b.enquiryRow ? Number(b.enquiryRow) : null }));
  if (cur && cur.folderId && U.norm(cur.name) !== U.norm(name)) G.renameSchoolFolder(cur.folderId, name, key).catch(() => {});
  await audit(s.u, cur ? "update-school" : "add-school", name);
  if (!cur) await C.fire([{ on: "added" }], key, s);
  else await C.fire([...(cur.status !== row.status ? [{ on: "status", status: row.status }] : []), ...(cv && cv.changed.length ? [{ on: "field", fields: cv.changed }] : [])], key, s);
  return { ok: true, key };
}
async function schoolFromEnquiry(b: any, s: any) {
  const qq = (await enquiries()).filter((x: any) => x.row === Number(b.row))[0]; if (!qq) return { ok: false, message: "Enquiry not found." };
  const already = (await new Ctx(s).schools()).filter((x: any) => x.enquiryRow === qq.row || U.norm(x.name) === U.norm(qq.School))[0];
  if (already) return { ok: true, key: already.key, existing: true };
  return saveSchool({ name: qq.School, city: qq["Area / City"] || "", status: "Lead", enquiryRow: qq.row,
    contacts: [{ name: qq["Contact Person"], role: qq.Role, phone: qq.Phone, email: qq.Email }],
    notes: [qq["Interested In"] ? "Interested in: " + qq["Interested In"] : "", qq["Children & Ages"] ? "Children: " + qq["Children & Ages"] : "", qq.Message || ""].filter(Boolean).join("\n") }, s);
}
async function schoolFollow(b: any, s: any) {
  const ctx = new Ctx(s), sc = (await ctx.schools()).filter((x: any) => x.key === String(b.key))[0]; if (!sc) return { ok: false, message: "School not found." };
  const row: any = {};
  if (b.followUp != null) row.follow_up = U.ymdOk(b.followUp) || null;
  if (b.followNote != null) row.follow_up_note = String(b.followNote).slice(0, 300);
  if (b.status && U.SCHOOL_STATUSES.includes(b.status)) row.status = b.status;
  if (b.done) row.notes = (U.fmt(new Date(), { day: "numeric", month: "short", year: "numeric" }) + " – follow-up done" + (sc.followNote ? ": " + sc.followNote : "") + "\n" + sc.notes).slice(0, 2000);
  if (Object.keys(row).length) await q(db.from("schools").update(row).eq("key", sc.key));
  await audit(s.u, "school-follow-up", sc.name);
  if (row.status && row.status !== sc.status) await C.fire([{ on: "status", status: row.status }], sc.key, s);
  return school({ key: sc.key }, s);
}
async function saveWorkshop(b: any, s: any) {
  const ctx = new Ctx(s), sc = (await ctx.schools()).filter((x: any) => x.key === String(b.school))[0]; if (!sc) return { ok: false, message: "School not found." };
  if (!U.ymdOk(b.date)) return { ok: false, message: "Please pick the date." };
  if (!String(b.title || "").trim()) return { ok: false, message: "Please add a title." };
  const st = U.WORKSHOP_STATUSES.includes(b.status) ? b.status : "Planned";
  const cur = b.id ? (await ctx.workshops()).filter((w: any) => w.id === b.id)[0] : null;
  if (b.remove && cur) { await q(db.from("workshops").delete().eq("id", cur.id)); return school({ key: sc.key }, s); }
  await q(db.from("workshops").upsert({ id: cur ? cur.id : U.uuid8(), school_key: sc.key, date: U.ymdOk(b.date), title: String(b.title).slice(0, 120), teachers: String(Number(b.teachers) || 0),
    status: st, fee: Number(b.fee) || 0, paid: !!b.paid, notes: String(b.notes || "").slice(0, 1000) }));
  await audit(s.u, cur ? "update-workshop" : "add-workshop", sc.name + ": " + b.title);
  if (!cur || cur.status !== st) await C.fire([{ on: "workshop", status: st }], sc.key, s);
  return school({ key: sc.key }, s);
}

/* ───────── Marketing ───────── */
const calOut = (r: any) => ({ row: Number(r.id), week: Number(r.week) || 0, date: r.date ? U.ymdStr(r.date) : "", campaign: r.campaign || "", theme: r.theme || "", channel: r.channel || "",
  audience: r.audience || "", format: r.format || "", topic: r.topic || "", source: r.source || "", owner: r.owner || "", approval: r.approval || "", status: r.status || "Planned", link: r.live_link || "" });
const seedOut = (r: any) => ({ id: r.id, added: U.iso(r.added_at), by: r.added_by || "", seed: r.seed || "", source: r.source || "", branch: r.branch || "", audience: r.audience || "Parents", status: r.status || "Idea", ok: !!r.nidhi_ok, notes: r.notes || "" });
const signupOut = (r: any) => ({ id: r.id, added: U.iso(r.added_at), name: r.name || "", phone: r.phone || "", email: r.email || "", childAge: r.child_age || "", school: r.school || "", talkDate: r.talk_date ? U.ymdStr(r.talk_date) : "", consent: !!r.consent, notes: r.notes || "" });
const seeds = async () => (await q<any[]>(db.from("marketing_seeds").select("*").order("added_at"))).map(seedOut);
const signups = async () => (await q<any[]>(db.from("talk_signups").select("*").order("added_at"))).map(signupOut);
async function mkt(_b: any, s: any) {
  const ctx = new Ctx(s), today = todayIST(), schools = await ctx.schools(), byKey: Record<string, string> = {}; schools.forEach((sc: any) => byKey[sc.key] = sc.name);
  const meta = await G.mktMeta(), lib = meta.library;
  return { ok: true, today, folderUrl: meta.folderUrl || "", calendarUrl: "", calendarError: "",
    calendar: (await q<any[]>(db.from("content_calendar").select("*").order("date"))).map(calOut).filter((x) => x.date && x.channel),
    library: lib, seeds: await seeds(), signups: await signups(),
    schools: schools.map((sc: any) => ({ key: sc.key, name: sc.name, type: sc.type, city: sc.city, status: sc.status, followUp: sc.followUp, followNote: sc.followNote })),
    talks: (await ctx.workshops()).filter((w: any) => w.date >= today && w.status !== "Cancelled").map((w: any) => ({ date: w.date, title: w.title, school: byKey[w.school] || "", schoolKey: w.school, status: w.status })).sort((a: any, b2: any) => a.date < b2.date ? -1 : 1),
    options: { postStatuses: U.POST_STATUSES, seedStatuses: U.SEED_STATUSES, seedSources: U.SEED_SOURCES, branches: U.MKT_BRANCHES, audiences: U.MKT_AUDIENCES, schoolStatuses: U.SCHOOL_STATUSES } };
}
function mktFilter(o: any, s: any) {
  if (!o || !o.ok || s.role === "admin") return o;
  const r = { ...o };
  if (!can(s, "calendar", "view") && !can(s, "create", "view")) r.calendar = [];
  if (!can(s, "gallery", "view")) r.library = null;
  if (!can(s, "ideas", "view") && !can(s, "create", "view")) r.seeds = [];
  if (!can(s, "talks", "view")) { r.signups = []; r.talks = []; }
  if (!can(s, "schools", "view") && !can(s, "talks", "view")) r.schools = [];
  return r;
}
async function mktSetPost(b: any, s: any) {
  const row = Number(b.row), status = String(b.status || ""), link = String(b.link || "").trim().slice(0, 500);
  if (!U.POST_STATUSES.includes(status)) return { ok: false, message: "Unknown status." };
  if (link && !/^https:\/\/[^\s]+$/i.test(link)) return { ok: false, message: "The live link should start with https://" };
  const r = await q<any[]>(db.from("content_calendar").update({ status, live_link: link }).eq("id", row).select("*"));
  if (!r.length) return { ok: false, message: "Post not found." };
  await audit(s.u, "post-status", "row " + row + " → " + status); return { ok: true, item: calOut(r[0]) };
}
async function mktSaveSeed(b: any, s: any) {
  const seed = String(b.seed || "").trim().slice(0, 1000); if (!seed) return { ok: false, message: "Please write the idea." };
  const pick = (v: unknown, l: string[], d: string) => l.includes(String(v)) ? String(v) : d;
  const row: any = { seed, source: pick(b.source, U.SEED_SOURCES, "Other"), branch: pick(b.branch, U.MKT_BRANCHES, ""), audience: pick(b.audience, U.MKT_AUDIENCES, "Parents"),
    status: pick(b.status, U.SEED_STATUSES, "Idea"), nidhi_ok: b.ok === true, notes: String(b.notes || "").trim().slice(0, 1000) };
  if (b.id) { const r = await q<any[]>(db.from("marketing_seeds").update(row).eq("id", String(b.id)).select("id")); if (!r.length) return { ok: false, message: "That idea was not found. Refresh and try again." }; }
  else await q(db.from("marketing_seeds").insert({ ...row, id: U.rand().slice(0, 10), added_by: s.u }));
  await audit(s.u, b.id ? "seed-update" : "seed-add", seed.slice(0, 60)); return { ok: true, seeds: await seeds() };
}
async function mktSaveSignup(b: any, s: any) {
  const name = String(b.name || "").trim().slice(0, 80), phone = String(b.phone || "").trim().slice(0, 30), email = String(b.email || "").trim().toLowerCase().slice(0, 120);
  if (!name) return { ok: false, message: "Please enter the parent's name." };
  if (!phone && !email) return { ok: false, message: "Please enter a phone number or an email address." };
  if (email && !U.emailOk(email)) return { ok: false, message: "That email address doesn't look right." };
  const row: any = { name, phone, email, child_age: String(b.childAge || "").trim().slice(0, 20), school: String(b.school || "").trim().slice(0, 120),
    talk_date: U.ymdOk(b.talkDate) || null, consent: b.consent === true, notes: String(b.notes || "").trim().slice(0, 500) };
  if (b.id) { const r = await q<any[]>(db.from("talk_signups").update(row).eq("id", String(b.id)).select("id")); if (!r.length) return { ok: false, message: "That sign-up was not found. Refresh and try again." }; }
  else await q(db.from("talk_signups").insert({ ...row, id: U.rand().slice(0, 10), added_by: s.u }));
  await audit(s.u, b.id ? "signup-update" : "signup-add", name); return { ok: true, signups: await signups() };
}
async function mktDeleteSignup(b: any, s: any) {
  const r = await q<any[]>(db.from("talk_signups").delete().eq("id", String(b.id || "")).select("id"));
  if (!r.length) return { ok: false, message: "That sign-up was not found." };
  await audit(s.u, "signup-delete", String(b.id)); return { ok: true, signups: await signups() };
}
async function studioStatus() { const g = await getSetting<any>("gemini", {}); return { ok: true, hasKey: !!g.key, model: g.model || "gemini-2.5-flash" }; }
async function studioSetKey(b: any, s: any) {
  const k = String(b.key || "").trim();
  if (k && !/^[A-Za-z0-9_\-]{20,80}$/.test(k)) return { ok: false, message: "That doesn't look like a Gemini API key." };
  const g = await getSetting<any>("gemini", {}); g.key = k; await setSetting("gemini", g);
  await audit(s.u, "studio-key", k ? "set" : "removed"); return { ok: true, hasKey: !!k };
}
async function studioWrite(b: any, s: any) {
  const g = await getSetting<any>("gemini", {}); if (!g.key) return { ok: false, message: "Add a Gemini API key first (Settings in the Create screen), or use “Copy prompt”." };
  const prompt = String(b.prompt || "").slice(0, 20000); if (!prompt) return { ok: false, message: "Nothing to send." };
  const model = g.model || "gemini-2.5-flash";
  const res = await geminiGenerate(g.key, model, prompt);
  const body: any = await res.json().catch(() => ({}));
  if (res.status === 429) return { ok: false, message: "Gemini's free limit is used up for the moment. Try again in a minute, or use “Copy prompt”." };
  if (res.status !== 200) return { ok: false, message: "Gemini said: " + String((body.error && body.error.message) || res.status).slice(0, 200) };
  const text = (((body.candidates || [])[0] || {}).content || { parts: [] }).parts.map((x: any) => x.text || "").join("");
  await audit(s.u, "studio-write", String(b.topic || "").slice(0, 60)); return { ok: true, text };
}
async function studioAddPost(b: any, s: any) {
  const d = U.ymdOk(b.date); if (!d) return { ok: false, message: "Pick a date." };
  const dow = (new Date(d + "T12:00:00Z").getUTCDay() + 6) % 7, monday = U.ymdIST(new Date(new Date(d + "T12:00:00Z").getTime() - dow * 86400000));
  await q(db.from("content_calendar").insert({ week_of: monday, date: d,
    campaign: String(b.campaign || "Studio").slice(0, 60), theme: String(b.theme || "").slice(0, 60), channel: String(b.channel || "Instagram").slice(0, 30), audience: String(b.audience || "").slice(0, 30),
    format: String(b.format || "").slice(0, 30), topic: String(b.topic || "").slice(0, 200), source: String(b.folderUrl || "").slice(0, 300), owner: s.u, approval: "Required", status: "Designed" }));
  return { ok: true };
}

/* ───────── Claude connector (MCP) connections ───────── */
async function mcpConnections() {
  const now = new Date().toISOString();
  const rows = await q<any[]>(db.from("mcp_tokens").select("id,username,created_at,last_used,refresh_expires,mcp_clients(client_name)").is("revoked_at", null).gt("refresh_expires", now).order("created_at", { ascending: false }));
  return { ok: true, url: (Deno.env.get("SUPABASE_URL") || "").replace(/\/$/, "") + "/functions/v1/mcp",
    connections: rows.map((r) => ({ id: r.id, app: (r.mcp_clients && r.mcp_clients.client_name) || "Claude", user: r.username, connected: U.iso(r.created_at), lastUsed: U.iso(r.last_used), expires: U.iso(r.refresh_expires) })) };
}
async function mcpRevoke(b: any, s: any) {
  const id = String(b.id || "");
  if (!/^[0-9a-f-]{36}$/.test(id)) return { ok: false, message: "Unknown connection." };
  const r = await q<any[]>(db.from("mcp_tokens").update({ revoked_at: new Date().toISOString() }).eq("id", id).is("revoked_at", null).select("id,username"));
  if (!r.length) return { ok: false, message: "That connection was not found or is already disconnected." };
  await audit(s.u, "mcp-revoke", r[0].username + " " + id.slice(0, 8));
  return mcpConnections();
}

/* ───────── routing ───────── */
type Api = { run: (b: any, s: any) => Promise<any>; admin?: boolean; need?: Need; filter?: (o: any, s: any) => any };
const API: Record<string, Api> = {
  me: { run: async (_b, s) => ({ ok: true, user: { u: s.u, name: s.name, role: s.role, perms: s.perms } }) },
  logout: { run: async (b, s) => { await db.from("sessions").delete().eq("token_hash", s._h); await audit(s.u, "logout"); return { ok: true }; } },
  changePassword: { run: changePassword },
  data: { run: data, need: V(...PRACTICE, "enquiries"), filter: dataFilter },
  screenshot: { run: G.screenshot, need: V("bookings") }, setStatus: { run: setStatus, need: E("bookings") }, sendEmail: { run: G.sendEmail, need: E("bookings") },
  family: { run: family, need: V("families", "pipeline", "today") }, addNote: { run: addNote, need: E("families", "pipeline") },
  transcripts: { run: G.transcripts, admin: true }, transcript: { run: G.transcript, admin: true }, linkTranscript: { run: linkTranscript, admin: true }, searchTranscripts: { run: G.searchTranscripts, admin: true },
  availability: { run: availability, need: V("availability", "bookings") }, saveAvailability: { run: saveAvailability, need: E("availability") },
  reschedule: { run: G.reschedule, need: E("bookings") }, cancel: { run: G.cancel, need: E("bookings") }, setEnquiry: { run: setEnquiry, need: E("enquiries") },
  saveTemplates: { run: saveTemplates, admin: true }, templatesMeta: { run: async () => templatesMeta(), need: E("bookings", "schools", "families") },
  aiTemplate: { run: aiTemplate, need: E("bookings", "schools") }, users: { run: usersList, admin: true }, saveUser: { run: saveUser, admin: true },
  roles: { run: usersList, admin: true }, saveRole: { run: saveRole, admin: true }, deleteRole: { run: deleteRole, admin: true },
  sendLink: { run: async (b, s) => { const r = await forgot({ username: b.username }, true); await audit(s.u, "send-password-link", b.username); return r; }, admin: true },
  crm: { run: crm, need: V("families", "pipeline", "today") }, sync: { run: G.sync, admin: true }, saveClient: { run: saveClient, need: E("families", "pipeline") },
  newClient: { run: newClient, need: E("families") }, upload: { run: G.upload, admin: true }, createDoc: { run: G.createDoc, admin: true }, prep: { run: G.prep, admin: true },
  search: { run: search, need: V("search") }, inbox: { run: G.inbox, admin: true }, fileItem: { run: G.fileItem, admin: true }, dismiss: { run: dismiss, need: E("today", "families") },
  schools: { run: (b, s) => { A.syncGmailActivities().catch(() => {}); return schoolsList(b, s); }, need: V("schools") },
  school: { run: (b, s) => { A.syncGmailActivities().catch(() => {}); return school(b, s); }, need: V("schools") },
  activities: { run: (b, s) => A.activities(b, s, can), need: V("schools", "families", "pipeline") },
  saveActivity: { run: (b, s) => A.saveActivity(b, s, can), need: E("schools", "families", "pipeline") },
  deleteActivity: { run: (b, s) => A.deleteActivity(b, s, can), need: E("schools", "families", "pipeline") },
  toggleTask: { run: (b, s) => A.toggleTask(b, s, can), need: E("schools", "families", "pipeline") },
  myTasks: { run: (b, s) => A.myTasks(b, s, can), need: V("schools") }, saveSchool: { run: saveSchool, need: E("schools") },
  schoolFromEnquiry: { run: schoolFromEnquiry, need: E("schools") }, schoolFollow: { run: schoolFollow, need: E("schools") }, saveWorkshop: { run: saveWorkshop, need: E("schools", "talks") },
  saveSchoolFields: { run: C.saveFields, need: E("schools") }, customGet: { run: C.customGet, admin: true }, customSave: { run: C.customSave, admin: true }, autoCheck: { run: C.autoCheck, admin: true },
  driveCheck: { run: G.driveCheck, admin: true }, trashDupes: { run: G.trashDupes, admin: true },
  mkt: { run: mkt, need: V("create", "gallery", "calendar", "ideas", "talks"), filter: mktFilter }, mktSetPost: { run: mktSetPost, need: E("calendar") },
  mktSaveSeed: { run: mktSaveSeed, need: E("ideas", "create") }, mktSaveSignup: { run: mktSaveSignup, need: E("talks") }, mktDeleteSignup: { run: mktDeleteSignup, need: E("talks") },
  mktThumbs: { run: G.mktThumbs, need: V("gallery") },
  emails: { run: O.emails, need: V("schools") }, emailDraft: { run: O.emailDraft, need: E("schools") }, emailSave: { run: O.emailSave, need: E("schools") }, emailDecide: { run: O.emailDecide, need: E("schools") },
  pushKey: { run: P.pushKey, need: V("schools") }, pushOn: { run: P.pushOn, need: V("schools") }, pushOff: { run: P.pushOff },
  blogList: { run: B.blogList, need: V("blog") }, blogPost: { run: B.blogPost, need: V("blog") }, blogNew: { run: B.blogNew, need: E("blog") }, blogSave: { run: B.blogSave, need: E("blog") }, blogMove: { run: B.blogMove, need: E("blog") },
  videos: { run: VID.videos, need: V("gallery") }, videoFile: { run: VID.videoFile, need: V("gallery") }, videoSave: { run: VID.videoSave, need: E("gallery") },
  analytics: { run: (b, s) => analytics(b, s, can), need: V("analytics") },
  studioStatus: { run: studioStatus, need: V("create") }, studioSetKey: { run: studioSetKey, admin: true }, studioWrite: { run: studioWrite, need: E("create") },
  studioSave: { run: G.studioSave, need: E("create") }, studioAddPost: { run: studioAddPost, need: E("create", "calendar") },
  mcpConnections: { run: mcpConnections, admin: true }, mcpRevoke: { run: mcpRevoke, admin: true },
  myAi: { run: AI.myAi }, myAiOff: { run: AI.myAiOff }, aiAsk: { run: (b, s) => AI.aiAsk(b, s, can) }, aiGet: { run: AI.aiGet },
  googleStatus: { run: G.googleStatus, admin: true }, googleConnectUrl: { run: async (b) => G.googleConnectUrl(b), admin: true },
  refresh: { run: G.refresh, admin: true },
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method === "GET") return json({ ok: true, service: "Samhithe admin (Supabase)" });
  let b: any; try { b = JSON.parse(await req.text() || "{}"); } catch (_) { return json({ ok: false, message: "Bad request." }); }
  try {
    const a = String(b.action || "");
    if (a === "login") return json(await login(b));
    if (a === "forgot") return json(await forgot(b));
    if (a === "reset") return json(await reset(b));
    if (a === "emailTick") return json(await O.emailTick(b));
    if (a === "autoTick") return json(await C.autoTick(b));
    const s = await session(b.token);
    if (!s) return json({ ok: false, code: "AUTH", message: "Please sign in again." });
    const api = API[a]; if (!api) return json({ ok: false, message: "Unknown request." });
    if (api.admin && s.role !== "admin") return json({ ok: false, message: "You don't have access to this." });
    s.perms = s.role === "admin" ? null : await rolePerms(s.role);
    if (api.need && !api.need.some((n) => can(s, n[0], n[1])))
      return json({ ok: false, message: (api.need[0][1] === "edit" && api.need.some((n) => can(s, n[0], "view"))) ? "You can view this, but your role can't change it." : "You don't have access to this." });
    let res = await api.run(b, s); if (res instanceof Response) return new Response(res.body, { status: res.status, headers: { ...CORS, ...Object.fromEntries(res.headers) } });
    if (api.filter) res = api.filter(res, s);
    return json(res);
  } catch (err) {
    console.error(err);
    if (err instanceof GoogleNotConnected) return json({ ok: false, code: "GOOGLE", message: err.message });
    const m = String((err as Error).message || "");
    if (/^(Email|Google error|Google sign-in)/.test(m)) return json({ ok: false, message: m.slice(0, 220) });
    return json({ ok: false, message: "Something went wrong. Please try again." });
  }
});
