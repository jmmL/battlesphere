// Offline: the app's own files are cached when first fetched; card images are kept in a cache of their own, which a
// new version of the app does not throw away.
'use strict';
const APP = 'app-779b19c6e2c6';
const ART = 'card-images';
const base = new URL('./', self.location).pathname;

// The files fetched before this worker takes control are cached here, or a first visit would not start offline.
self.addEventListener('install', (e) => e.waitUntil((async () => {
  const cache = await caches.open(APP);
  // 'reload': a new version must not be built from the browser's stale copies of the old one.
  await cache.addAll(['index.html', 'app.js', 'app.css', 'worker.js', 'load.js', 'corebench.js', 'memfs.js', 'wasm_exec.js'].map((f) => new Request(base + f, { cache: 'reload' })));
  // The screen's script and styles have build-made names, so they are read from the page. Its styles load before this
  // worker is in control: without this, a first visit reopened offline has no styles.
  const page = await (await cache.match(base + 'index.html')).text();
  const assets = [...page.matchAll(/(?:href|src|content)="([^"]*assets\/[^"]+)"/g)].map((m) => new URL(m[1], self.location).pathname);
  await cache.addAll(assets.map((u) => new Request(u, { cache: 'reload' })));
  await self.skipWaiting();
})()));
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== APP && k !== ART && k !== 'parts') await caches.delete(k);
  await self.clients.claim();
})()));

// Keeping a copy must never cost the answer: a full or refusing cache is not a failed download.
const keep = (event, cache, key, r) => event.waitUntil(cache.put(key, r).catch((e) => console.warn('not kept: ' + e)));

async function image(event, url) {
  const cache = await caches.open(ART);
  const hit = await cache.match(url);
  if (hit) return hit;
  if (!/^https:\/\/[a-z]+\.scryfall\.(io|com)\//.test(url)) return new Response('', { status: 400 });
  const r = await fetch(url, { mode: 'cors' });
  if (r.ok) keep(event, cache, url, r.clone());
  return r;
}

async function app(event, request, key) {
  const cache = await caches.open(APP);
  const hit = await cache.match(key);
  if (hit) return hit;
  const r = await fetch(request, request.mode === 'navigate' ? undefined : { cache: 'no-cache' });
  if (r.ok) keep(event, cache, key, r.clone());
  return r;
}

self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (u.origin !== self.location.origin) {
    if (u.hostname.startsWith('fonts.g')) e.respondWith(app(e, e.request, e.request.url));
    return;
  }
  if (!u.pathname.startsWith(base)) return;
  const p = u.pathname.slice(base.length);
  if (p.endsWith('.bin')) return; // the large pieces: load.js fetches, retries and keeps them
  if (p.startsWith('art/img/')) e.respondWith(image(e, decodeURIComponent(p.slice(8))));
  else if (e.request.mode === 'navigate') e.respondWith(app(e, new Request(base + 'index.html'), base + 'index.html'));
  else e.respondWith(app(e, e.request, u.pathname));
});
