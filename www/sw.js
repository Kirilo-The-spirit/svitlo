const CACHE_NAME = 'svitlo-zp-v7';
const META_CACHE = 'svitlo-meta-v1';
const META_KEY = './__last_schedule_meta';
const ASSETS = ['./', './index.html', './manifest.json'];
const SYNC_URL = 'https://raw.githubusercontent.com/Kirilo-The-spirit/svitlo/main/data/schedule.json';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== CACHE_NAME && k !== META_CACHE)
          .map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || req.url.includes('schedule.json')) {
    return;
  }
  event.respondWith(
    fetch(req, { cache: 'no-store' })
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});

async function checkScheduleInBackground() {
  try {
    const res = await fetch(SYNC_URL + '?t=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (!data || !data.days || !data.updatedAt) return;

    const metaCache = await caches.open(META_CACHE);
    const prevResp = await metaCache.match(META_KEY);
    const prevUpdatedAt = prevResp ? await prevResp.text() : null;

    // Если график реально обновился
    if (prevUpdatedAt && prevUpdatedAt !== data.updatedAt) {
      const clients = await self.clients.matchAll({ includeUncontrolled: true });
      if (clients.length > 0) {
        // Если приложение открыто или висит в фоне — передаём ему, оно проверит твою очередь
        for (const c of clients) {
          c.postMessage({ type: 'SCHEDULE_UPDATED' });
        }
      } else if (self.Notification && self.Notification.permission === 'granted') {
        // Если приложение полностью закрыто — шлём уведомление прямо из Service Worker
        await self.registration.showNotification('Світло ЗП', {
          body: 'Обновился график отключений. Открой приложение, чтобы проверить свою очередь.',
          tag: 'svitlo-schedule-update',
          renotify: true
        });
      }
    }

    await metaCache.put(META_KEY, new Response(String(data.updatedAt)));
  } catch {
    // Тихо игнорируем сетевые сбои в фоне
  }
}

self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'svitlo-schedule-sync') {
    event.waitUntil(checkScheduleInBackground());
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const c of clients) {
        if ('focus' in c) return c.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow('./index.html');
    })
  );
});
