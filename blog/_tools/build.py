#!/usr/bin/env python3
"""Keeps the Samhithe blog tidy. Python standard library only; safe to run any number of times.

  python3 blog/_tools/build.py                 publish posts that are approved and due in the admin (Marketing > Blog)
  python3 blog/_tools/build.py --feed x.json   the same, from a saved copy of that list (for testing)

The admin gives out only approved, due posts. A post disappears from the website only if the admin names it as
hidden, so an empty or failed answer never removes anything.
Each run also: turns repeated posts into redirects (redirects.json), names Nidhi as the author in each post's
hidden data, adds the view counter, and rebuilds blog/index.html and sitemap.xml. AgentGrow adds posts through
blog/posts.json, _post.html and _index.html, so those keep the format it expects.
"""
import datetime as dt, html, json, re, shutil, sys, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BLOG, TOOLS = ROOT / "blog", ROOT / "blog" / "_tools"
FEED = "https://phmbipzohczgvhsyfdth.supabase.co/functions/v1/blog"
SITE = "https://www.samhithe.in"
AUTHOR = {"@type": "Person", "@id": SITE + "/#nidhi-rao", "name": "Nidhi Rao",
          "jobTitle": "Child Psychologist", "url": SITE + "/#about"}
esc = lambda s: html.escape(s, quote=True)
load = lambda p: json.loads(p.read_text(encoding="utf-8"))


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists() or path.read_text(encoding="utf-8") != text:
        path.write_text(text, encoding="utf-8")
        print("wrote", path.relative_to(ROOT))


def ld(obj):
    # "<" is escaped so that no text can close the script tag
    body = json.dumps(obj, ensure_ascii=False).replace("<", "\\u003c")
    return '<script type="application/ld+json">\n  ' + body + "\n  </script>"


def human(date):
    d = dt.date.fromisoformat(date)
    return f"{d:%b} {d.day}, {d.year}"


TAG = re.compile(r'</?(?:h2|h3|p|ul|ol|li|strong|em|blockquote|table|thead|tbody|tr|th|td)>|<br />|<a href="[^"<>]+">|</a>')


def feed():
    try:
        if "--feed" in sys.argv:
            data = load(Path(sys.argv[sys.argv.index("--feed") + 1]))
        else:
            with urllib.request.urlopen(urllib.request.Request(FEED, headers={"User-Agent": "samhithe-publisher"}), timeout=30) as r:
                data = json.load(r)
        assert data["ok"] is True
    except Exception as e:
        print("::warning::The admin's list of posts could not be read, so no post was added or removed:", e)
        return [], []
    good = []
    for d in data["posts"]:
        # the admin already cleans the text; this is a second lock on the door
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]{2,119}", d["slug"]) or "<" in TAG.sub("", d["body"] + d["cta"]["text"]):
            print("::warning::Skipped a post with unexpected code in it:", d["slug"][:120])
            continue
        good.append(d)
    return good, [s for s in data["hidden"] if re.fullmatch(r"[a-z0-9][a-z0-9-]{2,119}", s)]


def links(body, live):
    """A link to a post that isn't on the website yet stays as plain words until it is."""
    return re.sub(r'<a href="/blog/([a-z0-9-]+)/">(.*?)</a>', lambda m: m[0] if m[1] in live else m[2], body, flags=re.S)


