// Runs the real api function against an in-memory database, pretend Gmail, Google AI and push service. Nothing real is sent.
// Run: deno run -A supabase/tests/school_emails_local_test.ts      (add "serve" to keep it up on port 8791 for a browser test)
Deno.env.set("SUPABASE_URL", "http://db.test"); Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "x"); Deno.env.set("GOOGLE_CLIENT_ID", "x"); Deno.env.set("GOOGLE_CLIENT_SECRET", "x");
const { sha } = await import("../functions/api/util.ts"); const iso = (m = 0) => new Date(Date.now() + m * 60000).toISOString();
const T: Record<string, any[]> = {
  app_settings: [{ key: "google:oauth", value: { refresh_token: "r", email: "nidhi@samhithe.in", scope: "https://www.googleapis.com/auth/gmail.send" } }, { key: "gemini", value: { key: "k".repeat(30) } }, { key: "tick", value: { key: "tickkey" } }, { key: "gmail:sync", value: { ranAt: Math.floor(Date.now() / 1000) + 9999 } }],
  staff_users: [["boss", "admin", true], ["old", "admin", false], ["vig", "sales manager", true], ["other", "sales manager", true], ["intern", "intern", true]].map(([u, r, a]) => ({ username: u, name: String(u)[0].toUpperCase() + String(u).slice(1), role: r, active: a, email: "", created_at: "1" })),
  roles: [{ key: "sales manager", name: "Sales manager", perms: { schools: "edit" } }, { key: "intern", name: "Intern", perms: { ideas: "edit" } }],
  schools: [{ key: "s1", name: "Little Oaks", type: "Preschool", city: "Jayanagar", status: "Lead", contacts: [{ name: "Mrs. Priya Rao", role: "Principal", email: "Priya@oaks.test", phone: "9800000000" }], notes: "", follow_up: null, follow_up_note: "", folders: {} }, { key: "s2", name: "No Mail School", contacts: [], status: "Lead", type: "", city: "", notes: "", folders: {} }],
  school_emails: [], push_devices: [], activities: [], audit_log: [], sessions: [], workshops: [], message_templates: [], clients: [], bookings: [], family_notes: [], intake: [], client_files: [], transcript_links: [], school_enquiries: [],
};
const tok = (u: string) => [...new TextEncoder().encode(u)].map((b) => b.toString(16)).join("").padEnd(64, "0");
for (const u of T.staff_users) T.sessions.push({ token_hash: await sha(tok(u.username)), username: u.username, staff_users: u, remember: true, last_seen: iso() });
const J = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
const PK: Record<string, string> = { app_settings: "key", push_devices: "endpoint", activities: "email_message_id" }, DEF: any = { school_emails: { note: "", error: "", approved_by: "", approved_at: null, sent_at: null, gmail_id: "", claimed_at: null } };
function rest(u: URL, m: string, body: any) {
  const t = u.pathname.split("/").pop()!, rows = T[t] = T[t] || [];
  const hit = (r: any) => [...u.searchParams].every(([k, v]) => { if (["select", "order", "limit", "on_conflict", "columns"].includes(k)) return true; const i = v.indexOf("."), op = v.slice(0, i), x = v.slice(i + 1), c = r[k] == null ? "" : String(r[k]);
    if (op === "eq") return c === x; if (op === "neq") return c !== x; if (op === "in") return x.slice(1, -1).split(",").map((y) => y.replace(/"/g, "")).includes(c); if (op === "lt") return !!c && c < x; if (op === "is") return c === ""; return true; });
  if (m === "GET") return J(rows.filter(hit).map((r) => ({ ...r })));
  if (m === "POST") return J((Array.isArray(body) ? body : [body]).map((b) => { const old = PK[t] && b[PK[t]] && rows.find((r) => r[PK[t]] === b[PK[t]]); if (old) return Object.assign(old, b); const n = { id: crypto.randomUUID(), created_at: iso(), updated_at: iso(), ...(DEF[t] || {}), ...b }; rows.push(n); return { ...n }; }), 201);
  if (m === "PATCH") { const h = rows.filter(hit); h.forEach((r) => Object.assign(r, body)); return J(h); }
  if (m === "DELETE") { const h = rows.filter(hit); T[t] = rows.filter((r) => !h.includes(r)); return J(h); } return J([]);
}
const mails: string[] = [], prompts: string[] = [], pushes: { to: string; body: Uint8Array; auth: string }[] = []; let gmailDown = false, slow = 0; const real = globalThis.fetch;
globalThis.fetch = async (i: any, init: any = {}) => {
  const rq = i instanceof Request ? i : new Request(i, init), u = new URL(rq.url);
  if (u.host === "db.test") { const t = await rq.text(); return rest(u, rq.method, t ? JSON.parse(t) : null); }
  if (u.host === "oauth2.googleapis.com") return J({ access_token: "a", expires_in: 3600 });
  if (u.pathname.endsWith("/messages/send")) { if (slow) await new Promise((r) => setTimeout(r, slow)); if (gmailDown) return J({ error: { message: "Gmail is down" } }, 400); const raw = JSON.parse(await rq.text()).raw; mails.push(atob(raw.replace(/-/g, "+").replace(/_/g, "/"))); return J({ id: "gm" + mails.length }); }
  if (u.host === "generativelanguage.googleapis.com") { prompts.push(await rq.text()); return J({ candidates: [{ content: { parts: [{ text: JSON.stringify({ subject: "A free parent talk at {school}", body: "Dear {contact},\n\nThank you for your time on Tuesday. We would be glad to hold a free parent talk at {school}. Would 14 or 16 January suit you?\n\nNidhi Rao\nChild Psychologist, Samhithe" }) }] } }] }); }
  if (u.host === "fcm.googleapis.com") { pushes.push({ to: u.pathname, body: new Uint8Array(await rq.arrayBuffer()), auth: rq.headers.get("authorization") || "" }); return new Response(null, { status: u.pathname.includes("gone") ? 410 : 201 }); }
  if (u.host.endsWith("googleapis.com")) return J({ items: [], files: [], messages: [] }); return real(i, init);
};
let handler: any; const realServe = Deno.serve; (Deno as any).serve = (h: any) => { handler = h; return {}; }; await import("../functions/api/index.ts"); (Deno as any).serve = realServe;
if (Deno.args[0] === "serve") { realServe({ port: 8791 }, handler); await new Promise(() => {}); }
let fails = 0; const ok = (c: unknown, m: string) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fails++; };
const call = async (who: string, action: string, b: any = {}) => await (await handler(new Request("http://x", { method: "POST", body: JSON.stringify({ action, token: tok(who), ...b }) }))).json();
// devices: real key pairs, so the test can read each notification the way a phone does
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""), DH = { name: "ECDH", namedCurve: "P-256" }, dev: any = {};
async function device(who: string, name = who) { const k = await crypto.subtle.generateKey(DH, true, ["deriveBits"]) as CryptoKeyPair, pub = new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey)), auth = crypto.getRandomValues(new Uint8Array(16)); dev["/" + name] = { k, pub, auth };
  return call(who, "pushOn", { endpoint: "https://fcm.googleapis.com/" + name, p256dh: b64u(pub), auth: b64u(auth) }); }
