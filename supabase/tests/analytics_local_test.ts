// Runs the real admin API (analytics) and the website counter against a pretend database. No network, no real data.
//   deno run -A supabase/tests/analytics_local_test.ts                  checks, then exits
//   deno run -A supabase/tests/analytics_local_test.ts --serve [--busy] stays up on port 8000 with made-up data, for trying the screens
Deno.env.set("SUPABASE_URL", "https://db.test"); Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "x");
const { sha } = await import("../functions/api/util.ts");
const A = "a".repeat(64), I = "b".repeat(64), N = "c".repeat(64), P = "d".repeat(64), now = new Date().toISOString(), busy = Deno.args.includes("--busy"), serve = Deno.args.includes("--serve");
const day = (n: number) => new Date(Date.now() + 5.5 * 3600000 + n * 86400000).toISOString().slice(0, 10), at = (n: number, h = 11) => day(n) + "T" + String(h).padStart(2, "0") + ":00:00+05:30";
let site: any[] = JSON.parse(await Deno.readTextFile(new URL("../../blog/posts.json", import.meta.url)));
const role = (key: string, perms: any) => ({ key, name: key, perms, updated_at: now });
const T: Record<string, any[]> = {
  staff_users: [{ username: "vignesh", name: "Vignesh" }, { username: "nidhi", name: "Nidhi" }], app_settings: [], audit_log: [], site_counts: [], blog_views: [], clients: [], intake: [], transcript_links: [], school_enquiries: [], talk_signups: [], marketing_seeds: [], school_emails: [],
  roles: [role("sales", { analytics: "view", schools: "edit" }), role("none", { schools: "edit" }), role("web", { analytics: "view" })],
  sessions: await Promise.all([[A, "nidhi", "Nidhi", "admin"], [I, "vignesh", "Vignesh", "sales"], [N, "ravi", "Ravi", "none"], [P, "asha", "Asha", "web"]].map(async ([t, u, name, r]) => ({ token_hash: await sha(t), username: u, remember: true, last_seen: now, staff_users: { username: u, name, role: r, active: true } }))),
  schools: [{ key: "s1", name: "Alpha", city: "JP Nagar 7th Phase", type: "Preschool (chain)", status: "Lead", follow_up: day(-3), created_at: at(-5) }, { key: "s2", name: "Beta", city: "JP Nagar", type: "School", status: "Partner", follow_up: day(0), created_at: at(-40) }, { key: "s3", name: "Gamma", city: "", type: "", status: "Lead", created_at: at(-100) }],
  activities: [{ id: "1", owner_type: "school", owner_key: "s1", type: "call", outcome: "Interested", created_by: "vignesh", happened_at: at(-1, 0) }, { id: "2", owner_type: "school", owner_key: "s1", type: "email", outcome: "", created_by: "nidhi@samhithe.in", happened_at: at(-35) }, { id: "3", owner_type: "school", owner_key: "s3", type: "note", created_by: "nidhi", happened_at: at(-1) }, { id: "4", owner_type: "school", owner_key: "s3", type: "task", done: false, due_date: day(-1), created_by: "nidhi", happened_at: at(-2) }, { id: "5", owner_type: "client", owner_key: "x", type: "call", created_by: "nidhi", happened_at: at(-2) }],
  workshops: [{ id: "w1", school_key: "s2", date: day(-10), status: "Held", fee: 5000, paid: false, teachers: "12" }, { id: "w2", school_key: "s2", date: day(9), status: "Planned", fee: 4000 }, { id: "w3", school_key: "s2", date: day(-9), status: "Cancelled", fee: 9000 }],
  content_calendar: [{ id: 1, date: day(-4), channel: "Instagram", campaign: "Calm", audience: "Parents", topic: "Late one", status: "Planned" }, { id: 2, date: day(-2), channel: "Instagram", campaign: "Calm", audience: "Parents", topic: "Done", status: "Posted" }, { id: 3, date: day(3), channel: "LinkedIn", campaign: "Calm", audience: "Teachers", topic: "Soon", status: "Approved" }, { id: 4, date: day(-1), channel: "Blog", status: "Skipped" }],
  blog_posts: [{ slug: "waiting-post", title: "Waiting", audience: "Parents", status: "review", publish_on: day(5) }],
  bookings: [["a@x.in", -20, -18, "Booked", "Verified"], ["a@x.in", -6, -4, "Booked", "Verified"], ["b@x.in", -3, 2, "Booked", "To verify"], ["c@x.in", -45, -44, "Booked", "Verified"], ["d@x.in", -8, -7, "Cancelled", "Verified"]].map(([email, b, s, st, pay], i) => ({ id: i + 1, booked_at: at(b as number), session_start: at(s as number, 15), session_end: at(s as number, 16), child_name: "SECRETCHILD", parent_name: "SECRETPARENT", email, phone: "", payment_status: pay, booking_status: st })),
};
if (busy) {
  let x = 7; const rnd = () => (x = (x * 16807) % 2147483647) / 2147483647, pick = (l: any[]) => l[Math.floor(rnd() * l.length)], hit = (d: string, kind: string, page: string, label: string, n: number) => { if (n > 0) T.site_counts.push({ day: d, kind, page, label, n }); };
  const areas = ["Basavanagudi", "JP Nagar", "Jayanagar", "RT Nagar", "Yelahanka New Town", "Yelahanka", "HSR Layout", "Hebbal", "BTM Layout", "Sanjayanagara", "Banashankari 2nd Stage", "Malleshwaram"];
  T.schools = Array.from({ length: 124 }, (_, i) => ({ key: "k" + i, name: "Sample School " + (i + 1), city: areas[Math.floor(Math.pow(rnd(), 1.7) * 12)], type: pick(["Preschool", "Preschool (franchise)", "School (Nursery-10)", "Preschool (Montessori)"]), status: i < 5 ? "Partner" : i < 19 ? "In talks" : "Lead", follow_up: rnd() < .7 ? day(Math.floor(rnd() * 30) - 6) : null, follow_up_note: "", created_at: at(i < 90 ? -80 : -Math.floor(rnd() * 28)) }));
  T.activities = Array.from({ length: 170 }, (_, i) => ({ id: "a" + String(i).padStart(4, "0"), owner_type: "school", owner_key: "k" + Math.floor(rnd() * 70), type: pick(["call", "call", "call", "email", "email", "whatsapp", "visit", "meeting"]), outcome: pick(["Connected", "No answer", "Call back", "Interested", "", ""]), created_by: pick(["vignesh", "vignesh", "nidhi", "nidhi@samhithe.in"]), happened_at: at(-Math.floor(rnd() * 58)) }));
  T.workshops = [[-12, "Held", 8000, true], [-25, "Report sent", 6000, false], [-41, "Held", 6000, true], [11, "Planned", 8000, false]].map(([d, status, fee, paid], i) => ({ id: "w" + i, school_key: "k" + i, date: day(d as number), status, fee, paid, teachers: "14" }));
  T.content_calendar = Array.from({ length: 80 }, (_, i) => { const d = i - 44; return { id: i + 1, date: day(d), channel: pick(["Instagram", "Instagram", "LinkedIn", "WhatsApp"]), campaign: pick(["Calmer Mornings", "Exam-season calm", "Behaviour is Communication"]), audience: "Parents", topic: "Sample post " + (i + 1), status: d < 0 ? (rnd() < .82 ? "Posted" : "Planned") : pick(["Approved", "Designed", "Planned", "Drafted"]) }; });
  T.marketing_seeds = Array.from({ length: 23 }, (_, i) => ({ id: "i" + String(i).padStart(2, "0"), status: pick(["Idea", "Idea", "Drafting", "Used"]), added_at: at(-Math.floor(rnd() * 50)) }));
  T.bookings = Array.from({ length: 46 }, (_, i) => { const b = -Math.floor(rnd() * 60); return { id: i + 1, booked_at: at(b), session_start: at(b + 3, 15), session_end: at(b + 3, 16), child_name: "c", parent_name: "p", email: "f" + Math.floor(rnd() * 27) + "@x.in", phone: "", payment_status: rnd() < .93 ? "Verified" : "To verify", booking_status: rnd() < .93 ? "Booked" : "Cancelled" }; });
  for (let d = -75; d <= 0; d++) { const n = Math.round(14 + (d + 75) * .3 + rnd() * 12);
    ["search", "ai", "whatsapp", "instagram", "social", "other", "direct"].forEach((s, i) => hit(day(d), "visit", i % 2 ? "/" : "/blog/" + site[i].slug + "/", s, Math.round(n * [.34, .06, .16, .2, .04, .03, .17][i])));
    hit(day(d), "view", "/", "", Math.round(n * .8)); hit(day(d), "view", "/blog/", "", Math.round(n * .3)); hit(day(d), "click", "/", "book", Math.floor(rnd() * 3)); hit(day(d), "click", "/", "whatsapp", Math.floor(rnd() * 2.4)); hit(day(d), "click", "/", "enquiry", rnd() < .12 ? 1 : 0); hit(day(d), "section", "/", "services", Math.floor(rnd() * 6)); hit(day(d), "section", "/", "about", Math.floor(rnd() * 5)); hit(day(d), "section", "/", "contact", Math.floor(rnd() * 3));
    site.slice(0, 16).forEach((p, i) => { const v = Math.floor(rnd() * 5 / (1 + i * .3)); if (v) { T.blog_views.push({ slug: p.slug, day: day(d), source: pick(["search", "ai", "whatsapp", "instagram", "direct"]), views: v }); hit(day(d), "view", "/blog/" + p.slug + "/", "", v); } if (rnd() < .04) hit(day(d), "click", "/blog/" + p.slug + "/", "book", 1); }); }
}
const J = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } }), real = globalThis.fetch;
let broken = "";
globalThis.fetch = async (i: any, init: any = {}) => {
  const rq = i instanceof Request ? i : new Request(i, init), u = new URL(rq.url), t = u.pathname.split("/").pop()!, txt = await rq.text(), body = txt ? JSON.parse(txt) : null;
  if (u.host === "www.samhithe.in") return J(site);
  if (u.host !== "db.test") return real(i, init);
  if (t === broken) return J({ message: "down" }, 500);
  if (t === "site_hit") { const h = T.site_counts.find((v) => v.day === body.p_day && v.kind === body.p_kind && v.page === body.p_page && v.label === body.p_label); if (h) h.n++; else T.site_counts.push({ day: body.p_day, kind: body.p_kind, page: body.p_page, label: body.p_label, n: 1 }); return new Response(null, { status: 204 }); }
  const rows = T[t] = T[t] || [], ok1 = (c: string, f: string) => { const k = f.indexOf("."), op = f.slice(0, k), v = f.slice(k + 1); return op === "eq" ? c === v : op === "gte" ? c >= v : op === "lte" ? c <= v : op === "like" ? new RegExp("^" + v.replace(/[*%]/g, ".*").replace(/_/g, ".") + "$").test(c) : true; };
  if (rq.method === "GET") { const hit = rows.filter((r) => [...u.searchParams].every(([k, v]) => ["select", "order", "limit", "offset"].includes(k) || ok1(String(r[k] ?? ""), v))), o = Number(u.searchParams.get("offset") || 0); return J(hit.slice(o, o + Math.min(1000, Number(u.searchParams.get("limit") || 1000)))); }
  return J([], 201);
};
await import("../functions/api/index.ts");
const { handle } = await import("../functions/site/index.ts");
const call = async (token: string, b: any = {}) => (await real("http://localhost:8000", { method: "POST", body: JSON.stringify({ token, action: "analytics", ...b }) })).json();
const hit = (b: any, origin = "https://www.samhithe.in", ua = "Mozilla/5.0") => handle(new Request("https://x/site", { method: "POST", headers: { origin, "user-agent": ua }, body: typeof b === "string" ? b : JSON.stringify(b) }));
let bad = 0; const ok = (name: string, c: unknown) => { if (!c) bad++; console.log((c ? "ok   " : "FAIL ") + name); };
if (!serve) {
  const post = "/blog/" + site[0].slug + "/";
  for (const b of [{ k: "visit", p: "/", l: "search" }, { k: "visit", p: post, l: "ai" }, { k: "view", p: "/" }, { k: "view", p: post }, { k: "click", p: post, l: "book" }, { k: "click", p: "/", l: "whatsapp" }, { k: "section", p: "/", l: "about" }]) await hit(b);
  const n0 = T.site_counts.length; for (const b of [{ k: "view", p: "/booking/" }, { k: "view", p: "/blog/made-up-post/" }, { k: "click", p: "/", l: "<x>" }, { k: "toString", p: "/" }, "not json", "x".repeat(500)]) await hit(b);
  await hit({ k: "view", p: "/" }, "https://evil.com"); await hit({ k: "view", p: "/" }, undefined, "Googlebot");
  ok("website counter: 7 real ones kept, junk, bots and other sites ignored", n0 === 7 && T.site_counts.length === 7 && T.site_counts.every((x) => x.n === 1));
  T.blog_views.push({ slug: site[0].slug, day: day(0), source: "ai", views: 3 }, { slug: site[0].slug, day: day(-31), source: "search", views: 2 });
  let d = await call(A); const s = d.sales, m = d.marketing, w = d.website, b = d.blog, p = d.practice;
  ok("nothing failed; 30 days by default", d.ok && !d.failed.length && d.from === day(-29) && d.prevFrom === day(-59) && d.prevTo === day(-30));
  ok("sales: contacts, notes and client calls kept apart", s.activity.now === 1 && s.activity.prev === 1 && s.reachedNow === 1 && s.reached === 2 && s.total === 3);
  ok("sales: just after midnight India time lands on the right day", s.activity.days[28] === 1);
  ok("sales: areas joined, follow-ups sorted", s.areas[0].name === "JP Nagar" && s.areas[0].total === 2 && s.followUps.late === 1 && s.followUps.today === 1 && s.followUps.none === 1 && s.tasks.late === 1);
  ok("sales: cancelled and future workshops don't count as income", s.workshops.fees.now === 5000 && s.workshops.unpaid === 5000 && s.workshops.upcoming === 1);
  ok("marketing: skipped posts left out, late post found", m.planned.now === 2 && m.posted.now === 1 && m.lateN === 1 && m.late[0].topic === "Late one" && m.next.length === 1 && m.ahead === 1);
  ok("website: totals", w.visits.now === 2 && w.views.now === 2 && w.clicks.book.now === 1 && w.sections.about === 1 && w.pages.length === 2);
  ok("blog: views, change and presses per post", b.views.now === 3 && b.views.prev === 2 && b.posts[0].slug === site[0].slug && b.posts[0].clicks === 1 && b.pipeline.review === 1);
  ok("practice: bookings, sessions, income", p.booked.now === 4 && p.booked.prev === 1 && p.held.now === 2 && p.upcoming === 1 && p.cancelled.now === 1 && p.income.now === 2000 && p.income.prev === 1000 && p.toVerify === 1 && p.returning === 1 && p.seen === 2);
  const rawA = JSON.stringify(d); ok("no client names or emails are sent", !/SECRET|@x\.in/.test(rawA));
  ok("needs the Analytics permission", !(await call(N)).ok && (await call("z")).code === "AUTH");
  d = await call(I); ok("sales person sees sales, website, blog; not marketing or practice", d.sales && d.website && d.blog && !d.marketing && !d.practice && !d.sales.signups);
  d = await call(P); ok("web-only role sees no school names", !d.sales && !JSON.stringify(d).includes("Alpha"));
  d = await call(A, { from: day(-2), to: day(-6) }); ok("swapped dates are put right", d.from === day(-6) && d.to === day(-2) && d.practice.booked.now === 2);
  ok("more than a year is refused; bad dates fall back", !(await call(A, { from: "2020-01-01" })).ok && (await call(A, { from: "x" })).from === day(-29));
  T.activities = Array.from({ length: 2300 }, (_, i) => ({ id: String(i).padStart(5, "0"), owner_type: "school", owner_key: "s1", type: "call", created_by: "vignesh", happened_at: at(-1) }));
  ok("more than 1,000 rows are all counted", (await call(A)).sales.activity.now === 2300);
  broken = "content_calendar"; d = await call(A); ok("one part failing leaves the rest", d.ok && d.failed[0] === "marketing" && d.sales && d.blog);
  console.log(bad ? bad + " FAILED" : "all passed"); Deno.exit(bad ? 1 : 0);
}
