// Blog screen in the Marketing app: the pipeline, approval, and views.
// Rule: only an admin approves, and only the exact version they read. Any later change by someone else needs a new approval.
import { db, q, audit, todayIST } from "./core.ts";
import * as U from "./util.ts";
import { cleanHtml, livePosts, plain } from "../_shared/blog.ts";

const LIGHT = "slug,title,description,audience,publish_on,status,ask,note,version,updated_by,updated_at,approved_by,approved_at";
const out = (r: any) => ({ slug: r.slug, title: r.title, pageTitle: r.page_title, description: r.description, body: r.body, cta: r.cta, about: r.about, audience: r.audience, date: r.publish_on ? U.ymdStr(r.publish_on) : "",
  status: r.status, ask: r.ask, note: r.note, version: r.version, updatedBy: r.updated_by, updatedAt: U.iso(r.updated_at), approvedBy: r.approved_by, approvedAt: U.iso(r.approved_at) });
const one = async (slug: unknown) => (await q<any[]>(db.from("blog_posts").select("*").eq("slug", String(slug || "")).limit(1)))[0] || null;
const err = (message: string, extra = {}) => ({ ok: false, message, ...extra });
const STALE = "This post was changed while you had it open. Reload it to see the latest text, then try again.";
const ABOUT = "Nidhi Rao is a child psychologist, parent educator and school counsellor in Bengaluru, and the founder of Samhithe – Child and Family Wellness. She holds an MSc in Counselling Psychology. This article is general information and does not replace advice about your own child.";
const CTA: Record<string, any> = {
  Parents: { heading: "Want to talk it through?", text: "A 60-minute online session, ₹1,000.", href: "/booking/", label: "Book a parent consultation" },
  Teachers: { heading: "Want this for your teaching team?", text: "We begin with an observation sheet, so that the session fits your classrooms.", href: "/#contact", label: "Ask about a teacher workshop" },
  Principals: { heading: "Planning something at your school?", text: "Tell us your school’s name, area and the age group.", href: "/#contact", label: "Write to us" },
};

export async function blogList() {
  const rows = await q<any[]>(db.from("blog_posts").select(LIGHT).order("publish_on"));
  const stats = await q<any[]>(db.rpc("blog_stats", { p_today: todayIST() })), views: Record<string, any> = {};
  stats.forEach((v) => views[v.slug] = { total: Number(v.total), d7: Number(v.d7), d30: Number(v.d30), sources: v.sources || {}, days: v.days || {} });
  let live: any[] = [], liveError = ""; try { live = await livePosts(true); } catch (_) { liveError = "The website's list couldn't be read just now, so live posts may be missing here."; }
  const since = stats.map((v) => v.first_day).filter(Boolean).sort()[0] || "";
  return { ok: true, today: todayIST(), posts: rows.map(out), live: live.map((p) => ({ slug: p.slug, title: p.title, description: p.description, date: p.date })), views, since, liveError };
}
export async function blogPost(b: any) { const r = await one(b.slug); return r ? { ok: true, post: out(r) } : err("Post not found."); }

