// Service Worker Offline-First do GrafoParada
// Nunca intercepta /api/* nem requisições cross-origin; garante operação na parada sem 4G estável.
const CACHE_NAME = "grafoparada-shell-v158";
const PRECACHE_URLS = [
  "/",
  "/index.html",
  "/lab.html",
  "/manifest.webmanifest",
  "/css/app-rmr.css",
  "/js/galo-sprite.js",
  "/js/laya-decision-engine.js",
  "/js/app-rmr.js",
  "/laya_voice_engine.js",
  "/real_transit_engine.js",
  "/js/telemetry-and-demand.js",
  "/js/laya-jarvis-ui.js",
  "/js/ctm-dispatch.js",
  "/img/logo-grafoparada-rmr.jpg",
  "/img/galo-assistente.jpg",
  "/img/bg-recife-dia.jpg",
  "/img/bg-recife-praia.jpg",
  "/img/bg-recife-sunset.jpg",
  "/img/icon_grafoparada.png",
  "/data/gtfs_schedules.json",
  "/data/laya_route_knowledge.json",
  "/data/rmr_informal_aliases.json",
  "/data/rmr_synthetic_demand_100k.json"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS).catch(() => {})).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  const isPiperCdn = (url.hostname === "cdn.jsdelivr.net" || url.hostname === "huggingface.co" || url.hostname.endsWith(".hf.co"))
    && (url.pathname.includes("vits-web") || url.pathname.includes("piper") || url.pathname.endsWith(".onnx") || url.pathname.endsWith(".wasm") || url.pathname.endsWith(".json"));
  if (url.origin !== self.location.origin && !isPiperCdn) return;
  if (url.origin === self.location.origin && url.pathname.startsWith("/api/")) return;

  // Navegação / HTML: network-first com fallback offline para cache
  if (req.mode === "navigate" || url.pathname === "/" || url.pathname === "/index.html") {
    event.respondWith(
      fetch(req)
        .then((resp) => {
          if (resp && resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return resp;
        })
        .catch(() => caches.match(req).then((cached) => cached || caches.match("/index.html")))
    );
    return;
  }

  // Assets estáticos e JSONs GTFS: stale-while-revalidate
  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req)
        .then((resp) => {
          if (resp && resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return resp;
        })
        .catch(() => cached);
      return cached || networkFetch;
    })
  );
});
