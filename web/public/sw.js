/* eslint-disable no-restricted-globals */
/**
 * Universal Video Downloader — App Shell Service Worker
 *
 * Strictly caches ONLY the lightweight app shell (uvd-shell-v1).
 * Never caches API responses, media streams, tokenized URLs, range requests,
 * or loopback companion traffic.
 * Never auto-calls skipWaiting(); waits for { type: 'SKIP_WAITING' } from UI.
 */

const CACHE_NAME = 'uvd-shell-v1';
const APP_SHELL_URLS = [
  '/',
  '/index.html',
  '/favicon.svg',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-192.png',
  '/icons/icon-maskable-512.png',
];

const BYPASS_DESTINATIONS = new Set(['video', 'audio', 'track']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function shouldBypass(request) {
  if (request.method !== 'GET') return true;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return true;
  }

  // Bypass loopback origins (local companion or local dev HMR)
  if (LOOPBACK_HOSTS.has(url.hostname)) return true;

  // Bypass cross-origin requests
  if (url.origin !== self.location.origin) return true;

  // Bypass API endpoints
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return true;

  // Bypass tokenized or ticketed URLs
  if (url.searchParams.has('token') || url.searchParams.has('ticket')) return true;

  // Bypass Range requests (partial media/file downloads)
  if (request.headers.has('Range')) return true;

  // Bypass media destinations
  if (BYPASS_DESTINATIONS.has(request.destination)) return true;

  // Bypass service worker script itself
  if (url.pathname === '/sw.js') return true;

  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL_URLS)).catch(() => {
      // Allow install even if an optional icon fails in offline preview
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (shouldBypass(request)) {
    return;
  }

  const url = new URL(request.url);

  // Network-first for HTML navigations
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy)).catch(() => {});
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match('/index.html');
          return cached || caches.match('/') || Response.error();
        })
    );
    return;
  }

  // Cache-first for Vite hashed build assets
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
            }
            return response;
          })
      )
    );
    return;
  }

  // Stale-while-revalidate for manifest, favicon, and icons
  if (
    url.pathname === '/manifest.webmanifest' ||
    url.pathname === '/favicon.svg' ||
    url.pathname.startsWith('/icons/')
  ) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const networkFetch = fetch(request)
          .then((response) => {
            if (response.ok) {
              const copy = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
            }
            return response;
          })
          .catch(() => cached || Response.error());

        return cached || networkFetch;
      })
    );
    return;
  }

  // Default: network-first with cache fallback for remaining same-origin static shell files
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      })
      .catch(() => caches.match(request).then((c) => c || Response.error()))
  );
});
