// Sales > Customization (admins only): custom fields on schools, the school page layout, and automations.
// Everything an admin sets up is one settings row, 'sales:custom'. A school's own values are in schools.custom.
import { db, q, getSetting, setSetting, audit, Ctx, schoolRowOut } from "./core.ts";
import * as U from "./util.ts";
import { admins, notify } from "./push.ts";
import { ACT_TYPES, OUTCOMES, syncSchoolFollowUp } from "./activity.ts";
import { contactsOf, first } from "./outreach.ts";

export const FIELD_TYPES = ["text", "long", "number", "money", "date", "yesno", "pick", "multi", "link"];
const BLOCKS = ["stats", "follow", "activity", "workshops", "contacts", "documents", "children", "notes"];
const TIMED = ["overdue", "quiet", "date"], TOUCH = ["call", "email", "whatsapp", "meeting", "visit"];
const KEY = "sales:custom", MAX_FIELDS = 40, MAX_RULES = 30, PER_DAY = 50;
const txt = (v: unknown, n: number) => String(v ?? "").replace(/\r/g, "").trim().slice(0, n), line = (v: unknown, n: number) => txt(v, n * 2).replace(/\s+/g, " ").slice(0, n);
const whole = (v: unknown, lo: number, hi: number) => { const n = Number(v); return v !== "" && v != null && Number.isInteger(n) && n >= lo && n <= hi ? n : null; };
const no = (message: string, more: any = {}) => ({ ok: false, message, ...more });
class Bad extends Error {}

/* ───────── what an admin has set up ───────── */
export async function config() {
  const c = await getSetting<any>(KEY, {}), fields = Array.isArray(c.fields) ? c.fields : [];
  return { version: Number(c.version) || 0, fields, layout: tidy(c.layout, fields), autos: Array.isArray(c.autos) ? c.autos : [] };
}
/** Every built-in part appears once, removed fields drop out, and a field nobody placed goes in the first section. */
function tidy(l: any, fields: any[]) {
  const live = fields.filter((f) => !f.off).map((f) => f.id), used = new Set<string>(), seen = new Set<string>(), blocks: any[] = [];
  const def = [...BLOCKS.slice(0, 2).map((id) => ({ id })), { id: "g_details", title: "Details", fields: [] }, ...BLOCKS.slice(2).map((id) => ({ id }))];
  for (const b of (l && Array.isArray(l.blocks) ? l.blocks : def)) {
    if (!b || seen.has(b.id)) continue; seen.add(b.id);
    if (BLOCKS.includes(b.id)) blocks.push({ id: b.id, hidden: !!b.hidden });
    else if (/^g_[a-z0-9]{1,12}$/.test(b.id)) blocks.push({ id: b.id, title: line(b.title, 60) || "Details", hidden: !!b.hidden, fields: (b.fields || []).filter((x: string) => live.includes(x) && !used.has(x) && used.add(x)) });
  }
  BLOCKS.forEach((id) => { if (!seen.has(id)) blocks.push({ id, hidden: false }); });
  const rest = live.filter((x) => !used.has(x));
  if (rest.length) { let g = blocks.filter((b) => b.fields)[0]; if (!g) { g = { id: "g_details", title: "Details", hidden: false, fields: [] }; blocks.splice(Math.min(2, blocks.length), 0, g); } g.fields.push(...rest); }
  return { blocks, card: ((l && l.card) || []).filter((x: string) => live.includes(x)).slice(0, 3) };
}
/** What everyone with Schools access needs to draw the pages. Rules stay with admins. */
export async function forPages() { const c = await config(); return { fields: c.fields.filter((f: any) => !f.off), layout: c.layout }; }

