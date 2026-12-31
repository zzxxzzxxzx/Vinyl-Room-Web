const CACHE_NAME = 'vinyl-room-v5';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './css/tailwind.css',
  './css/studio.css',
  './js/app.js',
  './js/utils.js',
  './js/stations.js',
  './js/storage.js',
  './js/id3.js',
  './js/metadata.js',
  './js/ambience.js',
  './js/audio.js',
  './js/youtube.js',
  './js/visualizer.js',
  './js/pomodoro.js',
  './assets/cover-velvet.jpg',
  './assets/cover-tokyo.jpg',
  './assets/cover-amber.jpg',
  './assets/icon-192.png',
  './assets/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Never intercept cross-origin audio streams, metadata APIs, or YouTube API
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate' || url.pathname.endsWith('.html')) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, copy));
          return res;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  // Stale-while-revalidate for local CSS, JS, and image assets
  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => cached);
      return cached || networkFetch;
    })
  );
});
