/* Our own count for the admin's Analytics app: visits, pages opened and button clicks, as daily totals.
   No cookies, nothing is saved in the browser, and nothing about the visitor is sent. Blog post views have their own counter (blog/views.js).
   Runs on the home page, blog and privacy policy; never on /booking/ or the admin. */
(function () {
  "use strict";
  if (!/^(www\.)?samhithe\.in$/.test(location.hostname)) return;                  // previews are not counted
  try { if (localStorage.getItem("sam_admin_t") || sessionStorage.getItem("sam_admin_t")) return; } catch (e) {}   // staff signed in to the admin
  var page = location.pathname.replace(/index\.html$/, "");
  function send(k, l) {
    var u = "https://phmbipzohczgvhsyfdth.supabase.co/functions/v1/site", d = JSON.stringify({ k: k, p: page, l: l || "" });
    try { if (!(navigator.sendBeacon && navigator.sendBeacon(u, d))) fetch(u, { method: "POST", body: d, keepalive: true }).catch(function () {}); } catch (e) {}
  }
  function source() {
    var h = ""; try { h = new URLSearchParams(location.search).get("utm_source") || (document.referrer ? new URL(document.referrer).hostname : ""); } catch (e) {}
    h = h.toLowerCase();
    return !h ? "direct" : /(^|\.)samhithe\.in$/.test(h) ? "samhithe"
      : /chatgpt|openai|claude|anthropic|perplexity|gemini|copilot/.test(h) ? "ai"
      : /google\.|bing\.|duckduckgo|yahoo|ecosia|brave/.test(h) ? "search"
      : /whatsapp|^wa\.me$/.test(h) ? "whatsapp" : /instagram/.test(h) ? "instagram"
      : /facebook|linkedin|lnkd|youtube|t\.co$|twitter|x\.com$|threads/.test(h) ? "social" : "other";
  }
  function open() {
    var nav = (performance.getEntriesByType && performance.getEntriesByType("navigation")[0]) || {};
    if (nav.type === "reload" || nav.type === "back_forward") return;              // a refresh or the back button is not a new visit
    var s = source(); if (s !== "samhithe") send("visit", s);
    send("view");
  }
  if (document.prerendering) document.addEventListener("prerenderingchange", open, { once: true }); else open();
  document.addEventListener("click", function (e) {
    var a = e.target.closest && e.target.closest("a"); if (!a) return; var h = a.href || "";
    if (/^https:\/\/wa\.me\//.test(h)) send("click", "whatsapp");
    else if (/^mailto:/.test(h)) send("click", "email");
    else if (/^https:\/\/(www\.)?instagram\.com\//.test(h)) send("click", "instagram");
    else if (a.origin === location.origin && /^\/booking\/?$/.test(a.pathname)) send("click", "book");
    else if (/^(home|about|services|contact)$/.test(a.dataset.go || "")) send("section", a.dataset.go);
  }, true);
  document.addEventListener("samhithe:enquiry", function () { send("click", "enquiry"); });
})();

/* Samhithe website visitor counting (Google Analytics 4).
   - Does nothing at all until MEASUREMENT_ID is filled in.
   - Loads Google's script only after the visitor presses "Accept analytics only".
   - Runs on the home page, blog and privacy policy. Do NOT add it to /booking/ (it holds the intake form) or /admin/.
   - Sends only page addresses and which button was pressed, never anything typed into a form. */
(function () {
  "use strict";
  var MEASUREMENT_ID = "G-K2TPJ0FVTM";     // from Google Analytics (Admin > Data streams)
  var LIVE_HOST = "www.samhithe.in";       // previews and copies of the site are not counted
  var KEY = "samhithe-analytics-choice";

  if (!/^G-[A-Z0-9]+$/.test(MEASUREMENT_ID) || location.hostname !== LIVE_HOST) return;

  var choice = null, loaded = false, bar = null;
  try { choice = localStorage.getItem(KEY); } catch (e) {}

  window.dataLayer = window.dataLayer || [];
  function gtag() { window.dataLayer.push(arguments); }

  /* page address with only campaign tags kept, so nothing personal in a link is passed on */
  function cleanUrl() {
    var keep = new URLSearchParams();
    new URLSearchParams(location.search).forEach(function (v, k) { if (/^utm_[a-z_]+$/.test(k)) keep.append(k, v); });
    var q = keep.toString();
    return location.origin + location.pathname + (q ? "?" + q : "");
  }

  function start() {
    window["ga-disable-" + MEASUREMENT_ID] = false;
    if (loaded) return;
    loaded = true;
    gtag("consent", "default", { analytics_storage: "granted", ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied" });
    gtag("js", new Date());
    gtag("config", MEASUREMENT_ID, { page_location: cleanUrl(), allow_google_signals: false, allow_ad_personalization_signals: false });
    var s = document.createElement("script");
    s.async = true;
    s.src = "https://www.googletagmanager.com/gtag/js?id=" + MEASUREMENT_ID;
    document.head.appendChild(s);
  }

  function stop() {
    window["ga-disable-" + MEASUREMENT_ID] = true;
    document.cookie.split(";").forEach(function (c) {
      var n = c.split("=")[0].trim();
      if (!/^_ga(_|$)/.test(n)) return;
      ["", "; domain=samhithe.in", "; domain=" + LIVE_HOST].forEach(function (d) {
        document.cookie = n + "=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/" + d;
      });
    });
  }

  function count(name, data) { if (loaded && choice === "yes") gtag("event", name, data || {}); }

  /* ---- what is counted, besides page views ---- */
  document.addEventListener("click", function (e) {
    var a = e.target.closest && e.target.closest("a");
    if (!a) return;
    var href = a.href || "";
    if (/^https:\/\/wa\.me\//.test(href)) count("whatsapp_click");
    else if (/^mailto:/.test(href)) count("email_click");
    else if (/^https:\/\/(www\.)?instagram\.com\//.test(href)) count("instagram_click");
    else if (a.origin === location.origin && /^\/booking\/?/.test(a.pathname)) count("book_click");
    else if (a.dataset.go) count("section_view", { section: a.dataset.go });
  }, true);
  document.addEventListener("samhithe:enquiry", function () { count("enquiry_form"); });

  /* ---- cookie notice ---- */
  function choose(v) {
    choice = v;
    try { localStorage.setItem(KEY, v); } catch (e) {}
    if (v === "yes") start(); else stop();
    closeBar();
  }
  function liftChat() {                    // keep the WhatsApp button clear of the notice
    var wa = document.getElementById("wa");
    if (wa) wa.style.bottom = bar ? (bar.offsetHeight + 28) + "px" : "";
  }
  function closeBar() {
    if (bar) bar.remove();
    bar = null;
    window.removeEventListener("resize", liftChat);
    liftChat();
  }
  function openBar(focus) {
    if (bar) return;
    bar = document.createElement("section");
    bar.id = "ck";
    bar.setAttribute("aria-label", "Cookie choice");
    bar.innerHTML = '<p><b>Help us make this site more useful for families</b>May we use Google Analytics cookies to see which pages people read? Never for advertising, and never anything you type. <a href="/privacy/">Privacy policy</a></p>' +
      '<div><button type="button" data-v="no">Decline</button><button type="button" data-v="yes">Accept analytics only</button></div>';
    bar.addEventListener("click", function (e) { var v = e.target.dataset.v; if (v) choose(v); });
    document.body.appendChild(bar);
    window.addEventListener("resize", liftChat);
    liftChat();
    if (focus) bar.querySelector("button").focus();
  }

  var css = document.createElement("style");
  css.textContent =
    "#ck{position:fixed;left:14px;right:14px;bottom:14px;z-index:70;max-width:760px;margin:0 auto;background:#fff;color:#2B2622;border:1px solid #EADFD4;border-radius:16px;box-shadow:0 18px 44px -16px rgba(43,38,34,.45);padding:14px 18px;display:flex;align-items:center;gap:12px 22px;font:400 14.5px/1.5 Figtree,system-ui,sans-serif}" +
    "#ck p{margin:0;flex:1}#ck b{display:block;font-weight:600;font-size:15.5px}#ck a{color:#A8411A;text-decoration:underline}#ck div{display:flex;gap:10px;flex:none}" +
    "#ck button{font:600 14.5px/1 Figtree,system-ui,sans-serif;min-height:44px;padding:0 20px;border-radius:999px;border:1.5px solid #2F4F1C;background:#fff;color:#2F4F1C;cursor:pointer}" +
    "#ck button:hover{background:#E4EDD8}#ck button:focus-visible,.ck-open:focus-visible{outline:3px solid #CB5521;outline-offset:2px}" +
    ".ck-open{font:inherit;color:inherit;background:none;border:0;padding:0;text-decoration:underline;cursor:pointer}" +
    "@media (max-width:600px){#ck{flex-direction:column;align-items:stretch}#ck button{flex:1 1 auto;padding:0 14px}}";
  document.head.appendChild(css);

  /* "Cookie choice" link, so that a visitor can change their mind */
  var spot = document.querySelector(".foot-bottom") || document.getElementById("cookie-choice");
  if (spot) {
    var b = document.createElement("button");
    b.type = "button"; b.className = "ck-open"; b.textContent = "Cookie choice";
    b.onclick = function () { openBar(true); };
    spot.appendChild(b);
  }

  if (choice === "yes") start();
  else if (choice !== "no") openBar(false);
})();
