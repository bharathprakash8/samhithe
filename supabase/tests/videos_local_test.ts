// Runs the real api function against an in-memory database and a pretend Google Drive, and checks the Videos screen's actions.
// Run: deno run -A supabase/tests/videos_local_test.ts            (add "serve <files.json>" to keep it running for a browser test)
Deno.env.set("SUPABASE_URL", "http://db.test"); Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "x"); Deno.env.set("GOOGLE_CLIENT_ID", "x"); Deno.env.set("GOOGLE_CLIENT_SECRET", "x");
const T: Record<string, any[]> = {
  app_settings: [{ key: "google:oauth", value: { refresh_token: "r" } }, { key: "secret", value: "hidden" }],
  staff_users: [["boss", "admin"], ["intern", "intern"], ["seller", "sales manager"], ["nobody", "front desk"]].map(([u, r]) => ({ username: u, name: u[0].toUpperCase() + u.slice(1), role: r, active: true, created_at: "1" })),
  roles: [{ key: "intern", name: "Intern", perms: { create: "edit", gallery: "edit", calendar: "edit", ideas: "edit" } }, { key: "sales manager", name: "Sales manager", perms: { schools: "edit", gallery: "view", calendar: "view" } }, { key: "front desk", name: "Front desk", perms: { bookings: "view" } }],
  sessions: [], content_calendar: [], audit_log: [],
};
const sha = async (s: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
const tok = (u: string) => [...new TextEncoder().encode(u)].map((b) => b.toString(16)).join("").padEnd(64, "0");
for (const u of ["boss", "intern", "seller", "nobody"]) T.sessions.push({ token_hash: await sha(tok(u)), username: u, staff_users: T.staff_users.find((x) => x.username === u), remember: true, created_at: new Date().toISOString(), last_seen: new Date().toISOString() });
const DIR = "application/vnd.google-apps.folder", serve = Deno.args[0] === "serve";
const files: any[] = serve ? JSON.parse(await Deno.readTextFile(Deno.args[1])) : [
  { id: "vr", name: "Videos Repository", mimeType: DIR, parent: "mkt" }, { id: "f1", name: "2 Everyday Battles", mimeType: DIR, parent: "vr" }, { id: "f6", name: "6 Try This Tonight", mimeType: DIR, parent: "vr" },
  { id: "f6a", name: "A Screens", mimeType: DIR, parent: "f6" }, { id: "f8", name: "8 Voice Options", mimeType: DIR, parent: "vr" }, { id: "f10", name: "10 New Style Videos", mimeType: DIR, parent: "vr" }, { id: "f10f", name: "F For Teachers", mimeType: DIR, parent: "f10" },
  { id: "v1", name: "Samhithe Reel 10 - One more bite.mp4", mimeType: "video/mp4", size: "5", parent: "f1", modifiedTime: "2" }, { id: "v2", name: "Samhithe Reel 02 - The wrong cup (1).mp4", mimeType: "video/mp4", size: "5", parent: "f1", modifiedTime: "2" },
  { id: "v2old", name: "Samhithe Reel 02 - The wrong cup.mp4", mimeType: "video/mp4", size: "5", parent: "f1", modifiedTime: "1" }, { id: "vh", name: "HOLD until Nidhi confirms - Samhithe Reel 11 - Say sorry.mp4", mimeType: "video/mp4", size: "5", parent: "f1", modifiedTime: "1" },
  { id: "v3", name: "Samhithe Try This Tonight 01 - The atta experiment v2.mp4", mimeType: "video/mp4", size: "5", parent: "f6", modifiedTime: "2" }, { id: "v4", name: "Samhithe Try This 02 - The phone parking.mp4", mimeType: "video/mp4", size: "5", parent: "f6a", modifiedTime: "2" },
  { id: "v5", name: "16 The Wake-Up Minute.mp4", mimeType: "video/mp4", size: "5", parent: "f10f", modifiedTime: "2" }, { id: "v6", name: "Samhithe Voice options - all 8.mp4", mimeType: "video/mp4", size: "5", parent: "f8", modifiedTime: "2" },
];
files.push({ id: "mkt", name: "Samhithe Marketing Content Master", mimeType: DIR, parent: "root" }, { id: "client-doc", name: "Private client file.pdf", mimeType: "application/pdf", parent: "x" });
const J = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
let nextId = 1; const real = globalThis.fetch;
function rest(u: URL, m: string, body: any, single: boolean) {
  const t = u.pathname.split("/").pop()!, rows = T[t] = T[t] || [];
  const hit = (r: any) => [...u.searchParams].every(([k, v]) => {
    if (["select", "order", "limit", "on_conflict", "columns"].includes(k)) return true; const i = v.indexOf("."), op = v.slice(0, i), x = v.slice(i + 1), c = r[k] == null ? "" : String(r[k]);
    if (op === "eq") return c === x; if (op === "neq") return c !== x; if (op === "like") return c.startsWith(x.replace(/[%*]$/, "")); if (op === "in") return x.slice(1, -1).split(",").map((y) => y.replace(/"/g, "")).includes(c); if (op === "is") return c === ""; if (op === "gt") return c > x; if (op === "lt") return c < x; return true; });
  if (m === "GET") return J(rows.filter(hit));
  if (m === "POST") { const add = (Array.isArray(body) ? body : [body]).map((b) => { const pk = t === "app_settings" ? "key" : "id", old = pk === "key" && rows.find((r) => r.key === b.key); if (old) return Object.assign(old, b); const n = { id: nextId++, ...b }; rows.push(n); return n; }); return J(single ? add[0] : add, 201); }
  if (m === "PATCH") { const h = rows.filter(hit); h.forEach((r) => Object.assign(r, body)); return J(h); }
  if (m === "DELETE") { const h = rows.filter(hit); T[t] = rows.filter((r) => !h.includes(r)); return J(h); }
  return J([]);
}
globalThis.fetch = async (i: any, init: any = {}) => {
  const rq = i instanceof Request ? i : new Request(i, init), u = new URL(rq.url);
  if (u.host === "db.test") { const t = await rq.text(); return rest(u, rq.method, t ? JSON.parse(t) : null, false); }
  if (u.host === "oauth2.googleapis.com") return J({ access_token: "a", expires_in: 3600 });
  if (u.host === "www.googleapis.com" && u.pathname === "/drive/v3/files") {
    const qy = u.searchParams.get("q")!, par = (qy.match(/'([\w-]+)' in parents/) || [])[1], nm = (qy.match(/name = '([^']+)'/) || [])[1];
    return J({ files: files.filter((f) => (!par || f.parent === par) && (!nm || f.name === nm) && (!/^[^(]*mimeType = /.test(qy) || f.mimeType === DIR) && (!/video\//.test(qy) || f.mimeType === DIR || /^video/.test(f.mimeType))) });
  }
  if (u.host === "www.googleapis.com" && u.pathname.startsWith("/drive/v3/files/")) {
    const f = files.find((x) => x.id === decodeURIComponent(u.pathname.split("/").pop()!)); if (!f) return J({ error: "nf" }, 404);
    if (u.searchParams.get("alt") !== "media") return J(f);
    const b = f.path ? await Deno.readFile(f.path) : new TextEncoder().encode("12345"); return new Response(b, { headers: { "content-type": "video/mp4", "content-length": String(b.length) } });
  }
  if (u.host.endsWith("googleapis.com")) return J({ items: [], files: [] });
  return real(i, init);
};
let handler: any; const realServe = Deno.serve; (Deno as any).serve = (h: any) => { handler = h; return {}; };
await import("../functions/api/index.ts"); (Deno as any).serve = realServe;
if (serve) { realServe({ port: 8791 }, handler); await new Promise(() => {}); }
let fails = 0; const ok = (c: unknown, m: string) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fails++; };
const raw = (who: string, action: string, b: any = {}) => handler(new Request("http://x", { method: "POST", body: JSON.stringify({ action, token: tok(who), ...b }) }));
const call = async (who: string, action: string, b: any = {}) => await (await raw(who, action, b)).json();
let r = await call("boss", "videos"); if (!r.ok) console.log(r); const codes = r.videos?.map((v: any) => v.code).join(" ");
ok(codes === "new-16 reel-02 reel-10 try-01 try-02", "list: right videos and order, no samples, no HOLD, no duplicate (" + codes + ")");
const by = (c: string) => r.videos.find((v: any) => v.code === c);
ok(by("try-01").title === "The atta experiment" && by("try-02").topic === "Screens" && by("new-16").topic === "For Teachers" && by("reel-02").title === "The wrong cup", "titles and topics");
ok(by("reel-10").caption.includes("speak to your paediatrician"), "Reel 10 caption has the safety line");
ok(!JSON.stringify(r).includes('"id"') , "Drive ids are not sent to the browser");
const { CAPTIONS, defaultCaption } = await import("../functions/api/video-captions.ts"); const all = Object.keys(CAPTIONS);
ok(all.length === 68 && all.every((c) => defaultCaption(c).length < 2200), "68 captions, all within Instagram's limit (longest " + Math.max(...all.map((c) => defaultCaption(c).length)) + ")");
ok((await call("nobody", "videos")).ok === false && (await call("nobody", "videoFile", { code: "reel-10" })).ok === false, "role without Ready to post: refused");
ok((await (await handler(new Request("http://x", { method: "POST", body: JSON.stringify({ action: "videoFile", code: "reel-10", token: tok("bad") }) }))).json()).code === "AUTH", "not signed in: refused");
let f = await raw("seller", "videoFile", { code: "reel-10" }); ok(f.headers.get("content-type") === "video/mp4" && f.headers.get("access-control-allow-origin") === "*" && (await f.text()) === "12345", "view role can get the file");
for (const c of ["client-doc", "v1", "reel-11", "../client-doc", ""]) ok((await call("boss", "videoFile", { code: c })).ok === false, "file refused for " + JSON.stringify(c));
ok((await call("seller", "videoSave", { code: "reel-10", do: "posted", channel: "Instagram" })).ok === false, "view role can't change status");
ok((await call("intern", "videoSave", { code: "reel-10", do: "caption", caption: "Short" })).ok === false, "safety line can't be dropped");
ok((await call("intern", "videoSave", { code: "reel-10", do: "captionOk", on: true })).ok === false, "only admin approves captions");
r = await call("boss", "videoSave", { code: "reel-02", do: "captionOk", on: true }); ok(r.video.captionOk.startsWith("Boss"), "admin approves a caption");
r = await call("intern", "videoSave", { code: "reel-02", do: "caption", caption: "New words" }); ok(r.video.caption === "New words" && !r.video.captionOk, "edited caption saved, approval reset");
r = await call("intern", "videoSave", { code: "reel-02", do: "plan", date: "2027-01-06", channel: "Instagram" }); ok(r.video.status === "Planned" && T.content_calendar.length === 1 && T.content_calendar[0].week_of === "2027-01-04", "plan adds one calendar post");
await call("intern", "videoSave", { code: "reel-02", do: "plan", date: "2027-01-07", channel: "Facebook" }); ok(T.content_calendar.length === 1 && T.content_calendar[0].date === "2027-01-07", "changing the date moves the same post");
ok((await call("intern", "videoSave", { code: "reel-02", do: "posted", channel: "Facebook", link: "javascript:alert(1)" })).ok === false, "bad link refused");
ok((await call("intern", "videoSave", { code: "reel-02", do: "posted", channel: "Facebook", date: "2099-01-01" })).ok === false, "future posted date refused");
r = await call("intern", "videoSave", { code: "reel-02", do: "posted", channel: "Facebook", link: "https://facebook.com/x" }); ok(r.video.status === "Posted" && T.content_calendar[0].status === "Posted", "posted: calendar updated too");
r = await call("intern", "videoSave", { code: "reel-02", do: "unpost", channel: "Facebook" }); ok(r.video.status === "Planned" && T.content_calendar[0].status === "Approved", "undo");
T.content_calendar[0].status = "Posted"; r = await call("boss", "videos"); ok(r.videos.find((v: any) => v.code === "reel-02").status === "Posted", "posted on the calendar shows here");
T.content_calendar[0].status = "Approved"; r = await call("intern", "videoSave", { code: "reel-02", do: "plan", date: "" }); ok(r.video.status === "To post" && !T.content_calendar.length, "removing the date removes the post");
console.log(fails ? fails + " FAILED" : "all passed"); Deno.exit(fails ? 1 : 0);
