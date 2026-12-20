// "Connect Google" for Samhithe Admin. An admin opens  …/functions/v1/google-auth?start=1&t=<their session token>,
// signs in to Google, and the refresh token is kept in the locked app_settings row "google:oauth".
// Env: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET (set as Edge Function secrets in the Supabase dashboard).
import { db, q, getSetting, setSetting, delSetting } from "../_shared/db.ts";

const BACK = "https://www.samhithe.in/admin-beta/#settings";
const SCOPES = [
  "openid", "email",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/calendar.freebusy",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/drive",
];
const redirectUri = () => Deno.env.get("SUPABASE_URL")!.replace(/\/$/, "") + "/functions/v1/google-auth";
const page = (msg: string, status = 400) => new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="font-family:system-ui;padding:40px;max-width:520px;margin:auto;color:#2B2622"><h2 style="font-family:Georgia,serif;font-weight:400">Samhithe Admin</h2><p>' + msg + '</p><p><a href="' + BACK + '">Back to the admin</a></p></body>', { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
const go = (url: string) => new Response(null, { status: 302, headers: { Location: url } });
async function sha(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
async function isAdmin(token: string) {
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const r = await q<any[]>(db.from("sessions").select("username, staff_users(role, active)").eq("token_hash", await sha(token)).limit(1));
  const u: any = r[0] && r[0].staff_users;
  return u && u.active && String(u.role).trim().toLowerCase() === "admin" ? r[0].username : null;
}

Deno.serve(async (req) => {
  const url = new URL(req.url), p = url.searchParams;
  const id = Deno.env.get("GOOGLE_CLIENT_ID"), secret = Deno.env.get("GOOGLE_CLIENT_SECRET");
  if (!id || !secret) return page("Google is not set up yet: the GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET secrets are missing in Supabase.", 500);
  try {
    if (p.get("start")) {
      const who = await isAdmin(String(p.get("t") || ""));
      if (!who) return page("Please sign in to the admin as an admin first, then use “Connect Google” again.", 403);
      const st = crypto.randomUUID().replace(/-/g, "");
      await setSetting("google:state:" + st, { by: who, exp: Date.now() + 10 * 60000 });
      return go("https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
        client_id: id, redirect_uri: redirectUri(), response_type: "code", scope: SCOPES.join(" "),
        access_type: "offline", prompt: "consent", include_granted_scopes: "true", state: st,
      }));
    }
    if (p.get("error")) return page("Google sign-in was cancelled (" + p.get("error")!.replace(/[<>&"]/g, "") + "). Nothing was changed.");
    const code = p.get("code"), st = String(p.get("state") || "");
    if (!code || !/^[a-f0-9]{32}$/.test(st)) return page("This link is not valid. Start again from the admin.");
    const saved = await getSetting<any>("google:state:" + st, null);
    await delSetting("google:state:" + st);
    if (!saved || saved.exp < Date.now()) return page("This sign-in link has expired. Start again from the admin.");
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: id, client_secret: secret, redirect_uri: redirectUri(), grant_type: "authorization_code" }),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) return page("Google did not accept the sign-in (" + String(j.error_description || j.error || r.status).replace(/[<>&"]/g, "") + "). Please try again.");
    const old = await getSetting<any>("google:oauth", null);
    const refresh = j.refresh_token || (old && old.refresh_token);
    if (!refresh) return page("Google did not return offline access. Remove Samhithe Admin from your Google account's third-party access and connect again.");
    let email = "";
    try { const u = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: "Bearer " + j.access_token } }).then((x) => x.json()); email = String(u.email || ""); } catch (_) { /* optional */ }
    await setSetting("google:oauth", { refresh_token: refresh, email, scope: j.scope || "", connected_at: new Date().toISOString(), by: saved.by });
    try { await db.from("audit_log").insert({ username: saved.by, action: "google-connected", detail: email }); } catch (_) { /* never block */ }
    return go(BACK + "?google=connected");
  } catch (e) {
    console.error(e);
    return page("Something went wrong while connecting Google. Please try again.", 500);
  }
});
