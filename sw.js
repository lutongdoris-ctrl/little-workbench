const CACHE_NAME = 'little-workbench-v9';
const APP_SHELL = [
  './',
  './workbench.html',
  './index.html',
  './daily-todo.html',
  './diary.html',
  './review.html',
  './vocabulary-cards.html',
  './manifest.webmanifest',
  './workbench.css',
  './workbench.js',
  './workbench-theme.css',
  './workbench-theme.js',
  './assets/vendor/supabase-js-2.120.0.js',
  './assets/workbench/cloud-config.js',
  './assets/workbench/storage.js',
  './assets/workbench/diary-sync.js',
  './assets/chiikawa-cover.jpg',
  './assets/workbench/chiikawa-diary.jpg',
  './assets/workbench/chiikawa-home.jpg',
  './assets/workbench/chiikawa-hero.jpg',
  './assets/workbench/chiikawa-ledger.jpg',
  './assets/workbench/chiikawa-paper.jpg',
  './assets/workbench/chiikawa-review.jpg',
  './assets/workbench/chiikawa-todo.jpg',
  './assets/workbench/icon-192.png',
  './assets/workbench/icon-512.png',
  './assets/workbench/stardew-diary.png',
  './assets/workbench/stardew-hero.jpg',
  './assets/workbench/stardew-home.png',
  './assets/workbench/stardew-ledger.png',
  './assets/workbench/stardew-pattern.jpg',
  './assets/workbench/stardew-star.png',
  './assets/workbench/stardew-todo.png',
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.includes('/api/')) return;
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(async () => {
        return (await caches.match(request, { ignoreSearch: true })) || caches.match('./workbench.html');
      })
    );
    return;
  }
  event.respondWith(
    caches.match(request).then(cached => {
      if (cached) return cached;
      return fetch(request).then(response => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        }
        return response;
      });
    })
  );
});
