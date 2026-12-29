// Tools Claude can use through the Samhithe connector. Same data and rules as the admin; every call is audited.
// "need" lists the permissions that allow a tool (any one is enough; [] = everyone). A tool without "need" is for admins only: that is every client tool.
import { db, q, audit, Ctx, publicBooking, famGet, aliasesOf, clientFor, stageOf, clientView, saveClientRow, notesFor, addNoteRow, templates, todayIST, enquiries } from "../api/core.ts";
import * as U from "../api/util.ts";
import * as G from "../api/gwork.ts";
import { GoogleNotConnected } from "../_shared/gapi.ts";
import * as O from "../api/outreach.ts";
import * as C from "../api/custom.ts";
import type { Sess } from "./oauth.ts";

type Tool = { name: string, title: string, description: string, inputSchema: any, write?: boolean, need?: [string, "view" | "edit"][], run: (a: any, s: Sess) => Promise<any> };

const str = (d: string) => ({ type: "string", description: d });
const obj = (props: Record<string, any>, required: string[] = []) => ({ type: "object", properties: props, required, additionalProperties: false });
const can = (s: Sess, mod: string, lvl: "view" | "edit") => { if (s.role === "admin") return true; const p = (s.perms || {})[mod]; return lvl === "view" ? p === "view" || p === "edit" : p === "edit"; };
const allowed = (t: Tool, s: Sess) => s.role === "admin" || (!!t.need && (!t.need.length || t.need.some((n) => can(s, n[0], n[1]))));
class UserError extends Error {}
const need = (v: unknown, msg: string) => { if (!v) throw new UserError(msg); return v; };
const DAY = 86400000;

function famSummary(f: any, c: any) {
  return { key: f.key, children: f.children, parents: f.parents, emails: f.emails, phones: f.phones, stage: stageOf(f, c),
    nextSession: f.next || "", lastSession: f.last || "", school: c ? c.school : "", tags: c ? c.tags : [], followUp: c ? c.followUp : "", followUpNote: c ? c.followNote : "" };
}
async function getFam(ctx: Ctx, key: unknown) {
  const fam = await ctx.families(), f = famGet(fam, key);
  if (!f) throw new UserError("No client with key " + JSON.stringify(String(key || "")) + ". Use search_clients to find the key.");
  return { fam, f };
}
async function getSchool(ctx: Ctx, key: unknown) {
  const sc = (await ctx.schools()).filter((x: any) => x.key === String(key || ""))[0];
  if (!sc) throw new UserError("No school with key " + JSON.stringify(String(key || "")) + ". Use list_schools to find the key.");
  return sc;
}
const dateOrBlank = (v: unknown) => {
  const s = String(v ?? "").trim(); if (!s) return null;
  const d = U.ymdOk(s); if (!d) throw new UserError("Dates must be YYYY-MM-DD (or empty to clear)."); return d;
};