/* ───────── a school's values ───────── */
function value(f: any, v: any, cur: any): any {
  if (v === "" || v == null || (Array.isArray(v) && !v.length)) return undefined;
  const say = (m: string) => { throw new Bad("“" + f.label + "”: " + m); };
  if (f.type === "number" || f.type === "money") { const n = Number(String(v).replace(/[,₹\s]/g, "")); if (!isFinite(n) || Math.abs(n) > 1e12 || (f.type === "money" && n < 0)) say("please enter a number."); return n; }
  if (f.type === "date") { const d = U.ymdOk(v); if (!d || isNaN(+new Date(d + "T00:00:00Z")) || new Date(d + "T00:00:00Z").toISOString().slice(0, 10) !== d) say("please pick a date."); return d; }
  if (f.type === "yesno") { if (![true, false, "yes", "no"].includes(v)) say("please choose yes or no."); return v === true || v === "yes"; }
  if (f.type === "pick") { const s = String(v); if (!f.options.includes(s) && s !== cur) say("please choose from the list."); return s; }
  if (f.type === "multi") { const a = [...new Set((Array.isArray(v) ? v : [v]).map(String))]; if (a.some((s) => !f.options.includes(s) && !(Array.isArray(cur) && cur.includes(s)))) say("please choose from the list."); return a; }
  if (f.type === "link") { const s = txt(v, 500); if (!/^https?:\/\/[^\s"<>]+$/i.test(s)) say("the link should start with https://"); return s; }
  return f.type === "long" ? txt(v, 4000) || undefined : line(v, 300) || undefined;
}
/** Puts the given values into a school's own. Unknown and removed fields are left alone. Throws Bad with a message to show. */
function merge(fields: any[], cur: any, inp: any, all: boolean) {
  const out = { ...(cur || {}) }, changed: string[] = [];
  for (const f of fields) {
    if (f.off) continue; const given = inp && Object.prototype.hasOwnProperty.call(inp, f.id);
    if (given) {
      const v = value(f, inp[f.id], out[f.id]); if (JSON.stringify(v) !== JSON.stringify(out[f.id])) changed.push(f.id);
      if (v === undefined) delete out[f.id]; else out[f.id] = v;
    }
    if (f.required && (given || all) && out[f.id] === undefined) throw new Bad("Please fill in “" + f.label + "”.");
  }
  return { out, changed };
}
/** Used by the school form. Returns null when the request has no custom values (enquiries, Claude). */
export async function formValues(b: any, cur: any) {
  if (!b.custom || typeof b.custom !== "object") return null;
  try { return { ...merge((await config()).fields, cur, b.custom, true), message: "" }; } catch (e) { if (e instanceof Bad) return { out: {}, changed: [], message: e.message }; throw e; }
}
/** Saves one section of a school page. */
export async function saveFields(b: any, s: any) {
  const r = await q<any[]>(db.from("schools").select("*").eq("key", String(b.key || "")).limit(1)); if (!r.length) return no("School not found.");
  let m; try { m = merge((await config()).fields, r[0].custom, b.custom, false); } catch (e) { if (e instanceof Bad) return no(e.message); throw e; }
  if (m.changed.length) { await q(db.from("schools").update({ custom: m.out }).eq("key", r[0].key)); await audit(s.u, "school-fields", r[0].name); await fire([{ on: "field", fields: m.changed }], r[0].key, s); }
  return { ok: true };
}

/* ───────── saving the set-up ───────── */
function cleanFields(list: any, cur: any[], autos: any[]) {
  if (!Array.isArray(list)) throw new Bad("Nothing to save."); if (list.length > MAX_FIELDS) throw new Bad("You can have up to " + MAX_FIELDS + " fields, counting removed ones.");
  const ids = new Set<string>(), names = new Set<string>();
  const out = list.map((x: any) => {
    const old = cur.filter((f) => f.id === x.id)[0], label = line(x.label, 60), type = old ? old.type : String(x.type);
    if (!label) throw new Bad("Please give the field a name."); if (!FIELD_TYPES.includes(type)) throw new Bad("Please choose a type for “" + label + "”.");
    if (!/^f_[a-z0-9]{4,12}$/.test(String(x.id)) || ids.has(x.id)) throw new Bad("Something is wrong with “" + label + "”. Please reload and try again."); ids.add(x.id);
    const off = !!x.off; if (!off) { const n = U.norm(label) || label; if (names.has(n)) throw new Bad("There are two fields called “" + label + "”."); names.add(n); }
    if (off) { const r = autos.filter((a) => uses(a, x.id))[0]; if (r) throw new Bad("“" + label + "” is used by the automation “" + r.name + "”. Change or delete that first."); }
    const f: any = { id: x.id, label, type, help: line(x.help, 140), required: !!x.required && !off, off };
    if (type === "pick" || type === "multi") { f.options = [...new Set((Array.isArray(x.options) ? x.options : []).map((o: any) => line(o, 60)).filter(Boolean))].slice(0, 40); if (f.options.length < 2) throw new Bad("Please give “" + label + "” at least two choices."); }
    return f;
  });
  if (cur.some((f) => !ids.has(f.id))) throw new Bad("Something is missing. Please reload and try again.");
  return out;
}
const uses = (a: any, id: string) => a.when.field === id || a.only.some((c: any) => c.what === id) || a.then.some((t: any) => t.field === id);

function cleanRule(x: any, fields: any[], old: any, s: any) {
  const name = line(x.name, 80); if (!name) throw new Bad("Please give the automation a name.");
  const bad = (m: string): never => { throw new Bad("“" + name + "”: " + m); }, field = (id: any) => fields.filter((f) => f.id === id && !f.off)[0] || bad("choose a field.");
  const w = x.when || {}, on = String(w.on), when: any = { on };
  const pick = (v: any, l: string[], m: string) => l.includes(String(v)) ? String(v) : v ? bad(m) : "";
  if (on === "status") when.status = pick(w.status, U.SCHOOL_STATUSES, "choose a stage.");
  else if (on === "activity") { when.type = pick(w.type, ACT_TYPES, "choose what is logged."); when.outcome = pick(w.outcome, OUTCOMES, "choose an outcome."); }
  else if (on === "workshop") when.status = pick(w.status, U.WORKSHOP_STATUSES, "choose a workshop status.");
  else if (on === "field") when.field = field(w.field).id;
  else if (on === "overdue" || on === "quiet") when.days = whole(w.days, on === "quiet" ? 1 : 0, 365) ?? bad("enter the number of days.");
  else if (on === "date") { const f = field(w.field); if (f.type !== "date") bad("choose a date field."); when.field = f.id; when.days = whole(w.days, -180, 180) ?? bad("enter the number of days."); }
  else if (on !== "added") bad("choose when it should run.");
  const only = (Array.isArray(x.only) ? x.only : []).slice(0, 5).map((c: any) => {
    const what = String(c.what), is = String(c.is), v = line(c.value, 120);
    if (what === "status") { if (!["is", "not"].includes(is) || !U.SCHOOL_STATUSES.includes(v)) bad("finish the “only if” part."); }
    else if (what === "type" || what === "city") { if (is !== "has" || !v) bad("finish the “only if” part."); }
    else { const f = field(what); if (!["filled", "empty", "is", "not"].includes(is)) bad("finish the “only if” part."); if (is === "is" || is === "not") { if (!["pick", "multi", "yesno", "text", "number", "money"].includes(f.type) || !v) bad("finish the “only if” part."); } }
    return { what, is, value: ["filled", "empty"].includes(is) ? "" : v };
  });
  const words = (v: any, n: number, m: string, multi = false) => { const t = multi ? txt(v, n) : line(v, n); if (!t) bad(m); const h = t.match(/\{(?!school\}|contact\})\w*\}/); if (h) bad("only {school} and {contact} can be filled in automatically, not " + h[0] + "."); return t; };
  const then = (Array.isArray(x.then) ? x.then : []).slice(0, 6).map((a: any) => {
    const act = String(a.do), days = () => whole(a.days, 0, 365) ?? bad("enter the number of days.");
    if (act === "task") return { do: act, text: words(a.text, 200, "say what the task is."), days: days() };
    if (act === "follow") return { do: act, days: days(), text: a.text ? words(a.text, 200, "") : "" };
    if (act === "status") return U.SCHOOL_STATUSES.includes(a.status) ? { do: act, status: a.status } : bad("choose the stage to move to.");
    if (act === "note") return { do: act, text: words(a.text, 500, "write the note.") };
    if (act === "tell") { const who = String(a.who || ""); if (!/^(admins|doer|@[a-z0-9._-]{3,30})$/.test(who)) bad("choose who to notify."); return { do: act, who, text: words(a.text, 200, "write the notification.") }; }
    if (act === "field") { const f = field(a.field); let v; try { v = value(f, f.type === "multi" ? String(a.value || "").split("|").filter(Boolean) : a.value, undefined); } catch (e) { bad((e as Error).message); } if (v === undefined) bad("choose the value for “" + f.label + "”."); return { do: act, field: f.id, value: v }; }
    if (act === "email") { const body = words(a.body, 5000, "write the email.", true); if (body.length < 20) bad("the email is too short."); const h = body.match(/\[[A-Z][^\]]{0,60}\]/); if (h) bad("please fill in " + h[0] + " in the email."); return { do: act, subject: words(a.subject, 200, "add the email's subject."), body }; }
    return bad("choose what should happen.");
  });
  if (!then.length) bad("add at least one thing to do.");
  return { id: old ? old.id : "r_" + U.uuid8(), name, on: !!x.on, when, only, then, by: old ? old.by : s.u };
}

