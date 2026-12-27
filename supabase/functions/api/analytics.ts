// Analytics app: adds up sales, marketing, website, blog and practice for a date range and the period just before it.
// Sends totals only. No client, child or parent names, phone numbers or emails; school names only to people who can open Schools.
import { db, q, Ctx, todayIST, stageOf, clientFor } from "./core.ts";
import * as U from "./util.ts";
import { livePosts } from "../_shared/blog.ts";

const DAY = 86400000, MAX_DAYS = 366;
const add = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);
const span = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY) + 1;
/** All rows of a query, however many (the database hands out 1,000 at a time). */
async function all(make: () => any, order: string[]): Promise<any[]> {
  const out: any[] = [];
  for (let i = 0; i < 40; i++) { let qq = make(); order.forEach((o) => qq = qq.order(o)); const r = await q<any[]>(qq.range(i * 1000, i * 1000 + 999)); out.push(...r); if (r.length < 1000) break; }
  return out;
}
type Range = { from: string; to: string; pf: string; pt: string; n: number };
const inR = (d: string, r: Range) => !!d && d >= r.from && d <= r.to, inP = (d: string, r: Range) => !!d && d >= r.pf && d <= r.pt;
/** Daily numbers for the range, plus this period's and the previous period's total. */
class Series {
  days: number[]; now = 0; prev = 0;
  constructor(private r: Range) { this.days = Array(r.n).fill(0); }
  hit(d: string, n = 1) { if (inR(d, this.r)) { this.days[span(this.r.from, d) - 1] += n; this.now += n; } else if (inP(d, this.r)) this.prev += n; }
  toJSON() { return { days: this.days, now: this.now, prev: this.prev }; }
}
const bump = (o: Record<string, number>, k: string, n = 1) => { o[k] = (o[k] || 0) + n; };
/** "JP Nagar 7th Phase" and "JP Nagar" are the same area on a chart. */
const area = (c: string) => String(c || "").trim().replace(/\s+\d+(st|nd|rd|th)\s+(phase|stage|block|sector).*$/i, "").replace(/\s+new town$/i, "") || "No area";
const kindOf = (t: string) => /^preschool/i.test(t) ? "Preschool" : /^school/i.test(t) ? "School" : t ? "Other" : "Not set";
const TOUCH = ["call", "email", "whatsapp", "meeting", "visit"];

