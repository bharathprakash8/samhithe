// Sign-in, sessions, users and roles for the Samhithe Admin API.
import { db, q, getSetting, setSetting, audit } from "./core.ts";
import * as U from "./util.ts";
import { sendMail } from "../_shared/gapi.ts";
import { data, dataFilter } from "./index.ts";

/* ───────── roles & permissions (same model as before) ───────── */
export const MODULES = [
  { key: "today", app: "Practice", label: "Today" }, { key: "families", app: "Practice", label: "Clients" },
  { key: "pipeline", app: "Practice", label: "Client pipeline" }, { key: "bookings", app: "Practice", label: "Bookings" },
  { key: "availability", app: "Practice", label: "Availability" }, { key: "search", app: "Practice", label: "Search clients" },
  { key: "schools", app: "Sales", label: "Schools pipeline & follow-ups" }, { key: "talks", app: "Sales", label: "Talks & sign-ups" },
  { key: "enquiries", app: "Sales", label: "School enquiries" },
  { key: "create", app: "Marketing", label: "Create posts & Reels" }, { key: "gallery", app: "Marketing", label: "Ready to post" },
  { key: "calendar", app: "Marketing", label: "Calendar" }, { key: "ideas", app: "Marketing", label: "Ideas" },
  { key: "blog", app: "Marketing", label: "Blog (approving is for admins only)" },
  { key: "analytics", app: "Analytics", label: "Analytics (each part also needs its own access)" },
];
export const PRACTICE = ["today", "families", "pipeline", "bookings", "availability", "search"];
export const ROLE_SEED: [string, Record<string, string>][] = [
  ["Assistant", { today: "edit", families: "edit", pipeline: "edit", bookings: "edit", availability: "edit", search: "view", schools: "edit", enquiries: "edit" }],
  ["Sales manager", { schools: "edit", talks: "edit", enquiries: "edit", gallery: "view", calendar: "view" }],
  ["Intern", { create: "edit", gallery: "edit", calendar: "edit", ideas: "edit" }],
];
export const roleKey = (v: unknown) => String(v || "").trim().toLowerCase().replace(/\s+/g, " ") || "assistant";
export async function roles() {
  let rows = await q<any[]>(db.from("roles").select("*").order("updated_at"));
  if (!rows.length) { await q(db.from("roles").insert(ROLE_SEED.map(([n, p]) => ({ key: roleKey(n), name: n, perms: p, updated_by: "setup" })))); rows = await q<any[]>(db.from("roles").select("*").order("updated_at")); }
  return rows.map((r) => { const perms: Record<string, string> = {}; MODULES.forEach((m) => perms[m.key] = ["view", "edit"].includes(r.perms?.[m.key]) ? r.perms[m.key] : "none"); return { key: r.key, name: r.name, perms }; });
}
export async function rolePerms(role: string) { const r = (await roles()).filter((x) => x.key === role)[0]; return r ? r.perms : {}; }
export function can(s: any, mod: string, lvl: "view" | "edit") {
  if (s.role === "admin") return true; const p = (s.perms || {})[mod] || "none";
  return lvl === "view" ? p === "view" || p === "edit" : p === "edit";
}
export type Need = [string, "view" | "edit"][];
export const V = (...m: string[]): Need => m.map((x) => [x, "view"]), E = (...m: string[]): Need => m.map((x) => [x, "edit"]);