export async function customGet() {
  const [c, runs, schools, staff] = await Promise.all([config(), q<any[]>(db.from("automation_runs").select("*").order("at", { ascending: false }).limit(40)), q<any[]>(db.from("schools").select("key,name")),
    q<any[]>(db.from("staff_users").select("username,name,active").eq("active", true))]);
  const devices = await q<any[]>(db.from("push_devices").select("username"));
  const names: Record<string, string> = {}; schools.forEach((r) => names[r.key] = r.name);
  return { ok: true, ...c, runs: runs.map((r) => ({ rule: r.rule_name, school: names[r.school_key] || "(deleted school)", key: names[r.school_key] ? r.school_key : "", result: r.result, ok: r.ok, at: U.iso(r.at) })),
    people: staff.map((u) => ({ u: u.username, name: u.name || u.username, phone: devices.some((d) => d.username === u.username) })), statuses: U.SCHOOL_STATUSES, workshopStatuses: U.WORKSHOP_STATUSES, outcomes: OUTCOMES };
}
export async function customSave(b: any, s: any) {
  const c = await config(); if (c.version !== Number(b.version)) return no("Someone else changed the customization. It has been reloaded; please make your change again.", { code: "STALE" });
  let say = "";
  try {
    if (b.part === "fields") { c.fields = cleanFields(b.value, c.fields, c.autos); if (b.place) { c.layout = tidy(c.layout, c.fields); place(c.layout, b.place); } c.layout = tidy(c.layout, c.fields); say = c.fields.filter((f: any) => !f.off).map((f: any) => f.label).join(", "); }
    else if (b.part === "layout") { const v = b.value || {}; if (!Array.isArray(v.blocks) || v.blocks.length > 30) throw new Bad("Nothing to save."); c.layout = tidy(v, c.fields); say = "layout"; }
    else if (b.part === "rule") {
      const old = b.value && b.value.id ? c.autos.filter((a: any) => a.id === b.value.id)[0] : null; if (b.value && b.value.id && !old) throw new Bad("That automation was not found.");
      if (!old && c.autos.length >= MAX_RULES) throw new Bad("You can have up to " + MAX_RULES + " automations.");
      const r = cleanRule(b.value || {}, c.fields, old, s); if (c.autos.some((a: any) => a !== old && U.norm(a.name) === U.norm(r.name))) throw new Bad("Another automation already has that name.");
      c.autos = old ? c.autos.map((a: any) => a === old ? r : a) : c.autos.concat(r); say = "rule " + (r.on ? "on" : "off") + ": " + r.name;
    } else if (b.part === "ruleDelete") { const n = c.autos.length; c.autos = c.autos.filter((a: any) => a.id !== b.value); if (c.autos.length === n) throw new Bad("That automation was not found."); say = "rule deleted"; }
    else throw new Bad("Unknown change.");
  } catch (e) { if (e instanceof Bad) return no(e.message); throw e; }
  await setSetting(KEY, { version: c.version + 1, fields: c.fields, layout: c.layout, autos: c.autos, by: s.u, at: new Date().toISOString() });
  await audit(s.u, "sales-customize", b.part + ": " + say.slice(0, 200));
  return customGet();
}
function place(l: any, p: any) {
  const g = l.blocks.filter((x: any) => x.fields && x.id === p.group)[0]; if (!g) return;
  l.blocks.forEach((x: any) => { if (x.fields) x.fields = x.fields.filter((i: string) => i !== p.field); }); g.fields.push(p.field);
}

