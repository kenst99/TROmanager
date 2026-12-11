// Service Worker - Trọ Manager (Nhà trọ Trung Hiếu)
const CACHE_NAME = 'tro-manager-cache-v5';
const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './css/upgrade.css',
  './js/supabase-sync.js',
  './js/calendar.js',
  './js/smart-ui.js',
  './manifest.json',
  './favicon.ico',
  './icon-16.png',
  './icon-32.png',
  './icon-72.png',
  './icon-96.png',
  './icon-128.png',
  './icon-144.png',
  './icon-152.png',
  './icon-180.png',
  './icon-192.png',
  './icon-384.png',
  './icon-512.png',
  './icon-maskable-512.png'
];

// Cài đặt Service Worker và cache tài nguyên
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(ASSETS_TO_CACHE))
      .then(() => self.skipWaiting())
  );
});

// Kích hoạt và dọn cache cũ
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames
          .filter((name) => name !== CACHE_NAME)
          .map((name) => caches.delete(name))
      );
    }).then(() => self.clients.claim())
  );
});

// Thêm header cô lập (COOP/COEP) cho trang để trình duyệt cho phép chạy đa luồng:
// nhận giọng PhoWhisper trên máy nhanh gấp khoảng 2 lần. 'credentialless' vẫn cho tải thư viện từ cdnjs/jsdelivr.
function withIsolation(res) {
  if (!res || res.status === 0 || res.type === 'opaque') return res;
  const headers = new Headers(res.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: headers });
}

// Chiến lược: Network First cho tài liệu HTML (luôn ưu tiên bản mới nhất khi có mạng),
// Cache First cho các tài nguyên tĩnh khác (icon, manifest, thư viện ngoài...)
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // bỏ qua request bên ngoài (cdnjs, Google Sheets API...)
  if (url.pathname.endsWith('.gs') || url.pathname.endsWith('.sql')) return; // mã Apps Script & SQL luôn lấy bản mới

  if (req.mode === 'navigate' || req.destination === 'document') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const resClone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, resClone));
          return withIsolation(res);
        })
        .catch(() => caches.match(req).then((res) => res || caches.match('./index.html')).then(withIsolation))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        const resClone = res.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(req, resClone));
        return res;
      }).catch(() => cached);
    })
  );
});
