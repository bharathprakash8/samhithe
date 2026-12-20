// Samhithe Admin API on Supabase. Same requests as the old Apps Script backend ({ action, token, ... } as JSON),
// so the admin page only changes its server address. Google-only jobs (email, Calendar, Drive files, transcripts)
// are forwarded to the Apps Script "Google helper" with a shared secret.
import { db, q, getSetting, setSetting, audit, Ctx, publicBooking, famGet, aliasesOf, clientFor, stageOf, clientView, saveClientRow,
  notesFor, addNoteRow, templates, enquiries, todayIST, schoolRowOut } from "./core.ts";
import * as U from "./util.ts";

/* Link to the Apps Script "Google helper": its URL and the shared secret live in the locked app_settings row "helper"
 * (only this server can read it), so nothing secret is in the code. Read once per server instance. */
let HELPER: { url: string; secret: string } | null = null;
async function helperCfg() { if (!HELPER) { const h = await getSetting<any>("helper", {}); HELPER = { url: h.url || "", secret: h.secret || "" }; } return HELPER; }
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "POST, GET, OPTIONS" };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });

/* ───────── roles & permissions (same model as before) ───────── */
const MODULES = [
  { key: "today", app: "Practice", label: "Today" }, { key: "families", app: "Practice", label: "Clients" },
  { key: "pipeline", app: "Practice", label: "Client pipeline" }, { key: "bookings", app: "Practice", label: "Bookings" },
  { key: "availability", app: "Practice", label: "Availability" }, { key: "search", app: "Practice", label: "Search clients" },
  { key: "schools", app: "Sales", label: "Schools pipeline & follow-ups" }, { key: "talks", app: "Sales", label: "Talks & sign-ups" },
  { key: "enquiries", app: "Sales", label: "School enquiries" },
  { key: "create", app: "Marketing", label: "Create posts & Reels" }, { key: "gallery", app: "Marketing", label: "Ready to post" },
  { key: "calendar", app: "Marketing", label: "Calendar" }, { key: "ideas", app: "Marketing", label: "Ideas" },
];
const PRACTICE = ["today", "families", "pipeline", "bookings", "availability", "search"];
const ROLE_SEED: [string, Record<string, string>][] = [
  ["Assistant", { today: "edit", families: "edit", pipeline: "edit", bookings: "edit", availability: "edit", search: "view", schools: "edit", enquiries: "edit" }],
  ["Sales manager", { schools: "edit", talks: "edit", enquiries: "edit", gallery: "view", calendar: "view" }],
  ["Intern", { create: "edit", gallery: "edit", calendar: "edit", ideas: "edit" }],
];
const roleKey = (v: unknown) => String(v || "").trim().toLowerCase().replace(/\s+/g, " ") || "assistant";
async function roles() {
  let rows = await q<any[]>(db.from("roles").select("*").order("updated_at"));
  if (!rows.length) { await q(db.from("roles").insert(ROLE_SEED.map(([n, p]) => ({ key: roleKey(n), name: n, perms: p, updated_by: "setup" })))); rows = await q<any[]>(db.from("roles").select("*").order("updated_at")); }
  return rows.map((r) => { const perms: Record<string, string> = {}; MODULES.forEach((m) => perms[m.key] = ["view", "edit"].includes(r.perms?.[m.key]) ? r.perms[m.key] : "none"); return { key: r.key, name: r.name, perms }; });
}
async function rolePerms(role: string) { const r = (await roles()).filter((x) => x.key === role)[0]; return r ? r.perms : {}; }
function can(s: any, mod: string, lvl: "view" | "edit") {
  if (s.role === "admin") return true; const p = (s.perms || {})[mod] || "none";
  return lvl === "view" ? p === "view" || p === "edit" : p === "edit";
}
type Need = [string, "view" | "edit"][];
const V = (...m: string[]): Need => m.map((x) => [x, "view"]), E = (...m: string[]): Need => m.map((x) => [x, "edit"]);

