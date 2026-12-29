// Activity log for school leads (and clients): calls, emails, WhatsApp, meetings, tasks, notes, visits.
// Emails sent from the admin are logged automatically; emails Nidhi sends from Gmail are picked up by syncGmailActivities().
import { db, q, getSetting, setSetting, audit, Ctx, famGet } from "./core.ts";
import * as U from "./util.ts";
import { gmail, googleConnected } from "../_shared/gapi.ts";
import { fire } from "./custom.ts";

export const ACT_TYPES = ["call", "email", "whatsapp", "meeting", "task", "note", "visit"];
export const OUTCOMES = ["Connected", "No answer", "Call back", "Interested", "Not interested"];
const OWN = ["manual", "auto"];   // written by a person or by an automation: can be changed. Emails picked up by the system can't.
const SYS = { u: "system", name: "system", role: "admin" };

const actOut = (r: any) => ({
  id: r.id, ownerType: r.owner_type, key: r.owner_key, type: r.type, subject: r.subject || "", body: r.body || "", outcome: r.outcome || "",
  dueDate: r.due_date ? U.ymdStr(r.due_date) : "", done: !!r.done, doneAt: U.iso(r.done_at), direction: r.direction || "", source: r.source || "manual",
  by: r.created_by || "", at: U.iso(r.happened_at || r.created_at), created: U.iso(r.created_at),
});

function canOwner(can: any, s: any, ownerType: string, lvl: "view" | "edit") {
  return ownerType === "client" ? (can(s, "families", lvl) || can(s, "pipeline", lvl)) : can(s, "schools", lvl);
}
async function ownerExists(ownerType: string, key: string) {
  if (ownerType === "school") return (await q<any[]>(db.from("schools").select("key").eq("key", key).limit(1))).length > 0;
  return !!famGet(await new Ctx(SYS).families(), key);
}

export async function activities(b: any, s: any, can: any) {
  const ownerType = b.ownerType === "client" ? "client" : "school", key = String(b.key || "");
  if (!canOwner(can, s, ownerType, "view")) return { ok: false, message: "You don't have access to this." };
  syncGmailActivities().catch(() => {});
  const rows = await q<any[]>(db.from("activities").select("*").eq("owner_type", ownerType).eq("owner_key", key).order("happened_at", { ascending: false }).limit(300));
  const g = await googleConnected().catch(() => ({ connected: false }));
  return { ok: true, activities: rows.map(actOut), types: ACT_TYPES, outcomes: OUTCOMES, gmail: g.connected, canEdit: canOwner(can, s, ownerType, "edit") };
}

export async function syncSchoolFollowUp(key: string, due: string, subject: string) {
  const r = await q<any[]>(db.from("schools").select("follow_up").eq("key", key).limit(1)); if (!r.length) return;
  const cur = r[0].follow_up ? U.ymdStr(r[0].follow_up) : "";
  if (!cur || cur > due) await q(db.from("schools").update({ follow_up: due, follow_up_note: subject.slice(0, 300) }).eq("key", key));
}

