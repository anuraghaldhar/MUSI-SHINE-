// MusiShine service worker: lets the app install and open fast. Music, API and login are never cached.
const V = 'ms-v7';
const CORE = [
  './',
  'index.html',
  'offline.html',
  'manifest.webmanifest',
  'assets/img/logo.png',
  'assets/icons/icon-192.png',
  'assets/icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(V).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== V).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const r = e.request;
  const u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin || r.headers.has('range') || /\.(mp3|mp4|m4a)$/i.test(u.pathname)) return;
  if (r.mode === 'navigate') {
    e.respondWith(
      fetch(r)
        .then((x) => {
          caches.open(V).then((c) => c.put('index.html', x.clone()));
          return x;
        })
        .catch(() => caches.match('index.html').then((x) => x || caches.match('offline.html')))
    );
    return;
  }
  if (/\.(js|css|webmanifest)$/i.test(u.pathname)) {
    e.respondWith(
      fetch(r)
        .then((x) => {
          if (x.ok) { const k = x.clone(); caches.open(V).then((c) => c.put(r, k)); }
          return x;
        })
        .catch(() => caches.match(r))
    );
    return;
  }
  e.respondWith(
    caches.match(r).then((hit) => hit || fetch(r).then((x) => {
      if (x.ok) { const k = x.clone(); caches.open(V).then((c) => c.put(r, k)); }
      return x;
    }))
  );
});
