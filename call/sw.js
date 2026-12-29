// The part of the page that is there when the page is not: it puts up a call from the Echo.
// It keeps nothing, so the page is always the newest one.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', e => {
  let m = {};
  try { m = e.data.json(); } catch {}
  const name = typeof m.n === 'string' ? m.n.slice(0, 40) : 'Your Echo';
  const late = Date.now() - m.at > 60e3; // Safari wants something shown for every push, so a late one is a missed call
  e.waitUntil(self.registration.showNotification(late ? 'Missed call' : `${name} is calling`, {
    body: late ? `From ${name}` : 'Tap to answer', tag: 'call', renotify: true, icon: 'icon-192.png',
    data: late ? {} : { c: String(m.c || ''), n: name, at: m.at },
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const d = e.notification.data || {};
  e.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (open) {
      await open.focus().catch(() => {});
      open.postMessage({ ring: d });
      return;
    }
    const q = d.c ? '#r=' + encodeURIComponent(JSON.stringify(d)) : '';
    await self.clients.openWindow(self.registration.scope + q);
  })());
});
