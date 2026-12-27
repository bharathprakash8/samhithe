// Runs the real admin API and blog function against a pretend database and website. No network, no real data.
//   deno run -A supabase/tests/blog_local_test.ts            checks, then exits
//   deno run -A supabase/tests/blog_local_test.ts --serve    also stays up (port 8000) for trying the screen; SEED=posts.json
Deno.env.set("SUPABASE_URL", "https://db.test"); Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "x");
const { sha } = await import("../functions/api/util.ts");
const A = "a".repeat(64), I = "b".repeat(64), N = "c".repeat(64), now = new Date().toISOString();
const day = (n: number) => new Date(Date.now() + 5.5 * 3600000 + n * 86400000).toISOString().slice(0, 10);
const long = "<p>" + "word ".repeat(120) + "</p>";
const T: Record<string, any[]> = {
  staff_users: [], app_settings: [], audit_log: [], blog_views: [],
  roles: [{ key: "intern", name: "Intern", perms: { blog: "edit", ideas: "edit" }, updated_at: now }, { key: "sales", name: "Sales", perms: { schools: "edit" }, updated_at: now }],
  sessions: await Promise.all([[A, "nidhi", "Nidhi", "admin"], [I, "asha", "Asha", "Intern"], [N, "ravi", "Ravi", "Sales"]].map(async ([t, u, name, role]) => ({ token_hash: await sha(t), username: u, remember: true, last_seen: now, staff_users: { username: u, name, role, active: true } }))),
  blog_posts: Deno.env.get("SEED") ? JSON.parse(await Deno.readTextFile(Deno.env.get("SEED")!)) : [{ slug: "first-post", title: "First post", page_title: "First post", description: "About it", body: long, cta: { text: "x" }, about: "", audience: "Parents", publish_on: day(3), status: "review" }],
};
T.blog_posts = T.blog_posts.map((p) => ({ ask: "", note: "", version: 1, updated_by: "", updated_at: now, approved_by: "", approved_at: null, modified_on: null, ...p }));
let site: any[] = JSON.parse(await Deno.readTextFile(new URL("../../blog/posts.json", import.meta.url)));
const J = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } }), real = globalThis.fetch;
globalThis.fetch = async (i: any, init: any = {}) => {
  const rq = i instanceof Request ? i : new Request(i, init), u = new URL(rq.url);
  if (u.host === "www.samhithe.in") return J(site);
  if (u.host !== "db.test") return real(i, init);
  const t = u.pathname.split("/").pop()!, txt = await rq.text(), body = txt ? JSON.parse(txt) : null;
  if (t === "blog_hit") { const h = T.blog_views.find((v) => v.slug === body.p_slug && v.day === body.p_day && v.source === body.p_source); if (h) h.views++; else T.blog_views.push({ slug: body.p_slug, day: body.p_day, source: body.p_source, views: 1 }); return new Response(null, { status: 204 }); }
  if (t === "blog_stats") { const o: any = {}; T.blog_views.forEach((v) => { const x = o[v.slug] = o[v.slug] || { slug: v.slug, total: 0, d7: 0, d30: 0, first_day: v.day, sources: {}, days: {} }; x.total += v.views; if (v.day > day(-7)) x.d7 += v.views; if (v.day > day(-30)) { x.d30 += v.views; x.days[v.day] = (x.days[v.day] || 0) + v.views; } x.sources[v.source] = (x.sources[v.source] || 0) + v.views; if (v.day < x.first_day) x.first_day = v.day; }); return J(Object.values(o)); }
  const rows = T[t] = T[t] || [], hit = (r: any) => [...u.searchParams].every(([k, v]) => { if (["select", "order", "limit", "columns"].includes(k)) return true; const n = v.indexOf("."), op = v.slice(0, n), x = v.slice(n + 1), c = r[k] == null ? "" : String(r[k]); return op === "eq" ? c === x : op === "lte" ? c !== "" && c <= x : op === "neq" ? c !== x : true; });
  if (rq.method === "GET") { const c = u.searchParams.get("select") || "*"; return J(rows.filter(hit).map((r) => /[*(]/.test(c) ? r : Object.fromEntries(c.split(",").map((k) => [k, r[k] ?? null])))); }
  if (rq.method === "POST") { const add = (Array.isArray(body) ? body : [body]).map((b) => ({ description: "", body: "", ask: "", note: "", version: 1, publish_on: null, approved_by: "", updated_at: now, ...b })); rows.push(...add); return J(add, 201); }
  if (rq.method === "PATCH") { const h = rows.filter(hit); h.forEach((r) => Object.assign(r, body)); return J(h); }
  return J([]);
};
await import("../functions/api/index.ts");
const { handle } = await import("../functions/blog/index.ts");
const call = async (token: string, action: string, b: any = {}) => (await real("http://localhost:8000", { method: "POST", body: JSON.stringify({ token, action, ...b }) })).json();
const feed = async () => (await handle(new Request("https://x/blog"))).json();
const view = (slug: string, ref: string, origin = "https://www.samhithe.in", ua = "Mozilla/5.0") => handle(new Request("https://x/blog", { method: "POST", headers: { origin, "user-agent": ua }, body: JSON.stringify({ slug, ref }) }));
let bad = 0; const ok = (name: string, c: unknown) => { if (!c) bad++; console.log((c ? "ok   " : "FAIL ") + name); };
if (!Deno.env.get("SEED")) {
  const slug = "first-post"; let p = (await call(A, "blogPost", { slug })).post;
  ok("no access without the Blog permission", !(await call(N, "blogList")).ok);
  ok("no access signed out", (await call("z", "blogList")).code === "AUTH");
  ok("unapproved post is not public", (await feed()).posts.length === 0);
  ok("team member cannot approve", !(await call(I, "blogMove", { slug, version: p.version, to: "approve", read: true })).ok);
  ok("approving needs the tick", !(await call(A, "blogMove", { slug, version: p.version, to: "approve" })).ok);
  let r = await call(I, "blogSave", { slug, version: p.version, body: long + '<p onclick="x">new<script>alert(1)</script><img src=x onerror=y></p>' });
  ok("team member can edit; code is stripped", r.ok && r.post.body.endsWith("<p>new</p>") && r.post.status === "review");
  ok("cannot approve text you have not seen", (await call(A, "blogMove", { slug, version: p.version, to: "approve", read: true })).code === "STALE");
  p = r.post; r = await call(A, "blogMove", { slug, version: p.version, to: "approve", read: true }); p = r.post;
  ok("admin approves", r.ok && p.status === "approved" && p.approvedBy === "Nidhi");
  ok("approved but not due stays private", (await feed()).posts.length === 0);
  r = await call(I, "blogSave", { slug, version: p.version, title: "Changed title" }); p = r.post;
  ok("a change after approval needs approval again", r.ok && p.status === "review" && !p.approvedBy);
  p = (await call(A, "blogMove", { slug, version: p.version, to: "back", note: "Shorter <b>please</b>" })).post; ok("sent back with a comment", p.status === "draft" && p.note === "Shorter please");
  p = (await call(I, "blogMove", { slug, version: p.version, to: "submit" })).post; ok("sent for approval again", p.status === "review" && !p.note);
  T.blog_posts[0].publish_on = day(-2);
  p = (await call(A, "blogMove", { slug, version: p.version, to: "approve", read: true })).post; ok("a past date becomes today", p.date === day(0));
  const f = await feed(); ok("due post is public, without internal notes", f.posts.length === 1 && !("ask" in f.posts[0]) && !("approved_by" in f.posts[0]));
  ok("team member cannot change a live post", !(await call(I, "blogSave", { slug, version: p.version, title: "Other title" })).ok);
  r = await call(A, "blogSave", { slug, version: p.version, body: long + "<p>fix</p>" }); p = r.post; ok("admin fix to a live post is dated", r.ok && p.status === "approved" && T.blog_posts[0].modified_on === day(0));
  p = (await call(A, "blogMove", { slug, version: p.version, to: "hide" })).post; const h = await feed(); ok("taken down", h.posts.length === 0 && h.hidden[0] === slug);
  const n = await call(I, "blogNew", { title: "Why won’t my child sleep?", audience: "Parents" }), n2 = await call(I, "blogNew", { title: "Why won't my child sleep?" });
  ok("new posts get their own web address", n.post.slug === "why-wont-my-child-sleep" && n2.post.slug === "why-wont-my-child-sleep-2");
  ok("empty draft cannot be sent or approved", !(await call(I, "blogMove", { slug: n.post.slug, version: 1, to: "submit" })).ok && !(await call(A, "blogMove", { slug: n.post.slug, version: 1, to: "approve", read: true, date: day(1) })).ok);
  const s = site[0].slug; await view(s, "ai"); await view(s, "search"); await view(s, "<x>"); await view("made-up", "ai"); await view(s, "ai", "https://evil.com"); await view(s, "ai", undefined, "Googlebot");
  const v = (await call(I, "blogList")).views; ok("views: 3 real ones counted, others ignored", v[s].total === 3 && v[s].sources.other === 1 && !v["made-up"]);
  site = []; console.log(bad ? bad + " FAILED" : "all passed"); if (!Deno.args.includes("--serve")) Deno.exit(bad ? 1 : 0);
}
