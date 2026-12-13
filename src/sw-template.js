// Service worker for PDF-leser på nett (generert fra src/sw-template.js ved bygging).
// Ingen PDF-er passerer her: filene brukeren åpner, leses lokalt og sendes aldri til nettet.
const VERSION = '__VERSION__';
const SHELL = __SHELL__;
const APP = `pdfleser-app-${VERSION}`;
const RUNTIME = 'pdfleser-runtime-1'; // pdf.js-ressurser og OCR-filer (beholdes mellom versjoner)

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(APP);
    await cache.addAll(SHELL);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('pdfleser-app-') && key !== APP) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;

  // Sider: nettet først (ny versjon), lagret kopi uten nett.
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).catch(async () => (await caches.match('index.html', { cacheName: APP })) || Response.error()));
    return;
  }
  // Appens egne filer og OCR-filer fra jsDelivr: lagret kopi først.
  if (sameOrigin || url.hostname === 'cdn.jsdelivr.net' || url.hostname.endsWith('.jsdelivr.net')) {
    event.respondWith((async () => {
      const hit = await caches.match(req, { ignoreSearch: sameOrigin });
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok && (res.type === 'basic' || res.type === 'cors')) {
        const cache = await caches.open(RUNTIME);
        cache.put(req, res.clone()).catch(() => {});
      }
      return res;
    })());
  }
});