/* ───────── automations ───────── */
type Ev = { on: string; status?: string; type?: string; outcome?: string; fields?: string[] };
const hit = (w: any, e: Ev) => w.on === e.on && (e.on !== "field" || (e.fields || []).includes(w.field)) && (!w.status || w.status === e.status) && (!w.type || w.type === e.type) && (!w.outcome || w.outcome === e.outcome);
function passes(only: any[], sc: any) {
  return only.every((c) => {
    if (c.what === "status") return (sc.status === c.value) === (c.is === "is");
    if (c.what === "type" || c.what === "city") return U.norm(sc[c.what]).includes(U.norm(c.value));
    const v = sc.custom[c.what], empty = v === undefined || v === null || v === "";
    if (c.is === "filled") return !empty; if (c.is === "empty") return empty;
    const same = Array.isArray(v) ? v.includes(c.value) : typeof v === "boolean" ? c.value.toLowerCase() === (v ? "yes" : "no") : typeof v === "number" ? v === Number(c.value) : !empty && U.norm(v) === U.norm(c.value);
    return same === (c.is === "is");
  });
}
const one = async (key: string) => { const r = await q<any[]>(db.from("schools").select("*").eq("key", key).limit(1)); return r.length ? schoolRowOut(r[0]) as any : null; };
const inDays = (n: number) => U.ymdIST(new Date(Date.now() + n * 86400000));

