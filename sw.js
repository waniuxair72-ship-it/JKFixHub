// ============================================================================
// JKFixHub Service Worker — Spark-Safe Offline App Shell Caching
// ============================================================================
// Strategy:
// - Navigation requests (index.html / root): Network-first with cached shell fallback
// - Static storefront assets (CSS/JS/icons/SVG): Stale-while-revalidate
// - Firebase Auth, Firestore, Google APIs, non-GET requests, & admin.html: Bypassed
// ============================================================================

const CACHE_VERSION = "jkfixhub-shell-v44";
const CACHE_PREFIX = "jkfixhub-shell-";

const SHELL_ASSET_PATHS = [
  "./",
  "./index.html",
  "./privacy.html",
  "./terms.html",
  "./delete-account.html",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./assets/og-cover.png",
  "./assets/images/hero-kashmir-day.webp",
  "./assets/images/hero-kashmir-day.jpg",
  "./assets/images/hero-kashmir-night.webp",
  "./assets/images/hero-kashmir-night.jpg",
  "./css/polish.css",
  "./css/brand-reveal.css",
  "./css/legal.css",
  "./css/fx-animations.css",
  "./css/showcase-phase6.css",
  "./css/reviews-winter.css",
  "./css/phase7-visual.css",
  "./css/saffron-pine-foundation.css",
  "./css/saffron-pine-guest.css",
  "./css/saffron-pine-discovery.css",
  "./css/saffron-pine-customer.css",
  "./css/saffron-pine-worker.css",
  "./css/saffron-pine-screens.css",
  "./js/theme-preinit.js",
  "./js/theme.js",
  "./js/legal-theme.js",
  "./js/icons.js",
  "./js/i18n-lite.js",
  "./js/fx-celebrations.js",
  "./js/fair-rate.js",
  "./js/smart-match.js",
  "./js/pass-cards.js",
  "./js/compare-trust.js",
  "./js/admin-cr7.js",
  "./js/app.js",
  "./js/crash-guard.js",
  "./js/pwa.js",
  "./js/security.js",
  "./js/firebase-config.js",
  "./js/firestore-service.js",
  "./js/platform-config.js",
  "./js/membership-schema.js",
  "./js/badges.js",
  "./js/store.js",
  "./js/auth.js",
  "./js/navigation.js",
  "./js/modals.js",
  "./js/search.js",
  "./js/request.js",
  "./js/estimates.js",
  "./js/contact-handoff.js",
  "./js/worker-share.js",
  "./js/qr-encoder.js",
  "./js/poster-maker.js",
  "./js/admin-growth-views.js",
  "./js/customer-requests.js",
  "./js/fix-passport.js",
  "./js/worker-dashboard.js",
  "./js/worker-command.js",
  "./js/worker-data.js",
  "./js/chat.js",
  "./js/chat-order.js",
  "./js/reviews.js",
  "./js/reports.js",
  "./js/smart-home.js",
  "./js/brand-reveal.js",
  "./js/functions-client.js",
  "./js/abuse.js",
  "./js/scene.js"
];

const BYPASSED_HOST_SUFFIXES = [
  "googleapis.com",
  "firebaseio.com",
  "gstatic.com",
  "firebaseapp.com",
  "cloudfunctions.net"
];

function getScopeBaseUrl() {
  return (self.registration && self.registration.scope) || self.location.href;
}

function getScopedUrl(relPath) {
  return new URL(relPath, getScopeBaseUrl()).toString();
}

function isBypassedHostname(hostname) {
  const host = String(hostname || "").toLowerCase();
  return BYPASSED_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

function isAdminRoute(pathname) {
  const p = String(pathname || "");
  return /\/admin(?:\.html|\/)?$/i.test(p) || /\/(?:js|css|assets)\/admin[-/]/i.test(p);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) => cache.addAll(SHELL_ASSET_PATHS.map(getScopedUrl)))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_VERSION)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

async function handleNavigationRequest(request) {
  const cache = await caches.open(CACHE_VERSION);
  const indexUrl = getScopedUrl("./index.html");
  const rootUrl = getScopedUrl("./");

  try {
    const networkResponse = await fetch(request);
    if (networkResponse && networkResponse.ok && networkResponse.type === "basic") {
      await cache.put(indexUrl, networkResponse.clone());
    }
    return networkResponse;
  } catch (_) {
    const cachedExact = await cache.match(request, { ignoreSearch: true });
    if (cachedExact) return cachedExact;
    const cachedIndex = await cache.match(indexUrl);
    if (cachedIndex) return cachedIndex;
    const cachedRoot = await cache.match(rootUrl);
    if (cachedRoot) return cachedRoot;
    return new Response("Offline — JKFixHub shell unavailable.", {
      status: 503,
      statusText: "Service Unavailable",
      headers: { "Content-Type": "text/plain; charset=utf-8" }
    });
  }
}

function isAppCodeRequest(pathname) {
  return /\.(?:html|js|mjs|css)$/i.test(String(pathname || ""));
}

async function handleAppCodeRequest(request) {
  const cache = await caches.open(CACHE_VERSION);
  try {
    const networkResponse = await fetch(request);
    if (networkResponse && networkResponse.ok && networkResponse.type === "basic") {
      await cache.put(request, networkResponse.clone());
    }
    return networkResponse;
  } catch (_) {
    const cached = await cache.match(request);
    if (cached) return cached;
    return new Response("", { status: 504, statusText: "Offline Asset Unavailable" });
  }
}

async function handleStaticAssetRequest(request) {
  const cache = await caches.open(CACHE_VERSION);
  const cached = await cache.match(request);

  const networkFetch = fetch(request)
    .then((networkResponse) => {
      if (networkResponse && networkResponse.ok && networkResponse.type === "basic") {
        cache.put(request, networkResponse.clone());
      }
      return networkResponse;
    })
    .catch(() => null);

  if (cached) {
    return cached;
  }

  const fresh = await networkFetch;
  if (fresh) return fresh;

  return new Response("", { status: 504, statusText: "Offline Asset Unavailable" });
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (!request || request.method !== "GET") return;

  let url;
  try {
    url = new URL(request.url);
  } catch (_) {
    return;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return;
  if (url.origin !== self.location.origin) return;
  if (isBypassedHostname(url.hostname)) return;
  if (url.pathname.endsWith("/sw.js")) return;
  if (isAdminRoute(url.pathname)) return;

  if (request.mode === "navigate" || request.destination === "document") {
    event.respondWith(handleNavigationRequest(request));
    return;
  }

  if (isAppCodeRequest(url.pathname)) {
    event.respondWith(handleAppCodeRequest(request));
    return;
  }

  event.respondWith(handleStaticAssetRequest(request));
});