/* ───────── sessions & users ───────── */
async function users() {
  const rows = await q<any[]>(db.from("staff_users").select("*").order("created_at"));
  return rows.map((r) => ({ ...r, role: roleKey(r.role) === "admin" ? "admin" : roleKey(r.role) }));
}
async function findUser(name: unknown) {
  const n = String(name || "").trim().toLowerCase(); if (!n) return null;
  const r = await q<any[]>(db.from("staff_users").select("*").eq("username", n).limit(1));
  return r.length ? { ...r[0], role: roleKey(r[0].role) } : null;
}
const pepper = async () => (await getSetting<any>("pepper", { v: "" })).v as string;
async function session(token: unknown) {
  const t = String(token || ""); if (!/^[a-f0-9]{64}$/.test(t)) return null;
  const h = await U.sha(t), r = await q<any[]>(db.from("sessions").select("*, staff_users(*)").eq("token_hash", h).limit(1));
  if (!r.length) return null;
  const x = r[0], u = x.staff_users;
  if (!u || !u.active || (!x.remember && Date.now() - new Date(x.last_seen).getTime() > U.CFG.SESSION_HOURS * 3600000)) { await db.from("sessions").delete().eq("token_hash", h); return null; }
  if (Date.now() - new Date(x.last_seen).getTime() > 60000) db.from("sessions").update({ last_seen: new Date().toISOString() }).eq("token_hash", h).then(() => {});
  const role = roleKey(u.role);
  return { u: u.username, name: u.name || u.username, role: role === "admin" ? "admin" : role, perms: null as any, _h: h };
}
async function endUserSessions(username: string, keep?: string) {
  let qq = db.from("sessions").delete().eq("username", username); if (keep) qq = qq.neq("token_hash", keep);
  await qq;
}
async function login(b: any) {
  const generic = { ok: false, message: "Wrong username or password." };
  const u = await findUser(b.username);
  if (!u || !u.active) { await new Promise((r) => setTimeout(r, 500)); await audit(String(b.username || "").slice(0, 40), "login-failed", "unknown user"); return generic; }
  const now = Date.now(), locked = u.locked_until ? new Date(u.locked_until).getTime() : 0;
  if (locked > now) return { ok: false, message: 'Too many wrong attempts. Try again in ' + Math.ceil((locked - now) / 60000) + ' minutes, or use "Forgot password".' };
  if (!u.hash) return { ok: false, message: 'No password has been set yet. Use "Forgot password" to set one.' };
  let failed = locked && locked <= now ? 0 : u.failed;
  if (await U.hashPw(String(b.password || ""), u.salt, await pepper()) !== u.hash) {
    failed++;
    await q(db.from("staff_users").update({ failed, locked_until: failed >= U.CFG.MAX_FAILS ? new Date(now + U.CFG.LOCK_MINUTES * 60000).toISOString() : null }).eq("username", u.username));
    await audit(u.username, "login-failed", "attempt " + failed); return generic;
  }
  await q(db.from("staff_users").update({ failed: 0, locked_until: null, last_login: new Date().toISOString() }).eq("username", u.username));
  const token = U.rand();
  await q(db.from("sessions").insert({ token_hash: await U.sha(token), username: u.username, remember: !!b.remember }));
  const role = u.role === "admin" ? "admin" : u.role;
  const s: any = { u: u.username, name: u.name || u.username, role, perms: role === "admin" ? null : await rolePerms(role) };
  await audit(u.username, "login", b.remember ? "remembered device" : "");
  let d = null; try { d = dataFilter(await data({}, s), s); } catch (_) { /* dashboard loads on its own */ }
  return { ok: true, token, user: s, data: d };
}
async function forgot(b: any, byAdmin = false) {
  let msg: any = { ok: true, message: "If that username exists, a link to set a new password has been sent to its email address. The link works for " + U.CFG.RESET_MINUTES + " minutes." };
  const u = await findUser(b.username);
  if (byAdmin && (!u || !u.active || !u.email)) return { ok: false, message: "That user is not active or has no email address." };
  if (byAdmin) msg = { ok: true, message: "Password link sent to " + (u && u.email) + "." };
  if (!u || !u.active || !u.email) { await new Promise((r) => setTimeout(r, 500)); await audit(String(b.username || "").slice(0, 40), "reset-requested", "unknown user"); return msg; }
  const hourAgo = new Date(Date.now() - 3600000).toISOString();
  const recent = await q<any[]>(db.from("audit_log").select("id").eq("username", u.username).eq("action", "reset-requested").gte("at", hourAgo));
  if (recent.length >= 3) return msg;
  const t = U.rand();
  await setSetting("reset:" + await U.sha(t), { u: u.username, exp: Date.now() + U.CFG.RESET_MINUTES * 60000 });
  const link = U.CFG.PORTAL_URL + "#reset=" + t;
  await gas("mail", { to: u.email, name: "Samhithe Admin", subject: "Set your Samhithe admin password",
    html: U.wrapMail('<h2 style="font-family:Georgia,serif;font-weight:400;margin:0 0 12px">Set your password</h2>' +
      "<p>Hi " + U.esc(u.name || u.username) + ", use the button below to set a new password for the Samhithe admin portal (username <b>" + U.esc(u.username) + "</b>).</p>" +
      '<p style="margin:24px 0"><a href="' + link + '" style="background:#CB5521;color:#fff;padding:13px 24px;border-radius:999px;text-decoration:none;font-weight:600">Set my password</a></p>' +
      '<p style="color:#6A5F57;font-size:14px">The link works once and expires in ' + U.CFG.RESET_MINUTES + " minutes. If you did not ask for this, ignore this email – your password stays the same.</p>") });
  await audit(u.username, "reset-requested", "emailed " + u.email);
  return msg;
}
async function reset(b: any) {
  const t = String(b.resetToken || "");
  if (!/^[a-f0-9]{64}$/.test(t)) return { ok: false, message: "This link is not valid. Please ask for a new one." };
  const key = "reset:" + await U.sha(t), r = await getSetting<any>(key, null);
  if (!r) return { ok: false, message: "This link has already been used or has expired. Please ask for a new one." };
  if (r.exp < Date.now()) { await db.from("app_settings").delete().eq("key", key); return { ok: false, message: "This link has expired. Please ask for a new one." }; }
  const pw = String(b.password || ""), bad = U.passwordProblem(pw); if (bad) return { ok: false, message: bad };
  const u = await findUser(r.u); if (!u || !u.active) return { ok: false, message: "This account is not active." };
  await db.from("app_settings").delete().eq("key", key);
  const salt = U.rand().slice(0, 32);
  await q(db.from("staff_users").update({ salt, hash: await U.hashPw(pw, salt, await pepper()), failed: 0, locked_until: null }).eq("username", u.username));
  await endUserSessions(u.username);
  await audit(u.username, "password-set", "via email link");
  return login({ username: u.username, password: pw, remember: b.remember !== false });
}
async function changePassword(b: any, s: any) {
  const u = await findUser(s.u);
  if (!u || await U.hashPw(String(b.current || ""), u.salt, await pepper()) !== u.hash) return { ok: false, message: "Your current password is not correct." };
  const bad = U.passwordProblem(String(b.password || "")); if (bad) return { ok: false, message: bad };
  const salt = U.rand().slice(0, 32);
  await q(db.from("staff_users").update({ salt, hash: await U.hashPw(String(b.password), salt, await pepper()) }).eq("username", u.username));
  await endUserSessions(u.username, s._h);
  await audit(s.u, "password-changed", "other devices signed out");
  return { ok: true, message: "Password changed." };
}
async function usersList() {
  return { ok: true, roles: await roles(), modules: MODULES, users: (await users()).map((u) => ({ username: u.username, name: u.name, email: u.email, role: u.role, active: u.active, hasPassword: !!u.hash, lastLogin: U.iso(u.last_login) })) };
}
async function saveUser(b: any, s: any) {
  const username = String(b.username || "").trim().toLowerCase(), name = String(b.name || "").trim().slice(0, 60),
    email = String(b.email || "").trim().toLowerCase(), role = roleKey(b.role), active = b.active !== false;
  const rl = await roles();
  if (role !== "admin" && !rl.some((r) => r.key === role)) return { ok: false, message: "Pick a role for this user." };
  if (!/^[a-z0-9._-]{3,30}$/.test(username)) return { ok: false, message: "Username: 3–30 letters, numbers, dots, dashes or underscores." };
  if (!U.emailOk(email)) return { ok: false, message: "Please enter a valid email address – password links are sent there." };
  if (!name) return { ok: false, message: "Please enter a name." };
  const all = await users(), u = all.filter((x) => x.username === username)[0];
  if (b.isNew && u) return { ok: false, message: "That username is already taken." };
  if (!b.isNew && !u) return { ok: false, message: "User not found." };
  if (u && u.username === s.u && (!active || role !== "admin")) return { ok: false, message: "You cannot remove your own admin access." };
  const admins = all.filter((x) => x.role === "admin" && x.active && x.username !== username).length;
  if ((!active || role !== "admin") && admins === 0) return { ok: false, message: "There must always be at least one active admin." };
  const roleName = role === "admin" ? "admin" : rl.filter((r) => r.key === role)[0].name;
  if (u) {
    await q(db.from("staff_users").update({ name, email, role: roleName, active }).eq("username", username));
    if (u.role !== role || !active) await endUserSessions(username);
  } else await q(db.from("staff_users").insert({ username, name, email, role: roleName, active }));
  await audit(s.u, b.isNew ? "add-user" : "update-user", username + " (" + role + (active ? "" : ", inactive") + ")");
  return usersList();
}
async function saveRole(b: any, s: any) {
  const name = String(b.name || "").trim().replace(/\s+/g, " ").slice(0, 40), key = roleKey(name);
  if (!name || key === "admin") return { ok: false, message: 'Pick a role name (not "Admin").' };
  const perms: Record<string, string> = {}; MODULES.forEach((m) => { const v = (b.perms || {})[m.key]; perms[m.key] = ["view", "edit"].includes(v) ? v : "none"; });
  const all = await roles(), was = b.was ? roleKey(b.was) : "", cur = all.filter((r) => r.key === (was || key))[0];
  if (!was && cur) return { ok: false, message: "A role with that name already exists." };
  if (was && key !== was && all.some((r) => r.key === key)) return { ok: false, message: "A role with that name already exists." };
  if (cur && was && key !== was) {
    await q(db.from("roles").insert({ key, name, perms, updated_by: s.u }));
    for (const u of await users()) if (u.role === was) await q(db.from("staff_users").update({ role: name }).eq("username", u.username));
    await q(db.from("roles").delete().eq("key", was));
  } else await q(db.from("roles").upsert({ key, name, perms, updated_at: new Date().toISOString(), updated_by: s.u }));
  await audit(s.u, "save-role", name + ": " + JSON.stringify(perms));
  return usersList();
}
async function deleteRole(b: any, s: any) {
  const key = roleKey(b.name), r = (await roles()).filter((x) => x.key === key)[0];
  if (!r) return { ok: false, message: "Role not found." };
  const n = (await users()).filter((u) => u.role === key).length;
  if (n) return { ok: false, message: "Move the " + n + " user" + (n > 1 ? "s" : "") + " with this role to another role first." };
  await q(db.from("roles").delete().eq("key", key)); await audit(s.u, "delete-role", r.name);
  return usersList();
}

