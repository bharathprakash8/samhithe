// Shared by the admin API (editing, approval) and the public blog function (website feed, view counter).
export const SITE = "https://www.samhithe.in";
export const SOURCES = ["search", "ai", "whatsapp", "instagram", "social", "samhithe", "other", "direct"];

const KEEP: Record<string, string> = { h2: "h2", h3: "h3", p: "p", div: "p", ul: "ul", ol: "ol", li: "li", strong: "strong", b: "strong", em: "em", i: "em", a: "a", br: "br", blockquote: "blockquote",
  table: "table", thead: "thead", tbody: "tbody", tr: "tr", th: "th", td: "td" };
const INLINE = ["strong", "em", "a", "br"], BLOCK = ["h2", "h3", "p", "ul", "ol", "blockquote", "table"];
const okHref = (h: string) => /^(https:\/\/[^\s"'<>]+|mailto:[^\s"'<>@]+@[^\s"'<>]+|\/(?!\/)[^\s"'<>\\]*)$/i.test(h);

/** Keeps only the plain tags a blog post needs. No styles, classes, scripts or odd links; every tag is closed. */
export function cleanHtml(input: unknown, inlineOnly = false): string {
  const s = String(input || "").replace(/\u0000/g, "").replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style|iframe|object|svg|math|template|noscript|textarea|title)\b[\s\S]*?(<\/\1\s*>|$)/gi, "");
  const out: string[] = [], open: string[] = [];
  const shut = (t: string) => { while (open.length) { const x = open.pop()!; out.push("</" + x + ">"); if (x === t) return; } };
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>|([^<]+|<)/g; let m;
  while ((m = re.exec(s))) {
    if (m[4] != null) { out.push(m[4].replace(/</g, "&lt;").replace(/>/g, "&gt;")); continue; }
    const t = KEEP[m[2].toLowerCase()]; if (!t || (inlineOnly && !INLINE.includes(t))) continue;
    if (t === "br") { if (!m[1]) out.push("<br />"); continue; }
    if (m[1]) { if (open.includes(t)) shut(t); continue; }
    if (BLOCK.includes(t) && open.includes("p")) shut("p");
    if (t === "a") {
      const h = m[3].match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i), href = (h ? h[1] ?? h[2] : "").replace(/&amp;/g, "&").trim().replace(/^https:\/\/(www\.)?samhithe\.in\//i, "/");
      if (!okHref(href) || open.includes("a")) continue;
      out.push('<a href="' + href.replace(/&/g, "&amp;") + '">');
    } else out.push("<" + t + ">");
    open.push(t);
  }
  while (open.length) out.push("</" + open.pop() + ">");
  let r = out.join("").replace(/&nbsp;|\u00a0/g, " ");
  for (let i = 0; i < 3; i++) r = r.replace(/<(p|h2|h3|li|strong|em|a|blockquote)(?: href="[^"]*")?>\s*(<br \/>)?\s*<\/\1>/g, "");
  return r.replace(/(<\/(?:p|h2|h3|ul|ol|table|blockquote)>)\s*(?=<)/g, "$1\n").trim();
}
export const plain = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

let memo: { at: number; posts: any[] } | null = null;
/** Posts that are on the website now (teacher posts from AgentGrow included). */
export async function livePosts(fresh = false): Promise<any[]> {
  if (memo && !fresh && Date.now() - memo.at < 300000) return memo.posts;
  try {
    const r = await fetch(SITE + "/blog/posts.json?t=" + Math.floor(Date.now() / 60000), { signal: AbortSignal.timeout(6000) }); if (!r.ok) throw new Error("status " + r.status);
    const p = await r.json(); if (!Array.isArray(p)) throw new Error("not a list");
    memo = { at: Date.now(), posts: p };
  } catch (e) { console.error("posts.json", e); if (!memo) throw new Error("website list unavailable"); }
  return memo!.posts;
}
