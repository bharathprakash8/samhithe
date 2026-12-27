// The Claude connection for the whole team, end to end: register → sign in → token → tools by role → text delivered to a waiting form.
// Real api and mcp functions, in-memory database. Run: deno run -A supabase/tests/team_claude_local_test.ts   ("serve" keeps both up on 8791/8793)
Deno.env.set("SUPABASE_URL", "http://db.test"); Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "x"); Deno.env.set("GOOGLE_CLIENT_ID", "x"); Deno.env.set("GOOGLE_CLIENT_SECRET", "x");
const U = await import("../functions/api/util.ts"); const iso = (m = 0) => new Date(Date.now() + m * 60000).toISOString();
const hash = await U.hashPw("right-pass", "salt", "pep");
const user = (u: string, role: string, active = true) => ({ username: u, name: u[0].toUpperCase() + u.slice(1), role, active, email: "", salt: "salt", hash, failed: 0, locked_until: null, created_at: iso(-999) });
const T: Record<string, any[]> = {
  app_settings: [{ key: "pepper", value: { v: "pep" } }, { key: "gemini", value: {} }, { key: "gmail:sync", value: { ranAt: 9e9 } }],
  staff_users: [user("boss", "admin"), user("vig", "Sales manager"), user("intern", "Intern"), user("gone", "Sales manager", false), user("helper", "Assistant")],
  roles: [{ key: "sales manager", name: "Sales manager", perms: { schools: "edit", enquiries: "edit", calendar: "view" }, updated_at: "1" }, { key: "intern", name: "Intern", perms: { ideas: "edit", create: "edit", calendar: "edit" }, updated_at: "2" }, { key: "assistant", name: "Assistant", perms: { families: "edit", schools: "view", search: "view" }, updated_at: "3" }],
  schools: [{ key: "s1", name: "Little Oaks", type: "Preschool", city: "Jayanagar", status: "Lead", contacts: [{ name: "Mrs. Priya Rao", role: "Principal", email: "priya@oaks.test", phone: "9" }], notes: "", follow_up: U.ymdIST(new Date()), follow_up_note: "call", folders: { x: 1 } }],
  clients: [{ key: "a@b.test|kid", child: "Kid", parent: "Pat", school: "Little Oaks", stage: "Active", tags: [], emails: ["a@b.test"], phones: [], follow_up: "2020-01-01", follow_up_note: "secret", aliases: [] }],
};
const tok = (u: string) => [...new TextEncoder().encode(u)].map((b) => b.toString(16)).join("").padEnd(64, "0");
T.sessions = []; for (const u of T.staff_users) T.sessions.push({ token_hash: await U.sha(tok(u.username)), username: u.username, staff_users: u, remember: true, last_seen: iso() });
const J = (o: unknown, status = 200, h = {}) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", ...h } });
function rest(u: URL, m: string, body: any) {
  const t = u.pathname.split("/").pop()!, rows = T[t] = T[t] || [];
  const hit = (r: any) => [...u.searchParams].every(([k, v]) => { if (["select", "order", "limit", "on_conflict", "columns"].includes(k)) return true; const i = v.indexOf("."), op = v.slice(0, i), x = v.slice(i + 1), c = r[k] == null ? "" : String(r[k]);
    if (op === "eq") return c === x; if (op === "neq") return c !== x; if (op === "in") return x.slice(1, -1).split(",").map((y) => y.replace(/"/g, "")).includes(c); if (op === "lt") return !!c && c < x; if (op === "gt") return c > x; if (op === "gte") return c >= x; if (op === "lte") return !!c && c <= x;
    if (op === "like") return c.startsWith(x.replace(/[%*]$/, "")); if (op === "is") return c === ""; return true; });
  if (m === "HEAD") return new Response(null, { headers: { "content-range": "*/" + rows.filter(hit).length } });
  if (m === "GET") { let l = rows.filter(hit).map((r) => ({ ...r })); const o = (u.searchParams.get("order") || "").split("."); if (o[1] === "desc") l = l.reverse(); return J(l.slice(0, Number(u.searchParams.get("limit")) || 999)); }
  if (m === "POST") return J((Array.isArray(body) ? body : [body]).map((b) => { const n = { id: crypto.randomUUID(), created_at: iso(), updated_at: iso(), at: iso(), revoked_at: null, used: false, ...(t === "ai_requests" ? { answer: "", answered_at: null } : {}), ...(t === "school_emails" ? { note: "", error: "", approved_by: "" } : {}), ...b }; rows.push(n); return { ...n }; }), 201);
  if (m === "PATCH") { const h = rows.filter(hit); h.forEach((r) => Object.assign(r, body)); return J(h); }
  if (m === "DELETE") { const h = rows.filter(hit); T[t] = rows.filter((r) => !h.includes(r)); return J(h); } return J([]);
}
const real = globalThis.fetch;
globalThis.fetch = async (i: any, init: any = {}) => { const rq = i instanceof Request ? i : new Request(i, init), u = new URL(rq.url); if (u.host === "db.test") { const t = await rq.text(); return rest(u, rq.method, t ? JSON.parse(t) : null); } if (u.host.endsWith("googleapis.com")) return J({ items: [], files: [], messages: [] }); return real(i, init); };
let api: any; const realServe = Deno.serve; (Deno as any).serve = (h: any) => { api = h; return {}; }; await import("../functions/api/index.ts"); (Deno as any).serve = realServe;
const { handle } = await import("../functions/mcp/index.ts"), B = "http://db.test/functions/v1/mcp";
if (Deno.args[0] === "serve") { realServe({ port: 8791 }, api); realServe({ port: 8793 }, handle); await new Promise(() => {}); }
let fails = 0; const ok = (c: unknown, m: string) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fails++; };
const call = async (who: string, action: string, b: any = {}) => await (await api(new Request("http://x", { method: "POST", body: JSON.stringify({ action, token: tok(who), ...b }) }))).json();
const post = async (p: string, b: any, h: any = {}) => await (await handle(new Request(B + p, { method: "POST", headers: { "content-type": "application/json", ...h }, body: JSON.stringify(b) }))).json();
const cb = "https://claude.ai/api/mcp/auth_callback", ver = "v".repeat(50), ch = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ver))))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function connect(u: string, pw = "right-pass") { const c = await post("/oauth/register", { client_name: "Claude", redirect_uris: [cb] }), a = await post("/oauth/approve", { client_id: c.client_id, redirect_uri: cb, code_challenge: ch, code_challenge_method: "S256", response_type: "code", username: u, password: pw }); if (!a.ok) return a;
  return { ok: true, between: await call(u, "myAi"), ...(await post("/oauth/token", { grant_type: "authorization_code", code: new URL(a.redirect).searchParams.get("code"), code_verifier: ver, client_id: c.client_id, redirect_uri: cb })) }; }
