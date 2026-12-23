// F-45 service worker: makes repeat visits cheap on phones.
//
//   - /assets/* (Vite's content-hashed chunks): cache-first. The names change with every
//     build, so a cached entry can never be stale; Vercel already marks them immutable.
//   - /data/* (the static world pack: world/domains/map.geojson): stale-while-revalidate —
//     the ~195 KB geojson is served from cache instantly and refreshed in the background.
//   - navigations (HTML): network-first with the last page as offline fallback. The HTML
//     is never served stale while online, so a redeploy always hands out fresh asset URLs
//     (a stale index.html pointing at deleted hashed chunks is the classic SW white screen).
//
// Everything else (cross-origin, non-GET) passes straight through. Bump VERSION to drop
// every cache on the next deploy; `activate` also removes caches from older versions.
const VERSION = "f45-v1";
const CACHE = `interactive-worlds-${VERSION}`;

const PRECACHE = ["/"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

function cacheFirst(request) {
  return caches.open(CACHE).then((cache) =>
    cache.match(request).then(
      (hit) =>
        hit ??
        fetch(request).then((response) => {
          if (response.ok) cache.put(request, response.clone());
          return response;
        }),
    ),
  );
}

function staleWhileRevalidate(request) {
  return caches.open(CACHE).then((cache) => {
    const network = fetch(request).then((response) => {
      if (response.ok) cache.put(request, response.clone());
      return response;
    });
    return cache.match(request).then((hit) => hit ?? network);
  });
}

function networkFirst(request) {
  return fetch(request)
    .then((response) => {
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put(request, copy));
      }
      return response;
    })
    .catch(() => caches.match(request).then((hit) => hit ?? caches.match("/")));
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request));
    return;
  }
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(cacheFirst(request));
    return;
  }
  if (url.pathname.includes("/data/")) {
    event.respondWith(staleWhileRevalidate(request));
  }
});
