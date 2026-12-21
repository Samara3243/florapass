/* ===== FloraPass — service worker: офлайн-режим и напоминания ===== */
const VERSION = 'florapass-v1.1.0';
const ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (err) { return; }
  if (url.origin !== location.origin) return;
  const isNav = req.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('/index.html');
  e.respondWith((async () => {
    if (isNav) {
      // сеть вперёд — чтобы обновления подхватывались, кэш как офлайн-фолбэк
      try {
        const res = await fetch(req);
        try { const cache = await caches.open(VERSION); cache.put('./index.html', res.clone()); } catch (err) { /* кэш недоступен */ }
        return res;
      } catch (err) {
        return (await caches.match('./index.html')) || (await caches.match('./')) || Response.error();
      }
    }
    const cached = await caches.match(req, { ignoreSearch: true });
    if (cached) return cached;
    try {
      const res = await fetch(req);
      if (res.ok) { try { const cache = await caches.open(VERSION); cache.put(req, res.clone()); } catch (err) { /* кэш недоступен */ } }
      return res;
    } catch (err) {
      return Response.error();
    }
  })());
});

/* ---- Напоминания (Periodic Background Sync — Chrome для установленного PWA) ---- */
self.addEventListener('periodicsync', e => {
  if (e.tag !== 'florapass-reminders') return;
  e.waitUntil(remind());
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) {
      if ((c.url || '').includes('#/today')) return c.focus();
    }
    return clients.openWindow('./#/today');
  }));
});

const DB = 'florapass', DBV = 1;
function openIdb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, DBV);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
function getAll(store) {
  return openIdb().then(db => new Promise((res, rej) => {
    const rq = db.transaction(store, 'readonly').objectStore(store).getAll();
    rq.onsuccess = () => { db.close(); res(rq.result || []); };
    rq.onerror = () => { db.close(); rej(rq.error); };
  }));
}
function pad(n) { return String(n).padStart(2, '0'); }
function todayIso() { const d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function addDays(iso, n) {
  const p = iso.split('-').map(Number);
  const d = new Date(p[0], p[1] - 1, p[2]);
  d.setDate(d.getDate() + n);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

async function remind() {
  try {
    const plants = await getAll('plants');
    const events = await getAll('events');
    const today = todayIso();
    const last = (pid, type) => {
      let out = null;
      for (const ev of events) if (ev.plantId === pid && ev.type === type && (!out || ev.date > out)) out = ev.date;
      return out;
    };
    const overdue = [];
    for (const p of plants) {
      if (['sold', 'gifted', 'lost'].includes(p.status)) continue;
      const base = p.purchaseDate || p.createdAt || today;
      const w = Number(p.waterEvery) || 0, f = Number(p.feedEvery) || 0;
      if (w > 0 && addDays(last(p.id, 'watering') || base, w) < today) overdue.push(p.name);
      if (f > 0 && addDays(last(p.id, 'feeding') || base, f) < today) overdue.push(p.name);
    }
    if (!overdue.length) return;
    const body = 'Пора позаботиться о растениях: ' + overdue.slice(0, 4).join(', ') +
      (overdue.length > 4 ? ' и ещё ' + (overdue.length - 4) : '');
    await self.registration.showNotification('FloraPass — уход за растениями', {
      body, tag: 'florapass-care', data: { url: './#/today' },
    });
  } catch (e) { /* базы ещё нет */ }
}