async function hk(salt: any, ikm: any, info: any, n: number) { return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]), n * 8)); }
async function read(p: any) { const d = dev[p.to], e = new TextEncoder(), salt = p.body.slice(0, 16), as = p.body.slice(21, 86), sh = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: await crypto.subtle.importKey("raw", as, DH, false, []) }, d.k.privateKey, 256));
  const ikm = await hk(d.auth, sh, new Uint8Array([...e.encode("WebPush: info\0"), ...d.pub, ...as]), 32), key = await crypto.subtle.importKey("raw", await hk(salt, ikm, e.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["decrypt"]);
  const o = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: await hk(salt, ikm, e.encode("Content-Encoding: nonce\0"), 12) }, key, p.body.slice(86))); return JSON.parse(new TextDecoder().decode(o.slice(0, -1))); }

ok((await device("boss")).ok && (await device("vig")).ok && (await device("boss", "gone")).ok, "devices switched on");
ok(!(await call("vig", "pushOn", { endpoint: "https://evil.test/x", p256dh: "A".repeat(87), auth: "A".repeat(22) })).ok && !(await call("vig", "pushOn", { endpoint: "https://fcm.googleapis.com.evil.test/x", p256dh: "A".repeat(87), auth: "A".repeat(22) })).ok, "unknown push addresses refused");
ok((await call("intern", "emails")).ok === false && (await call("intern", "emailSave", { school: "s1" })).ok === false, "role without Schools: refused");
let r = await call("vig", "emails"); ok(r.schools.length === 1 && r.canApprove === false && r.ai, "only schools with an email address can be chosen");
r = await call("vig", "emailDraft", { school: "s1", to: "priya@oaks.test", context: "Met on Tuesday, offer a free parent talk 14 or 16 January" });
ok(r.subject === "A free parent talk at Little Oaks" && r.body.startsWith("Dear Mrs. Priya,"), "AI draft, names filled in here"); ok(!/Little Oaks|Priya|oaks\.test/i.test(prompts[0]), "Google AI never sees the school or contact name");
const base = { school: "s1", to: "priya@oaks.test", subject: r.subject, body: r.body };
ok(!(await call("vig", "emailSave", { ...base, to: "stranger@x.test", submit: true })).ok, "address not in the school's contacts: refused");
ok(!(await call("vig", "emailSave", { ...base, body: r.body + " {date}", submit: true })).ok, "unfilled placeholder: refused");
ok(!(await call("vig", "emailSave", { ...base, sendAt: iso(-60), submit: true })).ok, "time in the past: refused");
r = await call("vig", "emailSave", { ...base, submit: true }); let e = r.email; ok(e.status === "pending" && !mails.length, "sent for approval, nothing sent yet");
const n1 = await read(pushes.find((p) => p.to === "/boss")); ok(n1.title === "Email to approve" && n1.url === "#emails/" + e.id && /^vapid t=.+\..+\..+, k=/.test(pushes[0].auth), "admin's phone gets a readable notification"); ok(!pushes.some((p) => p.to === "/vig") && r.told === 1, "only admins told"); ok(!T.push_devices.some((d) => d.endpoint.endsWith("/gone")), "switched-off device is forgotten");
{ const [h, p, s] = pushes[0].auth.slice(8).split(",")[0].split("."), un = (x: string) => Uint8Array.from(atob(x.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)), k = await crypto.subtle.importKey("raw", un(pushes[0].auth.split("k=")[1]), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]); ok(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, k, un(s), new TextEncoder().encode(h + "." + p)), "notification signature is valid"); }
ok(!(await call("vig", "emailDecide", { id: e.id, version: e.version, to: "approve", now: 1 })).ok && !mails.length, "sales can't approve");
ok(!(await call("other", "emailSave", { ...base, id: e.id, version: e.version })).ok && !(await call("other", "emailDecide", { id: e.id, version: e.version, to: "cancel" })).ok, "a colleague can't change or cancel it");
const old = e.version; e = (await call("vig", "emailSave", { ...base, id: e.id, version: e.version, subject: "Changed", submit: true })).email; ok((await call("boss", "emailDecide", { id: e.id, version: old, to: "approve", now: 1 })).code === "STALE" && !mails.length, "can't approve text that changed after it was opened");
pushes.length = 0; e = (await call("boss", "emailDecide", { id: e.id, version: e.version, to: "back", note: "Add the topic" })).email; ok(e.status === "back" && (await read(pushes[0])).body.includes("Add the topic") && pushes[0].to === "/vig", "sent back with a comment, writer notified");
e = (await call("vig", "emailSave", { ...base, id: e.id, version: e.version, submit: true })).email; e = (await call("boss", "emailDecide", { id: e.id, version: e.version, to: "approve", now: 1 })).email;
ok(e.status === "sent" && mails.length === 1 && /From: .*<nidhi@samhithe\.in>/.test(mails[0]) && /To: priya@oaks\.test/.test(mails[0]), "approved: goes from nidhi@samhithe.in"); ok(T.activities.length === 1 && T.activities[0].owner_key === "s1" && T.activities[0].created_by === "vig" && T.activities[0].email_message_id === "gm1:s1", "logged once on the school");
ok(!(await call("boss", "emailDecide", { id: e.id, version: e.version, to: "approve", now: 1 })).ok && mails.length === 1, "can't be sent twice");
e = (await call("vig", "emailSave", { ...base, sendAt: iso(60), submit: true })).email; e = (await call("boss", "emailDecide", { id: e.id, version: e.version, to: "approve" })).email; const tick = (key = "tickkey") => call("x", "emailTick", { key });
await tick(); ok(e.status === "approved" && mails.length === 1, "scheduled: waits for its time"); ok(!(await tick("wrong")).ok && !(await tick("")).ok, "the timer needs its key");
let x = (await call("vig", "emailSave", { ...base, id: e.id, version: e.version, subject: "Sneaky", sendAt: iso(60), submit: true })).email; ok(x.status === "pending", "a change after approval needs approval again"); x = (await call("boss", "emailDecide", { id: x.id, version: x.version, to: "approve" })).email;
T.school_emails.find((y) => y.id === x.id).send_at = iso(-1); slow = 50; await Promise.all([tick(), tick(), tick()]); slow = 0; ok(mails.length === 2, "due: sent exactly once, even with three timers at once");
e = (await call("vig", "emailSave", { ...base, sendAt: iso(60), submit: true })).email; T.school_emails.find((y) => y.id === e.id).send_at = iso(-5); ok((await call("boss", "emailDecide", { id: e.id, version: e.version, to: "approve" })).code === "LATE", "approving after the planned time asks first");
await tick(); ok(mails.length === 2, "not approved: never sent, even when due"); e = (await call("vig", "emailDecide", { id: e.id, version: e.version, to: "cancel" })).email; ok(e.status === "cancelled", "writer cancels");
gmailDown = true; pushes.length = 0; r = await call("boss", "emailSave", { ...base, submit: true }); ok(r.email.status === "failed" && r.email.error && (await read(pushes[0])).title === "Email not sent", "failure is shown and notified"); gmailDown = false; r = await call("boss", "emailDecide", { id: r.email.id, version: r.email.version, to: "approve", now: 1 }); ok(r.email.status === "sent" && mails.length === 3, "admin tries again");
T.school_emails.push({ ...T.school_emails[0], id: crypto.randomUUID(), status: "sending", claimed_at: iso(-20) }); await tick(); ok(T.school_emails.at(-1)!.status === "failed" && mails.length === 3, "interrupted send is not repeated");
console.log(fails ? fails + " FAILED" : "all passed"); Deno.exit(fails ? 1 : 0);