def render(d, live):
    url, c, body = f"{SITE}/blog/{d['slug']}/", d["cta"], links(d["body"], live)
    body = body.replace("<h2>Frequently asked questions</h2>", '<h2 id="faq">Frequently asked questions</h2>')
    strip = lambda h: html.unescape(re.sub(r"\s+", " ", re.sub("<.*?>", " ", h))).strip()
    faq = [(strip(q), strip(a)) for q, a in re.findall(r"<h3>(.*?)</h3>\s*((?:<(?:p|ul|ol)>.*?</(?:p|ul|ol)>\s*)+)", body.split('id="faq"', 1)[1], re.S)] if 'id="faq"' in body else []
    words = len(re.sub("<.*?>", " ", body).split())
    data = ld({"@context": "https://schema.org", "@type": "BlogPosting", "headline": d["title"],
               "description": d["description"], "datePublished": d["publish_on"], "dateModified": d["modified_on"] or d["publish_on"],
               "author": AUTHOR, "publisher": {"@type": "Organization", "name": "Samhithe", "url": SITE + "/"},
               "mainEntityOfPage": url})
    if faq:
        data += "\n" + ld({"@context": "https://schema.org", "@type": "FAQPage", "mainEntity": [
            {"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": a}} for q, a in faq]})
    cta = (f'      <div class="post-cta">\n        <h3>{esc(c["heading"])}</h3>\n        <p>{links(c["text"], live)}</p>\n'
           f'        <a href="{esc(c["href"])}" class="btn btn-clay">{esc(c["label"])}</a>\n      </div>\n'
           f'      <p class="post-about">{esc(d["about"])}</p>\n    </div>')
    page = (BLOG / "_post.html").read_text(encoding="utf-8")
    page = page.replace("<title>{{title}} | Samhithe</title>", f"<title>{esc(d['page_title'] or d['title'])} | Samhithe</title>")
    page, n = re.subn(r'      <div class="post-cta">.*?</div>\n    </div>', lambda m: cta, page, flags=re.S)
    assert n == 1, "call-to-action block not found in _post.html"
    page = page.replace("Nidhi, Samhithe &middot;", "Nidhi Rao, Samhithe &middot;")
    for k, v in {"title": esc(d["title"]), "description": esc(d["description"]), "canonical": url,
                 "date": d["publish_on"], "date_human": human(d["publish_on"]),
                 "read_time": f"{max(1, round(words / 220))} min read", "jsonld": data, "body": body.rstrip()}.items():
        page = page.replace("{{" + k + "}}", v)
    assert "{{" not in page, "unfilled placeholder in " + d["slug"]
    return page


def stub(new):
    u = f"{SITE}/blog/{new}/"
    return (f'<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="UTF-8" />\n<title>This article has moved | Samhithe</title>\n'
            f'<link rel="canonical" href="{u}" />\n<meta http-equiv="refresh" content="0; url={u}" />\n</head>\n'
            f'<body><p>This article has moved. <a href="{u}">Read it here</a>.</p></body>\n</html>\n')


def main():
    posts, redirects = load(BLOG / "posts.json"), load(TOOLS / "redirects.json")
    ours, hidden = feed()
    ours = [d for d in ours if d["slug"] not in redirects]
    for slug in hidden:
        if any(p["slug"] == slug for p in posts):
            posts = [p for p in posts if p["slug"] != slug]
            shutil.rmtree(BLOG / slug, ignore_errors=True)
            print("took down", slug)
    live = {p["slug"] for p in posts} | {d["slug"] for d in ours}
    for d in ours:
        write(BLOG / d["slug"] / "index.html", render(d, live))
        posts = [p for p in posts if p["slug"] != d["slug"]]
        posts.append({"slug": d["slug"], "title": d["title"], "description": d["description"],
                      "date": d["publish_on"], "date_human": human(d["publish_on"])})

    for old, new in redirects.items():
        if (BLOG / new / "index.html").exists():
            write(BLOG / old / "index.html", stub(new))
            posts = [p for p in posts if p["slug"] != old]

    posts.sort(key=lambda p: p["date"], reverse=True)
    who = '"author": ' + json.dumps(AUTHOR)
    for p in posts:
        f = BLOG / p["slug"] / "index.html"
        t = f.read_text(encoding="utf-8").replace('"author": {"@type": "Organization", "name": "Samhithe"}', who)
        if "../views.js" not in t:
            t = t.replace('<link rel="stylesheet" href="../blog.css" />', '<link rel="stylesheet" href="../blog.css" />\n<script src="../views.js" defer></script>', 1)
        if "og:image" not in t:                       # picture shown when a link is shared on WhatsApp
            m = re.search(r'(<meta property="og:image".*?)<meta property="article', (BLOG / "_post.html").read_text(encoding="utf-8"), re.S)
            t = t.replace('<meta property="article:published_time"', m[1] + '<meta property="article:published_time"', 1)
        write(f, t)

    write(BLOG / "posts.json", json.dumps(posts, ensure_ascii=False, indent=2) + "\n")
    cards = "\n".join(f'<li class="post-card"><a href="{p["slug"]}/"><h2>{html.escape(p["title"], quote=False)}</h2></a>'
                      f'<p class="post-date">{p["date_human"]}</p><p>{html.escape(p["description"], quote=False)}</p></li>' for p in posts)
    write(BLOG / "index.html", (BLOG / "_index.html").read_text(encoding="utf-8").replace("{{posts}}", cards))

    urls = [("/", None), ("/blog/", posts[0]["date"]), ("/booking/", None)] + [(f"/blog/{p['slug']}/", p["date"]) for p in posts]
    write(ROOT / "sitemap.xml", '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
          + "".join(f"  <url><loc>{SITE}{u}</loc>{f'<lastmod>{m}</lastmod>' if m else ''}</url>\n" for u, m in urls) + "</urlset>\n")


if __name__ == "__main__":
    main()
