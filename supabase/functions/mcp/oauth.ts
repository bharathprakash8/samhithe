// OAuth 2.1 for the Samhithe Claude connector (MCP authorization spec + Claude's connector requirements):
// protected-resource metadata, authorization-server metadata (served under the function path because Supabase
// can't serve /.well-known at the domain root), Dynamic Client Registration, authorization code + PKCE S256,
// rotating refresh tokens. Tokens and codes are stored only as SHA-256 hashes.
import { db, q, getSetting } from "../_shared/db.ts";
import * as U from "../api/util.ts";

const SUPA = (Deno.env.get("SUPABASE_URL") || "https://phmbipzohczgvhsyfdth.supabase.co").replace(/\/$/, "");
export const BASE = (Deno.env.get("MCP_BASE_URL") || SUPA + "/functions/v1/mcp").replace(/\/$/, "");
/** The sign-in page lives on the website (Supabase's default domain may not serve HTML). */
export const SIGNIN = Deno.env.get("MCP_SIGNIN_URL") || "https://www.samhithe.in/connect/claude/";
export const PRM_URL = BASE + "/.well-known/oauth-protected-resource";
export const SCOPE = "samhithe";

const ACCESS_TTL = 30 * 86400, REFRESH_TTL = 90 * 86400, CODE_TTL = 5 * 60;
const SITE_ORIGINS = ["https://www.samhithe.in", "https://samhithe.in"];

export const json = (o: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers } });
const oerr = (error: string, description: string, status = 400, headers: Record<string, string> = {}) => json({ error, error_description: description }, status, headers);

export function siteCors(req: Request): Record<string, string> {
  const o = req.headers.get("origin") || "";
  return SITE_ORIGINS.includes(o) ? { "Access-Control-Allow-Origin": o, "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Vary": "Origin" } : {};
}
export type Sess = { u: string, name: string, role: string, perms: Record<string, string> | null, tokenId?: string };
const ANY_CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, content-type, mcp-protocol-version", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };

/* ───────── discovery ───────── */
export function protectedResource() {
  return json({ resource: BASE, authorization_servers: [BASE], scopes_supported: [SCOPE], bearer_methods_supported: ["header"],
    resource_name: "Samhithe admin", resource_documentation: "https://www.samhithe.in/connect/claude/" }, 200, ANY_CORS);
}
export function authServer() {
  return json({
    issuer: BASE,
    authorization_endpoint: SIGNIN,
    token_endpoint: BASE + "/oauth/token",
    registration_endpoint: BASE + "/oauth/register",
    revocation_endpoint: BASE + "/oauth/revoke",
    jwks_uri: BASE + "/oauth/jwks",
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [SCOPE, "offline_access"],
    subject_types_supported: ["public"],
    id_token_signing_alg_values_supported: ["RS256"],
    authorization_response_iss_parameter_supported: true,
    service_documentation: "https://www.samhithe.in/connect/claude/",
  }, 200, ANY_CORS);
}

/* ───────── redirect URIs ───────── */
/** Only Claude may register: claude.ai / claude.com callbacks, or a loopback redirect (Claude Code). */
function redirectAllowed(u: string) {
  try {
    const x = new URL(u);
    if (x.hash) return false;
    if (x.protocol === "https:" && ["claude.ai", "claude.com", "www.claude.ai", "www.claude.com"].includes(x.hostname)) return true;
    if (x.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(x.hostname)) return true;
    return false;
  } catch (_) { return false; }
}
const isLoopback = (x: URL) => x.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(x.hostname);
/** Exact match, except loopback redirects match whatever the port (RFC 8252 §7.3, as Claude Code needs). */
export function redirectMatches(registered: string[], uri: string) {
  let u: URL; try { u = new URL(uri); } catch (_) { return false; }
  return registered.some((r) => {
    if (r === uri) return true;
    try { const x = new URL(r); return isLoopback(x) && isLoopback(u) && x.hostname === u.hostname && x.pathname === u.pathname && x.search === u.search; } catch (_) { return false; }
  });
}

