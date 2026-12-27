// Public side of the blog. No sign-in, so it gives out only what is already meant to be public.
//   GET   posts that are approved AND due, for the website's publisher (.github/workflows/blog.yml)
//   POST  { slug, ref } counts one view. No cookies; no address, device or person is stored, only a daily total.
import { db, q } from "../_shared/db.ts";
import { livePosts, SITE, SOURCES } from "../_shared/blog.ts";

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const ORIGINS = [SITE, "https://samhithe.in"];
const BOT = /bot|crawl|spider|slurp|preview|headless|lighthouse|monitor|curl|wget|python|facebookexternalhit|whatsapp\//i;

export async function handle(req: Request): Promise<Response> {
  const origin = req.headers.get("origin") || "", cors = { "Access-Control-Allow-Origin": ORIGINS.includes(origin) ? origin : SITE, "Vary": "Origin" };
  try {
    if (req.method === "GET") {
      const rows = await q<any[]>(db.from("blog_posts").select("slug,title,page_title,description,body,cta,about,publish_on,modified_on").eq("status", "approved").lte("publish_on", today()).order("publish_on"));
      const hidden = await q<any[]>(db.from("blog_posts").select("slug").eq("status", "hidden"));
      return new Response(JSON.stringify({ ok: true, posts: rows, hidden: hidden.map((r) => r.slug) }), { headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });
    }
    const done = new Response(null, { status: 204, headers: cors });
    if (req.method !== "POST" || !ORIGINS.includes(origin) || BOT.test(req.headers.get("user-agent") || "bot")) return done;
    const raw = await req.text(); if (raw.length > 500) return done;
    let b: any; try { b = JSON.parse(raw); } catch (_) { return done; }
    const slug = String(b?.slug || ""), source = SOURCES.includes(b?.ref) ? b.ref : "other";
    if (!(await livePosts()).some((p) => p.slug === slug)) return done;
    await q(db.rpc("blog_hit", { p_slug: slug, p_day: today(), p_source: source }));
    return done;
  } catch (e) { console.error(e); return new Response(JSON.stringify({ ok: false }), { status: 503, headers: { ...cors, "Content-Type": "application/json" } }); }
}
if (import.meta.main) Deno.serve(handle);
