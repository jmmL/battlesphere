// Offline: the app's own files are cached when first fetched; card images are kept in a cache of their own, which a
// new version of the app does not throw away.
'use strict';
const APP = 'app-9567583371c6';
const ART = 'card-images';
const base = new URL('./', self.location).pathname;

// The files fetched before this worker takes control are cached here, or a first visit would not start offline.
self.addEventListener('install', (e) => e.waitUntil((async () => {
  const cache = await caches.open(APP);
  await cache.addAll(['index.html', 'app.js', 'app.css', 'worker.js', 'memfs.js', 'wasm_exec.js'].map((f) => base + f));
  await self.skipWaiting();
})()));
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== APP && k !== ART) await caches.delete(k);
  await self.clients.claim();
})()));

async function image(url) {
  const cache = await caches.open(ART);
  const hit = await cache.match(url);
  if (hit) return hit;
  if (!/^https:\/\/[a-z]+\.scryfall\.(io|com)\//.test(url)) return new Response('', { status: 400 });
  const r = await fetch(url, { mode: 'cors' });
  if (r.ok) await cache.put(url, r.clone());
  return r;
}

async function app(request, key) {
  const cache = await caches.open(APP);
  const hit = await cache.match(key);
  if (hit) return hit;
  const r = await fetch(request);
  if (r.ok) await cache.put(key, r.clone());
  return r;
}

self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (u.origin !== self.location.origin) {
    if (u.hostname.startsWith('fonts.g')) e.respondWith(app(e.request, e.request.url));
    return;
  }
  if (!u.pathname.startsWith(base)) return;
  const p = u.pathname.slice(base.length);
  if (p.startsWith('art/img/')) e.respondWith(image(decodeURIComponent(p.slice(8))));
  else if (e.request.mode === 'navigate') e.respondWith(app(new Request(base + 'index.html'), base + 'index.html'));
  else e.respondWith(app(e.request, u.pathname));
});