async function sales(ctx: Ctx, r: Range, today: string, s: any, can: any) {
  const [schools, ws, acts, users] = await Promise.all([ctx.schools(), ctx.workshops(),
    all(() => db.from("activities").select("id,owner_key,type,outcome,due_date,done,done_at,created_by,created_at,happened_at").eq("owner_type", "school"), ["id"]),
    q<any[]>(db.from("staff_users").select("username,name"))]);
  const raw = await all(() => db.from("schools").select("key,created_at"), ["key"]);
  const mails = await all(() => db.from("school_emails").select("id,status,sent_at"), ["id"]);
  const names: Record<string, string> = {}; users.forEach((u) => names[u.username] = u.name || u.username);
  const touched = new Set<string>(), touchedNow = new Set<string>(), touchedPrev = new Set<string>();
  const byType: Record<string, Series> = {}, outcomes: Record<string, number> = {}, people: Record<string, number> = {}, activity = new Series(r);
  TOUCH.forEach((t) => byType[t] = new Series(r));
  let tasksOpen = 0, tasksLate = 0; const tasksDone = new Series(r);
  acts.forEach((a: any) => {
    const d = U.ymdIST(a.happened_at || a.created_at);
    if (a.type === "task") { if (!a.done) { tasksOpen++; if (a.due_date && U.ymdStr(a.due_date) < today) tasksLate++; } else if (a.done_at) tasksDone.hit(U.ymdIST(a.done_at)); return; }
    if (!TOUCH.includes(a.type)) return;
    touched.add(a.owner_key); if (inR(d, r)) touchedNow.add(a.owner_key); if (inP(d, r)) touchedPrev.add(a.owner_key);
    byType[a.type].hit(d); activity.hit(d);
    if (inR(d, r)) { if (a.outcome) bump(outcomes, a.outcome); bump(people, a.created_by.includes("@") ? "Nidhi (Gmail)" : names[a.created_by] || a.created_by || "Unknown"); }
  });
  const added = new Series(r); raw.forEach((x: any) => added.hit(U.ymdIST(x.created_at)));
  const stages: Record<string, number> = {}; U.SCHOOL_STATUSES.forEach((x) => stages[x] = 0);
  const areas: Record<string, any> = {}, kinds: Record<string, any> = {}, fu = { late: 0, today: 0, week: 0, later: 0, none: 0 }, week = add(today, 7); let reached = 0;
  const reach = (x: any) => touched.has(x.key) || x.status !== "Lead";
  schools.forEach((x: any) => {
    bump(stages, x.status); const on = reach(x); if (on) reached++;
    for (const [o, k] of [[areas, area(x.city)], [kinds, kindOf(x.type)]] as [any, string][]) { o[k] = o[k] || { name: k, total: 0, reached: 0, won: 0 }; o[k].total++; if (on) o[k].reached++; if (x.status === "Partner") o[k].won++; }
    if (x.status === "Past") return;
    fu[!x.followUp ? "none" : x.followUp < today ? "late" : x.followUp === today ? "today" : x.followUp <= week ? "week" : "later"]++;
  });
  const held = new Series(r), fees = new Series(r), teachers = new Series(r); let unpaid = 0, unpaidN = 0, upcoming = 0;
  ws.forEach((w: any) => {
    if (w.status === "Cancelled") return;
    if (w.date > today || (w.status === "Planned" && w.date === today)) { upcoming++; return; }
    if (w.status === "Planned") return;
    held.hit(w.date); fees.hit(w.date, w.fee); teachers.hit(w.date, w.teachers); if (w.fee && !w.paid) { unpaid += w.fee; unpaidN++; }
  });
  const sent = new Series(r); mails.forEach((m: any) => { if (m.sent_at) sent.hit(U.ymdIST(m.sent_at)); });
  const out: any = { total: schools.length, added, stages, reached, reachedNow: touchedNow.size, reachedPrev: touchedPrev.size, activity, byType, outcomes, people,
    areas: Object.values(areas).sort((a: any, b: any) => b.total - a.total || (a.name < b.name ? -1 : 1)), kinds: Object.values(kinds).sort((a: any, b: any) => b.total - a.total), followUps: fu,
    late: schools.filter((x: any) => x.followUp && x.followUp < today && x.status !== "Past").sort((a: any, b: any) => a.followUp < b.followUp ? -1 : 1).slice(0, 6).map((x: any) => ({ key: x.key, name: x.name, area: x.city, date: x.followUp, note: x.followNote })),
    tasks: { open: tasksOpen, late: tasksLate, done: tasksDone }, workshops: { held, fees, teachers, unpaid, unpaidN, upcoming }, emails: { sent, waiting: mails.filter((m: any) => m.status === "pending").length } };
  if (can(s, "enquiries", "view")) { const e = new Series(r); let open = 0; (await all(() => db.from("school_enquiries").select("id,received_at,status"), ["id"])).forEach((x: any) => { if (x.received_at) e.hit(U.ymdIST(x.received_at)); if ((x.status || "New") === "New") open++; }); out.enquiries = { ...e.toJSON(), open }; }
  if (can(s, "talks", "view")) { const t = new Series(r); let consent = 0, n = 0; (await all(() => db.from("talk_signups").select("id,added_at,consent"), ["id"])).forEach((x: any) => { n++; if (x.consent) consent++; t.hit(U.ymdIST(x.added_at)); }); out.signups = { ...t.toJSON(), total: n, consent }; }
  return out;
}