export const TOOLS: Tool[] = [
  {
    name: "search_clients", title: "Search clients",
    description: "Find Samhithe client families by child or parent name, email, phone, school or tag. Leave query empty to list the most recently active families. Returns each family's key (needed by other tools), stage and next/last session.",
    inputSchema: obj({ query: str("Words to match, e.g. a child's first name. Empty lists recent families."), limit: { type: "integer", minimum: 1, maximum: 100, description: "Default 20." } }),
    run: async (a, s) => {
      const ctx = new Ctx(s), fam = await ctx.families(), clients = await ctx.clients(), words = U.norm(a.query || "").split(" ").filter(Boolean);
      const p = U.phoneKey(a.query || "");
      let list = fam.list.map((f: any) => ({ f, c: clientFor(clients, f) })).filter(({ f, c }: any) => {
        if (!words.length) return true;
        const hay = U.norm([f.children.join(" "), f.parents.join(" "), f.emails.join(" "), f.phones.join(" "), c ? c.school + " " + c.tags.join(" ") : ""].join(" "));
        return words.every((w) => hay.includes(w)) || (p.length >= 6 && f.phones.some((x: string) => U.phoneKey(x).includes(p)));
      });
      list.sort((x: any, y: any) => ((y.f.next || y.f.last || "") > (x.f.next || x.f.last || "") ? 1 : -1));
      list = list.slice(0, Math.min(100, Number(a.limit) || 20));
      return { count: list.length, clients: list.map(({ f, c }: any) => famSummary(f, c)) };
    },
  },
  {
    name: "get_client", title: "Get client details",
    description: "Full record for one client family: bookings, intake form answers, notes, CRM fields (stage, follow-up, school, tags), linked Gemini session transcripts (titles and ids) and Drive files.",
    inputSchema: obj({ key: str("Family key from search_clients.") }, ["key"]),
    run: async (a, s) => {
      const ctx = new Ctx(s), { fam, f } = await getFam(ctx, a.key), bk = await ctx.bookings();
      const famTr = (await ctx.tIndex().catch(() => [])).filter((t: any) => t.fam === f.key);
      const c = clientFor(await ctx.clients(), f);
      let files: any = null;
      try { files = await G.ownerFiles(ctx, f.key, c); } catch (_) { files = null; }
      if (!files) files = (await ctx.files()).filter((x: any) => x.owner === f.key && !x.status).map((m: any) => ({ id: m.id, title: m.title, cat: m.cat, session: m.session, at: m.at, url: "https://drive.google.com/open?id=" + m.id }));
      return {
        client: famSummary(f, c), crm: clientView(c, f, famTr.map((t: any) => t.when).sort().pop() || ""),
        bookings: bk.filter((x: any) => x.fam === f.key).map(publicBooking),
        intakeForms: (await ctx.intake()).filter((x: any) => f.intakes.indexOf(x.row) >= 0),
        notes: await notesFor(f.key, aliasesOf(fam, f.key)),
        transcripts: famTr.map((t: any) => ({ id: t.id, title: t.title, meeting: t.meeting, when: t.when, url: t.url })),
        files: (files || []).map((x: any) => ({ id: x.id, title: x.title, category: x.cat, session: x.session, at: x.at, url: x.url })),
      };
    },
  },
  {
    name: "list_upcoming_sessions", title: "Upcoming sessions",
    description: "Booked sessions from now until the given number of days ahead (default 7), soonest first, with child, parent, time (India), Meet link and payment status.",
    inputSchema: obj({ days: { type: "integer", minimum: 1, maximum: 90, description: "How many days ahead. Default 7." } }),
    run: async (a, s) => {
      const ctx = new Ctx(s), bk = await ctx.bookings(); await ctx.families();
      const now = new Date().toISOString(), until = new Date(Date.now() + (Number(a.days) || 7) * DAY).toISOString();
      const list = bk.filter((x: any) => x.state !== "Cancelled" && x.end >= now && x.start <= until).sort((x: any, y: any) => x.start < y.start ? -1 : 1);
      return { from: now, until, sessions: list.map((x: any) => ({ bookingId: x.row, familyKey: x.fam, child: x.child, age: x.age, parent: x.parent, start: x.start, end: x.end,
        whenIndia: U.fmt(x.start, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }), meet: x.meet, payment: x.status })) };
    },
  },
  {
    name: "list_follow_ups", title: "Follow-ups due", need: [["schools", "view"]],
    description: "Follow-ups due (schools; for admins also clients) on or before a date (default today, India time), including overdue ones. Closed clients are skipped.",
    inputSchema: obj({ due_by: str("YYYY-MM-DD. Default today.") }),
    run: async (a, s) => {
      const ctx = new Ctx(s), by = dateOrBlank(a.due_by) || todayIST(), admin = s.role === "admin", fam = admin ? await ctx.families() : { list: [] as any[] }, clients = admin ? await ctx.clients() : [];
      const cl = fam.list.map((f: any) => ({ f, c: clientFor(clients, f) })).filter(({ f, c }: any) => c && c.followUp && c.followUp <= by && stageOf(f, c) !== "Closed")
        .map(({ f, c }: any) => ({ type: "client", key: f.key, name: (f.children.join(", ") || "—") + " · " + (f.parents.join(", ") || ""), due: c.followUp, note: c.followNote, overdue: c.followUp < todayIST() }));
      const sc = (await ctx.schools()).filter((x: any) => x.followUp && x.followUp <= by)
        .map((x: any) => ({ type: "school", key: x.key, name: x.name, due: x.followUp, note: x.followNote, status: x.status, overdue: x.followUp < todayIST() }));
      const all = [...cl, ...sc].sort((x, y) => x.due < y.due ? -1 : 1);
      return { dueBy: by, count: all.length, followUps: all };
    },
  },
  {
    name: "get_transcript", title: "Read a session transcript",
    description: "Text of a Gemini notes/transcript document from Google Drive (use ids from get_client). Needs Google connected in the Samhithe admin.",
    inputSchema: obj({ doc_id: str("Google Doc id of the transcript.") }, ["doc_id"]),
    run: async (a, s) => {
      need(a.doc_id, "Give the transcript's doc_id.");
      try {
        const r = await G.transcript({ id: String(a.doc_id) }, s);
        if (!r.ok) throw new UserError(r.message || "Transcript not found.");
        return { transcript: { id: r.transcript.id, title: r.transcript.title, meeting: r.transcript.meeting, when: r.transcript.when, familyKey: r.transcript.fam || "" },
          tabs: (r.tabs || []).map((t: any) => ({ title: t.title, text: String(t.text || "").slice(0, 60000) })) };
      } catch (e) {
        if (e instanceof GoogleNotConnected) throw new UserError("Google isn't connected to the Samhithe admin yet, so transcripts can't be read. An admin can connect it under Users & roles.");
        throw e;
      }
    },
  },
  {
    name: "add_note", title: "Add a client note", write: true,
    description: "Adds a dated note to a client family's record (visible in the admin). Use for session observations or reminders; keep it factual.",
    inputSchema: obj({ key: str("Family key."), text: str("The note (up to 4000 characters)."), booking_id: { type: "integer", description: "Optional booking this note is about." } }, ["key", "text"]),
    run: async (a, s) => {
      const ctx = new Ctx(s), { fam, f } = await getFam(ctx, a.key), text = String(need(String(a.text || "").trim(), "Please give the note text.")).slice(0, 4000);
      await addNoteRow(f.key, a.booking_id ? Number(a.booking_id) : null, s.u, text);
      return { saved: true, key: f.key, notes: (await notesFor(f.key, aliasesOf(fam, f.key))).slice(0, 5) };
    },
  },
  {
    name: "set_follow_up", title: "Set a client follow-up", write: true,
    description: "Sets (or clears, with an empty date) the follow-up date and note on a client family.",
    inputSchema: obj({ key: str("Family key."), date: str("YYYY-MM-DD, or empty to clear."), note: str("What to follow up about.") }, ["key", "date"]),
    run: async (a, s) => {
      const ctx = new Ctx(s), { f } = await getFam(ctx, a.key), d = dateOrBlank(a.date);
      const c = await saveClientRow(ctx, f, { follow_up: d, follow_up_note: String(a.note || "").slice(0, 300) });
      return { saved: true, key: f.key, crm: clientView(c, f) };
    },
  },
  {
    name: "set_stage", title: "Set a client's stage", write: true,
    description: "Moves a client family to a pipeline stage: " + U.STAGES.join(", ") + ".",
    inputSchema: obj({ key: str("Family key."), stage: { type: "string", enum: U.STAGES } }, ["key", "stage"]),
    run: async (a, s) => {
      if (!U.STAGES.includes(a.stage)) throw new UserError("Stage must be one of: " + U.STAGES.join(", "));
      const ctx = new Ctx(s), { f } = await getFam(ctx, a.key), c = await saveClientRow(ctx, f, { stage: a.stage });
      return { saved: true, key: f.key, crm: clientView(c, f) };
    },
  },
  {
    name: "list_schools", title: "List schools", need: [["schools", "view"]],
    description: "Schools in the sales pipeline, optionally filtered by status (" + U.SCHOOL_STATUSES.join(", ") + ") or a name/area search.",
    inputSchema: obj({ status: { type: "string", enum: U.SCHOOL_STATUSES }, query: str("Words to match in name, type or area.") }),
    run: async (a, s) => {
      const words = U.norm(a.query || "").split(" ").filter(Boolean);
      const list = (await new Ctx(s).schools()).filter((x: any) => (!a.status || x.status === a.status) && words.every((w) => U.norm(x.name + " " + x.type + " " + x.city).includes(w)));
      return { count: list.length, schools: list.map((x: any) => ({ key: x.key, name: x.name, type: x.type, area: x.city, status: x.status, followUp: x.followUp, followUpNote: x.followNote })) };
    },
  },
  {
    name: "get_school", title: "Get school details", need: [["schools", "view"]],
    description: "One school's record: contacts, status, notes, follow-up, workshops and linked client families.",
    inputSchema: obj({ key: str("School key from list_schools.") }, ["key"]),
    run: async (a, s) => {
      const ctx = new Ctx(s), sc = await getSchool(ctx, a.key), o: any = { ...sc }; delete o.folders; delete o.custom;
      const extra: any = {}; for (const f of (await C.forPages()).fields) if (sc.custom[f.id] !== undefined) extra[f.label] = sc.custom[f.id]; if (Object.keys(extra).length) o.details = extra;
      const workshops = (await ctx.workshops()).filter((w: any) => w.school === sc.key);
      if (s.role !== "admin") return { school: o, workshops };
      const fam = await ctx.families(), n = U.norm(sc.name);
      const kids = (await ctx.clients()).filter((c: any) => c.school && U.norm(c.school) === n).map((c: any) => { const f = famGet(fam, c.key); return f ? { key: f.key, name: (f.children[0] || "") + " · " + (f.parents[0] || "") } : null; }).filter(Boolean);
      return { school: o, workshops, linkedClients: kids };
    },
  },
  {
    name: "add_school_note", title: "Add a school note", need: [["schools", "edit"]], write: true,
    description: "Adds a dated line to the top of a school's notes.",
    inputSchema: obj({ key: str("School key."), text: str("The note.") }, ["key", "text"]),
    run: async (a, s) => {
      const ctx = new Ctx(s), sc = await getSchool(ctx, a.key), text = String(need(String(a.text || "").trim(), "Please give the note text.")).slice(0, 1000);
      const notes = (U.fmt(new Date(), { day: "numeric", month: "short", year: "numeric" }) + " – " + text + "\n" + (sc.notes || "")).slice(0, 2000);
      await q(db.from("schools").update({ notes }).eq("key", sc.key));
      return { saved: true, key: sc.key, notes };
    },
  },
  {
    name: "set_school_follow_up", title: "Set a school follow-up", need: [["schools", "edit"]], write: true,
    description: "Sets (or clears) a school's follow-up date and note, and optionally its status.",
    inputSchema: obj({ key: str("School key."), date: str("YYYY-MM-DD, or empty to clear."), note: str("What to follow up about."), status: { type: "string", enum: U.SCHOOL_STATUSES } }, ["key", "date"]),
    run: async (a, s) => {
      const ctx = new Ctx(s), sc = await getSchool(ctx, a.key), row: any = { follow_up: dateOrBlank(a.date), follow_up_note: String(a.note || "").slice(0, 300) };
      if (a.status) { if (!U.SCHOOL_STATUSES.includes(a.status)) throw new UserError("Unknown status."); row.status = a.status; }
      await q(db.from("schools").update(row).eq("key", sc.key));
      if (row.status && row.status !== sc.status) await C.fire([{ on: "status", status: row.status }], sc.key, { u: s.u });
      return { saved: true, key: sc.key, followUp: row.follow_up || "", note: row.follow_up_note, status: row.status || sc.status };
    },
  },
  {
    name: "draft_email", title: "Draft an email from a template",
    description: "Fills one of Samhithe's email templates for a booking or client family and returns the subject and body. It does NOT send anything. Template keys: confirm, payment_ok, reminder, payment_issue, rescheduled, cancelled (and any custom ones).",
    inputSchema: obj({ template_key: str("Template key."), booking_id: { type: "integer", description: "Booking to fill from." }, client_key: str("Family key; uses its next (or latest) booking."), reason: str("Optional text for {reason}.") }, ["template_key"]),
    run: async (a, s) => {
      const t = (await templates()).filter((x) => x.key === String(a.template_key || ""))[0];
      if (!t) throw new UserError("Unknown template. Available: " + (await templates()).map((x) => x.key).join(", "));
      const ctx = new Ctx(s), bk = await ctx.bookings(); await ctx.families();
      let b: any = null;
      if (a.booking_id) b = bk.filter((x: any) => x.row === Number(a.booking_id))[0] || null;
      else if (a.client_key) {
        const { f } = await getFam(ctx, a.client_key), mine = bk.filter((x: any) => x.fam === f.key && x.state !== "Cancelled").sort((x: any, y: any) => x.start < y.start ? -1 : 1);
        const now = new Date().toISOString();
        b = mine.filter((x: any) => x.start >= now)[0] || mine[mine.length - 1] || { parent: f.parents[0] || "", child: f.children[0] || "", email: f.emails[0] || "", start: "", meet: "" };
      } else throw new UserError("Give booking_id or client_key.");
      if (!b) throw new UserError("Booking not found.");
      const extra = { reason: String(a.reason || "") };
      return { to: b.email || "", subject: U.fill(t.subject, b, extra), body: U.fill(t.body, b, extra), note: "Draft only – nothing was sent." };
    },
  },
  {
    name: "check_connection", title: "Check the Samhithe connection", need: [],
    description: "Says who is connected to Samhithe and what they can do here. Use when the person asks to test the connection or asks what you can help with.",
    inputSchema: obj({}),
    run: async (_a, s) => ({ connected: true, name: s.name, role: s.role, canUse: TOOLS.filter((t) => allowed(t, s)).map((t) => t.title) }),
  },
  {
    name: "send_to_samhithe", title: "Send the text to the waiting Samhithe form", write: true, need: [["schools", "edit"], ["create", "edit"]],
    description: "Delivers finished text to the form that is waiting in the Samhithe admin. Use only when the person's message has a 12-character Samhithe request code. Send exactly the reply format they asked for. Nothing is emailed or posted; the person reads it first.",
    inputSchema: obj({ code: str("The request code from the person's message."), text: str("The complete finished text, in the requested format.") }, ["code", "text"]),
    run: async (a, s) => {
      const code = String(a.code || "").trim().toLowerCase(), text = String(a.text || "").trim();
      if (text.length < 20) throw new UserError("Please send the complete text."); if (text.length > 20000) throw new UserError("That text is too long.");
      const r = await q<any[]>(db.from("ai_requests").update({ answer: text, answered_at: new Date().toISOString() }).eq("id", code).eq("username", s.u).gt("created_at", new Date(Date.now() - 3 * 3600000).toISOString()).select("id"));
      if (!r.length) throw new UserError("No form is waiting for that code. Give the person the text in the chat so they can paste it.");
      return { delivered: true, next: "The text is now in the person's Samhithe screen, for them to read and check." };
    },
  },
  {
    name: "save_school_email_draft", title: "Save a school email draft", write: true, need: [["schools", "edit"]],
    description: "Saves an email to a school as a draft in Sales > Emails. It is never sent from here: the person reviews it, submits it, and Nidhi or an admin approves it. Use get_school first for the contact's email address. Use only facts you were given; no invented names, dates, prices or results; at most 150 words; sign off as Nidhi Rao, Child Psychologist, Samhithe – Child and Family Wellness.",
    inputSchema: obj({ school_key: str("School key."), to: str("Email address, one saved in the school's contacts."), subject: str("Subject, under 60 characters."), body: str("The whole email as plain text.") }, ["school_key", "to", "subject", "body"]),
    run: async (a, s) => {
      const r: any = await O.emailSave({ school: a.school_key, to: a.to, subject: a.subject, body: a.body, context: "Written with Claude", submit: false }, s);
      if (!r.ok) throw new UserError(r.message || "The draft could not be saved."); return { saved: true, draftId: r.email.id, status: "draft", next: "It is in Sales > Emails in the Samhithe admin, to be checked and sent for approval." };
    },
  },
  {
    name: "list_enquiries", title: "School enquiries", need: [["enquiries", "view"]],
    description: "Enquiries that schools sent through the website, newest first.",
    inputSchema: obj({ limit: { type: "integer", minimum: 1, maximum: 50, description: "Default 20." } }),
    run: async (a) => { const l = await enquiries(); return { enquiries: l.slice().reverse().slice(0, Math.min(50, Number(a.limit) || 20)) }; },
  },
  {
    name: "list_content_calendar", title: "Content calendar", need: [["calendar", "view"]],
    description: "Planned social media posts between two dates (default: the next 14 days).",
    inputSchema: obj({ from: str("YYYY-MM-DD. Default today."), to: str("YYYY-MM-DD.") }),
    run: async (a) => {
      const from = dateOrBlank(a.from) || todayIST(), to = dateOrBlank(a.to) || new Date(new Date(from + "T00:00:00Z").getTime() + 14 * DAY).toISOString().slice(0, 10);
      const r = await q<any[]>(db.from("content_calendar").select("date,channel,audience,format,topic,theme,status").gte("date", from).lte("date", to).order("date").limit(200)); return { from, to, posts: r };
    },
  },
  {
    name: "add_post_idea", title: "Add a post idea", write: true, need: [["ideas", "edit"], ["create", "edit"]],
    description: "Adds an idea to Marketing > Ideas. No client stories or anything that could identify a family.",
    inputSchema: obj({ idea: str("The idea, in one or two sentences."), audience: { type: "string", enum: U.MKT_AUDIENCES }, notes: str("Optional notes.") }, ["idea"]),
    run: async (a, s) => {
      const seed = String(need(String(a.idea || "").trim(), "Please write the idea.")).slice(0, 1000);
      await q(db.from("marketing_seeds").insert({ id: U.rand().slice(0, 10), seed, source: "Team idea", branch: "", audience: U.MKT_AUDIENCES.includes(a.audience) ? a.audience : "Parents", status: "Idea", nidhi_ok: false, notes: String(a.notes || "").trim().slice(0, 1000), added_by: s.u }));
      return { saved: true, idea: seed };
    },
  },
];

