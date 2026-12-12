/*! 소소 가계부 서비스워커 — 정적 파일 캐시로 오프라인에서도 열립니다. */
var CACHE_NAME = 'soso-ledger-v1.6.14';
var PRECACHE = [
  './',
  './index.html',
  './css/style.css',
  './js/core.js',
  './js/cloud.js',
  './js/app.js',
  './manifest.json',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/chiikawa_mascot.png',
  './icons/chiikawa_friends.png',
  './tests/index.html',
  './tests/tests.js'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return Promise.all(PRECACHE.map(function (url) {
        return cache.add(new Request(url, { cache: 'reload' })).catch(function () { /* 한 파일이 없어도 설치는 계속 */ });
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        if (k !== CACHE_NAME) return caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;

  var url = new URL(req.url);
  /* 다른 출처 요청은 캐시로 가로채지 않고 그대로 네트워크로 보냅니다.
     (Firebase SDK: www.gstatic.com, Firestore: firestore.googleapis.com, Gemini API 등)
     동기화는 항상 최신 응답이 필요하므로 외부 요청을 캐시하면 안 됩니다. */
  if (url.origin !== self.location.origin) return;
  if (/firestore\.googleapis\.com$|gstatic\.com$|googleapis\.com$/.test(url.hostname)) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).then(function (res) {
        var copy = res.clone();
        caches.open(CACHE_NAME).then(function (c) { c.put('./index.html', copy); });
        return res;
      }).catch(function () {
        return caches.match('./index.html').then(function (hit) {
          return hit || caches.match('./');
        });
      })
    );
    return;
  }

  event.respondWith(
    fetch(req).then(function (res) {
      /* 온라인이면 항상 새 파일을 받고, 받은 것을 캐시에 넣어 둡니다(오프라인 대비).
         이렇게 해야 새 버전을 받은 뒤 바로 다음 로드에 반영됩니다. */
      if (res && res.ok) {
        var copy = res.clone();
        caches.open(CACHE_NAME).then(function (c) { c.put(req, copy); });
      }
      return res;
    }).catch(function () {
      return caches.match(req).then(function (hit) {
        return hit || Response.error();   /* 오프라인 + 캐시에 없음 → 원래대로 실패 */
      });
    })
  );
});