/* ───────── Practice: data, family, notes, bookings, availability ───────── */
async function data(_b: any, s: any) {
  const ctx = new Ctx(s), bk = await ctx.bookings(), fam = await ctx.families();
  const ev = await getSetting<any>("cache:events", { items: [] });
  const out: any = { ok: true, user: s, now: new Date().toISOString(), fee: U.CFG.PRICE_INR, bookings: bk.map(publicBooking),
    families: fam.list, events: ev.items || [], templates: await templates(), enquiries: await enquiries() };
  if (s.role === "admin") { const t = await ctx.tIndex(); out.transcriptCount = t.length; out.unlinkedTranscripts = t.filter((x: any) => !x.fam && !x.dismissed).length; }
  return out;
}
function dataFilter(o: any, s: any) {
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
    out.files = ownerFilesFromIndex(await ctx.files(), f.key, cr);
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
  await audit(s.u, "save-availability", weekly.length + " weekly blocks, " + off.length + " time-off rows");
  return availability();
}
async function setEnquiry(b: any, s: any) {
  const st = String(b.status || ""); if (!U.ENQUIRY_STATUSES.includes(st)) return { ok: false, message: "Unknown status." };
  const r = await q<any[]>(db.from("school_enquiries").update({ status: st }).eq("id", Number(b.row)).select("id"));
  if (!r.length) return { ok: false, message: "Enquiry not found." };
  await audit(s.u, "enquiry-status", "row " + b.row + " → " + st); return { ok: true };
}
async function saveTemplates(b: any, s: any) {
  const cur = await templates(), keys = cur.map((t) => t.key), lst = (b.templates || []).filter((t: any) => keys.includes(t.key));
  if (lst.length !== keys.length) return { ok: false, message: "Something is missing. Please reload and try again." };
  const rows = lst.map((t: any) => ({ key: t.key, name: String(t.name || t.key).slice(0, 60), subject: String(t.subject || "").slice(0, 200), message: String(t.body || "").slice(0, 3000) }));
  if (rows.some((r: any) => !r.subject.trim() || !r.message.trim())) return { ok: false, message: "Every template needs a subject and a message." };
  await q(db.from("message_templates").upsert(rows)); await audit(s.u, "save-templates", rows.length + " templates");
  return { ok: true, templates: await templates() };
}
async function linkTranscript(b: any, s: any) {
  const id = String(b.id || ""), key = String(b.key || "");
  const cache = await getSetting<any>("cache:transcripts", { list: [] });
  if (!(cache.list || []).some((x: any) => x.id === id)) return { ok: false, message: "Transcript not found." };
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
    lastSync: crmC.lastSync || "", crmUrl: s.role === "admin" ? crmC.crmUrl || "" : "" };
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
    try { driveHits = await gas("searchDrive", { q: qs }); } catch (_) { /* text-inside search is a bonus */ }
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
async function schoolsList(_b: any, s: any) { const ctx = new Ctx(s), out = []; for (const sc of await ctx.schools()) out.push(await schoolOut(ctx, sc)); return { ok: true, schools: out, statuses: U.SCHOOL_STATUSES }; }
async function school(b: any, s: any) {
  const ctx = new Ctx(s), sc = (await ctx.schools()).filter((x: any) => x.key === String(b.key))[0];
  if (!sc) return { ok: false, message: "School not found." };
  const fam = await ctx.families(), n = U.norm(sc.name);
  const kids = (await ctx.clients()).filter((c: any) => c.school && U.norm(c.school) === n).map((c: any) => { const f = famGet(fam, c.key); return f ? { key: f.key, name: (f.children[0] || "") + " · " + (f.parents[0] || "") } : null; }).filter(Boolean);
  return { ok: true, school: await schoolOut(ctx, sc), workshops: (await ctx.workshops()).filter((w: any) => w.school === sc.key).sort((a: any, b2: any) => a.date < b2.date ? 1 : -1),
    files: s.role === "admin" ? ownerFilesFromIndex(await ctx.files(), "school:" + sc.key, sc) : [], children: kids, workshopStatuses: U.WORKSHOP_STATUSES };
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
  const key = cur ? cur.key : U.uuid8();
  if (cur) await q(db.from("schools").update(row).eq("key", key));
  else await q(db.from("schools").insert({ ...row, key, enquiry_row: b.enquiryRow ? Number(b.enquiryRow) : null }));
  if (cur && cur.folderId && U.norm(cur.name) !== U.norm(name)) gas("renameSchoolFolder", { folderId: cur.folderId, name, key }).catch(() => {});
  await audit(s.u, cur ? "update-school" : "add-school", name);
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
  const meta = await getSetting<any>("cache:mkt", {}), lib = await getSetting<any>("cache:library", null);
  return { ok: true, today, folderUrl: meta.folderUrl || "", calendarUrl: meta.calendarUrl || "", calendarError: "",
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
  const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
    method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": g.key },
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { responseMimeType: "application/json", temperature: 0.8 } }) });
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

