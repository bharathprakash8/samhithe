// Runs the real api function against an in-memory database. Nothing real is sent.
// Run: deno run -A supabase/tests/customization_local_test.ts      (add "serve" to keep it up on port 8792 for a browser test)
Deno.env.set("SUPABASE_URL", "http://db.test"); Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "x"); Deno.env.set("GOOGLE_CLIENT_ID", "x"); Deno.env.set("GOOGLE_CLIENT_SECRET", "x");
const U = await import("../functions/api/util.ts"); const day = (n: number) => U.ymdIST(new Date(Date.now() + n * 86400000)), iso = (d = 0) => new Date(Date.now() + d * 86400000).toISOString();
const sch = (key: string, name: string, o: any = {}) => ({ key, name, type: "Preschool", city: "Jayanagar", status: "Lead", contacts: [], notes: "", follow_up: null, follow_up_note: "", folders: {}, custom: {}, created_at: iso(-30), ...o });
const T: Record<string, any[]> = {
  app_settings: [{ key: "tick", value: { key: "tickkey" } }, { key: "gmail:sync", value: { ranAt: Math.floor(Date.now() / 1000) + 9999 } }],
  staff_users: [["boss", "admin"], ["vig", "sales manager"], ["intern", "intern"]].map(([u, r]) => ({ username: u, name: u[0].toUpperCase() + u.slice(1), role: r, active: true, email: "", created_at: "1" })),
  roles: [{ key: "sales manager", name: "Sales manager", perms: { schools: "edit", talks: "edit", enquiries: "edit" } }, { key: "intern", name: "Intern", perms: { ideas: "edit" } }],
  schools: [sch("s1", "Little Oaks", { contacts: [{ name: "Mrs. Priya Rao", role: "Principal", email: "priya@oaks.test", phone: "9800000000" }], notes: "Met at the school fair." }), sch("s2", "Green Leaf School", { type: "School (Nursery-10)", city: "JP Nagar", follow_up: day(-5), follow_up_note: "Call the principal" }), sch("s3", "Sunny Days", { status: "Past", follow_up: day(-9) }), sch("s4", "Blue Kite Preschool", { status: "In talks", created_at: iso(-3) })],
  school_emails: [], push_devices: [], activities: [], automation_runs: [], audit_log: [], sessions: [], workshops: [], message_templates: [], clients: [], bookings: [], family_notes: [], intake: [], client_files: [], transcript_links: [], school_enquiries: [], content_calendar: [], marketing_seeds: [], talk_signups: [],
};
const tok = (u: string) => [...new TextEncoder().encode(u)].map((b) => b.toString(16)).join("").padEnd(64, "0");
for (const u of T.staff_users) T.sessions.push({ token_hash: await U.sha(tok(u.username)), username: u.username, staff_users: u, remember: true, last_seen: iso() });
const J = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
const PK: Record<string, string[]> = { app_settings: ["key"], automation_runs: ["rule_id", "school_key", "ref"], activities: ["email_message_id"], workshops: ["id"] };
function rest(u: URL, m: string, body: any, prefer: string) {
  const t = u.pathname.split("/").pop()!, rows = T[t] = T[t] || [];
  const hit = (r: any) => [...u.searchParams].every(([k, v]) => { if (["select", "order", "limit", "offset", "on_conflict", "columns"].includes(k)) return true; const i = v.indexOf("."), op = v.slice(0, i), x = v.slice(i + 1), c = r[k] == null ? "" : String(r[k]);
    if (op === "eq") return c === x; if (op === "neq") return c !== x; if (op === "in") return x.slice(1, -1).split(",").map((y) => y.replace(/"/g, "")).includes(c); if (op === "lt") return !!c && c < x; if (op === "is") return c === ""; return true; });
  if (m === "GET") { let l = rows.filter(hit).map((r) => structuredClone(r)); const o = (u.searchParams.get("order") || "").split(".")[0], desc = /\.desc/.test(u.searchParams.get("order") || ""); if (o) l.sort((a, b) => (a[o] < b[o] ? -1 : a[o] > b[o] ? 1 : 0) * (desc ? -1 : 1));
    const f = Number(u.searchParams.get("offset")) || 0; return J(l.slice(f, f + (Number(u.searchParams.get("limit")) || 1000))); }
  if (m === "POST") return J((Array.isArray(body) ? body : [body]).map((b) => { const pk = PK[t], old = pk && pk.every((k) => b[k] != null) && rows.find((r) => pk.every((k) => r[k] === b[k])); if (old) return /ignore-duplicates/.test(prefer) ? null : Object.assign(old, b); const n = { id: crypto.randomUUID(), created_at: iso(), updated_at: iso(), at: iso(), happened_at: iso(), ...(t === "automation_runs" ? { ok: true } : t === "schools" ? { custom: {} } : t === "school_emails" ? { version: 1, note: "", error: "" } : {}), ...b }; rows.push(n); return { ...n }; }).filter(Boolean), 201);
  if (m === "PATCH") { const h = rows.filter(hit); h.forEach((r) => Object.assign(r, body)); return J(h); }
  if (m === "DELETE") { const h = rows.filter(hit); T[t] = rows.filter((r) => !h.includes(r)); return J(h); } return J([]);
}
const real = globalThis.fetch; let outside = 0;
globalThis.fetch = async (i: any, init: any = {}) => { const rq = i instanceof Request ? i : new Request(i, init), u = new URL(rq.url);
  if (u.host === "db.test") { const t = await rq.text(); return rest(u, rq.method, t ? JSON.parse(t) : null, rq.headers.get("prefer") || ""); } if (/googleapis|resend/.test(u.host)) { outside++; return J({ items: [], files: [], messages: [] }); } return real(i, init); };
let handler: any; const realServe = Deno.serve; (Deno as any).serve = (h: any) => { handler = h; return {}; }; await import("../functions/api/index.ts"); (Deno as any).serve = realServe;
if (Deno.args[0] === "serve") { realServe({ port: 8792 }, handler); await new Promise(() => {}); }
let fails = 0; const ok = (c: unknown, m: string) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fails++; };
const call = async (who: string, action: string, b: any = {}) => await (await handler(new Request("http://x", { method: "POST", body: JSON.stringify({ action, token: tok(who), ...b }) }))).json();
const school = (k: string) => T.schools.find((x) => x.key === k)!, acts = (k: string) => T.activities.filter((x) => x.owner_key === k);
let c = await call("boss", "customGet"); const save = async (part: string, value: any, more: any = {}) => { const r = await call("boss", "customSave", { part, value, version: c.version, ...more }); if (r.ok) c = r; return r; };

// who can do what
for (const a of ["customGet", "customSave", "autoCheck"]) ok(!(await call("vig", a, { part: "fields", value: [], version: 0 })).ok, a + ": refused for a sales manager");
ok(!(await call("intern", "saveSchoolFields", { key: "s1", custom: {} })).ok, "saving fields: refused without Schools");
ok(c.layout.blocks.map((b: any) => b.id).join() === "stats,follow,g_details,activity,workshops,contacts,documents,children,notes", "layout starts as the page looks today");
let r = await call("vig", "schools"); ok(r.schools.length === 4 && r.custom.fields.length === 0 && !("autos" in r.custom), "sales sees fields and layout, never the rules");

// fields
const F = [{ id: "f_board", label: "School board", type: "pick", options: ["CBSE", "ICSE"] }, { id: "f_kids", label: "Children", type: "number" }, { id: "f_value", label: "Proposal value", type: "money" }, { id: "f_pilot", label: "Pilot start", type: "date" }, { id: "f_couns", label: "Has counsellor", type: "yesno" }, { id: "f_need", label: "Interests", type: "multi", options: ["Talk", "Workshop"] }, { id: "f_site", label: "Website", type: "link" }];
ok((await save("fields", F)).ok && c.layout.blocks.find((b: any) => b.id === "g_details").fields.length === 7, "fields saved and placed on the page");
ok(!(await save("fields", [...F, { id: "f_dupe", label: "children", type: "text" }])).ok && !(await save("fields", [...F, { id: "f_one1", label: "One", type: "pick", options: ["a"] }])).ok && !(await save("fields", F.slice(1))).ok, "same name, too few choices, or a field missing: refused");
await save("fields", F.map((f) => f.id === "f_kids" ? { ...f, type: "text" } : f)); ok(c.fields[1].type === "number", "a field's type can't change");
ok((await call("boss", "customSave", { part: "fields", value: F, version: 0 })).code === "STALE", "an old copy can't overwrite newer changes");
const good = { f_board: "CBSE", f_kids: "1,250", f_value: "₹45,000", f_pilot: "2027-02-01", f_couns: "no", f_need: ["Talk"], f_site: "https://oaks.test" };
ok((await call("vig", "saveSchoolFields", { key: "s1", custom: good })).ok && JSON.stringify(school("s1").custom) === JSON.stringify({ f_board: "CBSE", f_kids: 1250, f_value: 45000, f_pilot: "2027-02-01", f_couns: false, f_need: ["Talk"], f_site: "https://oaks.test" }), "values saved in the right shape");
for (const [k, v] of [["f_board", "IB"], ["f_kids", "many"], ["f_value", "-5"], ["f_pilot", "2027-02-31"], ["f_couns", "maybe"], ["f_need", ["Song"]], ["f_site", "javascript:alert(1)"]] as any) ok(!(await call("vig", "saveSchoolFields", { key: "s1", custom: { [k]: v } })).ok, k + ": bad value refused");
await call("vig", "saveSchoolFields", { key: "s1", custom: { f_kids: "", f_zzzz: "x" } }); ok(!("f_kids" in school("s1").custom) && !("f_zzzz" in school("s1").custom) && school("s1").custom.f_board === "CBSE", "emptying one field leaves the others; unknown fields ignored");
await save("fields", c.fields.map((f: any) => f.id === "f_board" ? { ...f, required: true } : f));
ok(/School board/.test((await call("vig", "saveSchool", { name: "New One", custom: {} })).message) && (await call("vig", "saveSchool", { name: "New One", custom: { f_board: "ICSE" } })).ok, "a needed field is asked for in the form");
ok((await call("vig", "schoolFollow", { key: "s2", followNote: "x" })).ok, "…but doesn't block follow-ups");
await save("fields", c.fields.map((f: any) => f.id === "f_site" ? { ...f, off: true } : f)); r = await call("vig", "school", { key: "s1" }); ok(!r.custom.fields.some((f: any) => f.id === "f_site") && school("s1").custom.f_site, "a removed field disappears, its value is kept");
await call("vig", "saveSchool", { key: "s1", name: "Little Oaks", type: "Preschool", city: "Jayanagar", contacts: school("s1").contacts, notes: "n", custom: { f_board: "ICSE" } }); ok(school("s1").custom.f_site && school("s1").custom.f_board === "ICSE" && school("s1").custom.f_value === 45000, "saving the form keeps removed and other values");

// layout
r = await save("layout", { blocks: [{ id: "notes" }, { id: "evil" }, { id: "g_deal", title: "Deal", fields: ["f_value", "f_value", "f_nope"] }, { id: "stats", hidden: true }], card: ["f_board", "f_value", "f_kids", "f_need"] });
ok(c.layout.blocks[0].id === "notes" && !c.layout.blocks.some((b: any) => b.id === "evil") && c.layout.blocks.find((b: any) => b.id === "stats").hidden && c.layout.blocks.filter((b: any) => !b.fields).length === 8 && c.layout.card.length === 3, "layout: order and hiding kept, unknown parts dropped, nothing lost");
ok(c.layout.blocks.find((b: any) => b.id === "g_deal").fields[0] === "f_value" && new Set(c.layout.blocks.flatMap((b: any) => b.fields || [])).size === 6, "every field appears once");

// automations: saving
const rule = (o: any) => ({ name: "R" + Math.random(), on: true, when: { on: "added" }, only: [], then: [{ do: "note", text: "Hi" }], ...o });
for (const [o, m] of [[{ then: [] }, "no steps"], [{ when: { on: "boom" } }, "unknown trigger"], [{ when: { on: "overdue", days: "" } }, "no number of days"], [{ when: { on: "date", field: "f_board", days: 1 } }, "date rule on a non-date field"], [{ then: [{ do: "task", text: "Call {phone}", days: 1 }] }, "unknown placeholder"], [{ then: [{ do: "status", status: "Won" }] }, "unknown stage"], [{ then: [{ do: "email", subject: "x", body: "Dear {contact}, meet on [DATE] please" }] }, "unfilled gap in an email"], [{ then: [{ do: "field", field: "f_kids", value: "abc" }] }, "wrong value for a field"], [{ then: [{ do: "tell", who: "everyone", text: "x" }] }, "unknown person"]] as any) ok(!(await save("rule", rule(o))).ok, "rule refused: " + m);
ok((await save("rule", rule({ name: "Interested", when: { on: "activity", type: "call", outcome: "Interested" }, only: [{ what: "status", is: "is", value: "Lead" }], then: [{ do: "status", status: "In talks" }, { do: "task", text: "Send the proposal to {school}", days: 1 }, { do: "field", field: "f_need", value: "Workshop" }] }))).ok, "rule saved");
await save("rule", rule({ name: "Meeting", when: { on: "status", status: "In talks" }, then: [{ do: "task", text: "Fix a meeting with {contact}", days: 2 }] }));
ok(/Interested/.test((await save("fields", c.fields.map((f: any) => f.id === "f_need" ? { ...f, off: true } : f))).message), "a field used by a rule can't be removed");

// automations: running
await call("vig", "saveActivity", { ownerType: "school", key: "s1", type: "call", subject: "Rang", outcome: "No answer" }); ok(acts("s1").length === 1 && school("s1").status === "Lead", "no match: nothing happens");
r = await call("vig", "saveActivity", { ownerType: "school", key: "s1", type: "call", subject: "Spoke", outcome: "Interested" }); const task = acts("s1").find((x) => x.type === "task");
ok(school("s1").status === "In talks" && task.subject === "Send the proposal to Little Oaks" && task.due_date === day(1) && task.created_by === "vig" && school("s1").custom.f_need[0] === "Workshop" && school("s1").follow_up === day(1), "call logged as Interested: moved, task made, field filled");
ok(r.activities.some((a: any) => a.source === "auto"), "the new task shows straight away"); ok(!acts("s1").some((x) => /Fix a meeting/.test(x.subject)), "one rule never starts another");
await call("vig", "schoolFollow", { key: "s2", status: "In talks" }); ok(acts("s2").some((x) => x.subject === "Fix a meeting with Sir / Madam"), "moving a card runs the rule");
await call("vig", "schoolFollow", { key: "s2", status: "In talks" }); ok(acts("s2").length === 1, "no change of stage: doesn't run again");
ok((await call("vig", "deleteActivity", { id: acts("s2")[0].id })).ok, "a task made by a rule can be deleted by the person it is for");
await save("rule", rule({ name: "Thanks", when: { on: "workshop", status: "Held" }, then: [{ do: "email", subject: "Thank you from Samhithe", body: "Dear {contact},\n\nThank you for having us at {school}.\n\nNidhi" }] }));
r = await call("vig", "saveWorkshop", { school: "s1", date: day(0), title: "Talk", status: "Held" }); const em = T.school_emails[0];
ok(em && em.status === "pending" && em.to_email === "priya@oaks.test" && /^Dear Mrs\. Priya,/.test(em.body) && /Little Oaks/.test(em.body) && em.created_by === "vig", "email prepared, names filled in, waiting for approval"); ok(outside === 0, "nothing was sent");
await call("vig", "saveWorkshop", { school: "s1", date: day(0), title: "Talk 2", status: "Held" }); ok(T.school_emails.length === 1, "the same email isn't prepared twice while one waits");
await call("vig", "saveWorkshop", { school: "s2", date: day(0), title: "Talk", status: "Held" }); ok(T.school_emails.length === 1 && T.automation_runs.some((x) => /no email address/.test(x.result)), "no address saved: said so in the log");
await save("rule", rule({ name: "Broken", when: { on: "added" }, then: [{ do: "tell", who: "@boss", text: "New: {school}" }] })); await call("vig", "saveSchool", { name: "Brand New", custom: { f_board: "CBSE" } }); ok(T.automation_runs.some((x) => x.rule_name === "Broken" && /nobody has notifications/.test(x.result)), "undelivered notification is written in the log");

// automations: every morning
school("s2").follow_up = day(-5); school("s2").status = "Lead"; T.activities = []; const late = rule({ name: "Late", when: { on: "overdue", days: 3 }, then: [{ do: "note", text: "Late" }] });
r = await call("boss", "autoCheck", { rule: late }); ok(r.count === 1 && r.names[0] === "Green Leaf School", "says how many schools it fits before switching on (not Past ones)");
await save("rule", late); await save("rule", rule({ name: "Quiet", when: { on: "quiet", days: 14 }, only: [{ what: "type", is: "has", value: "preschool" }], then: [{ do: "note", text: "Quiet" }] })); await save("rule", rule({ name: "Pilot", when: { on: "date", field: "f_pilot", days: -7 }, then: [{ do: "note", text: "Pilot" }] })); school("s4").custom = { f_pilot: day(7) }; school("s1").custom.f_pilot = day(9);
ok(!(await call("x", "autoTick", { key: "wrong" })).ok, "the morning run needs its key"); const tick = () => call("x", "autoTick", { key: "tickkey" }); await Promise.all([tick(), tick()]);
const notes = (t: string) => T.activities.filter((x) => x.subject === t).map((x) => x.owner_key).join(); ok(notes("Late") === "s2", "overdue: once, for the right school, even with two runs at once"); ok(notes("Quiet") === "s1", "quiet: counted from the day it was added, new schools left alone"); ok(notes("Pilot") === "s4", "7 days before a date: the right school only");
await tick(); ok(notes("Late") === "s2", "the next morning it doesn't repeat"); school("s2").follow_up = day(-4); await tick(); ok(notes("Late") === "s2,s2", "…until the follow-up date changes");
ok((await call("boss", "autoCheck", { rule: c.autos.find((a: any) => a.name === "Late") })).count === 0, "schools already handled aren't counted");
const off = c.autos.find((a: any) => a.name === "Meeting"); await save("rule", { ...off, on: false }); T.activities = []; await call("vig", "schoolFollow", { key: "s2", status: "In talks" }); ok(!T.activities.length, "switched off: does nothing");
await save("ruleDelete", off.id); ok(!c.autos.some((a: any) => a.id === off.id) && c.runs.length > 5, "rule deleted, history kept");
console.log(fails ? fails + " FAILED" : "all passed"); Deno.exit(fails ? 1 : 0);