/** Something happened to a school: run the rules that wait for it. What a rule does never starts another rule, so rules can't loop. Never throws. Returns how many rules ran. */
export async function fire(evs: Ev[], key: string, s: any) {
  let n = 0;
  try {
    const c = await config(), rules = c.autos.filter((r: any) => r.on && evs.some((e) => hit(r.when, e))); if (!rules.length) return n;
    const sc = await one(key); if (!sc) return n;
    for (const r of rules.filter((x: any) => passes(x.only, sc))) if (await run(r, key, crypto.randomUUID(), s.u, c.fields, null)) n++;
  } catch (e) { console.warn("automations skipped: " + e); }
  return n;
}
/** Runs one rule on one school. The log row is written first, so the same reason can't run twice. */
async function run(r: any, key: string, ref: string, who: string, fields: any[], bundle: any[] | null) {
  const got = await q<any[]>(db.from("automation_runs").upsert({ rule_id: r.id, rule_name: r.name, school_key: key, ref, by_user: who }, { onConflict: "rule_id,school_key,ref", ignoreDuplicates: true }).select("id"));
  if (!got.length) return false;
  const did: string[] = []; let fine = true;
  for (const a of r.then) { try { did.push(await act(a, r, key, who, fields, bundle)); } catch (e) { fine = false; did.push("Couldn't " + a.do + ": " + String((e as Error).message || e).slice(0, 100)); } }
  await q(db.from("automation_runs").update({ result: did.join(" · ").slice(0, 600), ok: fine }).eq("id", got[0].id)); return true;
}
async function act(a: any, r: any, key: string, who: string, fields: any[], bundle: any[] | null): Promise<string> {
  const sc = await one(key); if (!sc) throw new Error("the school was deleted");
  const c = contactsOf(sc)[0], person = c || (sc.contacts || []).filter((x: any) => x && x.name)[0], by = who || r.by;
  const fill = (t: string) => t.replace(/\{(school|contact)\}/g, (_m, k) => k === "school" ? sc.name : (person && first(person.name)) || "Sir / Madam");
  const upd = (row: any) => q(db.from("schools").update(row).eq("key", key));
  const log = (row: any) => q(db.from("activities").insert({ owner_type: "school", owner_key: key, source: "auto", created_by: by, body: "Added by the automation “" + r.name + "”", ...row }));
  if (a.do === "task") { const due = inDays(a.days), t = fill(a.text).slice(0, 200); await log({ type: "task", subject: t, due_date: due, done: false }); await syncSchoolFollowUp(key, due, t); return "Task: " + t; }
  if (a.do === "note") { await log({ type: "note", subject: fill(a.text).slice(0, 200), ...(a.text.length > 200 ? { body: fill(a.text) } : {}) }); return "Note added"; }
  if (a.do === "follow") { const d = inDays(a.days); await upd({ follow_up: d, ...(a.text ? { follow_up_note: fill(a.text).slice(0, 300) } : {}) }); return "Follow-up set for " + U.dl(d); }
  if (a.do === "status") { if (sc.status === a.status) return "Already in " + a.status; await upd({ status: a.status }); return "Moved to " + a.status; }
  if (a.do === "field") { const f = fields.filter((x) => x.id === a.field)[0]; await upd({ custom: { ...sc.custom, [a.field]: a.value } }); return (f ? f.label : "Field") + " filled in"; }
  if (a.do === "tell") {
    const to = a.who === "admins" ? await admins() : a.who === "doer" ? [by] : [a.who.slice(1)], t = fill(a.text);
    if (bundle) { bundle.push({ to, text: t, key }); return "Notification"; }
    const n = await notify(to, { title: r.name, body: t, url: "#school/" + key, tag: "auto-" + r.id + key }); return n ? "Notified" : "Notification not delivered: nobody has notifications on";
  }
  // Emails are never sent from here: they wait for an admin, like every email to a school.
  if (!c) return "No email prepared: no email address saved";
  const subject = fill(a.subject).slice(0, 200), open = await q<any[]>(db.from("school_emails").select("id").eq("school_key", key).eq("subject", subject).in("status", ["draft", "pending", "back", "approved"]).limit(1));
  if (open.length) return "Email already waiting";
  const e = await q<any[]>(db.from("school_emails").insert({ school_key: key, to_email: c.email, to_name: c.name, subject, body: fill(a.body), context: "Prepared by the automation “" + r.name + "”", status: "pending", created_by: by }).select("id"));
  const m = { to: await admins(), text: sc.name + ": " + subject, key }; if (bundle) bundle.push({ ...m, mail: true }); else await notify(m.to, { title: "Email to approve", body: m.text, url: "#emails/" + e[0].id, tag: "email-" + e[0].id });
  return "Email waiting for approval";
}

