// Each person's own Claude: is it connected, how far did the set-up get, and the hand-over of text Claude wrote for a waiting form.
import { db, q, audit } from "./core.ts";
import * as U from "./util.ts";

const URL_ = () => (Deno.env.get("SUPABASE_URL") || "").replace(/\/$/, "") + "/functions/v1/mcp";
const HOUR = 3600000, ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/** The live checks on the Connect page. Only ever about the signed-in person. */
export async function myAi(_b: any, s: any) {
  const [toks, codes, log] = await Promise.all([
    q<any[]>(db.from("mcp_tokens").select("id,created_at,refresh_expires,mcp_clients(client_name)").eq("username", s.u).is("revoked_at", null).gt("refresh_expires", new Date().toISOString()).order("created_at", { ascending: false })),
    q<any[]>(db.from("mcp_codes").select("created_at,used").eq("username", s.u).gt("created_at", ago(HOUR)).order("created_at", { ascending: false }).limit(1)),
    q<any[]>(db.from("audit_log").select("action,detail,at").eq("username", s.u).like("action", "mcp%").gt("at", ago(90 * 24 * HOUR)).order("at", { ascending: false }).limit(100)),
  ]);
  const t = toks[0], good = t && log.filter((x) => x.action.startsWith("mcp:") && !String(x.detail).startsWith("error") && x.at >= t.created_at)[0];
  const lastTry = log.filter((x) => ["mcp-signin-failed", "mcp-connect"].includes(x.action))[0];
  const open = codes[0] && !codes[0].used;   // signed in, but Claude has not picked up the connection yet
  let trouble = "";
  if (!t && lastTry && lastTry.action === "mcp-signin-failed" && lastTry.at > ago(HOUR / 2)) trouble = "password";
  else if (!t && open && codes[0].created_at < ago(60000)) trouble = "unfinished";
  return { ok: true, url: URL_(), signedIn: !!(t || open), allowed: !!t, used: !!good, lastUsed: good ? U.iso(good.at) : "", trouble,
    connections: toks.map((r) => ({ id: r.id, app: (r.mcp_clients && r.mcp_clients.client_name) || "Claude", connected: U.iso(r.created_at) })) };
}
export async function myAiOff(b: any, s: any) {
  const id = String(b.id || ""); if (!/^[0-9a-f-]{36}$/.test(id)) return { ok: false, message: "Unknown connection." };
  const r = await q<any[]>(db.from("mcp_tokens").update({ revoked_at: new Date().toISOString() }).eq("id", id).eq("username", s.u).is("revoked_at", null).select("id"));
  if (!r.length) return { ok: false, message: "That connection is already off." };
  await audit(s.u, "mcp-revoke", "own " + id.slice(0, 8)); return myAi({}, s);
}
/** A form starts waiting for Claude's answer. */
export async function aiAsk(b: any, s: any, can: any) {
  const id = String(b.id || ""), kind = b.kind === "email" ? "email" : "post";
  if (!/^[a-z0-9]{12}$/.test(id)) return { ok: false, message: "Please try again." };
  if (!can(s, kind === "email" ? "schools" : "create", "edit")) return { ok: false, message: "You don't have access to this." };
  await db.from("ai_requests").delete().eq("username", s.u).lt("created_at", ago(24 * HOUR));
  await q(db.from("ai_requests").insert({ id, username: s.u, kind })); return { ok: true };
}
export async function aiGet(b: any, s: any) {
  const r = await q<any[]>(db.from("ai_requests").select("answer,answered_at").eq("id", String(b.id || "")).eq("username", s.u).limit(1));
  return r[0] ? { ok: true, answer: r[0].answer, at: U.iso(r[0].answered_at) } : { ok: false, code: "GONE", message: "This request has expired. Please start again." };
}
