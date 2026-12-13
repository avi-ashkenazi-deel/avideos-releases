/* FontLab service worker: offline use and self-updating.
 *
 * Written into dist/sw.js at build time (see vite.config.ts): __VERSION__ is a
 * hash of the built files and __FILES__ their list, so every deploy is a new
 * worker. Everything is addressed relative to this file, which is why the site
 * works from any folder.
 *
 * - The app's own files are cached on install and served from the cache.
 * - Opening the app asks the network first, so an online launch always gets
 *   the newest version; offline (or on a stalled connection) the cached one.
 * - fontlab.config.json is the host's to change at any time: network first.
 * - Pyodide and Python wheels (variable fonts) are cached after first use.
 * - Live sessions (the connection broker) are never touched.
 */
const VERSION = '__VERSION__';
const FILES = __FILES__;
const CACHE = 'fontlab-app-' + VERSION;
const RUNTIME = 'fontlab-runtime';
const SCOPE = new URL('./', self.location.href);
const INDEX = new URL('index.html', SCOPE).href;
const CACHED_HOSTS = ['cdn.jsdelivr.net', 'files.pythonhosted.org'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(FILES.map((f) => new Request(new URL(f, SCOPE).href, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    // keep the version before this one: a window that is still open may yet ask for its files
    const old = (await caches.keys()).filter((k) => k.startsWith('fontlab-app-') && k !== CACHE);
    await Promise.all(old.slice(0, -1).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

const timeout = (ms) => new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms));

async function networkFirst(request, cacheName, fallbackUrl, waitMs) {
  const cache = await caches.open(cacheName);
  try {
    const res = await Promise.race([fetch(request), timeout(waitMs)]);
    if (res && res.ok) await cache.put(fallbackUrl || request, res.clone());
    return res;
  } catch (err) {
    const hit = await caches.match(fallbackUrl || request, { ignoreSearch: !!fallbackUrl });
    if (hit) return hit;
    throw err;
  }
}

async function cacheFirst(request, cacheName) {
  const hit = await caches.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res && res.ok) { const cache = await caches.open(cacheName); await cache.put(request, res.clone()); }
  return res;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin === self.location.origin) {
    if (!url.pathname.startsWith(SCOPE.pathname)) return;
    if (request.mode === 'navigate') { event.respondWith(networkFirst(request, CACHE, INDEX, 4000)); return; }
    if (url.pathname.endsWith('/fontlab.config.json')) { event.respondWith(networkFirst(request, RUNTIME, null, 4000)); return; }
    event.respondWith(cacheFirst(request, RUNTIME));
    return;
  }
  if (CACHED_HOSTS.includes(url.hostname)) event.respondWith(cacheFirst(request, RUNTIME));
});

self.addEventListener('message', (event) => {
  if (event.data === 'version') event.source && event.source.postMessage({ fontlabVersion: VERSION });
});