async function write(r: any, s: any, fields: any, action: string) {
  const u = await q<any[]>(db.from("blog_posts").update({ ...fields, version: r.version + 1, updated_by: s.name, updated_at: new Date().toISOString() }).eq("slug", r.slug).eq("version", r.version).select("*"));
  if (!u.length) return err(STALE, { code: "STALE" });
  await audit(s.u, action, r.slug); return { ok: true, post: out(u[0]) };
}
export async function blogNew(b: any, s: any) {
  const title = plain(String(b.title || "")).slice(0, 160); if (title.length < 5) return err("Please write a title.");
  const audience = CTA[b.audience] ? b.audience : "Parents";
  const base = title.normalize("NFKD").toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80).replace(/-+$/, "");
  if (base.length < 3) return err("Please use some English letters in the title; the web address is made from it.");
  const used = new Set([...(await q<any[]>(db.from("blog_posts").select("slug"))).map((r) => r.slug), ...(await livePosts().catch(() => [])).map((p) => p.slug)]);
  let slug = base, n = 2; while (used.has(slug)) slug = base + "-" + n++;
  const r = await q<any[]>(db.from("blog_posts").insert({ slug, title, page_title: title.slice(0, 70), audience, cta: CTA[audience], about: ABOUT, status: "draft", created_by: s.name, updated_by: s.name }).select("*"));
  await audit(s.u, "blog-new", slug); return { ok: true, post: out(r[0]) };
}
export async function blogSave(b: any, s: any) {
  const r = await one(b.slug); if (!r) return err("Post not found.");
  if (Number(b.version) !== r.version) return err(STALE, { code: "STALE" });
  const admin = s.role === "admin", f: any = {};
  if (b.title != null) { f.title = plain(cleanHtml(b.title, true)).slice(0, 160); if (f.title.length < 5) return err("Please write a title."); }
  if (b.description != null) f.description = plain(cleanHtml(b.description, true)).slice(0, 320);
  if (b.body != null) { if (String(b.body).length > 120000) return err("This post is too long to save."); f.body = cleanHtml(b.body); }
  const textChanged = ["title", "description", "body"].some((k) => f[k] != null && f[k] !== r[k]);
  if (f.title && r.page_title === r.title.slice(0, 70)) f.page_title = f.title.slice(0, 70);
  const due = r.status === "approved" && r.publish_on && U.ymdStr(r.publish_on) <= todayIST();
  if (b.date != null) { const d = b.date === "" ? null : U.ymdOk(b.date); if (b.date && !d) return err("Please pick a date.");
    if ((d || "") !== (r.publish_on ? U.ymdStr(r.publish_on) : "")) { if (due) return err("This post is already on the website, so its date can't change."); if (r.status === "approved" && !d) return err("An approved post needs a date."); f.publish_on = d; } }
  if (r.status === "approved" && !admin && (textChanged || f.publish_on !== undefined)) {
    if (due) return err("This post is already on the website. Please ask Nidhi or an admin to change it.");
    f.status = "review"; f.approved_by = ""; f.approved_at = null;      // changed after approval, so it must be read again
  }
  if (r.status === "idea" && textChanged && f.body) f.status = "draft";
  if (due && textChanged) f.modified_on = todayIST();
  return write(r, s, f, "blog-save");
}
/** submit · approve · back (with a comment) · unapprove · hide */
export async function blogMove(b: any, s: any) {
  const r = await one(b.slug), to = String(b.to || ""), admin = s.role === "admin"; if (!r) return err("Post not found.");
  if (Number(b.version) !== r.version) return err(STALE, { code: "STALE" });
  if (to === "submit") {
    if (!["idea", "draft"].includes(r.status)) return err("This post is already waiting for approval.");
    if (plain(r.body).split(" ").length < 100) return err("This post is too short to send for approval.");
    if (!r.description) return err("Please add the short description first."); if (!r.publish_on) return err("Please pick a date first.");
    return write(r, s, { status: "review", note: "" }, "blog-submit");
  }
  if (!admin) return err("Only Nidhi or an admin can do this.");
  if (to === "approve") {
    if (!["review", "draft", "hidden"].includes(r.status)) return err("This post can't be approved right now.");
    if (b.read !== true) return err("Please tick that you have read the post.");
    if (plain(r.body).split(" ").length < 100 || !r.description) return err("This post isn't finished yet. It needs its text and a short description.");
    const d = U.ymdOk(b.date) || (r.publish_on ? U.ymdStr(r.publish_on) : ""); if (!d) return err("Please pick a date.");
    return write(r, s, { status: "approved", publish_on: d < todayIST() ? todayIST() : d, note: "", approved_by: s.name, approved_at: new Date().toISOString() }, "blog-approve");
  }
  if (to === "back") { const note = plain(cleanHtml(b.note, true)).slice(0, 1000); if (!note) return err("Please say what should change."); if (r.status !== "review") return err("This post isn't waiting for approval."); return write(r, s, { status: "draft", note }, "blog-back"); }
  const due = r.status === "approved" && U.ymdStr(r.publish_on) <= todayIST();
  if (to === "unapprove") { if (r.status !== "approved" || due) return err("This post is already on its way to the website. Use Take off the website instead."); return write(r, s, { status: "review", approved_by: "", approved_at: null }, "blog-unapprove"); }
  if (to === "hide") { if (!due) return err("This post isn't on the website."); return write(r, s, { status: "hidden", approved_by: "", approved_at: null }, "blog-hide"); }
  return err("Unknown step.");
}