async function marketing(r: Range, today: string) {
  const [cal, ideas, vids] = await Promise.all([all(() => db.from("content_calendar").select("id,date,campaign,channel,audience,topic,status,live_link"), ["id"]),
    all(() => db.from("marketing_seeds").select("id,status,added_at"), ["id"]), q<any[]>(db.from("app_settings").select("key,value").like("key", "video:%"))]);
  const planned = new Series(r), posted = new Series(r), channels: Record<string, any> = {}, campaigns: Record<string, any> = {}, audiences: Record<string, number> = {}, status: Record<string, number> = {};
  const late: any[] = [], next: any[] = [], soon = add(today, 13); let ahead = 0, last = "";
  cal.forEach((p: any) => {
    const d = p.date ? U.ymdStr(p.date) : ""; if (!d || !p.channel || p.status === "Skipped") return;
    planned.hit(d); if (p.status === "Posted") posted.hit(d);
    if (inR(d, r)) { bump(status, p.status || "Planned"); bump(audiences, p.audience || "Not set");
      for (const [o, k] of [[channels, p.channel], [campaigns, p.campaign || "No campaign"]] as [any, string][]) { o[k] = o[k] || { name: k, planned: 0, posted: 0 }; o[k].planned++; if (p.status === "Posted") o[k].posted++; } }
    const row = { date: d, channel: p.channel, topic: String(p.topic || "").slice(0, 120), status: p.status || "Planned" };
    if (d < today && p.status !== "Posted") late.push(row);
    if (d >= today) { ahead++; if (d > last) last = d; if (d <= soon && p.status !== "Posted") next.push(row); }
  });
  const by = (a: any, b: any) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0, ideaBy: Record<string, number> = {}, ideaNew = new Series(r);
  ideas.forEach((i: any) => { bump(ideaBy, i.status || "Idea"); if (i.added_at) ideaNew.hit(U.ymdIST(i.added_at)); });
  const vPosts = new Series(r); let vUsed = 0, vOk = 0;
  vids.forEach((v: any) => { const x = v.value || {}; if ((x.posts || []).length) vUsed++; if (x.captionOk) vOk++; (x.posts || []).forEach((p: any) => vPosts.hit(p.date)); });
  return { planned, posted, status, channels: Object.values(channels).sort((a: any, b: any) => b.planned - a.planned), campaigns: Object.values(campaigns).sort((a: any, b: any) => b.planned - a.planned), audiences,
    lateN: late.length, late: late.sort(by).slice(-6).reverse(), next: next.sort(by).slice(0, 60), ahead, plannedUntil: last, ideas: { by: ideaBy, added: ideaNew }, videos: { posted: vPosts, used: vUsed, captionsApproved: vOk } };
}

async function website(r: Range) {
  const rows = await all(() => db.from("site_counts").select("*").gte("day", r.pf).lte("day", r.to), ["day", "kind", "page", "label"]);
  const first = await q<any[]>(db.from("site_counts").select("day").order("day").limit(1));
  const visits = new Series(r), views = new Series(r), sources: Record<string, any> = {}, pages: Record<string, any> = {}, sections: Record<string, number> = {}, clicks: Record<string, Series> = {};
  ["whatsapp", "book", "enquiry", "email", "instagram"].forEach((k) => clicks[k] = new Series(r));
  rows.forEach((x: any) => {
    const d = U.ymdStr(x.day), n = Number(x.n), now = inR(d, r), pg = () => pages[x.page] = pages[x.page] || { page: x.page, views: 0, prev: 0, entries: 0, clicks: 0 };
    if (x.kind === "visit") { visits.hit(d, n); const o = sources[x.label] = sources[x.label] || { name: x.label, now: 0, prev: 0 }; o[now ? "now" : "prev"] += n; if (now) pg().entries += n; }
    else if (x.kind === "view") { views.hit(d, n); pg()[now ? "views" : "prev"] += n; }
    else if (x.kind === "click" && clicks[x.label]) { clicks[x.label].hit(d, n); if (now && x.label !== "instagram") pg().clicks += n; }
    else if (x.kind === "section" && now) bump(sections, x.label, n);
  });
  return { since: first.length ? U.ymdStr(first[0].day) : "", visits, views, sources: Object.values(sources).sort((a: any, b: any) => b.now - a.now), pages: Object.values(pages).sort((a: any, b: any) => b.views - a.views), sections, clicks };
}

