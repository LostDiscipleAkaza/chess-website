const CACHE_VERSION = 'v4';
const STATIC_CACHE = 'my-chess-static-' + CACHE_VERSION;

const PRECACHE_URLS = [
  '/play',
  '/manifest.webmanifest',
  '/static/css/fonts.css',
  '/static/css/main.css',
  '/static/fonts/font-1.woff2',
  '/static/fonts/font-2.woff2',
  '/static/fonts/font-3.woff2',
  '/static/fonts/font-4.woff2',
  '/static/fonts/font-5.woff2',
  '/static/fonts/font-6.woff2',
  '/static/vendor/jquery/jquery-3.7.1.min.js',
  '/static/vendor/chess.js/chess.min.js',
  '/static/vendor/chessboard/chessboard-1.0.0.min.js',
  '/static/vendor/chessboard/chessboard-1.0.0.min.css',
  '/static/vendor/stockfish/stockfish-19-lite-single.js',
  '/static/vendor/stockfish/stockfish-19-lite-single.wasm',
  '/static/vendor/stockfish/Copying.txt',
  '/static/js/bots-config.js',
  '/static/js/stockfish-client.js',
  '/static/js/bot-dialogue.js',
  '/static/js/premove.js',
  '/static/js/game-review.js',
  '/static/js/offline-store.js',
  '/static/js/pwa-sync.js',
  '/static/js/play-page.js',
  '/static/img/pieces/wK.svg',
  '/static/img/pieces/wQ.svg',
  '/static/img/pieces/wR.svg',
  '/static/img/pieces/wB.svg',
  '/static/img/pieces/wN.svg',
  '/static/img/pieces/wP.svg',
  '/static/img/pieces/bK.svg',
  '/static/img/pieces/bQ.svg',
  '/static/img/pieces/bR.svg',
  '/static/img/pieces/bB.svg',
  '/static/img/pieces/bN.svg',
  '/static/img/pieces/bP.svg',
  '/static/bots/recruit.json',
  '/static/bots/guard.json',
  '/static/bots/scout.json',
  '/static/bots/squad_leader.json',
  '/static/bots/field_captain.json',
  '/static/bots/royal_knight.json',
  '/static/bots/grand_marshal.json',
  '/static/bots/monarch.json',
  '/static/bots/sovereign.json',
  '/static/icons/icon-192.png',
  '/static/icons/icon-512.png',
  '/static/icons/icon-512-maskable.png',
  '/static/icons/apple-touch-icon.png',
  '/static/icons/favicon-32.png',
];

const NEVER_CACHE_EXACT = new Set([
  '/sw.js',
  '/login',
  '/register',
  '/logout',
  '/dashboard',
  '/history',
]);

function isNeverCached(pathname) {
  if (NEVER_CACHE_EXACT.has(pathname)) return true;
  if (pathname.startsWith('/api/')) return true;
  if (pathname.startsWith('/replay/')) return true;
  if (pathname.startsWith('/.well-known/')) return true;
  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE).then((cache) => {
      const requests = PRECACHE_URLS.map((url) =>
        url === '/play' ? new Request(url, { cache: 'reload' }) : url
      );
      return cache.addAll(requests);
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== STATIC_CACHE)
            .map((oldKey) => caches.delete(oldKey))
        )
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
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (isNeverCached(url.pathname)) {
    return;
  }

  // Root '/' redirects when logged in; never cache '/', fall back offline to /play shell.
  if (url.pathname === '/') {
    event.respondWith(
      fetch(req).catch(() => caches.match('/play'))
    );
    return;
  }

  // User-independent /play shell: network-first, offline fallback ignoring query params.
  if (url.pathname === '/play') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(STATIC_CACHE).then((cache) => cache.put('/play', copy));
          }
          return res;
        })
        .catch(() => caches.match('/play', { ignoreSearch: true }))
    );
    return;
  }

  // Versioned static assets & manifest: cache-first.
  if (
    url.pathname.startsWith('/static/') ||
    url.pathname === '/manifest.webmanifest' ||
    url.pathname === '/manifest.json'
  ) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(STATIC_CACHE).then((cache) => cache.put(req, copy));
          }
          return res;
        });
      })
    );
  }
});
