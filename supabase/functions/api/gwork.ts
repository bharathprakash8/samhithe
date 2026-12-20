// Admin actions that need Google (Calendar, Meet, Drive, Docs) or email, called directly from Supabase.
// Ported from the old Apps Script backend (apps-script/admin/Code.gs) with the same request and response shapes.
import { db, q, getSetting, setSetting, audit, Ctx, publicBooking, famGet, aliasesOf, clientFor, clientView, saveClientRow,
  notesFor, addNoteRow, templates } from "./core.ts";
import * as U from "./util.ts";
import { calendar, drive, docs, sendMail, googleConnected, mailReady, dq, GDOC, GFOLDER, FILE_FIELDS, TZ } from "../_shared/gapi.ts";
import { logAdminEmail, syncGmailActivities } from "./activity.ts";
import { cached, crmFolder, mktFolder, folderUrl, folderIds, events, transcriptList, library, thumbs } from "./gcache.ts";

export const CRM_MAX_UPLOAD_MB = 25, CRM_SYNC_MINUTES = 10;
const DOC_TEMPLATES: Record<string, { name: string, cat: string, needsSession?: boolean }> = {
  hypotheses: { name: "Hypotheses", cat: "intake" },
  session: { name: "Session notes", cat: "notes", needsSession: true },
  parent: { name: "Parent summary", cat: "reports" },
  school: { name: "Letter to school", cat: "reports" },
};
const isGoogleType = (mime: string) => /^application\/vnd\.google-apps\./.test(mime);
const fmtD = (d: string | Date, o: Intl.DateTimeFormatOptions) => U.fmt(d, o);
const dLong = (d: string | Date) => fmtD(d, { day: "numeric", month: "long", year: "numeric" });
const dShort = (d: string | Date) => fmtD(d, { day: "numeric", month: "short", year: "numeric" });
const h = (s: unknown) => U.esc(String(s ?? ""));

/* ───────── Email ───────── */
export async function mail(to: string, subject: string, html: string, fromName = U.SENDER_NAME) { await sendMail({ to, subject, html, fromName }); logAdminEmail(to, subject, html).catch(() => {}); }
function textToHtml(body: string) {
  return U.esc(body).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" style="color:#CB5521">$1</a>').replace(/\n/g, "<br>");
}
async function emailTemplate(bk: any, key: string, extra: any = {}) {
  if (!U.emailOk(bk.email) || !(await mailReady())) return false;
  const t = (await templates()).filter((x) => x.key === key)[0]; if (!t) return false;
  const body = U.fill(t.body, bk, extra), subject = U.fill(t.subject, bk, extra);
  try { await mail(bk.email, subject, U.wrapMail("<p>" + textToHtml(body) + "</p>")); return true; } catch (e) { console.warn(e); return false; }
}

/* ───────── Bookings: screenshot, email, reschedule, cancel ───────── */
async function bookingAt(ctx: Ctx, row: unknown) {
  await ctx.families();                                              // sets x.fam on each booking
  const b = (await ctx.bookings()).filter((x: any) => x.row === Number(row))[0];
  if (!b) throw new Error("Booking row " + row + " not found");
  return b;
}
export async function screenshot(b: any, s: any) {
  const bk = await bookingAt(new Ctx(s), b.row);
  const m = bk.shot.match(/\/d\/([\w-]{20,})/) || bk.shot.match(/[?&]id=([\w-]{20,})/);
  if (!m) return { ok: false, message: "No screenshot saved for this booking." };
  const f = await drive.get(m[1], "id,name,mimeType,size,webViewLink,thumbnailLink");
  if (!f) return { ok: false, message: "The screenshot file could not be found in Drive." };
  let bytes: Uint8Array, type = f.mimeType;
  if (Number(f.size) > 3 * 1024 * 1024 && f.mimeType !== "application/pdf" && f.thumbnailLink) {
    const r = await fetch(String(f.thumbnailLink).replace(/=s\d+$/, "=s1600")); bytes = new Uint8Array(await r.arrayBuffer()); type = r.headers.get("content-type") || "image/jpeg";
  } else ({ bytes } = await drive.download(f.id));
  await audit(s.u, "view-screenshot", "row " + bk.row);
  return { ok: true, type, data: U.b64(bytes), name: f.name, url: f.webViewLink };
}
export async function sendEmail(b: any, s: any) {
  const bk = await bookingAt(new Ctx(s), b.row);
  const subject = String(b.subject || "").slice(0, 200).trim(), body = String(b.body || "").slice(0, 5000).trim();
  if (!subject || !body) return { ok: false, message: "Please add a subject and a message." };
  if (!U.emailOk(bk.email)) return { ok: false, message: "This booking has no valid email address." };
  await mail(bk.email, subject, U.wrapMail("<p>" + textToHtml(body) + "</p>"));
  await audit(s.u, "email-parent", "row " + bk.row + ": " + subject);
  return { ok: true, message: "Email sent to " + bk.email + "." };
}
export async function reschedule(b: any, s: any) {
  const ctx = new Ctx(s), bk = await bookingAt(ctx, b.row);
  if (bk.state === "Cancelled") return { ok: false, message: "This booking is cancelled." };
  const start = new Date(b.start);
  if (isNaN(+start)) return { ok: false, message: "Please choose a new time." };
  if (start.getTime() < Date.now()) return { ok: false, message: "Please choose a time in the future." };
  const len = new Date(bk.end).getTime() - new Date(bk.start).getTime() || 3600000, end = new Date(start.getTime() + len);
  const clash = (await calendar.listEvents(start.toISOString(), end.toISOString())).filter((ev) => {
    if (!ev.start || !ev.start.dateTime || ev.status === "cancelled" || ev.transparency === "transparent") return false;
    const me = (ev.attendees || []).filter((a: any) => a.self)[0]; if (me && me.responseStatus === "declined") return false;
    return String(ev.id).split("@")[0] !== bk.eventId;
  });
  if (clash.length) return { ok: false, message: "That time is no longer free on Nidhi's calendar. Please pick another." };
  const overlap = (await ctx.bookings()).filter((x: any) => x.row !== bk.row && x.state !== "Cancelled" && x.start < end.toISOString() && x.end > start.toISOString());
  if (overlap.length) return { ok: false, message: "Another booking already uses that time. Please pick another." };
  if (bk.eventId) await calendar.patchEvent(bk.eventId, { start: { dateTime: start.toISOString(), timeZone: TZ }, end: { dateTime: end.toISOString(), timeZone: TZ } }, { sendUpdates: "all" });
  await q(db.from("bookings").update({ session_start: start.toISOString(), session_end: end.toISOString(), booking_status: "Rescheduled" }).eq("id", bk.row));
  const was = fmtD(bk.start, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true });
  await addNoteRow(bk.fam || bk.email, bk.row, s.u, "Rescheduled from " + was + (b.reason ? " – " + String(b.reason).slice(0, 500) : ""));
  bk.start = start.toISOString(); bk.end = end.toISOString(); bk.state = "Rescheduled";
  const mailed = b.notify !== false ? await emailTemplate(bk, "rescheduled", {}) : false;
  await setSetting("cache:events", { at: 0, v: [] });
  await audit(s.u, "reschedule", "row " + bk.row + ": " + was + " → " + bk.start + (mailed ? " (parent emailed)" : ""));
  await db.from("app_settings").delete().eq("key", "cache:slots"); return { ok: true, booking: publicBooking(bk), emailed: mailed };
}
export async function cancel(b: any, s: any) {
  const ctx = new Ctx(s), bk = await bookingAt(ctx, b.row);
  if (bk.state === "Cancelled") return { ok: false, message: "This booking is already cancelled." };
  const reason = String(b.reason || "").trim().slice(0, 500);
  await q(db.from("bookings").update({ booking_status: "Cancelled" }).eq("id", bk.row));
  await addNoteRow(bk.fam || bk.email, bk.row, s.u, "Cancelled" + (reason ? " – " + reason : ""));
  bk.state = "Cancelled";
  const willMail = b.notify !== false && U.emailOk(bk.email) && await mailReady();
  // Google work (remove the calendar event, email the parent) runs after the reply, so the admin doesn't wait on it.
  const work = (async () => {
    if (bk.eventId) { try { await calendar.deleteEvent(bk.eventId, { sendUpdates: "all" }); } catch (e) { console.warn("event not removed: " + e); } }
    let mailed = false; if (willMail) { try { mailed = !!(await emailTemplate(bk, "cancelled", { reason })); } catch (e) { console.warn("cancel email failed: " + e); } }
    await setSetting("cache:events", { at: 0, v: [] });
    await audit(s.u, "cancel", "row " + bk.row + (mailed ? " (parent emailed)" : willMail ? " (email failed)" : ""));
  })();
  try { (globalThis as any).EdgeRuntime?.waitUntil?.(work); } catch (_) { /* runs anyway */ }
  await db.from("app_settings").delete().eq("key", "cache:slots"); return { ok: true, booking: publicBooking(bk), emailed: willMail };
}