export async function saveActivity(b: any, s: any, can: any) {
  const ownerType = b.ownerType === "client" ? "client" : "school", key = String(b.key || "");
  if (!canOwner(can, s, ownerType, "edit")) return { ok: false, message: "Your role can't change this." };
  const type = String(b.type || ""); if (!ACT_TYPES.includes(type)) return { ok: false, message: "Pick a type of activity." };
  const subject = String(b.subject || "").trim().slice(0, 200), body = String(b.body || "").trim().slice(0, 4000);
  if (!subject && !body) return { ok: false, message: "Please write what happened." };
  const outcome = OUTCOMES.includes(String(b.outcome)) ? String(b.outcome) : "";
  const due = type === "task" ? (U.ymdOk(b.dueDate) || "") : "";
  if (type === "task" && !due) return { ok: false, message: "Please pick a due date for the task." };
  const when = b.happenedAt && !isNaN(+new Date(b.happenedAt)) ? new Date(b.happenedAt).toISOString() : new Date().toISOString();
  const row: any = { owner_type: ownerType, owner_key: key, type, subject, body, outcome, due_date: due || null, happened_at: when };
  if (b.id) {
    const cur = (await q<any[]>(db.from("activities").select("*").eq("id", String(b.id)).limit(1)))[0];
    if (!cur) return { ok: false, message: "That activity was not found." };
    if (!OWN.includes(cur.source)) return { ok: false, message: "Automatic entries can't be edited." };
    if (cur.created_by !== s.u && s.role !== "admin") return { ok: false, message: "Only the person who logged this (or an admin) can edit it." };
    if (b.done != null) { row.done = !!b.done; row.done_at = b.done ? new Date().toISOString() : null; }
    await q(db.from("activities").update(row).eq("id", cur.id));
  } else {
    if (!(await ownerExists(ownerType, key))) return { ok: false, message: ownerType === "school" ? "School not found." : "Client not found." };
    row.created_by = s.u; row.source = "manual"; row.done = !!b.done; if (row.done) row.done_at = new Date().toISOString();
    await q(db.from("activities").insert(row));
  }
  if (type === "task" && ownerType === "school" && !b.done) await syncSchoolFollowUp(key, due, subject || body);
  const auto = b.id || ownerType !== "school" ? 0 : await fire([{ on: "activity", type, outcome }], key, s);
  await audit(s.u, b.id ? "activity-update" : "activity-add", ownerType + ":" + key + " " + type + " " + subject.slice(0, 60));
  return { ...await activities({ ownerType, key }, s, can), auto };
}

export async function deleteActivity(b: any, s: any, can: any) {
  const cur = (await q<any[]>(db.from("activities").select("*").eq("id", String(b.id || "")).limit(1)))[0];
  if (!cur) return { ok: false, message: "That activity was not found." };
  if (!canOwner(can, s, cur.owner_type, "edit")) return { ok: false, message: "Your role can't change this." };
  if (!OWN.includes(cur.source)) return { ok: false, message: "Automatic entries can't be deleted." };
  if (cur.created_by !== s.u && s.role !== "admin") return { ok: false, message: "Only the person who logged this (or an admin) can delete it." };
  await q(db.from("activities").delete().eq("id", cur.id));
  await audit(s.u, "activity-delete", cur.owner_type + ":" + cur.owner_key + " " + cur.type);
  return activities({ ownerType: cur.owner_type, key: cur.owner_key }, s, can);
}

export async function toggleTask(b: any, s: any, can: any) {
  const cur = (await q<any[]>(db.from("activities").select("*").eq("id", String(b.id || "")).limit(1)))[0];
  if (!cur || cur.type !== "task") return { ok: false, message: "Task not found." };
  if (!canOwner(can, s, cur.owner_type, "edit")) return { ok: false, message: "Your role can't change this." };
  const done = !!b.done;
  await q(db.from("activities").update({ done, done_at: done ? new Date().toISOString() : null }).eq("id", cur.id));
  await audit(s.u, done ? "task-done" : "task-reopen", cur.owner_type + ":" + cur.owner_key + " " + cur.subject.slice(0, 60));
  return { ok: true, done };
}

export async function myTasks(_b: any, s: any, can: any) {
  if (!can(s, "schools", "view")) return { ok: true, tasks: [] };
  const rows = await q<any[]>(db.from("activities").select("*").eq("type", "task").eq("done", false).eq("owner_type", "school").order("due_date").limit(200));
  const names: Record<string, string> = {}; (await q<any[]>(db.from("schools").select("key,name"))).forEach((r) => names[r.key] = r.name);
  return { ok: true, today: U.ymdIST(new Date()), tasks: rows.filter((r) => names[r.owner_key]).map((r) => ({ ...actOut(r), school: names[r.owner_key] })) };
}