export function toolList(s: Sess) {
  return TOOLS.filter((t) => allowed(t, s)).map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema,
    annotations: { title: t.title, readOnlyHint: !t.write, destructiveHint: false, idempotentHint: !t.write, openWorldHint: false } }));
}

export async function callTool(name: string, args: any, s: Sess) {
  const t = TOOLS.filter((x) => x.name === name)[0];
  if (!t || !allowed(t, s)) return { content: [{ type: "text", text: t ? "This person's role doesn't allow that. Nidhi can change it in Users & roles." : "Unknown tool: " + name }], isError: true };
  const { count } = await db.from("audit_log").select("*", { count: "exact", head: true }).eq("username", s.u).like("action", "mcp:%").gt("at", new Date(Date.now() - 60000).toISOString());
  if ((count || 0) >= 60) return { content: [{ type: "text", text: "That is a lot of requests in one minute. Wait a minute, then go on." }], isError: true };
  const a = args && typeof args === "object" ? args : {};
  try {
    const out = await t.run(a, s);
    const keyish = a.key || a.client_key || a.doc_id || a.booking_id || a.school_key || a.code || a.query || "";
    await audit(s.u, "mcp:" + name, String(keyish).slice(0, 120));
    return { content: [{ type: "text", text: JSON.stringify(out, null, 1) }], structuredContent: out, isError: false };
  } catch (e) {
    const msg = e instanceof UserError ? e.message : "Something went wrong while running " + name + ".";
    if (!(e instanceof UserError)) console.error(e);
    await audit(s.u, "mcp:" + name, "error: " + String((e as Error).message || e).slice(0, 200));
    return { content: [{ type: "text", text: msg }], isError: true };
  }
}
