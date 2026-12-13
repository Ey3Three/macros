// Offline shell: the page loads from cache, then updates in the background. GitHub calls always go to the network.
const CACHE = 'macros-v3';
const SHELL = [
  './',
  './index.html',
  './styles.css',
  './domain.js',
  './sync.js',
  './app.js',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k.startsWith('macros-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const cachePromise = caches.open(CACHE);
  const net = fetch(e.request).then(async (r) => {
    if (r && r.ok) {
      const c = await cachePromise;
      await c.put(e.request, r.clone());
    }
    return r;
  });
  e.waitUntil(net.catch(() => {}));
  e.respondWith(
    cachePromise.then(async (c) => {
      const hit = await c.match(e.request);
      if (hit) return hit;
      try {
        return await net;
      } catch {
        if (e.request.mode === 'navigate') {
          return (await c.match('./')) || (await c.match('./index.html')) || new Response('Offline', { status: 503 });
        }
        return new Response('Offline', { status: 503 });
      }
    }),
  );
});
