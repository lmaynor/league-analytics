/* League Analytics service worker: hashed assets are cache-first (their URL changes
   with their content, and GitHub Pages only offers max-age=600), while index.html and
   data/boot.json are stale-while-revalidate so launches paint from disk and pick up
   new data in the background. Cache-busted (?t=) requests always hit the network. */
const CACHE = "la-v1";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(
  caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => clients.claim())
));

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.search.includes("t=")) return;
  const hashed = url.search.includes("v=") || /\/(?:app\.[0-9a-f]{8}\.js|style\.[0-9a-f]{8}\.css)$/.test(url.pathname);
  if (hashed) {
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return res;
    })));
  } else if (url.pathname.endsWith("/") || url.pathname.endsWith("/index.html") || url.pathname.endsWith("/data/boot.json")) {
    e.respondWith(caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(e.request);
      const net = fetch(e.request).then((res) => { if (res.ok) cache.put(e.request, res.clone()); return res; }).catch(() => hit);
      return hit || net;
    }));
  }
});
