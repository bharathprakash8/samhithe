// Minimal MCP JSON-RPC handler (initialize, ping, tools/list, tools/call, notifications).
import { toolList, callTool } from "./tools.ts";

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const INSTRUCTIONS = "Samhithe Child and Family Wellness admin. Tools read and update client families, sessions, notes, " +
  "follow-ups and the schools pipeline. Client and child details are confidential: use them only for the task the admin asked for. " +
  "Use search_clients to find a family's key before other client tools. Times are India time. draft_email never sends anything.";

type Sess = { u: string, name: string, role: "admin" };

async function one(msg: any, s: Sess): Promise<any | null> {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    if (msg && msg.jsonrpc === "2.0" && ("result" in msg || "error" in msg)) return null; // a response from the client: nothing to send back
    return { jsonrpc: "2.0", id: msg && msg.id !== undefined ? msg.id : null, error: { code: -32600, message: "Invalid request" } };
  }
  const isNote = msg.id === undefined || msg.id === null;
  const ok = (result: unknown) => isNote ? null : { jsonrpc: "2.0", id: msg.id, result };
  const fail = (code: number, message: string) => isNote ? null : { jsonrpc: "2.0", id: msg.id, error: { code, message } };
  const p = msg.params || {};
  switch (msg.method) {
    case "initialize": {
      const want = String(p.protocolVersion || "");
      return ok({ protocolVersion: VERSIONS.includes(want) ? want : VERSIONS[1], capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "samhithe", title: "Samhithe admin", version: "1.0.0" }, instructions: INSTRUCTIONS });
    }
    case "ping": return ok({});
    case "tools/list": return ok({ tools: toolList() });
    case "tools/call": {
      if (!p.name) return fail(-32602, "Missing tool name");
      return ok(await callTool(String(p.name), p.arguments || {}, s));
    }
    case "resources/list": return ok({ resources: [] });
    case "prompts/list": return ok({ prompts: [] });
    default:
      if (msg.method.startsWith("notifications/")) return null;
      return fail(-32601, "Method not found: " + msg.method);
  }
}

/** Returns the JSON-RPC response (object or array), or null when there's nothing to answer (notifications only). */
export async function handleRpc(body: any, s: Sess): Promise<any | null> {
  if (Array.isArray(body)) {
    if (!body.length) return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Empty batch" } };
    const out = (await Promise.all(body.map((m) => one(m, s)))).filter((x) => x !== null);
    return out.length ? out : null;
  }
  return one(body, s);
}
