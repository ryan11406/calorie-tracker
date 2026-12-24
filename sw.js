// Keeps the app on the phone so it opens with no signal.
// Change this number whenever any app file changes.
const VERSION = 'calorie-app-40';
// Pinned third-party files, kept across app updates.
const LIB = 'calorie-app-lib';
const FILES = ['./', 'index.html', 'privacy.html', 'style.css', 'app.js', 'food.js', 'store.js', 'diary.js', 'recipe.js', 'ui.js', 'backup.js', 'metrics.js', 'insights.js', 'touch.js', 'scanner.js', 'data/generic.json', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('calorie-app-') && k !== VERSION && k !== LIB).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.origin === location.origin) {
    e.respondWith(caches.open(VERSION).then((c) => c.match(e.request, { ignoreSearch: true })).then((hit) => hit || fetch(e.request)));
  } else if (url.origin === 'https://cdn.jsdelivr.net') {
    e.respondWith(caches.open(LIB).then(async (c) => {
      const hit = await c.match(e.request);
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok) await c.put(e.request, res.clone());
      return res;
    }));
  }
  // Helper requests are never cached.
});
