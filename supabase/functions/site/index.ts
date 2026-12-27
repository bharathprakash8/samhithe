// Counts website visits, page views and button clicks for the Analytics app. Called by assets/analytics.js.
//   POST { k: "visit" | "view" | "click" | "section", p: page, l: label }
// No cookies; no address, device or person is stored, only a daily total.
import { db, q } from "../_shared/db.ts";
import { livePosts, SITE, SOURCES } from "../_shared/blog.ts";

const ORIGINS = [SITE, "https://samhithe.in"];
const BOT = /bot|crawl|spider|slurp|preview|headless|lighthouse|monitor|curl|wget|python|facebookexternalhit|whatsapp\//i;
const PAGES = ["/", "/blog/", "/privacy/"];
const LABELS: Record<string, string[]> = { visit: SOURCES, view: [""], click: ["whatsapp", "book", "email", "instagram", "enquiry"], section: ["home", "about", "services", "contact"] };
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

export async function handle(req: Request): Promise<Response> {
  const origin = req.headers.get("origin") || "", cors = { "Access-Control-Allow-Origin": ORIGINS.includes(origin) ? origin : SITE, "Vary": "Origin" };
  const done = new Response(null, { status: 204, headers: cors });
  try {
    if (req.method !== "POST" || !ORIGINS.includes(origin) || BOT.test(req.headers.get("user-agent") || "bot")) return done;
    const raw = await req.text(); if (raw.length > 400) return done;
    let b: any; try { b = JSON.parse(raw); } catch (_) { return done; }
    const kind = String(b?.k || ""), page = String(b?.p || ""), label = String(b?.l || "");
    if (!Object.hasOwn(LABELS, kind) || !LABELS[kind].includes(label)) return done;
    if (!PAGES.includes(page)) { const m = page.match(/^\/blog\/([a-z0-9-]{3,120})\/$/); if (!m || !(await livePosts()).some((p) => p.slug === m[1])) return done; }
    await q(db.rpc("site_hit", { p_day: today(), p_kind: kind, p_page: page, p_label: label }));
    return done;
  } catch (e) { console.error(e); return new Response(null, { status: 503, headers: cors }); }
}
if (import.meta.main) Deno.serve(handle);
