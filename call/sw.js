// The part of the page that is there when the page is not: it puts up a call from the Echo, movement, and reminders.
// It keeps nothing, so the page is always the newest one.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', e => {
  let m = {};
  try { m = e.data.json(); } catch {}
  if (m.k === 'moved') {
    const at = new Date(Number(m.at) || Date.now()).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    e.waitUntil(self.registration.showNotification('Something moved at home', {
      body: `${at}. Tap to see the picture.`, tag: 'moved', renotify: true, icon: 'icon-192.png', data: { moved: String(m.c || '') },
    }));
    return;
  }
  if (m.k === 'remind') {
    const at = new Date(Number(m.at) || Date.now()).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    e.waitUntil(self.registration.showNotification(String(m.w || 'Reminder').slice(0, 200), {
      body: `Reminder, ${at}`, tag: `remind${m.at}`, icon: 'icon-192.png', data: { alarms: true },
    }));
    return;
  }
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
      open.postMessage(d.moved ? { moved: d.moved } : d.alarms ? { alarms: true } : { ring: d });
      return;
    }
    const q = d.moved ? '#m=' + encodeURIComponent(d.moved) : d.alarms ? '#a' : d.c ? '#r=' + encodeURIComponent(JSON.stringify(d)) : '';
    await self.clients.openWindow(self.registration.scope + q);
  })());
});