/* ───────── Dynamic Client Registration (RFC 7591) ───────── */
export async function register(req: Request) {
  let b: any; try { b = await req.json(); } catch (_) { return oerr("invalid_client_metadata", "Body must be JSON.", 400, ANY_CORS); }
  const uris: string[] = Array.isArray(b.redirect_uris) ? b.redirect_uris.map(String) : [];
  if (!uris.length || uris.length > 10) return oerr("invalid_redirect_uri", "Give 1–10 redirect_uris.", 400, ANY_CORS);
  const bad = uris.filter((u) => !redirectAllowed(u));
  if (bad.length) return oerr("invalid_redirect_uri", "This server only accepts Claude's redirect URIs.", 400, ANY_CORS);
  const method = String(b.token_endpoint_auth_method || "none");
  if (method !== "none") return oerr("invalid_client_metadata", "Only public clients (token_endpoint_auth_method \"none\") are supported.", 400, ANY_CORS);
  const client_id = "mcp_" + U.rand().slice(0, 32), name = String(b.client_name || "Claude").slice(0, 80);
  await q(db.from("mcp_clients").insert({ client_id, client_name: name, redirect_uris: uris }));
  return json({ client_id, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: name, redirect_uris: uris,
    grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", scope: SCOPE }, 201, ANY_CORS);
}
async function client(id: string) {
  const r = await q<any[]>(db.from("mcp_clients").select("*").eq("client_id", String(id || "")).limit(1));
  return r[0] || null;
}

/* ───────── sign-in page helpers (called by www.samhithe.in/connect/claude/) ───────── */
const sameResource = (r: string) => !r || r.replace(/\/$/, "") === BASE;

function checkAuthorizeParams(p: Record<string, string>, c: any): string {
  if (!c) return "This connection request isn't recognised. Start again from Claude.";
  if (!redirectMatches(c.redirect_uris || [], p.redirect_uri)) return "The return address doesn't match this connection. Start again from Claude.";
  if ((p.response_type || "code") !== "code") return "Unsupported response type.";
  if (!p.code_challenge || (p.code_challenge_method || "") !== "S256") return "This request is missing its security check (PKCE). Start again from Claude.";
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(p.code_challenge)) return "Invalid security check value.";
  if (!sameResource(p.resource || "")) return "This request is for a different server.";
  return "";
}
export async function clientInfo(url: URL, req: Request) {
  const p = Object.fromEntries(url.searchParams);
  const c = await client(p.client_id), problem = checkAuthorizeParams(p, c);
  let host = ""; try { host = new URL(p.redirect_uri).host; } catch (_) { /* shown as blank */ }
  return json({ ok: !problem, message: problem, name: c ? c.client_name : "", redirectHost: host,
    loopbackOnly: c ? (c.redirect_uris || []).every((u: string) => { try { return isLoopback(new URL(u)); } catch (_) { return false; } }) : false }, 200, siteCors(req));
}

/** Same password scheme and lockout as the admin sign-in. Any active member of staff may connect; what Claude can reach follows their role. */
async function verifyStaff(username: string, password: string): Promise<{ ok: true, user: any } | { ok: false, message: string }> {
  const generic = { ok: false as const, message: "Wrong username or password." };
  const n = String(username || "").trim().toLowerCase();
  const r = n ? await q<any[]>(db.from("staff_users").select("*").eq("username", n).limit(1)) : [];
  const u = r[0];
  if (!u || !u.active) { await new Promise((x) => setTimeout(x, 500)); await audit(n.slice(0, 40), "mcp-signin-failed", "unknown user"); return generic; }
  const now = Date.now(), locked = u.locked_until ? new Date(u.locked_until).getTime() : 0;
  if (locked > now) return { ok: false, message: "Too many wrong attempts. Try again in " + Math.ceil((locked - now) / 60000) + " minutes." };
  if (!u.hash) return { ok: false, message: "This account has no password yet. Set one in the Samhithe admin first." };
  const pepper = (await getSetting<any>("pepper", { v: "" })).v as string;
  let failed = locked && locked <= now ? 0 : (u.failed || 0);
  if (await U.hashPw(String(password || ""), u.salt, pepper) !== u.hash) {
    failed++;
    await q(db.from("staff_users").update({ failed, locked_until: failed >= U.CFG.MAX_FAILS ? new Date(now + U.CFG.LOCK_MINUTES * 60000).toISOString() : null }).eq("username", u.username));
    await audit(u.username, "mcp-signin-failed", "attempt " + failed); return generic;
  }
  await q(db.from("staff_users").update({ failed: 0, locked_until: null }).eq("username", u.username));
  return { ok: true, user: u };
}

export async function approve(req: Request) {
  const cors = siteCors(req);
  let b: any; try { b = await req.json(); } catch (_) { return json({ ok: false, message: "Bad request." }, 400, cors); }
  const p: Record<string, string> = {}; ["client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method", "scope", "resource", "response_type"].forEach((k) => p[k] = String(b[k] ?? ""));
  const c = await client(p.client_id), problem = checkAuthorizeParams(p, c);
  if (problem) return json({ ok: false, message: problem }, 200, cors);
  const back = new URL(p.redirect_uri);
  if (b.deny) {
    back.searchParams.set("error", "access_denied"); if (p.state) back.searchParams.set("state", p.state); back.searchParams.set("iss", BASE);
    return json({ ok: true, redirect: back.toString() }, 200, cors);
  }
  const v = await verifyStaff(String(b.username || ""), String(b.password || ""));
  if (!v.ok) return json({ ok: false, message: v.message }, 200, cors);
  const code = U.rand();
  await q(db.from("mcp_codes").insert({ code_hash: await U.sha(code), client_id: c.client_id, username: v.user.username, redirect_uri: p.redirect_uri,
    code_challenge: p.code_challenge, scope: p.scope || SCOPE, resource: p.resource || BASE, expires_at: new Date(Date.now() + CODE_TTL * 1000).toISOString() }));
  await audit(v.user.username, "mcp-connect", (c.client_name || "Claude") + " → " + back.host);
  back.searchParams.set("code", code); if (p.state) back.searchParams.set("state", p.state); back.searchParams.set("iss", BASE);
  return json({ ok: true, redirect: back.toString() }, 200, cors);
}

/* ───────── token endpoint ───────── */
async function formOf(req: Request): Promise<Record<string, string>> {
  const ct = req.headers.get("content-type") || "";
  if (ct.includes("application/json")) { try { const j = await req.json(); return Object.fromEntries(Object.entries(j).map(([k, v]) => [k, String(v ?? "")])); } catch (_) { return {}; } }
  const t = await req.text(); return Object.fromEntries(new URLSearchParams(t));
}
async function s256(verifier: string) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  let bin = ""; d.forEach((x) => bin += String.fromCharCode(x));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function issue(row: { id?: string, client_id: string, username: string, scope: string }) {
  const access = U.rand(), refresh = U.rand(), now = Date.now();
  const fields = { access_hash: await U.sha(access), refresh_hash: await U.sha(refresh), access_expires: new Date(now + ACCESS_TTL * 1000).toISOString(),
    refresh_expires: new Date(now + REFRESH_TTL * 1000).toISOString() };
  if (row.id) await q(db.from("mcp_tokens").update(fields).eq("id", row.id));
  else await q(db.from("mcp_tokens").insert({ ...fields, client_id: row.client_id, username: row.username, scope: row.scope }));
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL, refresh_token: refresh, scope: row.scope || SCOPE };
}
export async function token(req: Request) {
  const f = await formOf(req), grant = f.grant_type || "";
  if (grant === "authorization_code") {
    if (!f.code || !f.code_verifier) return oerr("invalid_request", "code and code_verifier are required.", 400, ANY_CORS);
    // Mark the code used in the same statement that reads it, so it can only ever be exchanged once.
    const rows = await q<any[]>(db.from("mcp_codes").update({ used: true }).eq("code_hash", await U.sha(f.code)).eq("used", false).select("*"));
    const c = rows[0];
    if (!c || new Date(c.expires_at).getTime() < Date.now()) return oerr("invalid_grant", "The code is invalid, used or expired.", 400, ANY_CORS);
    if (f.client_id && f.client_id !== c.client_id) return oerr("invalid_grant", "The code was issued to another client.", 400, ANY_CORS);
    if (f.redirect_uri && f.redirect_uri !== c.redirect_uri) return oerr("invalid_grant", "redirect_uri doesn't match.", 400, ANY_CORS);
    if (await s256(f.code_verifier) !== c.code_challenge) return oerr("invalid_grant", "PKCE verification failed.", 400, ANY_CORS);
    if (f.resource && !sameResource(f.resource)) return oerr("invalid_target", "Unknown resource.", 400, ANY_CORS);
    const u = await activeStaff(c.username); if (!u) return oerr("invalid_grant", "This account can no longer connect.", 400, ANY_CORS);
    return json(await issue({ client_id: c.client_id, username: c.username, scope: c.scope }), 200, ANY_CORS);
  }
  if (grant === "refresh_token") {
    if (!f.refresh_token) return oerr("invalid_request", "refresh_token is required.", 400, ANY_CORS);
    const rows = await q<any[]>(db.from("mcp_tokens").select("*").eq("refresh_hash", await U.sha(f.refresh_token)).limit(1));
    const t = rows[0];
    if (!t || t.revoked_at || new Date(t.refresh_expires).getTime() < Date.now()) return oerr("invalid_grant", "The refresh token is invalid or expired.", 400, ANY_CORS);
    if (f.client_id && f.client_id !== t.client_id) return oerr("invalid_grant", "The refresh token belongs to another client.", 400, ANY_CORS);
    const u = await activeStaff(t.username); if (!u) return oerr("invalid_grant", "This account can no longer connect.", 400, ANY_CORS);
    return json(await issue({ id: t.id, client_id: t.client_id, username: t.username, scope: t.scope }), 200, ANY_CORS);
  }
  return oerr("unsupported_grant_type", "Use authorization_code or refresh_token.", 400, ANY_CORS);
}
export async function revoke(req: Request) {
  const f = await formOf(req), h = f.token ? await U.sha(f.token) : "";
  if (h) {
    await db.from("mcp_tokens").update({ revoked_at: new Date().toISOString() }).eq("access_hash", h);
    await db.from("mcp_tokens").update({ revoked_at: new Date().toISOString() }).eq("refresh_hash", h);
  }
  return new Response(null, { status: 200, headers: ANY_CORS });
}

