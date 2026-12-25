#!/usr/bin/env python3
"""Keeps the Samhithe blog tidy. Python standard library only; safe to run any number of times.

  python3 blog/_tools/build.py            publish drafts that are approved AND due (India date)
  python3 blog/_tools/build.py --all      publish every draft; for a local preview only, never commit

Each run also: turns repeated posts into redirects (blog/_drafts/redirects.json), names Nidhi as the
author in each post's hidden data, and rebuilds blog/index.html and sitemap.xml. AgentGrow adds posts
through blog/posts.json, _post.html and _index.html, so those keep the format it expects.
"""
import datetime as dt, html, json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BLOG, DRAFTS = ROOT / "blog", ROOT / "blog" / "_drafts"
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


def render(d):
    url, body, c = f"{SITE}/blog/{d['slug']}/", (DRAFTS / (d["slug"] + ".html")).read_text(encoding="utf-8"), d["cta"]
    words = len(re.sub("<.*?>", " ", body).split())
    data = ld({"@context": "https://schema.org", "@type": "BlogPosting", "headline": d["title"],
               "description": d["description"], "datePublished": d["publish_on"], "dateModified": d["publish_on"],
               "author": AUTHOR, "publisher": {"@type": "Organization", "name": "Samhithe", "url": SITE + "/"},
               "mainEntityOfPage": url}) + "\n" + ld({"@context": "https://schema.org", "@type": "FAQPage", "mainEntity": [
        {"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": a}} for q, a in d["faq"]]})
    cta = (f'      <div class="post-cta">\n        <h3>{c["heading"]}</h3>\n        <p>{c["text"]}</p>\n'
           f'        <a href="{esc(c["href"])}" class="btn btn-clay">{c["label"]}</a>\n      </div>\n'
           f'      <p class="post-about">{esc(d["about"])}</p>\n    </div>')
    page = (BLOG / "_post.html").read_text(encoding="utf-8")
    page = page.replace("<title>{{title}} | Samhithe</title>", f"<title>{esc(d['page_title'])} | Samhithe</title>")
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
    everything = "--all" in sys.argv
    today = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=5, minutes=30)).date().isoformat()
    posts, redirects = load(BLOG / "posts.json"), load(DRAFTS / "redirects.json")

    for d in load(DRAFTS / "drafts.json"):
        if everything or (d["approved"] is True and d["publish_on"] <= today):
            write(BLOG / d["slug"] / "index.html", render(d))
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
        write(f, f.read_text(encoding="utf-8").replace('"author": {"@type": "Organization", "name": "Samhithe"}', who))

    write(BLOG / "posts.json", json.dumps(posts, ensure_ascii=False, indent=2) + "\n")
    cards = "\n".join(f'<li class="post-card"><a href="{p["slug"]}/"><h2>{html.escape(p["title"], quote=False)}</h2></a>'
                      f'<p class="post-date">{p["date_human"]}</p><p>{html.escape(p["description"], quote=False)}</p></li>' for p in posts)
    write(BLOG / "index.html", (BLOG / "_index.html").read_text(encoding="utf-8").replace("{{posts}}", cards))

    urls = [("/", None), ("/blog/", posts[0]["date"]), ("/booking/", None)] + [(f"/blog/{p['slug']}/", p["date"]) for p in posts]
    write(ROOT / "sitemap.xml", '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
          + "".join(f"  <url><loc>{SITE}{u}</loc>{f'<lastmod>{m}</lastmod>' if m else ''}</url>\n" for u, m in urls) + "</urlset>\n")


if __name__ == "__main__":
    main()