async function blog(r: Range, today: string) {
  const [rows, first, own, clicks] = await Promise.all([all(() => db.from("blog_views").select("*").gte("day", r.pf).lte("day", r.to), ["slug", "day", "source"]),
    q<any[]>(db.from("blog_views").select("day").order("day").limit(1)), q<any[]>(db.from("blog_posts").select("slug,title,audience,status,publish_on")),
    all(() => db.from("site_counts").select("day,page,label,n,kind").eq("kind", "click").like("page", "/blog/_%").gte("day", r.from).lte("day", r.to), ["day", "page", "label"])]);
  let live: any[] = [], liveError = false; try { live = await livePosts(); } catch (_) { liveError = true; }
  const posts: Record<string, any> = {}, views = new Series(r), sources: Record<string, any> = {}, aud: Record<string, string> = {}, pipeline: Record<string, number> = { idea: 0, draft: 0, review: 0, approved: 0 }; let published = 0, publishedPrev = 0;
  own.forEach((p) => { aud[p.slug] = p.audience; if (p.status in pipeline && !(p.status === "approved" && p.publish_on && U.ymdStr(p.publish_on) <= today)) pipeline[p.status]++; });
  live.forEach((p) => { posts[p.slug] = { slug: p.slug, title: p.title, date: p.date, audience: aud[p.slug] || "Teachers", now: 0, prev: 0, clicks: 0 }; if (inR(p.date, r)) published++; if (inP(p.date, r)) publishedPrev++; });
  rows.forEach((x: any) => {
    const d = U.ymdStr(x.day), n = Number(x.views), now = inR(d, r); views.hit(d, n);
    const s = sources[x.source] = sources[x.source] || { name: x.source, now: 0, prev: 0 }; s[now ? "now" : "prev"] += n;
    if (posts[x.slug]) posts[x.slug][now ? "now" : "prev"] += n;
  });
  clicks.forEach((c: any) => { const m = String(c.page).match(/^\/blog\/([^/]+)\/$/); if (m && posts[m[1]] && c.label !== "instagram") posts[m[1]].clicks += Number(c.n); });
  return { since: first.length ? U.ymdStr(first[0].day) : "", views, sources: Object.values(sources).sort((a: any, b: any) => b.now - a.now), posts: Object.values(posts).sort((a: any, b: any) => b.now - a.now || (a.date < b.date ? 1 : -1)),
    live: live.length, published, publishedPrev, pipeline, liveError };
}

async function practice(ctx: Ctx, r: Range, s: any) {
  const [bk, fam, clients, intake] = await Promise.all([ctx.bookings(), ctx.families(), ctx.clients(), ctx.intake()]), nowIso = new Date().toISOString(), fee = U.CFG.PRICE_INR;
  const booked = new Series(r), held = new Series(r), cancelled = new Series(r), paid = new Series(r), fresh = new Series(r), forms = new Series(r); let upcoming = 0, toVerify = 0;
  const week = Array(7).fill(0), firstSeen: Record<string, string> = {}, count: Record<string, number> = {};
  bk.forEach((b: any) => {
    if (b.bookedAt) booked.hit(U.ymdIST(b.bookedAt));
    const d = U.ymdIST(b.start); if (b.state === "Cancelled") { cancelled.hit(d); return; }
    if (b.end > nowIso) upcoming++; else { held.hit(d); if (inR(d, r)) week[(new Date(d + "T12:00:00Z").getUTCDay() + 6) % 7]++; if (b.fam) bump(count, b.fam); }
    if (b.status === "Verified") paid.hit(U.ymdIST(b.bookedAt || b.start), fee); else if (b.status === "To verify") toVerify++;
    const f = U.ymdIST(b.bookedAt || b.start); if (b.fam && (!firstSeen[b.fam] || f < firstSeen[b.fam])) firstSeen[b.fam] = f;
  });
  Object.values(firstSeen).forEach((d) => fresh.hit(d)); intake.forEach((x: any) => { if (x.at) forms.hit(U.ymdIST(x.at)); });
  const stages: Record<string, number> = {}; U.STAGES.forEach((x) => stages[x] = 0); fam.list.forEach((f: any) => bump(stages, stageOf(f, clientFor(clients, f))));
  const seen = Object.values(count), out: any = { booked, held, cancelled, fresh, forms, upcoming, toVerify, week, stages, clients: fam.list.length, returning: seen.filter((n) => n > 1).length, seen: seen.length };
  if (s.role === "admin") out.income = { ...paid.toJSON(), fee };
  return out;
}

export async function analytics(b: any, s: any, can: any) {
  const today = todayIST(); let to = U.ymdOk(b.to) || today, from = U.ymdOk(b.from) || add(to, -29);
  if (from > to) [from, to] = [to, from];
  const n = span(from, to); if (n > MAX_DAYS) return { ok: false, message: "Please choose a year or less." };
  const r: Range = { from, to, n, pf: add(from, -n), pt: add(from, -1) }, ctx = new Ctx(s), out: any = { ok: true, today, from, to, prevFrom: r.pf, prevTo: r.pt, at: new Date().toISOString(), failed: [] };
  const run = async (k: string, fn: () => Promise<any>) => { try { out[k] = await fn(); } catch (e) { console.error("analytics " + k, e); out.failed.push(k); } };   // one part failing never hides the rest
  const v = (m: string) => can(s, m, "view");
  await Promise.all([v("schools") && run("sales", () => sales(ctx, r, today, s, can)), v("calendar") && run("marketing", () => marketing(r, today)),
    run("website", () => website(r)), run("blog", () => blog(r, today)), v("bookings") && run("practice", () => practice(ctx, r, s))]);
  return out;
}
