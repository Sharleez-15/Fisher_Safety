/* জেলে বার্তা service worker: opens offline with the last saved screen, and shows nearby SOS alerts
   pushed from the server when the app is closed. Live data (/api/…) is never cached. */
const CACHE = 'jele-barta-v3';
const SHELL = ['/', '/app.css', '/sos-net.js', '/config.js', '/lib/geo.js', '/lib/weather-service.js', '/firebase-config.js', '/free-mode.js', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/badge-96.png'];
const DIRS = ['উত্তর', 'উত্তর-পূর্ব', 'পূর্ব', 'দক্ষিণ-পূর্ব', 'দক্ষিণ', 'দক্ষিণ-পশ্চিম', 'পশ্চিম', 'উত্তর-পশ্চিম'];
const bn = s => String(s).replace(/\d/g, d => '০১২৩৪৫৬৭৮৯'[d]);

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/downloads/')) return;
  if (req.mode === 'navigate') {
    // Network first so the newest app loads; the saved copy when there is no internet at sea.
    e.respondWith(fetch(req).then(res => { if (res.ok && url.pathname === '/') { const copy = res.clone(); caches.open(CACHE).then(c => c.put('/', copy)); } return res; })
      .catch(() => caches.match(url.pathname === '/get' ? '/get' : '/').then(r => r || caches.match('/'))));
    return;
  }
  // Network first (files are small and revalidated), so a fix reaches phones on the next open;
  // the saved copy only when there is no internet.
  e.respondWith(fetch(req).then(res => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); } return res; })
    .catch(() => caches.match(req)));
});

self.addEventListener('push', e => {
  let a = {};
  try { a = e.data ? e.data.json() : {}; } catch { }
  if (a.type !== 'sos') return;
  const dist = Number(a.distanceKm), dir = DIRS[Math.round(Number(a.bearing) / 45) % 8];
  const body = bn(dist.toFixed(dist < 10 ? 1 : 0)) + ' কিমি দূরে, ' + dir + ' দিকে একজন জেলে বিপদে আছেন। দেখতে চাপুন।';
  e.waitUntil(Promise.all([
    self.registration.showNotification('🆘 কাছে বিপদ সংকেত', {
      body, tag: 'sos-' + a.id, renotify: true, requireInteraction: true,
      icon: '/icons/icon-192.png', badge: '/icons/badge-96.png',
      vibrate: [1000, 400, 1000, 400, 1000, 400, 1000],
      data: { url: '/?sos=' + encodeURIComponent(a.id), alert: a }
    }),
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => list.forEach(c => c.postMessage(a)))
  ]));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const { url = '/', alert } = e.notification.data || {};
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const open = list.find(c => new URL(c.url).origin === location.origin);
    if (open) { if (alert) open.postMessage(alert); return open.focus(); }
    return self.clients.openWindow(url);
  }));
});