/* ───────── Google helper (Apps Script) ───────── */
async function gas(op: string, payload: Record<string, unknown>) {
  const h = await helperCfg(); if (!h.url || !h.secret) throw new Error("Google helper not configured");
  const r = await fetch(h.url, { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ action: "helper", secret: h.secret, op, ...payload }), redirect: "follow" });
  const t = await r.text(); let o: any; try { o = JSON.parse(t); } catch (_) { throw new Error("Google helper error"); }
  if (o && o.ok === false && o.helperError) throw new Error(o.message || "Google helper error");
  return o;
}
/** Actions that need Google (Drive, Calendar, Gmail, Docs): run by the Apps Script on the same data, after our checks. */
async function viaGoogle(b: any, s: any) {
  const body = { ...b }; delete body.token;
  return gas("run", { run: b.action, body, session: { u: s.u, name: s.name, role: s.role } });
}

/* ───────── routing ───────── */
type Api = { run: (b: any, s: any) => Promise<any>; admin?: boolean; need?: Need; filter?: (o: any, s: any) => any };
const API: Record<string, Api> = {
  me: { run: async (_b, s) => ({ ok: true, user: { u: s.u, name: s.name, role: s.role, perms: s.perms } }) },
  logout: { run: async (b, s) => { await db.from("sessions").delete().eq("token_hash", s._h); await audit(s.u, "logout"); return { ok: true }; } },
  changePassword: { run: changePassword },
  data: { run: data, need: V(...PRACTICE, "enquiries"), filter: dataFilter },
  screenshot: { run: viaGoogle, need: V("bookings") }, setStatus: { run: setStatus, need: E("bookings") }, sendEmail: { run: viaGoogle, need: E("bookings") },
  family: { run: family, need: V("families", "pipeline", "today") }, addNote: { run: addNote, need: E("families", "pipeline") },
  transcripts: { run: viaGoogle, admin: true }, transcript: { run: viaGoogle, admin: true }, linkTranscript: { run: linkTranscript, admin: true }, searchTranscripts: { run: viaGoogle, admin: true },
  availability: { run: availability, need: V("availability", "bookings") }, saveAvailability: { run: saveAvailability, need: E("availability") },
  reschedule: { run: viaGoogle, need: E("bookings") }, cancel: { run: viaGoogle, need: E("bookings") }, setEnquiry: { run: setEnquiry, need: E("enquiries") },
  saveTemplates: { run: saveTemplates, admin: true }, users: { run: usersList, admin: true }, saveUser: { run: saveUser, admin: true },
  roles: { run: usersList, admin: true }, saveRole: { run: saveRole, admin: true }, deleteRole: { run: deleteRole, admin: true },
  sendLink: { run: async (b, s) => { const r = await forgot({ username: b.username }, true); await audit(s.u, "send-password-link", b.username); return r; }, admin: true },
  crm: { run: crm, need: V("families", "pipeline", "today") }, sync: { run: viaGoogle, admin: true }, saveClient: { run: saveClient, need: E("families", "pipeline") },
  newClient: { run: newClient, need: E("families") }, upload: { run: viaGoogle, admin: true }, createDoc: { run: viaGoogle, admin: true }, prep: { run: viaGoogle, admin: true },
  search: { run: search, need: V("search") }, inbox: { run: viaGoogle, admin: true }, fileItem: { run: viaGoogle, admin: true }, dismiss: { run: dismiss, need: E("today", "families") },
  schools: { run: schoolsList, need: V("schools") }, school: { run: school, need: V("schools") }, saveSchool: { run: saveSchool, need: E("schools") },
  schoolFromEnquiry: { run: schoolFromEnquiry, need: E("schools") }, schoolFollow: { run: schoolFollow, need: E("schools") }, saveWorkshop: { run: saveWorkshop, need: E("schools", "talks") },
  driveCheck: { run: viaGoogle, admin: true }, trashDupes: { run: viaGoogle, admin: true },
  mkt: { run: mkt, need: V("create", "gallery", "calendar", "ideas", "talks"), filter: mktFilter }, mktSetPost: { run: mktSetPost, need: E("calendar") },
  mktSaveSeed: { run: mktSaveSeed, need: E("ideas", "create") }, mktSaveSignup: { run: mktSaveSignup, need: E("talks") }, mktDeleteSignup: { run: mktDeleteSignup, need: E("talks") },
  mktThumbs: { run: async () => ({ ok: true, thumbs: (await getSetting<any>("cache:thumbs", { thumbs: {} })).thumbs || {} }), need: V("gallery") },
  studioStatus: { run: studioStatus, need: V("create") }, studioSetKey: { run: studioSetKey, admin: true }, studioWrite: { run: studioWrite, need: E("create") },
  studioSave: { run: viaGoogle, need: E("create") }, studioAddPost: { run: studioAddPost, need: E("create", "calendar") },
};