/* ───────── sessions & users ───────── */
export async function users() {
  const rows = await q<any[]>(db.from("staff_users").select("*").order("created_at"));
  return rows.map((r) => ({ ...r, role: roleKey(r.role) === "admin" ? "admin" : roleKey(r.role) }));
}
export async function findUser(name: unknown) {
  const n = String(name || "").trim().toLowerCase(); if (!n) return null;
  const r = await q<any[]>(db.from("staff_users").select("*").eq("username", n).limit(1));
  return r.length ? { ...r[0], role: roleKey(r[0].role) } : null;
}
export const pepper = async () => (await getSetting<any>("pepper", { v: "" })).v as string;
export async function session(token: unknown) {
  const t = String(token || ""); if (!/^[a-f0-9]{64}$/.test(t)) return null;
  const h = await U.sha(t), r = await q<any[]>(db.from("sessions").select("*, staff_users(*)").eq("token_hash", h).limit(1));
  if (!r.length) return null;
  const x = r[0], u = x.staff_users;
  if (!u || !u.active || (!x.remember && Date.now() - new Date(x.last_seen).getTime() > U.CFG.SESSION_HOURS * 3600000)) { await db.from("sessions").delete().eq("token_hash", h); return null; }
  if (Date.now() - new Date(x.last_seen).getTime() > 60000) db.from("sessions").update({ last_seen: new Date().toISOString() }).eq("token_hash", h).then(() => {});
  const role = roleKey(u.role);
  return { u: u.username, name: u.name || u.username, role: role === "admin" ? "admin" : role, perms: null as any, _h: h };
}
export async function endUserSessions(username: string, keep?: string) {
  let qq = db.from("sessions").delete().eq("username", username); if (keep) qq = qq.neq("token_hash", keep);
  await qq;
}
export async function login(b: any) {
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
export async function forgot(b: any, byAdmin = false) {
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
  await sendMail({ to: u.email, fromName: "Samhithe Admin", subject: "Set your Samhithe admin password",
    html: U.wrapMail('<h2 style="font-family:Georgia,serif;font-weight:400;margin:0 0 12px">Set your password</h2>' +
      "<p>Hi " + U.esc(u.name || u.username) + ", use the button below to set a new password for the Samhithe admin portal (username <b>" + U.esc(u.username) + "</b>).</p>" +
      '<p style="margin:24px 0"><a href="' + link + '" style="background:#CB5521;color:#fff;padding:13px 24px;border-radius:999px;text-decoration:none;font-weight:600">Set my password</a></p>' +
      '<p style="color:#6A5F57;font-size:14px">The link works once and expires in ' + U.CFG.RESET_MINUTES + " minutes. If you did not ask for this, ignore this email – your password stays the same.</p>") });
  await audit(u.username, "reset-requested", "emailed " + u.email);
  return msg;
}
export async function reset(b: any) {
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
export async function changePassword(b: any, s: any) {
  const u = await findUser(s.u);
  if (!u || await U.hashPw(String(b.current || ""), u.salt, await pepper()) !== u.hash) return { ok: false, message: "Your current password is not correct." };
  const bad = U.passwordProblem(String(b.password || "")); if (bad) return { ok: false, message: bad };
  const salt = U.rand().slice(0, 32);
  await q(db.from("staff_users").update({ salt, hash: await U.hashPw(String(b.password), salt, await pepper()) }).eq("username", u.username));
  await endUserSessions(u.username, s._h);
  await audit(s.u, "password-changed", "other devices signed out");
  return { ok: true, message: "Password changed." };
}
export async function usersList() {
  return { ok: true, roles: await roles(), modules: MODULES, users: (await users()).map((u) => ({ username: u.username, name: u.name, email: u.email, role: u.role, active: u.active, hasPassword: !!u.hash, lastLogin: U.iso(u.last_login) })) };
}
export async function saveUser(b: any, s: any) {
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
export async function saveRole(b: any, s: any) {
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
export async function deleteRole(b: any, s: any) {
  const key = roleKey(b.name), r = (await roles()).filter((x) => x.key === key)[0];
  if (!r) return { ok: false, message: "Role not found." };
  const n = (await users()).filter((u) => u.role === key).length;
  if (n) return { ok: false, message: "Move the " + n + " user" + (n > 1 ? "s" : "") + " with this role to another role first." };
  await q(db.from("roles").delete().eq("key", key)); await audit(s.u, "delete-role", r.name);
  return usersList();
}

