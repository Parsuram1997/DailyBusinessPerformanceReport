const CACHE_NAME = 'biz-report-v377'; // Remove Shop/Dealer Payout autofill so accidental Approve cannot submit unreviewed payout
const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './auth.js',
  './app.js',
  './firebase-config.js',
  './dashboard-code.html',
  './add-entry-code.html',
  './daily-txn.html',
  './transactions-code.html',
  './reports-code.html',
  './credit-ledger-code.html',
  './customer-deposit-code.html',
  './pending-code.html',
  './manage-emi.html',
  './emi-app.js',
  './emi-agreement.js',
  './emi-db.js',
  './emi-calc.js',
  './emi-security.js',
  './emi-views-core.js',
  './emi-views-ops.js',
  './settings-code.html',
  './account-register-code.html',
  './bank-withdrawals-code.html',
  './manage-mab.html',
  './upi-cash-tracker.html',
  './upi-cash-tracker.js',
  './mab-banks.js',
  './mab-engine.js',
  './mab-db.js',
  './mab-app.js',
  './village-master.js',
  './india-locations.js',
  './quick-note-code.html',
  './img-to-pdf.html',
  './passport-tool.html',
  './image-compressor.html',
  './pdf-compressor.html',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './favicon.png',
  './favicon.ico',
  './assets/brand-logo.png',
  'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=Outfit:wght@400;500;600;700;800&display=swap'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(ASSETS_TO_CACHE))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cacheName) => {
          if (cacheName !== CACHE_NAME) {
            return caches.delete(cacheName);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

// Cache-First Strategy: Serve from cache instantly, update cache in background
// This prevents excessive network requests (429 Too Many Requests on Firebase Hosting)
self.addEventListener('fetch', (event) => {
  // Only handle GET requests from same origin
  if (event.request.method !== 'GET' || !event.request.url.startsWith(self.location.origin)) {
    return;
  }

  // Skip API calls - always go to network for fresh data
  if (event.request.url.includes('/api/')) {
    return;
  }

  // Network-First for HTML pages & JS scripts so UI updates appear immediately without stale SW cache
  // NEVER intercept Firebase reserved OAuth / SDK endpoints (/__/auth/*, /__/firebase/*)
  const urlPath = new URL(event.request.url).pathname;
  if (urlPath.startsWith('/__/')) {
    return;
  }
  const isPageOrScript = event.request.mode === 'navigate' || urlPath.endsWith('.html') || urlPath.endsWith('.js') || urlPath === '/';
  if (isPageOrScript) {
    event.respondWith(
      fetch(event.request, { cache: 'no-cache' })
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return networkResponse;
        })
        .catch(() => caches.match(event.request, { ignoreSearch: true }).then((r) => r || caches.match('./index.html')))
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cachedResponse) => {
      // Return cached version immediately if available
      if (cachedResponse) {
        // In background, fetch and update cache (stale-while-revalidate)
        fetch(event.request)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.status === 200) {
              caches.open(CACHE_NAME).then((cache) => {
                cache.put(event.request, networkResponse.clone());
              });
            }
          })
          .catch(() => {}); // Silently fail background update
        return cachedResponse;
      }

      // Not in cache → fetch from network and cache it
      return fetch(event.request).then((response) => {
        if (response && response.status === 200) {
          const responseToCache = response.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseToCache);
          });
        }
        return response;
      }).catch(() => {
        // Fallback for HTML pages when offline
        return caches.match('./index.html');
      });
    })
  );
});