/* Internal endpoint for the Apps Script (data copy, Google-side writes, caches). Secret-protected; whitelisted tables only. */
const TABLES = ["staff_users", "roles", "audit_log", "bookings", "intake", "family_notes", "transcript_links", "message_templates", "app_settings", "clients", "client_files",
  "school_enquiries", "schools", "workshops", "content_calendar", "marketing_seeds", "talk_signups"];
async function internal(b: any) {
  const t = String(b.table || ""); if (b.op !== "setCache" && b.op !== "dump" && b.op !== "resetIds" && !TABLES.includes(t)) return { ok: false, message: "bad table" };
  const ident = ["bookings", "intake", "school_enquiries", "content_calendar"];
  switch (b.op) {
    case "select": { let qq: any = db.from(t).select(b.select || "*"); for (const [k, v] of Object.entries(b.eq || {})) qq = qq.eq(k, v); if (b.order) qq = qq.order(b.order); return { ok: true, rows: await q(qq.limit(b.limit || 10000)) }; }
    case "insert": return { ok: true, rows: await q(db.from(t).insert(b.rows).select()) };
    case "upsert": return { ok: true, rows: await q(db.from(t).upsert(b.rows, b.onConflict ? { onConflict: b.onConflict } : undefined).select()) };
    case "update": { let qq: any = db.from(t).update(b.values); for (const [k, v] of Object.entries(b.eq || {})) qq = qq.eq(k, v); return { ok: true, rows: await q(qq.select()) }; }
    case "delete": { let qq: any = db.from(t).delete(); const e = Object.entries(b.eq || {}); if (!e.length) return { ok: false, message: "delete needs a filter" }; for (const [k, v] of e) qq = qq.eq(k, v); return { ok: true, rows: await q(qq.select()) }; }
    case "replaceAll": {                         // data copy: wipe the table and load the rows (ids kept)
      if (!b.confirm) return { ok: false, message: "confirm required" };
      const { error } = await db.rpc("admin_replace_all", { t, rows: b.rows || [] }); if (error) throw new Error(error.message);
      return { ok: true, n: (b.rows || []).length };
    }
    case "setCache": await setSetting(String(b.key), b.value); return { ok: true };
    case "dump": { const out: Record<string, unknown> = {}; for (const x of TABLES) if (x !== "app_settings" || true) out[x] = await q(db.from(x).select("*").limit(50000)); return { ok: true, tables: out }; }
    case "resetIds": { const { error } = await db.rpc("admin_reset_ids"); if (error) throw new Error(error.message); return { ok: true, ident }; }
  }
  return { ok: false, message: "bad op" };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method === "GET") return json({ ok: true, service: "Samhithe admin (Supabase)" });
  let b: any; try { b = JSON.parse(await req.text() || "{}"); } catch (_) { return json({ ok: false, message: "Bad request." }); }
  try {
    const a = String(b.action || "");
    if (a === "internal") { const h = await helperCfg(); if (!h.secret || String(b.secret || "") !== h.secret) return json({ ok: false, message: "no" }, 403); return json(await internal(b)); }
    if (a === "login") return json(await login(b));
    if (a === "forgot") return json(await forgot(b));
    if (a === "reset") return json(await reset(b));
    const s = await session(b.token);
    if (!s) return json({ ok: false, code: "AUTH", message: "Please sign in again." });
    const api = API[a]; if (!api) return json({ ok: false, message: "Unknown request." });
    if (api.admin && s.role !== "admin") return json({ ok: false, message: "You don't have access to this." });
    s.perms = s.role === "admin" ? null : await rolePerms(s.role);
    if (api.need && !api.need.some((n) => can(s, n[0], n[1])))
      return json({ ok: false, message: (api.need[0][1] === "edit" && api.need.some((n) => can(s, n[0], "view"))) ? "You can view this, but your role can't change it." : "You don't have access to this." });
    let res = await api.run(b, s); if (api.filter) res = api.filter(res, s);
    return json(res);
  } catch (err) {
    console.error(err);
    return json({ ok: false, message: "Something went wrong. Please try again." });
  }
});
