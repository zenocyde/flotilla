/* Opens Springboard without internet: the newest page when there is a connection, the last one otherwise. */
const KEEP = "springboard-page", FILES = ["./", "manifest.json", "icon-192.png", "icon-512.png"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(KEEP).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url), here = new URL("./", self.location).href;
  if (e.request.method !== "GET" || !u.href.startsWith(here) || /shelf\.json$|\.locked$/.test(u.pathname)) return;
  const page = e.request.mode === "navigate";
  e.respondWith((async () => {
    const c = await caches.open(KEEP), old = await c.match(page ? "./" : e.request);
    try {
      const r = await Promise.race([fetch(e.request, { cache: "no-cache" }), new Promise((_, no) => setTimeout(no, old ? 4000 : 60000))]);
      if (r.ok) await c.put(page ? "./" : e.request, r.clone()); return r.ok || !old ? r : old;
    } catch (x) { if (old) return old; throw x; }
  })());
});
