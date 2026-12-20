// Data access and shared logic (families, transcript matching, CRM views). Ported from the Apps Script backend.
import { createClient } from "npm:@supabase/supabase-js@2";
import { iso, norm, phoneKey, list, ymdStr, ymdIST, CFG } from "./util.ts";

export const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

export async function q<T = any>(p: PromiseLike<{ data: T | null; error: any }>): Promise<T> {
  const { data, error } = await p; if (error) throw new Error(error.message); return data as T;
}
export async function getSetting<T = any>(key: string, d: T): Promise<T> {
  const r = await q<any[]>(db.from("app_settings").select("value").eq("key", key).limit(1));
  return r.length ? r[0].value as T : d;
}
export async function setSetting(key: string, value: unknown) {
  await q(db.from("app_settings").upsert({ key, value, updated_at: new Date().toISOString() }));
}
export async function audit(user: string, action: string, detail = "") {
  try { await db.from("audit_log").insert({ username: user || "", action, detail: String(detail).slice(0, 300) }); } catch (_) { /* never block */ }
}

/** Per-request memo so each table is read once per request. */
export class Ctx {
  memo: Record<string, Promise<any>> = {};
  constructor(public s: any) {}
  m<T>(k: string, fn: () => Promise<T>): Promise<T> { return this.memo[k] || (this.memo[k] = fn()); }
  bust(...k: string[]) { k.forEach((x) => delete this.memo[x]); }

  bookings() { return this.m("bookings", async () => (await q<any[]>(db.from("bookings").select("*").order("id"))).filter((r) => r.session_start).map(bookingOut)); }
  intake() { return this.m("intake", async () => (await q<any[]>(db.from("intake").select("*").order("id"))).map(intakeOut).filter((x) => x.parent || x.email || x.child)); }
  clients() { return this.m("clients", async () => (await q<any[]>(db.from("clients").select("*"))).map(clientOut)); }
  files() { return this.m("files", async () => (await q<any[]>(db.from("client_files").select("*"))).map(fileOut)); }
  schools() { return this.m("schools", async () => (await q<any[]>(db.from("schools").select("*").order("created_at"))).map(schoolRowOut)); }
  workshops() { return this.m("workshops", async () => (await q<any[]>(db.from("workshops").select("*"))).map(workshopOut)); }
  links() { return this.m("links", async () => { const o: Record<string, string> = {}; (await q<any[]>(db.from("transcript_links").select("doc_id,family_key"))).forEach((r) => o[r.doc_id] = r.family_key); return o; }); }
  async families() { return this.m("families", async () => families(await this.bookings(), await this.intake(), await this.clients())); }
  async tIndex() {
    return this.m("tindex", async () => {
      const cache = await getSetting<any>("cache:transcripts", { list: [] });
      return tMatch(cache.list || [], await this.families(), await this.links(), await this.bookings());
    });
  }
}