/* ───────── Gemini transcripts ───────── */
/** The useful part of a Gemini notes doc: Google's own boilerplate lines removed. */
export function geminiText(txt: string) {
  const junk = /rate the new|survey|guest list is hidden|^invited$|^attachments$|^meeting records|you should review gemini|how is the quality|help center|get tips and learn|^notes$|^transcript$/i;
  const m = String(txt || "").match(/Summary\s*\n([\s\S]*?)(\n\s*(Details|Next steps|Suggested next steps)\b|$)/i);
  return (m ? m[1] : String(txt || "")).split("\n").map((l) => l.trim()).filter((l) => l && !junk.test(l)).join("\n");
}
/** Best client for a file name / text: full child or parent name wins; a unique first name is "probably". */
export function guessClient(name: string, fam: any) {
  const n = " " + U.norm(name) + " ", strong: any[] = [], weak: any[] = [];
  fam.list.forEach((f: any) => {
    const full = f.children.concat(f.parents).map(U.norm).filter((x: string) => x.indexOf(" ") > 0);
    if (full.some((x: string) => n.indexOf(" " + x + " ") >= 0)) { strong.push(f); return; }
    if (f.children.map((c: string) => U.norm(c).split(" ")[0]).some((x: string) => x.length > 2 && n.indexOf(" " + x + " ") >= 0)) weak.push(f);
  });
  if (strong.length === 1) return { f: strong[0], sure: true };
  if (!strong.length && weak.length === 1) return { f: weak[0], sure: false };
  return null;
}
async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}
export async function transcripts(b: any, s: any) {
  if (b.fresh) await transcriptList(true);
  const ctx = new Ctx(s), fam = await ctx.families(), names: Record<string, string> = {};
  fam.list.forEach((f: any) => names[f.key] = (f.children.length ? f.children.join(", ") + " · " : "") + (f.parents[0] || f.emails[0] || f.key));
  const list = await ctx.tIndex(), peeks = await getSetting<Record<string, any>>("cache:tpeek", {});
  const todo = list.filter((t: any) => !t.fam && !t.dismissed).slice(0, 25), missing = todo.filter((t: any) => !peeks[t.id]);
  if (missing.length) {
    await pool(missing, 6, async (t: any) => {
      let txt = ""; try { txt = await docs.firstText(t.id); } catch (_) { /* unreadable */ }
      const empty = /summary wasn't produced|wasn't enough conversation/i.test(txt);
      peeks[t.id] = { empty, peek: empty ? "" : geminiText(txt).replace(/\s+/g, " ").trim().slice(0, 220) };
    });
    const keep: Record<string, any> = {}; list.slice(0, 400).forEach((t: any) => { if (peeks[t.id]) keep[t.id] = peeks[t.id]; });
    await setSetting("cache:tpeek", keep);
  }
  todo.forEach((t: any) => {
    const o = peeks[t.id]; if (!o) return; t.empty = o.empty; t.peek = o.peek;
    if (!o.empty) { const g = guessClient(t.meeting + " " + o.peek, fam); if (g) t.suggest = g.f.key; }
  });
  return { ok: true, transcripts: list, familyNames: names };
}
export async function transcript(b: any, s: any) {
  const id = String(b.id || ""), t = (await new Ctx(s).tIndex()).filter((x: any) => x.id === id)[0];
  if (!t) return { ok: false, message: "Transcript not found." };
  let tabs: { title: string, text: string }[] = [];
  try { tabs = await docs.tabs(id); } catch (_) { tabs = [{ title: "Notes", text: await drive.exportText(id).catch(() => "") }]; }
  if (!tabs.length) tabs.push({ title: "Notes", text: "" });
  await audit(s.u, "view-transcript", t.title);
  return { ok: true, transcript: t, tabs };
}
export async function transcriptHits(qs: string, max = 200) {
  const x = String(qs || "").replace(/['\\]/g, " ").trim().slice(0, 80); if (x.length < 2) return [];
  return (await drive.list("fullText contains '" + x + "' and name contains 'Notes by Gemini' and trashed = false", "id", max)).map((f) => f.id);
}
export async function searchTranscripts(b: any, s: any) {
  const qs = String(b.q || "").replace(/['\\]/g, " ").trim().slice(0, 80);
  if (qs.length < 2) return { ok: true, ids: [] };
  const ids = await transcriptHits(qs);
  await audit(s.u, "search-transcripts", qs);
  return { ok: true, ids };
}
/** Drive text search used by the smart search (documents + transcripts). */
export async function searchDrive(qs: string) {
  const [files, tr] = await Promise.all([drive.fullText(qs).catch(() => []), transcriptHits(qs, 100).catch(() => [])]);
  return { files, transcripts: tr };
}

/* ───────── CRM folders and the files index ───────── */
export async function clientFolders(ctx: Ctx, f: any, create: boolean): Promise<Record<string, string> | null> {
  let c = clientFor(await ctx.clients(), f);
  let root = c && c.folderId ? await drive.get(c.folderId, "id,trashed") : null; if (root && root.trashed) root = null;
  if (!root && !create) return null;
  const ids: Record<string, string> = { ...((c && c.folders) || {}) }, out: Record<string, string> = {}; let changed = false;
  if (!root) {
    const name = U.safeName((f.children[0] || "Child") + " – " + (f.parents[0] || f.emails[0] || "Family")) + " (#" + await U.code4(f.key) + ")";
    root = await drive.childFolder(await crmFolder("clients"), name); changed = true;
  }
  out.root = root.id;
  const subs = root.id && !changed ? await drive.list("'" + dq(root.id) + "' in parents and mimeType = '" + GFOLDER + "' and trashed = false", "id,name", 50) : [];
  for (const [k, label] of U.CLIENT_CATS) {
    let id = ids[k] && subs.some((x) => x.id === ids[k]) ? ids[k] : "";
    if (!id) { id = (subs.filter((x) => x.name === label)[0] || await drive.childFolder(root.id, label)).id; ids[k] = id; changed = true; }
    out[k] = id;
  }
  if (changed) { c = await saveClientRow(ctx, f, { folder_id: root.id, folders: ids }); }
  return out;
}
export async function schoolFolders(ctx: Ctx, sc: any, create: boolean): Promise<Record<string, string> | null> {
  let root = sc.folderId ? await drive.get(sc.folderId, "id,trashed") : null; if (root && root.trashed) root = null;
  if (!root && !create) return null;
  const ids: Record<string, string> = { ...(sc.folders || {}) }, out: Record<string, string> = {}; let changed = false;
  if (!root) { root = await drive.childFolder(await crmFolder("schools"), U.safeName(sc.name) + " (#" + await U.code4(sc.key) + ")"); changed = true; }
  out.root = root.id;
  const subs = !changed ? await drive.list("'" + dq(root.id) + "' in parents and mimeType = '" + GFOLDER + "' and trashed = false", "id,name", 50) : [];
  for (const [k, label] of U.SCHOOL_CATS) {
    let id = ids[k] && subs.some((x) => x.id === ids[k]) ? ids[k] : "";
    if (!id) { id = (subs.filter((x) => x.name === label)[0] || await drive.childFolder(root.id, label)).id; ids[k] = id; changed = true; }
    out[k] = id;
  }
  if (changed) { await q(db.from("schools").update({ folder_id: root.id, folders: ids }).eq("key", sc.key)); ctx.bust("schools"); }
  return out;
}
/** Folder id → { owner, cat } for every client and school folder. */
async function folderMap(ctx: Ctx) {
  const m: Record<string, { owner: string, cat: string }> = {};
  (await ctx.clients()).forEach((c: any) => { Object.keys(c.folders || {}).forEach((k) => m[c.folders[k]] = { owner: c.key, cat: k }); if (c.folderId) m[c.folderId] = { owner: c.key, cat: "materials" }; });
  (await ctx.schools()).forEach((x: any) => { Object.keys(x.folders || {}).forEach((k) => m[x.folders[k]] = { owner: "school:" + x.key, cat: k }); if (x.folderId) m[x.folderId] = { owner: "school:" + x.key, cat: "other" }; });
  return m;
}
export async function indexFile(ctx: Ctx, file: any, o: any) {
  const have = (await ctx.files()).filter((x: any) => x.id === file.id)[0];
  const row: any = { file_id: file.id, owner_key: o.owner, category: o.cat, title: file.name, mime: file.mimeType, size: Number(file.size) || 0, status: "" };
  if (o.session !== undefined) row.session_date = o.session || null;
  if (o.md5 !== undefined) row.md5 = o.md5 || ""; else if (file.md5Checksum) row.md5 = file.md5Checksum;
  if (o.source !== undefined) row.source = o.source; if (o.template !== undefined) row.template = o.template;
  if (o.by !== undefined) row.by_user = o.by; if (o.note !== undefined) row.note = o.note;
  if (!have) row.at = new Date().toISOString();
  await q(db.from("client_files").upsert(row)); ctx.bust("files");
}
function fileOut(file: any, meta: any, cat?: string) {
  return { id: file.id, title: file.name, url: file.webViewLink || "https://drive.google.com/open?id=" + file.id, mime: file.mimeType, cat: (meta && meta.cat) || cat,
    session: meta ? meta.session || "" : "", at: (meta && meta.at) || file.createdTime, updated: file.modifiedTime || file.createdTime, by: meta ? meta.by || "" : "",
    note: meta ? meta.note || "" : "", source: meta ? meta.source || "drive" : "drive", template: meta ? meta.template || "" : "", size: Number(file.size) || 0 };
}
/** Every file in a client's (or school's) folders, read live from Drive. New files found there get indexed. */
export async function ownerFiles(ctx: Ctx, ownerKey: string, row: any, isSchool = false) {
  if (!row || !row.folders) return [];
  const meta: Record<string, any> = {}; (await ctx.files()).forEach((x: any) => { if (x.owner === ownerKey) meta[x.id] = x; });
  const cats: string[][] = (isSchool ? U.SCHOOL_CATS : U.CLIENT_CATS).map((k) => [k[0], row.folders[k[0]]]);
  cats.push([isSchool ? "other" : "materials", row.folderId]);
  const lists = await Promise.all(cats.map(([, id]) => id ? drive.list("'" + dq(id) + "' in parents and trashed = false and mimeType != '" + GFOLDER + "'", FILE_FIELDS, 300).catch(() => []) : Promise.resolve([])));
  const out: any[] = [];
  for (let i = 0; i < cats.length; i++) for (const file of lists[i]) {
    const cat = cats[i][0]; let m = meta[file.id];
    if (!m || m.cat !== cat || m.status) { await indexFile(ctx, file, { owner: ownerKey, cat, source: m ? m.source : "drive", md5: m && m.md5 ? m.md5 : (file.md5Checksum || "") }); m = { ...(m || {}), cat }; }
    out.push(fileOut(file, m, cat));
  }
  out.sort((a, b) => a.at < b.at ? 1 : -1);
  return out.slice(0, 300);
}
async function findDuplicate(ctx: Ctx, md5: string, size: number) {
  if (!md5) return null;
  const hits = (await ctx.files()).filter((x: any) => x.md5 === md5 && !x.status && (!size || !x.size || x.size === size));
  for (const x of hits) {
    const f = await drive.get(x.id); if (f && !f.trashed) return { row: x, file: f };
    await q(db.from("client_files").update({ status: "trashed" }).eq("file_id", x.id)); ctx.bust("files");
  }
  return null;
}
async function ownerName(ctx: Ctx, owner: string) {
  if (owner.indexOf("school:") === 0) { const sc = (await ctx.schools()).filter((x: any) => x.key === owner.slice(7))[0]; return sc ? sc.name : "a school"; }
  const f = famGet(await ctx.families(), owner);
  return f ? (f.children[0] || f.parents[0] || "a client") : "another client";
}
/** Resolves an owner key + category to { owner, cat, folder, isSchool, row, fam }. */
async function ownerTarget(ctx: Ctx, owner: string, cat: string, create: boolean) {
  if (owner.indexOf("school:") === 0) {
    const sc = (await ctx.schools()).filter((x: any) => x.key === owner.slice(7))[0]; if (!sc) return null;
    if (!U.SCHOOL_CATS.some((k) => k[0] === cat)) cat = "other";
    const sf = await schoolFolders(ctx, sc, create); if (!sf) return null;
    return { owner, cat, folder: sf[cat], isSchool: true, row: (await ctx.schools()).filter((x: any) => x.key === sc.key)[0], fam: null as any };
  }
  const fam = await ctx.families(), f = famGet(fam, owner); if (!f) return null;
  if (!U.CLIENT_CATS.some((k) => k[0] === cat)) cat = "materials";
  const cf = await clientFolders(ctx, f, create); if (!cf) return null;
  return { owner: f.key, cat, folder: cf[cat], isSchool: false, fam: f, row: clientFor(await ctx.clients(), f) };
}
async function ownerExists(ctx: Ctx, owner: string) {
  if (owner.indexOf("school:") === 0) return (await ctx.schools()).some((x: any) => x.key === owner.slice(7));
  return !!famGet(await ctx.families(), owner);
}

/* ───────── Upload (one file per request) ───────── */
export async function upload(b: any, s: any) {
  const ctx = new Ctx(s), owner = String(b.owner || ""), cat = String(b.cat || "");
  const name = U.safeName(b.name || "Upload").replace(/ (\.\w+)$/, "$1") || "Upload";
  if (!b.data) return { ok: false, message: "No file received." };
  const bytes = U.unb64(String(b.data));
  if (bytes.length > CRM_MAX_UPLOAD_MB * 1048576) return { ok: false, message: "That file is over " + CRM_MAX_UPLOAD_MB + " MB. Please add it in Google Drive instead." };
  if (!(await ownerExists(ctx, owner))) return { ok: false, message: "Client or school not found." };
  const md5 = U.md5(bytes), dup = await findDuplicate(ctx, md5, bytes.length);          // checked BEFORE any folder is made
  if (dup) {
    const same = dup.row.owner === owner || await ownerName(ctx, dup.row.owner) === await ownerName(ctx, owner);
    return { ok: true, duplicate: true, file: fileOut(dup.file, dup.row), message: "“" + dup.row.title + "” is already saved" + (same ? "" : " (in " + await ownerName(ctx, dup.row.owner) + "’s folder)") + ", so it was not added again." };
  }
  const t = await ownerTarget(ctx, owner, cat, true);
  if (!t) return { ok: false, message: "Client or school not found." };
  const file = await drive.upload(name, String(b.mime || "application/octet-stream"), bytes, t.folder);
  const meta = { cat: t.cat, session: U.ymdOk(U.ymdStr(b.session)), by: s.u, source: "upload", note: String(b.note || "").slice(0, 300) };
  await indexFile(ctx, file, { owner: t.owner, ...meta, md5 });
  await audit(s.u, "upload", t.owner + " / " + t.cat + ": " + name);
  return { ok: true, file: fileOut(file, meta) };
}

/* ───────── Template docs (one per client + template + session) ───────── */
const H2 = (t: string) => "<h2>" + h(t) + "</h2>", P = (t = "") => "<p>" + (t ? h(t) : "&nbsp;") + "</p>", LI = (items: string[]) => "<ul>" + items.map((x) => "<li>" + (x ? h(x) : "&nbsp;") + "</li>").join("") + "</ul>";
const doc = (title: string, inner: string) => '<html><head><meta charset="utf-8"></head><body><h1>' + h(title) + "</h1>" + inner + "</body></html>";
async function templateHtml(ctx: Ctx, key: string, t: any, session: string) {
  const f = t.fam, c = t.row || {}, child = f.children[0] || "Child", parent = f.parents[0] || "";
  const meta = child + (parent ? " · " + f.parents.join(", ") : "") + (c.school ? " · " + c.school : "");
  const intake = (await ctx.intake()).filter((x: any) => f.intakes.indexOf(x.row) >= 0);
  if (key === "hypotheses") {
    let x = P(meta + " · prepared " + dShort(new Date())) + H2("Presenting concerns") + P() + H2("Strengths and what is going well") + P() +
      H2("Working hypotheses") + LI(["H1: ", "H2: ", "H3: "]) + H2("What would confirm or rule these out") + P() + H2("Plan for the first session") + P() + H2("Questions for the parents") + P();
    if (intake.length) x += H2("From the intake form") + intake[0].answers.map((qa: string[]) => "<p><b>" + h(qa[0]) + "</b></p>" + P(String(qa[1]))).join("");
    return doc("Hypotheses – " + child, x);
  }
  if (key === "session") {
    const label = fmtD(U.ymdDate(session), { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    let x = P(meta + " · session on " + label) + H2("Summary") + P() + H2("Observations") + P() + H2("What we tried") + P() + H2("Hypotheses – update") + P() +
      H2("Plan for home / school") + P() + H2("Next session") + P();
    const tr = (await ctx.tIndex()).filter((y: any) => y.fam === f.key && U.ymdIST(y.when) === session)[0];
    if (tr) {
      const txt = await docs.firstText(tr.id).catch(() => "");
      x += H2("Gemini meeting notes (copied from the transcript)") + '<p><a href="' + h(tr.url) + '">Open the full transcript</a></p>' +
        String(txt || "").slice(0, 20000).split(/\n+/).filter((l) => l.trim()).map((l) => P(l)).join("");
    } else x += H2("Gemini meeting notes") + P("No transcript is linked to this session yet. Link it under Transcripts, or paste notes here.");
    return doc("Session notes – " + child, x);
  }
  if (key === "parent") {
    const who = parent ? U.first(parent) : "parents";
    return doc("Summary for " + who + " – " + child, P(dLong(new Date())) + P("Dear " + who + ",") +
      P("Thank you for the sessions so far. Here is a short summary of what we have seen and what you can try at home.") +
      H2("What we noticed") + P() + H2("What is helping") + P() + H2("Ideas to try at home") + LI(["", "", ""]) + H2("Next steps") + P() +
      P("Warm regards,") + P("Nidhi Rao") + P("Samhithe – Child and Family Wellness"));
  }
  return doc("Letter to " + (c.school || "the school") + " – " + child, P(dLong(new Date())) + P("To the class teacher" + (c.school ? ", " + c.school : "") + ",") +
    P("I am working with " + child + " and the family" + (parent ? " (" + f.parents.join(", ") + ")" : "") + ". With the parents’ consent, I am sharing a few ideas that may help in class.") +
    H2("What helps " + child) + LI(["", ""]) + H2("What to watch for") + P() + H2("How we can stay in touch") + P() +
    P("Warm regards,") + P("Nidhi Rao") + P("Samhithe – Child and Family Wellness · nidhi@samhithe.in"));
}
export async function createDoc(b: any, s: any) {
  const tpl = DOC_TEMPLATES[String(b.template || "")]; if (!tpl) return { ok: false, message: "Unknown template." };
  const session = U.ymdOk(U.ymdStr(b.session));
  if (tpl.needsSession && !session) return { ok: false, message: "Please pick the session." };
  const ctx = new Ctx(s), t = await ownerTarget(ctx, String(b.owner || ""), tpl.cat, true);
  if (!t || t.isSchool) return { ok: false, message: "Client not found." };
  const have = (await ctx.files()).filter((x: any) => x.owner === t.owner && x.template === b.template && (!tpl.needsSession || x.session === session) && !x.status);
  for (const x of have) { const lf = await drive.get(x.id); if (lf && !lf.trashed) return { ok: true, existing: true, file: fileOut(lf, x), message: "This document already exists – opening it." }; }
  const child = t.fam.children[0] || "Child", title = tpl.name + " – " + child + (session ? " – " + dShort(U.ymdDate(session)) : "");
  const file = await drive.createDocFromText(title, await templateHtml(ctx, String(b.template), t, session), t.folder);
  const meta = { cat: tpl.cat, session, by: s.u, source: "template", template: String(b.template) };
  await indexFile(ctx, file, { owner: t.owner, ...meta });
  await audit(s.u, "create-doc", t.owner + ": " + title);
  return { ok: true, file: fileOut(file, meta) };
}

/* ───────── Prep pack for Claude ───────── */
export async function prep(b: any, s: any) {
  const ctx = new Ctx(s), fam = await ctx.families(), f = famGet(fam, b.key);
  if (!f) return { ok: false, message: "Client not found." };
  const inc = b.include || {}, on = (k: string, d: boolean) => inc[k] == null ? d : !!inc[k];
  const cr = clientFor(await ctx.clients(), f), v = clientView(cr, f);
  const bk = (await ctx.bookings()).filter((x: any) => x.fam === f.key && x.state !== "Cancelled").sort((a: any, z: any) => a.start < z.start ? -1 : 1);
  const files = await ownerFiles(ctx, f.key, cr).catch(() => []), tr = (await ctx.tIndex()).filter((t: any) => t.fam === f.key);
  const fmtL = (iso: string) => fmtD(iso, { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true });
  const nowIso = new Date().toISOString(), past = bk.filter((x: any) => x.end < nowIso), next = bk.filter((x: any) => x.start >= nowIso)[0];
  const childLabel = on("names", true) ? (f.children.join(", ") || "the child") : "the child (name withheld)";
  const L: string[] = [];
  L.push("I am Nidhi Rao, a child and family wellness practitioner (Samhithe). Please help me prepare for my next session with a client.", "", "CLIENT");
  L.push("Child: " + childLabel + (bk[0] && bk[0].age ? ", age " + bk[0].age : ""));
  if (on("names", true)) L.push("Parents: " + f.parents.join(", "));
  if (v.school) L.push("School: " + v.school);
  const held = Math.max(past.length, tr.length);
  L.push("Stage: " + v.stage + " · sessions so far: " + held + (next ? " · next session: " + fmtL(next.start) + " (session " + (held + 1) + ")" : ""));
  if (v.tags.length) L.push("Tags: " + v.tags.join(", "));
  if (on("contact", false)) L.push("Contact: " + f.phones.concat(f.emails).join(", "));
  const intake = (await ctx.intake()).filter((x: any) => f.intakes.indexOf(x.row) >= 0)[0];
  if (intake && on("intake", true)) { L.push("", "INTAKE FORM ANSWERS"); intake.answers.forEach((qa: string[]) => L.push("- " + qa[0] + ": " + String(qa[1]).replace(/\s+/g, " ").slice(0, 600))); }
  const catLabel: Record<string, string> = {}; U.CLIENT_CATS.forEach((c) => catLabel[c[0]] = c[1].replace(/^\d /, ""));
  if (on("docs", true) && files.some((x: any) => x.template !== "prep")) {
    L.push("", "DOCUMENTS (Google Drive – open these links)");
    U.CLIENT_CATS.forEach((c) => {
      const fs = files.filter((x: any) => x.cat === c[0] && x.template !== "prep"); if (!fs.length) return;
      L.push(catLabel[c[0]] + ":"); fs.forEach((x: any) => L.push("  • " + x.title + " (" + dShort(x.at) + "): " + x.url));
    });
  }
  if (on("transcripts", true) && tr.length) { L.push("", "SESSION TRANSCRIPTS (Gemini meeting notes)"); tr.slice(0, 6).forEach((t: any) => L.push("  • " + dShort(t.when) + ": " + t.url)); }
  if (on("summaries", true) && tr.length) {
    L.push("", "WHAT HAPPENED IN RECENT SESSIONS (Gemini summaries)");
    const texts = await Promise.all(tr.slice(0, 2).map((t: any) => docs.firstText(t.id).catch(() => "")));
    tr.slice(0, 2).forEach((t: any, i: number) => {
      const body = geminiText(texts[i]); if (!body || /summary wasn't produced/i.test(body)) return;
      L.push("", "— " + dShort(t.when) + " —", body.slice(0, 1800));
    });
  }
  const notes = (await notesFor(f.key, aliasesOf(fam, f.key))).slice(0, 8);
  if (on("notes", true) && notes.length) { L.push("", "MY RECENT NOTES"); notes.forEach((n: any) => L.push("- " + fmtD(n.at, { day: "numeric", month: "short" }) + ": " + String(n.text).replace(/\s+/g, " ").slice(0, 500))); }
  if (on("fulltext", false)) {
    const ds = files.filter((x: any) => x.mime === GDOC && (x.cat === "intake" || x.cat === "notes") && x.template !== "prep").slice(0, 4);
    if (ds.length) L.push("", "FULL TEXT OF KEY DOCUMENTS");
    for (const d of ds) { const t = await drive.exportText(d.id).catch(() => ""); L.push("", "=== " + d.title + " ===", t.slice(0, 12000)); }
  }
  L.push("", "PLEASE", "1. Summarise where we are, in a few lines.", "2. Update my working hypotheses (what supports or weakens each).",
    "3. Suggest a plan for the next session: aims, 2–3 activities, and what to observe.",
    "4. List questions to ask the parents, and anything to share with them or the school.", "If you cannot open a link, tell me which one and I will paste it in.");
  let text = L.join("\n");
  if (!on("names", true)) {
    f.children.concat(f.parents).filter((n: string) => n && n.length > 1).forEach((n: string) => {
      const firstName = n.trim().split(/\s+/)[0];
      [n.trim()].concat(firstName.length > 2 && firstName !== n.trim() ? [firstName] : []).forEach((w) => {
        text = text.replace(new RegExp("\\b" + w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "gi"), f.children.indexOf(n) >= 0 ? "[child]" : "[parent]");
      });
    });
  }
  await audit(s.u, "prep-pack", f.key + (b.save ? " (saved to Drive)" : ""));
  if (!b.save) return { ok: true, text };
  const t = await ownerTarget(ctx, f.key, "intake", true); if (!t) return { ok: false, message: "Client not found." };
  const title = "Claude prep pack – " + (f.children[0] || "Child");
  const html = doc(title + " – " + dShort(new Date()), text.split("\n").map((l) => P(l)).join(""));
  const row = (await ctx.files()).filter((x: any) => x.owner === t.owner && x.template === "prep" && !x.status)[0];
  let file = row ? await drive.get(row.id) : null;
  if (file && !file.trashed) file = await drive.replaceDoc(file.id, html);
  else file = await drive.createDocFromText(title, html, t.folder);
  await indexFile(ctx, file, { owner: t.owner, cat: "intake", source: "template", template: "prep", by: s.u });
  return { ok: true, text, file: fileOut(file, { cat: "intake", template: "prep" }) };
}

/* ───────── Auto-filing: Inbox folder + files added straight into client folders ───────── */
const guessCat = (name: string) => { const n = name.toLowerCase(); if (/hypothes|intake|assessment|case ?history/.test(n)) return "intake"; if (/session|notes|transcript|gemini/.test(n)) return "notes"; if (/report|letter|summary|certificate/.test(n)) return "reports"; return "materials"; };
const inboxState = () => getSetting<any>("cache:inbox", { pending: [] });
async function saveInbox(st: any) {
  st.pending = (st.pending || []).slice(0, 200).map((x: any) => ({ ...x, title: String(x.title).slice(0, 90) }));
  await setSetting("cache:inbox", st);
}
export async function sync(b: any, s: any) {
  const crmC = await getSetting<any>("cache:crm", {}), last = crmC.lastSync || "";
  if (!b.force && last && Date.now() - new Date(last).getTime() < CRM_SYNC_MINUTES * 60000) return { ok: true, skipped: true, lastSync: last };
  if (crmC.running && Date.now() - crmC.running < 120000) return { ok: true, skipped: true, busy: true };
  await setSetting("cache:crm", { ...crmC, running: Date.now() });
  let filed = 0, indexed = 0;
  try {
    const started = new Date().toISOString(), ctx = new Ctx(s), fam = await ctx.families(), pending: any[] = [];
    const inboxId = await crmFolder("inbox");
    const items = await drive.list("'" + dq(inboxId) + "' in parents and trashed = false and mimeType != '" + GFOLDER + "'", FILE_FIELDS, 60);
    for (const file of items) {
      const dup = await findDuplicate(ctx, file.md5Checksum || "", Number(file.size) || 0);
      if (dup && dup.row.id !== file.id) { pending.push({ id: file.id, title: file.name, url: file.webViewLink, dup: { id: dup.row.id, title: dup.row.title, owner: dup.row.owner, ownerName: await ownerName(ctx, dup.row.owner) } }); continue; }
      const g = guessClient(file.name, fam), cat = guessCat(file.name);
      if (g && g.sure) {
        const cf = await clientFolders(ctx, g.f, true);
        const moved = await drive.move(file.id, cf![cat]);
        await indexFile(ctx, moved, { owner: g.f.key, cat, md5: file.md5Checksum || "", source: "auto-filed", by: "auto" }); filed++;
        await audit("auto", "auto-file", file.name + " → " + g.f.key + " / " + cat);
      } else pending.push({ id: file.id, title: file.name, url: file.webViewLink, guess: g ? { key: g.f.key, name: (g.f.children[0] || "") + " · " + (g.f.parents[0] || "") } : null, cat });
    }
    await saveInbox({ pending });
    const fm = await folderMap(ctx), since = last ? new Date(new Date(last).getTime() - 5 * 60000) : new Date(Date.now() - 30 * 86400000);
    const known: Record<string, any> = {}; (await ctx.files()).forEach((x: any) => known[x.id] = x);
    const changed = await drive.list("modifiedTime > '" + since.toISOString().replace(/\.\d+Z$/, "Z") + "' and trashed = false and mimeType != '" + GFOLDER + "'", FILE_FIELDS, 200);
    for (const f2 of changed) {
      const hit = (f2.parents || []).map((p: string) => fm[p]).filter(Boolean)[0]; if (!hit) continue;
      const k = known[f2.id];
      if (k && k.owner === hit.owner && k.cat === hit.cat && !k.status) continue;
      await indexFile(ctx, f2, { owner: hit.owner, cat: hit.cat, md5: k && k.md5 ? k.md5 : (f2.md5Checksum || ""), source: k ? k.source : "drive", by: k ? k.by : "drive" }); indexed++;
    }
    await setSetting("cache:crm", { ...(await getSetting<any>("cache:crm", {})), lastSync: started, crmUrl: folderUrl((await folderIds()).root || ""), running: 0 });
    return { ok: true, filed, indexed, pending: pending.length, lastSync: started };
  } catch (e) {
    await setSetting("cache:crm", { ...(await getSetting<any>("cache:crm", {})), running: 0 });
    throw e;
  }
}
export async function inbox(_b: any, s: any) {
  const ctx = new Ctx(s), st = await inboxState(), fam = await ctx.families();
  const names = fam.list.map((f: any) => ({ key: f.key, name: (f.children.join(", ") || "—") + " · " + (f.parents[0] || f.emails[0] || "") })).sort((a: any, z: any) => a.name < z.name ? -1 : 1);
  return { ok: true, pending: st.pending || [], clients: names, schools: (await ctx.schools()).map((x: any) => ({ key: "school:" + x.key, name: x.name })),
    inboxUrl: folderUrl(await crmFolder("inbox")), lastSync: (await getSetting<any>("cache:crm", {})).lastSync || "" };
}
export async function fileItem(b: any, s: any) {
  const ctx = new Ctx(s), st = await inboxState(), item = (st.pending || []).filter((x: any) => x.id === b.id)[0];
  if (!item) return { ok: false, message: "That file is no longer waiting. Refresh the list." };
  const drop = async () => { st.pending = st.pending.filter((x: any) => x.id !== item.id); await saveInbox(st); };
  const file = await drive.get(item.id);
  if (!file || file.trashed) { await drop(); return inbox(b, s); }
  const inboxId = await crmFolder("inbox");
  if ((file.parents || []).indexOf(inboxId) < 0) { await drop(); return inbox(b, s); }
  if (b.trash) {
    const d = item.dup && await drive.get(item.dup.id);
    if (!d || d.trashed) return { ok: false, message: "Only duplicates can be trashed from here." };
    await drive.trash(file.id); await drop(); await audit(s.u, "trash-duplicate", item.title); return inbox(b, s);
  }
  if (b.ignore) { await drop(); return inbox(b, s); }
  const t = await ownerTarget(ctx, String(b.owner || ""), String(b.cat || item.cat || "materials"), true);
  if (!t) return { ok: false, message: "Please choose a client or school." };
  const moved = await drive.move(file.id, t.folder);
  await indexFile(ctx, moved, { owner: t.owner, cat: t.cat, md5: file.md5Checksum || "", source: "filed", by: s.u });
  await drop(); await audit(s.u, "file-item", item.title + " → " + t.owner + " / " + t.cat);
  return inbox(b, s);
}

/* ───────── Drive check: duplicate copies inside Samhithe CRM ───────── */
export async function driveCheck(_b: any, s: any) {
  const ctx = new Ctx(s), root = await crmFolder(""), files: { f: any, path: string }[] = [];
  const walk = async (id: string, path: string, depth: number) => {
    const kids = await drive.list("'" + dq(id) + "' in parents and trashed = false", FILE_FIELDS, 1000);
    kids.filter((x) => x.mimeType !== GFOLDER).forEach((f) => { if (files.length < 3000) files.push({ f, path }); });
    if (depth > 4) return;
    await pool(kids.filter((x) => x.mimeType === GFOLDER), 4, (x) => walk(x.id, path + " / " + x.name, depth + 1));
  };
  await walk(root, "Samhithe CRM", 0);
  const known: Record<string, any> = {}; (await ctx.files()).forEach((x: any) => known[x.id] = x);
  const groups: Record<string, any[]> = {};
  files.forEach(({ f, path }) => {
    const k = known[f.id]; let key: string;
    if (isGoogleType(f.mimeType)) key = "g|" + f.mimeType + "|" + U.norm(f.name) + "|" + path;
    else { const m = f.md5Checksum || (k && k.md5) || ""; if (!m) return; key = "m|" + m; }
    (groups[key] = groups[key] || []).push({ id: f.id, title: f.name, path, url: f.webViewLink, size: Number(f.size) || 0, created: f.createdTime, indexed: !!(k && !k.status) });
  });
  const dups = Object.keys(groups).filter((k) => groups[k].length > 1).map((k) => {
    const g = groups[k].sort((a, z) => (Number(z.indexed) - Number(a.indexed)) || (a.created < z.created ? -1 : 1));
    return { kind: k[0] === "g" ? "same name" : "identical", keep: g[0], extra: g.slice(1) };
  });
  await audit(s.u, "drive-check", files.length + " files, " + dups.length + " duplicate groups");
  return { ok: true, scanned: files.length, groups: dups, rootUrl: folderUrl(root) };
}
export async function trashDupes(b: any, s: any) {
  const ids = (b.ids || []).slice(0, 200).map(String), chk = await driveCheck({}, s), allowed: Record<string, boolean> = {};
  chk.groups.forEach((g: any) => g.extra.forEach((x: any) => allowed[x.id] = true));
  let n = 0;
  for (const id of ids) {
    if (!allowed[id]) continue;
    await drive.trash(id); n++;
    await db.from("client_files").update({ status: "trashed" }).eq("file_id", id);
  }
  await audit(s.u, "trash-duplicates", n + " file(s)");
  const out: any = await driveCheck({}, s); out.trashed = n; return out;
}

/* ───────── Marketing: save a Studio piece to Drive ───────── */
export async function studioSave(b: any, _s: any) {
  const name = String(b.piece || "").replace(/[^\w \-().,&']/g, "").trim().slice(0, 80) || "Untitled";
  const file = String(b.file || "").replace(/[^\w \-().]/g, "").trim().slice(0, 80);
  const m = String(b.data || "").match(/^data:(image\/png|image\/jpeg|video\/mp4|video\/webm);base64,([A-Za-z0-9+\/=]+)$/);
  if (!m || !file) return { ok: false, message: "Nothing to save." };
  if (m[2].length > 40 * 1024 * 1024) return { ok: false, message: "That file is too large to save here." };
  const root = await mktFolder(); if (!root) return { ok: false, message: "Marketing folder not found." };
  const ready = await drive.childFolder(root, "06 Ready to Post"), studio = await drive.childFolder(ready.id, "Studio"), folder = await drive.childFolder(studio.id, name);
  const old = await drive.list("'" + dq(folder.id) + "' in parents and name = '" + dq(file) + "' and trashed = false", "id", 20);
  for (const o of old) await drive.trash(o.id);
  const f = await drive.upload(file, m[1], U.unb64(m[2]), folder.id);
  await setSetting("cache:library", { at: 0, v: null }); await setSetting("cache:thumbs", { at: 0, v: {} });
  return { ok: true, url: f.webViewLink, folderUrl: folderUrl(folder.id) };
}
export async function mktMeta() {
  const lib = await library(), root = (await folderIds()).mkt || "";
  return { folderUrl: (lib && lib.url) || folderUrl(root), library: lib };
}
export async function mktThumbs() { return { ok: true, thumbs: await thumbs() }; }

/* ───────── Schools ───────── */
export async function renameSchoolFolder(folderId: string, name: string, key: string) {
  await drive.rename(folderId, U.safeName(name) + " (#" + await U.code4(key) + ")");
}

/* ───────── Status, connect, refresh ───────── */
export async function googleStatus() {
  const g = await googleConnected();
  return { ok: true, google: g, connected: g.connected, email: g.email || "", mail: await mailReady(),
    clientConfigured: !!(Deno.env.get("GOOGLE_CLIENT_ID") && Deno.env.get("GOOGLE_CLIENT_SECRET")) };
}
export function googleConnectUrl(b: any) {
  return { ok: true, url: Deno.env.get("SUPABASE_URL")!.replace(/\/$/, "") + "/functions/v1/google-auth?start=1&t=" + encodeURIComponent(String(b.token || "")) };
}
/** Re-reads everything that comes from Google (calendar, transcripts, marketing library, thumbnails) and files the Inbox.
 *  Called by the admin's refresh button; also safe to call on a schedule (every 10–15 minutes). */
export async function refresh(_b: any, s: any) {
  const [ev, tr, lib, th] = await Promise.all([events(true), transcriptList(true), library(true), thumbs(true)]);
  const gm = await syncGmailActivities(true).catch((e) => ({ ok: false, message: String(e) }));
  let synced: any = null; try { synced = await sync({ force: true }, s); } catch (e) { synced = { ok: false, message: (e as Error).message }; }
  return { ok: true, events: ev.length, transcripts: tr.length, library: lib ? (lib as any).groups.length : 0, thumbs: Object.keys(th).length, sync: synced, gmail: gm };
}
export { events, transcriptList, cached, folderIds };
export const folderUrlOf = folderUrl;