/* ───────── bearer check for MCP calls ───────── */
async function activeStaff(username: string) {
  const r = await q<any[]>(db.from("staff_users").select("username,name,role,active").eq("username", username).limit(1));
  return r[0] && r[0].active ? r[0] : null;
}
/** The role's permissions, read fresh on every call, so a change in Users & roles applies at once. (Same rules as api/auth.ts, which can't be imported here because it starts the api server.) */
async function permsOf(role: string): Promise<Record<string, string>> {
  const r = await q<any[]>(db.from("roles").select("perms").eq("key", role).limit(1)); return (r[0] && r[0].perms) || {};
}
export function unauthorized(invalid = false) {
  const h = 'Bearer resource_metadata="' + PRM_URL + '", scope="' + SCOPE + '"' + (invalid ? ', error="invalid_token", error_description="The access token is missing, expired or revoked."' : "");
  return json({ error: invalid ? "invalid_token" : "unauthorized", error_description: "Sign in to Samhithe to use this connector." }, 401, { "WWW-Authenticate": h, ...ANY_CORS, "Access-Control-Expose-Headers": "WWW-Authenticate" });
}
/** Returns the signed-in person for a Bearer token, or null. */
export async function bearer(req: Request): Promise<Sess | null> {
  const m = (req.headers.get("authorization") || "").match(/^Bearer\s+([A-Za-z0-9\-._~+/]+=*)$/i);
  if (!m) return null;
  const rows = await q<any[]>(db.from("mcp_tokens").select("*").eq("access_hash", await U.sha(m[1])).limit(1));
  const t = rows[0];
  if (!t || t.revoked_at || new Date(t.access_expires).getTime() < Date.now()) return null;
  const u = await activeStaff(t.username); if (!u) return null;
  if (!t.last_used || Date.now() - new Date(t.last_used).getTime() > 60000) db.from("mcp_tokens").update({ last_used: new Date().toISOString() }).eq("id", t.id).then(() => {});
  const role = String(u.role || "").trim().toLowerCase().replace(/\s+/g, " ") || "assistant";
  return { u: u.username, name: u.name || u.username, role, perms: role === "admin" ? null : await permsOf(role), tokenId: t.id };
}

export async function audit(user: string, action: string, detail = "") {
  try { await db.from("audit_log").insert({ username: user || "", action, detail: String(detail).slice(0, 300) }); } catch (_) { /* never block */ }
}
export { ANY_CORS };