export function bookingOut(r: any) {
  return {
    row: Number(r.id), bookedAt: iso(r.booked_at), start: iso(r.session_start), end: iso(r.session_end),
    child: String(r.child_name || ""), age: String(r.child_age || ""), parent: String(r.parent_name || ""),
    email: String(r.email || "").trim().toLowerCase(), phone: String(r.phone || "").replace(/^'/, ""),
    upi: String(r.upi || ""), notes: String(r.notes || ""), shot: String(r.screenshot || ""),
    meet: String(r.meet_link || ""), eventId: String(r.calendar_event_id || ""), status: String(r.payment_status || "To verify"),
    state: String(r.booking_status || "Booked"),
  } as any;
}
export const publicBooking = (x: any) => { const y = { ...x }; delete y.shot; y.hasShot = !!x.shot; return y; };
function intakeOut(r: any) {
  const o: any = { row: Number(r.id), answers: [] as string[][] }, a = r.answers || {};
  Object.keys(a).forEach((h) => {
    const v = a[h];
    if (h === "Submitted At") o.at = iso(v); else if (h === "Parent Name") o.parent = String(v).trim();
    else if (h === "Email") o.email = String(v).trim().toLowerCase(); else if (h === "Phone") o.phone = String(v).replace(/^'/, "");
    else if (h === "Child Name") o.child = String(v).trim(); else if (h === "Child Age") o.age = String(v);
    else if (h === "Session") o.session = iso(v); else if (h === "Source") o.source = String(v);
    else if (v !== "" && v != null) o.answers.push([h, String(v)]);
  });
  if (!o.at && r.submitted_at) o.at = iso(r.submitted_at);
  return o;
}
function clientOut(r: any) {
  return { key: String(r.key), child: String(r.child || ""), parents: list(r.parents), emails: list(r.emails).map((e) => e.toLowerCase()),
    phones: list(r.phones), stage: String(r.stage || ""), followUp: r.follow_up ? ymdStr(r.follow_up) : "", followNote: String(r.follow_up_note || ""),
    school: String(r.school || ""), tags: list(r.tags), folderId: String(r.folder_id || ""), folders: r.folders || {} };
}
function fileOut(r: any) {
  return { id: String(r.file_id), owner: String(r.owner_key), cat: String(r.category || ""), session: r.session_date ? ymdStr(r.session_date) : "", title: String(r.title || ""),
    mime: String(r.mime || ""), md5: String(r.md5 || ""), size: Number(r.size) || 0, source: String(r.source || ""), template: String(r.template || ""),
    by: String(r.by_user || ""), at: iso(r.at), note: String(r.note || ""), status: String(r.status || "") };
}
export function schoolRowOut(r: any) {
  return { key: String(r.key), name: String(r.name || ""), type: String(r.type || ""), city: String(r.city || ""), status: String(r.status || "Lead"),
    since: r.since ? ymdStr(r.since) : "", contacts: Array.isArray(r.contacts) ? r.contacts : [], followUp: r.follow_up ? ymdStr(r.follow_up) : "",
    followNote: String(r.follow_up_note || ""), notes: String(r.notes || ""), folderId: String(r.folder_id || ""), folders: r.folders || {}, enquiryRow: Number(r.enquiry_row) || 0 };
}
function workshopOut(r: any) {
  return { id: String(r.id), school: String(r.school_key || ""), date: r.date ? ymdStr(r.date) : "", title: String(r.title || ""), teachers: Number(r.teachers) || 0,
    status: String(r.status || "Planned"), fee: Number(r.fee) || 0, paid: !!r.paid, notes: String(r.notes || "") };
}

/** Groups bookings and intake forms into families (same email or same phone = same family). Same rules as before. */
export function families(bk: any[], intakes: any[], clients: any[]) {
  const byEmail: Record<string, string> = {}, byPhone: Record<string, string> = {}, fams: Record<string, any> = {}, order: string[] = [];
  const keyFor = (email: string, phone: string) => {
    const p = phoneKey(phone);
    let k = (email && byEmail[email]) || (p && byPhone[p]);
    if (!k) { k = email ? email : "p:" + p; fams[k] = { key: k, parents: [], emails: [], phones: [], children: [], bookings: [], intakes: [], last: "", next: "" }; order.push(k); }
    if (email) byEmail[email] = k; if (p) byPhone[p] = k;
    return k;
  };
  const addU = (arr: string[], v: unknown) => {
    const s = String(v || "").trim(); if (!s) return; const lv = s.toLowerCase();
    for (let i = 0; i < arr.length; i++) {
      const la = String(arr[i]).toLowerCase();
      if (la === lv || (la.length > 2 && lv.indexOf(la + " ") === 0)) { if (s.length > arr[i].length) arr[i] = s; return; }
      if (lv.length > 2 && la.indexOf(lv + " ") === 0) return;
    }
    arr.push(s);
  };
  intakes.forEach((x) => {
    if (!x.email && phoneKey(x.phone).length < 10) return;
    const f = fams[keyFor(x.email, x.phone)];
    addU(f.parents, x.parent); addU(f.emails, x.email); addU(f.phones, x.phone); addU(f.children, x.child); f.intakes.push(x.row);
  });
  const now = new Date().toISOString();
  bk.forEach((x) => {
    const f = fams[keyFor(x.email, x.phone)]; x.fam = f.key;
    addU(f.parents, x.parent); addU(f.emails, x.email); addU(f.phones, x.phone); addU(f.children, x.child); f.bookings.push(x.row);
    if (x.state === "Cancelled") return;
    if (x.start < now && x.start > f.last) f.last = x.start;
    if (x.start >= now && (!f.next || x.start < f.next)) f.next = x.start;
  });
  const alias: Record<string, string> = {};
  clients.forEach((c) => {
    if (fams[c.key]) return;
    const hit = c.emails.filter((e: string) => byEmail[e]).map((e: string) => byEmail[e])[0] ||
      c.phones.map(phoneKey).filter((p: string) => p && byPhone[p]).map((p: string) => byPhone[p])[0];
    if (hit) { alias[c.key] = hit; return; }
    if (c.key.indexOf("m:") !== 0) return;
    fams[c.key] = { key: c.key, parents: c.parents.slice(), emails: c.emails.slice(), phones: c.phones.slice(), children: c.child ? [c.child] : [],
      bookings: [], intakes: [], last: "", next: "", manual: true };
    order.push(c.key);
  });
  return { map: fams, list: order.map((k) => fams[k]), alias };
}
export const famGet = (fam: any, key: unknown) => { const k = String(key || ""); return fam.map[k] || fam.map[fam.alias && fam.alias[k]] || null; };
export const aliasesOf = (fam: any, key: string) => Object.keys(fam.alias || {}).filter((k) => fam.alias[k] === key);
const findFam = (fam: any, test: (f: any) => boolean) => Object.keys(fam.map).filter((k) => test(fam.map[k]))[0] || null;

/** Links each Gemini notes doc (cached list from Drive) to a family, same rules as before. */
export function tMatch(list: any[], fam: any, links: Record<string, string>, bookingsAll: any[]) {
  return list.map((t) => {
    const o: any = { ...t }; let mt;
    if (links[t.id] !== undefined) { o.fam = links[t.id] === "none" ? null : links[t.id]; o.manual = true; o.dismissed = links[t.id] === "none"; return o; }
    if ((mt = String(t.meeting).match(/^Parent Consultation with Nidhi\s*[–-]\s*(.+)$/i))) {
      const child = norm(mt[1]), tt = new Date(t.when).getTime();
      const hit = bookingsAll.filter((x) => norm(x.child) === child && Math.abs(new Date(x.start).getTime() - tt) < 4 * 3600000)[0];
      if (hit) { o.fam = findFam(fam, (f) => f.bookings.indexOf(hit.row) >= 0); o.row = hit.row; return o; }
      o.fam = findFam(fam, (f) => f.children.some((c: string) => norm(c) === child)); return o;
    }
    if ((mt = String(t.meeting).match(/^Session with Nidhi\s*\((.+)\)$/i))) {
      const parent = norm(mt[1]);
      o.fam = findFam(fam, (f) => f.parents.some((p: string) => { p = norm(p); return p === parent || (parent.length > 5 && (p.indexOf(parent) === 0 || parent.indexOf(p) === 0)); }));
      return o;
    }
    o.fam = null; return o;
  });
}

export function clientFor(clients: any[], f: any) {
  const r = clients.filter((c) => c.key === f.key)[0]; if (r) return r;
  const ph = f.phones.map(phoneKey);
  return clients.filter((c) => c.emails.some((e: string) => f.emails.indexOf(e) >= 0) ||
    c.phones.some((p: string) => { p = phoneKey(p); return p.length >= 10 && ph.indexOf(p) >= 0; }))[0] || null;
}
export function stageOf(f: any, c: any, lastTr?: string) {
  if (c && c.stage) return c.stage;
  if (f.last || lastTr) return "Ongoing"; if (f.next) return "First session";
  if (f.intakes && f.intakes.length) return "Intake received"; return "Enquiry";
}
export function clientView(c: any, f: any, lastTr?: string) {
  return { stage: stageOf(f, c, lastTr), stageSet: !!(c && c.stage), followUp: c ? c.followUp : "", followNote: c ? c.followNote : "", school: c ? c.school : "",
    tags: c ? c.tags : [], folderUrl: c && c.folderId ? "https://drive.google.com/drive/folders/" + c.folderId : "" };
}
/** Writes CRM fields for a family (creates its row the first time). */
export async function saveClientRow(ctx: Ctx, f: any, fields: Record<string, unknown>) {
  const c = clientFor(await ctx.clients(), f), now = new Date().toISOString();
  const row: any = { key: c ? c.key : f.key, child: f.children.join(", "), parents: f.parents.join(", "), emails: f.emails.join(", "), phones: f.phones.join(", "), updated_at: now, ...fields };
  if (!c) row.created_at = now;
  await q(db.from("clients").upsert(row));
  ctx.bust("clients", "families", "tindex");
  return clientFor(await ctx.clients(), f);
}
export async function notesFor(key: string, more: string[] = []) {
  const rows = await q<any[]>(db.from("family_notes").select("*").in("family_key", [key, ...more]).order("id", { ascending: false }));
  return rows.map((r) => ({ at: iso(r.at), row: r.booking_row ?? "", by: r.author, text: r.note }));
}
export async function addNoteRow(key: string, row: number | null, by: string, text: string) {
  await q(db.from("family_notes").insert({ family_key: key, booking_row: row || null, author: by, note: text }));
}
export async function templates() {
  let rows = await q<any[]>(db.from("message_templates").select("*"));
  const have = rows.map((r) => r.key), add = (await import("./util.ts")).DEFAULT_TEMPLATES.filter((t) => have.indexOf(t[0]) < 0);
  if (add.length) { await q(db.from("message_templates").insert(add.map((t) => ({ key: t[0], name: t[1], subject: t[2], message: t[3] })))); rows = await q<any[]>(db.from("message_templates").select("*")); }
  const order = ["confirm", "payment_ok", "reminder", "payment_issue", "rescheduled", "cancelled"];
  rows.sort((a, b) => (order.indexOf(a.key) + 1 || 99) - (order.indexOf(b.key) + 1 || 99));
  return rows.map((r) => ({ key: r.key, name: r.name, subject: r.subject, body: r.message }));
}
export async function enquiries() {
  const rows = await q<any[]>(db.from("school_enquiries").select("*").order("id"));
  return rows.map((r) => {
    const o: any = { row: Number(r.id), ...(r.extra || {}) };
    o["Received At"] = iso(r.received_at); o.School = r.school; o["Contact Person"] = r.contact_person; o.Role = r.role; o.Phone = r.phone;
    o.Email = r.email; o["Area / City"] = r.city; o.Status = r.status;
    Object.keys(o).forEach((k) => { if (o[k] == null) o[k] = ""; else if (typeof o[k] !== "number") o[k] = String(o[k]); });
    o.row = Number(r.id); return o;
  });
}
export const todayIST = () => ymdIST(new Date());
export const sessionHoursMs = CFG.SESSION_HOURS * 3600000;
