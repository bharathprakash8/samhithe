// Samhithe MCP server: lets an admin connect their own Claude (custom connector) to the Samhithe admin data.
// Streamable HTTP transport (stateless: POST JSON-RPC → JSON response), OAuth 2.1 bearer tokens.
// URL to add in Claude: https://phmbipzohczgvhsyfdth.supabase.co/functions/v1/mcp
import * as A from "./oauth.ts";
import { handleRpc } from "./rpc.ts";

export async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url);
  // Supabase passes "/mcp/…" (locally it may be "/functions/v1/mcp/…"). Everything after "/mcp" is our route.
  const m = url.pathname.match(/\/mcp(\/.*)?$/), path = ((m && m[1]) || "/").replace(/\/+$/, "") || "/";

  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...A.ANY_CORS, ...A.siteCors(req) } });

  // Discovery. The authorization-server document is served at every path a client might derive from the issuer
  // that this function can actually answer (OIDC path-appending form, plus the RFC 8414 suffix form).
  if (req.method === "GET" && /^\/\.well-known\/oauth-protected-resource(\/.*)?$/.test(path)) return A.protectedResource();
  if (req.method === "GET" && /^\/\.well-known\/(oauth-authorization-server|openid-configuration)(\/.*)?$/.test(path)) return A.authServer();
  if (req.method === "GET" && path === "/oauth/jwks") return A.json({ keys: [] }, 200, A.ANY_CORS);

  if (req.method === "POST" && path === "/oauth/register") return A.register(req);
  if (req.method === "POST" && path === "/oauth/token") return A.token(req);
  if (req.method === "POST" && path === "/oauth/revoke") return A.revoke(req);
  if (req.method === "GET" && path === "/oauth/client") return A.clientInfo(url, req);
  if (req.method === "POST" && path === "/oauth/approve") return A.approve(req);

  if (path === "/" || path === "/mcp") {
    if (req.method !== "POST") return new Response(JSON.stringify({ error: "Use POST for MCP requests." }), { status: 405, headers: { "Allow": "POST, OPTIONS", "Content-Type": "application/json", ...A.ANY_CORS } });
    const auth = req.headers.get("authorization");
    if (!auth) return A.unauthorized(false);
    const s = await A.bearer(req);
    if (!s) return A.unauthorized(true);
    let body: any;
    try { body = JSON.parse(await req.text()); } catch (_) {
      return A.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400, A.ANY_CORS);
    }
    const out = await handleRpc(body, s);
    if (out === null) return new Response(null, { status: 202, headers: A.ANY_CORS });
    return A.json(out, 200, A.ANY_CORS);
  }
  return A.json({ error: "not_found" }, 404, A.ANY_CORS);
}

if (import.meta.main) {
  Deno.serve(async (req) => {
    try { return await handle(req); } catch (e) {
      console.error(e);
      return A.json({ error: "server_error", error_description: "Something went wrong." }, 500, A.ANY_CORS);
    }
  });
}
