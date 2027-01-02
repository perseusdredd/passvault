/// <reference lib="webworker" />
// Service worker of the web app: the vault (in IndexedDB) opens offline. Built by web/vite.config.ts,
// which replaces the manifest placeholder with this build's files. No imports at runtime: one plain script.
import { isSkipWaiting, serverDown, swAction, swCacheKey } from '../src/lib/swRules';

declare const self: ServiceWorkerGlobalScope;
const SCOPE = '/app/';
const MANIFEST: { version: string; files: string[] } = JSON.parse('__PV_SW_MANIFEST__');
const CACHE = `pv-app-${MANIFEST.version}`;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll([SCOPE, ...MANIFEST.files.map((f) => SCOPE + f)])));
});

// a new version waits until the page says so (its update bar), so a running session is never swapped under it
self.addEventListener('message', (e) => {
  if (isSkipWaiting(e.data)) void self.skipWaiting();
  if (e.data === 'pv:store?') e.ports[0]?.postMessage('idb'); // this build's page reads IndexedDB (desktop/webStore.ts)
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('pv-app-') && k !== CACHE).map((k) => caches.delete(k)))));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  const action = swAction(e.request.method, url, self.location.origin, SCOPE);
  if (action === 'bypass') return;
  if (action === 'cache-first') {
    e.respondWith(caches.match(e.request).then((hit) => hit ?? fetch(e.request).then((res) => {
      if (res.ok) { const copy = res.clone(); void caches.open(CACHE).then((c) => c.put(e.request, copy)); }
      return res;
    })));
    return;
  }
  const key = swCacheKey(url, e.request.mode === 'navigate', SCOPE);
  e.respondWith(fetch(e.request).then((res) => {
    if (serverDown(res)) return caches.match(key).then((hit) => hit ?? res);
    // the page itself stays the one installed with this build's scripts: a newer page would ask for scripts that are not cached
    if (key !== SCOPE && res.ok && !res.redirected) { const copy = res.clone(); void caches.open(CACHE).then((c) => c.put(key, copy)); }
    return res;
  }).catch(async () => (await caches.match(key)) ?? Response.error()));
});
