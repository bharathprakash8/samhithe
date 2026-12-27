/* Counts one view of a blog post. No cookies, and nothing about the visitor is sent:
   only the post's address and the kind of place they came from (search, AI assistant, social...). */
(function () {
  "use strict";
  if (!/^(www\.)?samhithe\.in$/.test(location.hostname)) return;                  // previews are not counted
  var m = location.pathname.match(/^\/blog\/([a-z0-9-]+)\/$/); if (!m) return;
  try {
    if (localStorage.getItem("sam_admin_t") || sessionStorage.getItem("sam_admin_t")) return;   // staff signed in to the admin
    if (sessionStorage.getItem("v:" + m[1])) return;                              // a refresh is not a new view
    sessionStorage.setItem("v:" + m[1], "1");
  } catch (e) {}
  var h = ""; try { h = new URLSearchParams(location.search).get("utm_source") || (document.referrer ? new URL(document.referrer).hostname : ""); } catch (e) {}
  h = h.toLowerCase();
  var ref = !h ? "direct" : /(^|\.)samhithe\.in$/.test(h) ? "samhithe"
    : /chatgpt|openai|claude|anthropic|perplexity|gemini|copilot/.test(h) ? "ai"
    : /google\.|bing\.|duckduckgo|yahoo|ecosia|brave/.test(h) ? "search"
    : /whatsapp|^wa\.me$/.test(h) ? "whatsapp" : /instagram/.test(h) ? "instagram"
    : /facebook|linkedin|lnkd|youtube|t\.co$|twitter|x\.com$|threads/.test(h) ? "social" : "other";
  var send = function () { var u = "https://phmbipzohczgvhsyfdth.supabase.co/functions/v1/blog", d = JSON.stringify({ slug: m[1], ref: ref });
    try { if (!(navigator.sendBeacon && navigator.sendBeacon(u, d))) fetch(u, { method: "POST", body: d, keepalive: true }).catch(function () {}); } catch (e) {} };
  if (document.prerendering) document.addEventListener("prerenderingchange", send, { once: true }); else send();
})();
