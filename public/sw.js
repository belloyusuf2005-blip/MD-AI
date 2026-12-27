/* MD AI service worker.
   Caches ONLY static assets and the offline page. It never caches API calls,
   login/auth routes, uploads, or any page, so private data is not stored on the device
   by this file. Bump VERSION whenever you change this file or the precached files. */
const VERSION = 'md-ai-v2';
const STATIC_CACHE = VERSION + '-static';
const PRECACHE = [
  '/offline.html',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/pwa.js'
];
// Paths the worker must never touch. Add your own private routes here.
const NEVER = ['/api/', '/auth', '/login', '/logout', '/ws', '/uploads/', '/architecture'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || req.headers.has('range')) return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (NEVER.some((p) => url.pathname.startsWith(p))) return;

  // Pages: always go to the network; show the offline page only if that fails.
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).catch(() => caches.match('/offline.html')));
    return;
  }

  // Static assets: serve the cached copy fast, refresh it in the background.
  if (['style', 'script', 'image', 'font'].includes(req.destination)) {
    event.respondWith((async () => {
      const cache = await caches.open(STATIC_CACHE);
      const cached = await cache.match(req);
      const refresh = fetch(req).then((res) => {
        const cc = res.headers.get('cache-control') || '';
        if (res.ok && res.type === 'basic' && !/no-store|private/i.test(cc)) {
          cache.put(req, res.clone());
        }
        return res;
      }).catch(() => null);
      if (cached) { event.waitUntil(refresh); return cached; }
      return (await refresh) || Response.error();
    })());
  }
});

/* Push handlers are a placeholder for the notification step; they do nothing
   until the backend sends web-push messages. */
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (_) {}
  event.waitUntil(self.registration.showNotification(data.title || 'MD AI', {
    body: data.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: { url: data.url || '/' }
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  let target = new URL('/', self.location.origin);
  try {
    const u = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin);
    if (u.origin === self.location.origin) target = u; // never open another site
  } catch (_) {}
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (c.url.startsWith(self.location.origin) && 'focus' in c) { c.navigate(target.href); return c.focus(); }
      }
      return self.clients.openWindow(target.href);
    })
  );
});