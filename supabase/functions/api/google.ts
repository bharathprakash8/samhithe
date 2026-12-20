// Link to Google: the Apps Script helper (URL + shared secret from the locked app_settings row "helper") and Gemini.
import { getSetting } from "./core.ts";
let HELPER: { url: string; secret: string } | null = null;
export async function helperCfg() {
  if (!HELPER) { const h = await getSetting<any>("helper", {}); HELPER = { url: h.url || "", secret: h.secret || "" }; }
  return HELPER;
}
export function geminiGenerate(apiKey: string, model: string, prompt: string) {
  return fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
    method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { responseMimeType: "application/json", temperature: 0.8 } }) });
}
/** Call the Apps Script helper with the shared secret. */
export async function gas(op: string, payload: Record<string, unknown>) {
  const h = await helperCfg(); if (!h.url || !h.secret) throw new Error("Google helper not configured");
  const r = await fetch(h.url, { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ action: "helper", secret: h.secret, op, ...payload }), redirect: "follow" });
  const t = await r.text(); let o: any; try { o = JSON.parse(t); } catch (_) { throw new Error("Google helper error"); }
  if (o && o.ok === false && o.helperError) throw new Error(o.message || "Google helper error");
  return o;
}
/** True when a call to the internal endpoint carries the helper's shared secret. */
export async function helperAllowed(b: any) {
  const h = await helperCfg(); return !!h.secret && String(b.secret || "") === h.secret;
}