/* ───────── automatic email logging ───────── */
const emailsIn = (txt: string) => (String(txt || "").toLowerCase().match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/g) || []);
/** Who (schools by contact email, client families by email) an address list belongs to. */
async function ownersFor(addrs: string[]) {
  const set = new Set(addrs.map((a) => a.toLowerCase())), out: { type: string, key: string }[] = [];
  if (!set.size) return out;
  const staff = new Set((await q<any[]>(db.from("staff_users").select("email"))).map((r) => String(r.email || "").toLowerCase()));
  staff.forEach((e) => set.delete(e)); if (!set.size) return out;
  (await q<any[]>(db.from("schools").select("key,contacts"))).forEach((r) => {
    if ((Array.isArray(r.contacts) ? r.contacts : []).some((c: any) => c && set.has(String(c.email || "").trim().toLowerCase()))) out.push({ type: "school", key: r.key });
  });
  const fam = await new Ctx(SYS).families();
  fam.list.forEach((f: any) => { if ((f.emails || []).some((e: string) => set.has(String(e).toLowerCase()))) out.push({ type: "client", key: f.key }); });
  return out;
}
const stripHtml = (h: string) => String(h || "").replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n").replace(/<[^>]+>/g, "")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\n{3,}/g, "\n\n").trim();

/** Called after the admin sends an email. Never throws. */
export async function logAdminEmail(to: string | string[], subject: string, html: string, by = "admin") {
  try {
    const owners = await ownersFor(emailsIn(Array.isArray(to) ? to.join(",") : to)); if (!owners.length) return;
    const body = stripHtml(html).slice(0, 1000);
    await q(db.from("activities").insert(owners.map((o) => ({ owner_type: o.type, owner_key: o.key, type: "email", subject: String(subject).slice(0, 200), body,
      direction: "out", source: "admin", created_by: by }))));
  } catch (e) { console.warn("activity log (admin email) skipped: " + e); }
}

let SYNCING = false;
/** Picks up emails Nidhi sent from Gmail to school contacts / client families. Throttled to every 10 minutes; never throws. */
export async function syncGmailActivities(force = false) {
  if (SYNCING) return { ok: true, skipped: "running" };
  SYNCING = true;
  try {
    const g = await googleConnected(); if (!g.connected) return { ok: true, skipped: "google" };
    const st = await getSetting<any>("gmail:sync", {}), now = Math.floor(Date.now() / 1000);
    if (!force && st.ranAt && now - st.ranAt < 600) return { ok: true, skipped: "recent" };
    const after = st.lastEpoch ? st.lastEpoch - 300 : now - 30 * 86400;
    await setSetting("gmail:sync", { ...st, ranAt: now });
    let page: string | undefined, ids: string[] = [], newest = st.lastEpoch || after, added = 0;
    do { const r = await gmail.listSent(after, page); ids = ids.concat(r.messages.map((m) => m.id)); page = r.nextPageToken; } while (page && ids.length < 500);
    for (const id of ids) {
      const m = await gmail.getMeta(id);
      const owners = await ownersFor(emailsIn(m.to + "," + m.cc));
      const when = m.internalDate ? new Date(m.internalDate) : new Date(m.date || Date.now());
      if (m.internalDate) newest = Math.max(newest, Math.floor(m.internalDate / 1000));
      if (!owners.length) continue;
      const rows = owners.map((o) => ({ owner_type: o.type, owner_key: o.key, type: "email", subject: m.subject.slice(0, 200), body: m.snippet.slice(0, 1000),
        direction: "out", source: "gmail", email_message_id: m.id + ":" + o.key, created_by: g.email || "gmail", happened_at: when.toISOString() }));
      const { error } = await db.from("activities").upsert(rows, { onConflict: "email_message_id", ignoreDuplicates: true });
      if (!error) added += rows.length;
    }
    await setSetting("gmail:sync", { ranAt: now, lastEpoch: newest });
    return { ok: true, checked: ids.length, added };
  } catch (e) { console.warn("gmail sync skipped: " + e); return { ok: false, message: String(e) }; }
  finally { SYNCING = false; }
}
