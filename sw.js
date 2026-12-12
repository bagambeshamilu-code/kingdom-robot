const CACHE_NAME = 'kingdom-robot-shell-v1';
self.addEventListener('install', event => { self.skipWaiting(); });
self.addEventListener('activate', event => { event.waitUntil(self.clients.claim()); });
self.addEventListener('push', event => {
  let data = { title: 'KINGDOM ROBOT', body: 'A new market update is available.', url: './' };
  try { if (event.data) data = { ...data, ...event.data.json() }; } catch (e) { if (event.data) data.body = event.data.text(); }
  event.waitUntil(self.registration.showNotification(data.title || 'KINGDOM ROBOT', {
    body: data.body || 'A new market update is available.',
    icon: './kingdom-robot-icon.svg',
    badge: './kingdom-robot-icon.svg',
    data: { url: data.url || './' },
    tag: data.tag || 'kingdom-robot-market-alert',
    renotify: true
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || './', self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const client of list) if ('focus' in client) { client.navigate(url); return client.focus(); }
    return self.clients.openWindow(url);
  }));
});
