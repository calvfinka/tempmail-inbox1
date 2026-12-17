/* Service worker Temp Mail: hanya menyimpan "kerangka" halaman (HTML, CSS, JS, ikon) agar aplikasi cepat dibuka
   dan tetap tampil saat offline. /api/* tidak pernah disimpan, jadi isi email tidak ada di cache. */
var VER = "tm-shell-v10";
var SHELL = ["/", "/style.css", "/app.js", "/i18n.js", "/qr.js", "/theme.js", "/manifest.json", "/icon-192.png"];

self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(VER).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k !== VER; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener("fetch", function (e) {
  var req = e.request, u = new URL(req.url);
  if (req.method !== "GET" || u.origin !== location.origin || u.pathname.indexOf("/api/") === 0 || u.pathname === "/admin") return;
  // halaman: coba jaringan dulu, cadangan dari cache
  if (req.mode === "navigate") {
    e.respondWith(fetch(req).then(function (r) {
      var copy = r.clone(); caches.open(VER).then(function (c) { c.put(req, copy); }); return r;
    }).catch(function () { return caches.match(req).then(function (r) { return r || caches.match("/"); }); }));
    return;
  }
  // berkas statis: tampilkan dari cache, perbarui di belakang layar
  e.respondWith(caches.match(req).then(function (hit) {
    var net = fetch(req).then(function (r) {
      if (r && r.ok) { var copy = r.clone(); caches.open(VER).then(function (c) { c.put(req, copy); }); }
      return r;
    }).catch(function () { return hit; });
    return hit || net;
  }));
});
