/* Samhithe Admin preview – notifications only. It saves nothing on the device. */
self.addEventListener("install", function () { self.skipWaiting(); });
self.addEventListener("activate", function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener("push", function (e) {
  var d = {}; try { d = e.data.json(); } catch (x) {}
  e.waitUntil(self.registration.showNotification(d.title || "Samhithe Admin", { body: d.body || "", icon: "../admin/icons/icon-192.png", tag: d.tag || undefined, renotify: !!d.tag, data: { url: /^#[\w\/-]*$/.test(d.url || "") ? d.url : "#emails" } }));
});
self.addEventListener("notificationclick", function (e) {
  e.notification.close(); var url = new URL("./" + e.notification.data.url, self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (l) {
    var w = l.filter(function (c) { return c.url.indexOf(self.registration.scope) === 0; })[0];
    return w && w.navigate ? w.navigate(url).then(function (c) { return (c || w).focus(); }).catch(function () { return self.clients.openWindow(url); }) : self.clients.openWindow(url);
  }));
});