/** Which schools a date-based rule applies to today, each with the reason (ref) that makes it run only once. */
async function due(rules: any[]) {
  const rows = await q<any[]>(db.from("schools").select("*").order("created_at")), last: Record<string, string> = {}, today = inDays(0), out: Record<string, { sc: any; ref: string }[]> = {};
  if (rules.some((r) => r.when.on === "quiet")) for (let i = 0; ; i += 1000) {
    const a = await q<any[]>(db.from("activities").select("owner_key,happened_at").eq("owner_type", "school").in("type", TOUCH).order("id").range(i, i + 999));
    a.forEach((x) => { const d = U.ymdIST(x.happened_at); if (!last[x.owner_key] || last[x.owner_key] < d) last[x.owner_key] = d; }); if (a.length < 1000) break;
  }
  const gap = (d: string) => Math.round((U.ymdDate(today).getTime() - U.ymdDate(d).getTime()) / 86400000);
  for (const r of rules) out[r.id] = rows.map((row) => {
    const sc: any = schoolRowOut(row), w = r.when; let d = "";
    if (w.on === "date") { d = sc.custom[w.field] || ""; if (!d) return null; const g = gap(d) - w.days; if (g < 0 || g > 3) return null; }   // up to 3 days late, in case a morning was missed
    else { if (sc.status === "Past") return null; d = w.on === "overdue" ? sc.followUp : last[sc.key] || U.ymdIST(row.created_at); if (!d || gap(d) < Math.max(w.days, w.on === "overdue" ? 1 : 0)) return null; }
    return passes(r.only, sc) ? { sc, ref: w.on + ":" + d } : null;
  }).filter(Boolean) as any;
  return out;
}
/** Tells the admin, before a rule is switched on, how many schools it will act on at the next 9 am run. */
export async function autoCheck(b: any, s: any) {
  const c = await config(), old = b.rule && b.rule.id ? c.autos.filter((a: any) => a.id === b.rule.id)[0] : null; let r; try { r = cleanRule(b.rule || {}, c.fields, old, s); } catch (e) { if (e instanceof Bad) return no(e.message); throw e; }
  if (!TIMED.includes(r.when.on)) return { ok: true, timed: false, count: 0, names: [] };
  let l = (await due([r]))[r.id]; const done = new Set((await q<any[]>(db.from("automation_runs").select("school_key,ref").eq("rule_id", r.id).limit(1000))).map((x) => x.school_key + "|" + x.ref));
  l = l.filter((x) => !done.has(x.sc.key + "|" + x.ref)); return { ok: true, timed: true, count: l.length, names: l.slice(0, 5).map((x) => x.sc.name), perDay: PER_DAY };
}
/** Called by the database every morning at 9. */
export async function autoTick(b: any) {
  const k = (await getSetting<any>("tick", {})).key; if (!k || String(b.key || "") !== k) return no("No.");
  const c = await config(), rules = c.autos.filter((r: any) => r.on && TIMED.includes(r.when.on)); if (!rules.length) return { ok: true, ran: 0 };
  const list = await due(rules); let ran = 0;
  for (const r of rules) {
    const bundle: any[] = []; let n = 0;
    for (const x of list[r.id]) { if (n >= PER_DAY) break; try { if (await run(r, x.sc.key, x.ref, "", c.fields, bundle)) n++; } catch (e) { console.warn("automation " + r.id + ": " + e); } }
    ran += n;
    // One message per person, not one per school.
    for (const mail of [false, true]) { const g: Record<string, any[]> = {}; bundle.filter((m) => !!m.mail === mail).forEach((m) => m.to.forEach((u: string) => (g[u] = g[u] || []).push(m)));
      for (const u of Object.keys(g)) await notify([u], { title: mail ? "Emails to approve" : r.name, body: g[u].length === 1 ? g[u][0].text : g[u].length + (mail ? " emails are waiting" : " schools. First: " + g[u][0].text), url: mail ? "#emails" : g[u].length === 1 ? "#school/" + g[u][0].key : "#followups", tag: "auto-" + r.id + (mail ? "-m" : "") }); }
  }
  await db.from("automation_runs").delete().lt("at", new Date(Date.now() - 400 * 86400000).toISOString());
  if (ran) await audit("system", "automations", ran + " runs"); return { ok: true, ran };
}
