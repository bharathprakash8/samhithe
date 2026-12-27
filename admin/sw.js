/* Samhithe Admin – service worker.
   Caches only the app shell (this page, icons, logo, fonts) so the portal opens instantly and installs to the home screen.
   It never caches or touches the data requests to Google (script.google.com) – families' data is not stored here. */
var CACHE = "sam-admin-v13";
var SHELL = ["./", "./manifest.webmanifest", "./icons/icon-192.png", "./icons/apple-touch-icon.png", "../blog/assets/mark.webp"];

self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf("sam-admin-") === 0 && k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener("fetch", function (e) {
  var req = e.request, url = new URL(req.url);
  if (req.method !== "GET") return;
  if (/(^|\.)google\.com$|googleusercontent\.com$/.test(url.hostname) && !/^fonts\./.test(url.hostname)) return;   // data: always live, never cached

  // The page itself: always the latest version when online (so updates show at once); the saved copy only when offline.
  if (req.mode === "navigate" && url.origin === location.origin) {
    e.respondWith(caches.open(CACHE).then(function (c) {
      return fetch(req, { cache: "no-store" }).then(function (r) { if (r.ok) c.put("./", r.clone()); return r; })
        .catch(function () { return c.match("./").then(function (hit) { return hit || Response.error(); }); });
    }));
    return;
  }

  // Icons, logo and Google Fonts: cache first.
  if (url.origin === location.origin || /^fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)) {
    e.respondWith(caches.open(CACHE).then(function (c) {
      return c.match(req).then(function (hit) {
        return hit || fetch(req).then(function (r) { if (r.ok || r.type === "opaque") c.put(req, r.clone()); return r; });
      });
    }));
  }
});

// Notifications (emails to schools)
self.addEventListener("push", function (e) {
  var d = {}; try { d = e.data.json(); } catch (x) {}
  e.waitUntil(self.registration.showNotification(d.title || "Samhithe Admin", { body: d.body || "", icon: "./icons/icon-192.png", tag: d.tag || undefined, renotify: !!d.tag, data: { url: /^#[\w\/-]*$/.test(d.url || "") ? d.url : "#emails" } }));
});
self.addEventListener("notificationclick", function (e) {
  e.notification.close(); var url = new URL("./" + e.notification.data.url, self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (l) {
    var w = l.filter(function (c) { return c.url.indexOf(self.registration.scope) === 0; })[0];
    return w && w.navigate ? w.navigate(url).then(function (c) { return (c || w).focus(); }).catch(function () { return self.clients.openWindow(url); }) : self.clients.openWindow(url);
  }));
});
