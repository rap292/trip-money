// Keeps the app working offline (serves the saved copy first, then refreshes it),
// and on Android sends waiting entries in the background when signal comes back.
const CACHE = 'trip-money-v25';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'logo-64.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // never cache the Google Sheet calls
  // Network first (so a new version arrives in one piece), saved copy when offline or slow.
  e.respondWith(caches.open(CACHE).then(async c => {
    const hit = await c.match(e.request, { ignoreSearch: true });
    const net = fetch(e.request, { cache: 'no-cache' }).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; });
    if (!hit) return net;
    const slow = new Promise(res => setTimeout(() => res(hit), 4000));
    return Promise.race([net.catch(() => hit), slow]);
  }));
});

// ---- background sync ----
function db() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('trip-money', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
function kv(mode, fn) {
  return db().then(d => new Promise((res, rej) => {
    const t = d.transaction('kv', mode); const q = fn(t.objectStore('kv'));
    t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error);
  }));
}
async function sendOutbox() {
  const cfg = await kv('readonly', s => s.get('cfg'));
  const ops = (await kv('readonly', s => s.get('outbox'))) || [];
  if (!cfg || !ops.length) return;
  const res = await fetch(cfg.url, { method: 'POST', body: JSON.stringify({ name: cfg.name, pin: cfg.pin, ops }) });
  const j = await res.json();
  if (!j.ok) throw new Error(j.error || 'sync failed'); // the browser retries later
  // Drop what was sent, keeping anything added meanwhile.
  const now = (await kv('readonly', s => s.get('outbox'))) || [];
  const sent = new Set(ops.map(o => JSON.stringify(o)));
  await kv('readwrite', s => s.put(now.filter(o => !sent.has(JSON.stringify(o))), 'outbox'));
  const open = await self.clients.matchAll();
  open.forEach(c => c.postMessage('synced'));
}
self.addEventListener('sync', e => { if (e.tag === 'tm-sync') e.waitUntil(sendOutbox()); });