const rpc = async (t: string, method: string, params: any = {}) => (await post("", { jsonrpc: "2.0", id: 1, method, params }, { authorization: "Bearer " + t })).result;
const use = async (t: string, name: string, args: any = {}) => await rpc(t, "tools/call", { name, arguments: args });
const names = async (t: string) => (await rpc(t, "tools/list")).tools.map((x: any) => x.name);
const CLIENT = ["search_clients", "get_client", "list_upcoming_sessions", "get_transcript", "add_note", "set_follow_up", "set_stage", "draft_email"];

let s = await call("vig", "myAi"); ok(s.ok && !s.signedIn && !s.allowed && !s.used && !s.trouble, "before: nothing connected");
ok(!(await connect("vig", "bad")).ok && (await call("vig", "myAi")).trouble === "password", "wrong password refused, and the page says so");
ok(!(await connect("gone")).ok, "inactive person refused");
const v = await connect("vig"), i = await connect("intern"), b = await connect("boss"), h = await connect("helper");
ok(v.access_token && v.between.signedIn && !v.between.allowed, "sign-in shows as its own step");
s = await call("vig", "myAi"); ok(s.allowed && !s.used && s.connections.length === 1, "connected, no question yet");
const vn = await names(v.access_token), in_ = await names(i.access_token), bn = await names(b.access_token), hn = await names(h.access_token);
console.log("  sales: " + vn.join(", ") + "\n  intern: " + in_.join(", "));
ok(CLIENT.every((n) => bn.includes(n) && !vn.includes(n) && !in_.includes(n) && !hn.includes(n)), "client tools: admins only");
ok(["list_schools", "save_school_email_draft", "send_to_samhithe", "list_enquiries"].every((n) => vn.includes(n)) && !vn.includes("add_post_idea"), "sales tools");
ok(["add_post_idea", "list_content_calendar", "send_to_samhithe"].every((n) => in_.includes(n)) && !in_.includes("list_schools") && !in_.includes("save_school_email_draft"), "intern tools");
ok(hn.includes("get_school") && !hn.includes("add_school_note"), "view-only role can't change schools");
for (const n of ["get_client", "search_clients", "add_post_idea"]) ok((await use(v.access_token, n, { key: "a@b.test|kid", idea: "x" })).isError, "sales calling " + n + " directly: refused");
s = await use(v.access_token, "check_connection"); ok(s.structuredContent.name === "Vig" && !s.isError, "check_connection");
s = await call("vig", "myAi"); ok(s.used && s.lastUsed, "first question turns the last check green"); ok(!(await call("intern", "myAi")).used, "one person's checks don't show for another");
s = await use(v.access_token, "get_school", { key: "s1" }); ok(!s.isError && s.structuredContent.school.name === "Little Oaks" && !("linkedClients" in s.structuredContent), "get_school hides clients from sales");
s = await use(v.access_token, "list_follow_ups"); ok(!s.isError && s.structuredContent.followUps.every((x: any) => x.type === "school") && !JSON.stringify(s).includes("secret"), "follow-ups: schools only for sales");
s = await use(v.access_token, "save_school_email_draft", { school_key: "s1", to: "priya@oaks.test", subject: "Free parent talk", body: "Dear Mrs. Priya,\n\nHello." }); ok(!s.isError && T.school_emails[0].status === "draft" && T.school_emails[0].created_by === "vig", "email saved as a draft only");
ok((await use(v.access_token, "save_school_email_draft", { school_key: "s1", to: "x@evil.test", subject: "a", body: "b" })).isError, "address not in contacts: refused");
s = await use(i.access_token, "add_post_idea", { idea: "Bedtime" }); ok(!s.isError && T.marketing_seeds.length === 1, "intern adds an idea"); ok(!(await use(v.access_token, "list_content_calendar")).isError && !(await use(v.access_token, "list_enquiries")).isError, "calendar and enquiries open");
const code = "abcdefgh2345"; ok((await call("vig", "aiAsk", { id: code, kind: "email" })).ok && !(await call("vig", "aiAsk", { id: "abcdefgh2346", kind: "post" })).ok && !(await call("intern", "aiAsk", { id: "abcdefgh2347", kind: "email" })).ok, "a form can wait only where the role allows");
ok((await use(i.access_token, "send_to_samhithe", { code, text: "Subject: hi there, this is long enough" })).isError, "another person can't answer it");
ok((await call("vig", "aiGet", { id: code })).answer === "" && !(await use(v.access_token, "send_to_samhithe", { code, text: "Subject: Hello\n\nDear {contact}, a talk at {school}." })).isError, "delivered");
ok((await call("vig", "aiGet", { id: code })).answer.startsWith("Subject:") && !(await call("intern", "aiGet", { id: code })).ok, "only the asker gets the text");
T.roles[0].perms = {}; ok(!(await names(v.access_token)).includes("list_schools"), "role change applies at once"); T.roles[0].perms = { schools: "edit" };
for (let k = 0; k < 60; k++) T.audit_log.push({ username: "vig", action: "mcp:x", detail: "", at: iso() }); ok((await use(v.access_token, "check_connection")).isError, "more than 60 requests a minute: asked to wait");
const id = (await call("vig", "myAi")).connections[0].id; ok(!(await call("intern", "myAiOff", { id })).ok, "can't disconnect someone else"); ok((await call("vig", "myAiOff", { id })).connections.length === 0 && !(await rpc(v.access_token, "tools/list")), "disconnect works at once");
T.staff_users[2].active = false; ok(!(await rpc(i.access_token, "tools/list")), "switched-off person loses access");
console.log(fails ? fails + " FAILED" : "all passed"); Deno.exit(fails ? 1 : 0);
