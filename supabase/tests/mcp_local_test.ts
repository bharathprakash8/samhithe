// Local smoke test for the MCP function (no database needed for these paths).
// Run: SUPABASE_URL=https://phmbipzohczgvhsyfdth.supabase.co SUPABASE_SERVICE_ROLE_KEY=x deno run -A supabase/tests/mcp_local_test.ts
import { handle } from "../functions/mcp/index.ts";
import { handleRpc } from "../functions/mcp/rpc.ts";
import { redirectMatches } from "../functions/mcp/oauth.ts";
const B = "https://phmbipzohczgvhsyfdth.supabase.co/functions/v1/mcp";
let fails = 0;
const ok = (c: boolean, m: string) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) fails++; };
const get = (p: string, init: RequestInit = {}) => handle(new Request(B + p, init));

let r = await get("/.well-known/oauth-protected-resource"); let j = await r.json();
ok(r.status === 200 && j.resource === B && j.authorization_servers[0] === B, "protected resource metadata");
for (const p of ["/.well-known/openid-configuration", "/.well-known/oauth-authorization-server"]) {
  r = await get(p); j = await r.json();
  ok(r.status === 200 && j.issuer === B && j.code_challenge_methods_supported.includes("S256") && j.registration_endpoint === B + "/oauth/register" && j.token_endpoint_auth_methods_supported.includes("none"), "AS metadata at " + p);
}
r = await get("", { method: "POST", body: "{}" });
ok(r.status === 401 && /resource_metadata="https:\/\/phmbipzohczgvhsyfdth\.supabase\.co\/functions\/v1\/mcp\/\.well-known\/oauth-protected-resource"/.test(r.headers.get("www-authenticate") || ""), "401 + WWW-Authenticate resource_metadata");
r = await get("", { method: "GET" }); ok(r.status === 405, "GET → 405");
r = await get("/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "grant_type=password" }); j = await r.json();
ok(r.status === 400 && j.error === "unsupported_grant_type", "token: unsupported grant");
r = await get("/oauth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: ["https://evil.example/cb"] }) }); j = await r.json();
ok(r.status === 400 && j.error === "invalid_redirect_uri", "register: non-Claude redirect refused");
r = await get("/oauth/approve", { method: "OPTIONS", headers: { origin: "https://www.samhithe.in" } });
ok(r.status === 204 && r.headers.get("access-control-allow-origin") === "https://www.samhithe.in", "CORS preflight for sign-in page");

ok(redirectMatches(["http://localhost/callback"], "http://localhost:4321/callback"), "loopback port-agnostic");
ok(!redirectMatches(["https://claude.ai/api/mcp/auth_callback"], "https://claude.ai/api/mcp/auth_callback/x"), "exact https match");
ok(redirectMatches(["https://claude.ai/api/mcp/auth_callback"], "https://claude.ai/api/mcp/auth_callback"), "claude.ai callback");

const s = { u: "tester", name: "Tester", role: "admin" as const };
j = await handleRpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }, s);
ok(j.result.protocolVersion === "2025-06-18" && j.result.capabilities.tools, "initialize");
ok(await handleRpc({ jsonrpc: "2.0", method: "notifications/initialized" }, s) === null, "notification → no body");
j = await handleRpc({ jsonrpc: "2.0", id: 2, method: "tools/list" }, s);
ok(j.result.tools.length === 13 && j.result.tools.every((t: any) => t.inputSchema && t.inputSchema.type === "object"), "tools/list (" + j.result.tools.length + " tools)");
console.log("  " + j.result.tools.map((t: any) => t.name).join(", "));
j = await handleRpc({ jsonrpc: "2.0", id: 3, method: "nope" }, s); ok(j.error && j.error.code === -32601, "unknown method");
j = await handleRpc([{ jsonrpc: "2.0", id: 4, method: "ping" }, { jsonrpc: "2.0", method: "notifications/x" }], s);
ok(Array.isArray(j) && j.length === 1 && j[0].id === 4, "batch");
console.log(fails ? fails + " FAILED" : "all passed"); Deno.exit(fails ? 1 : 0);
