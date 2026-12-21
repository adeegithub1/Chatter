// Only used to show generic notifications. Clicking one does nothing:
// it just dismisses itself and never opens or focuses the chat.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('notificationclick', (e) => e.notification.close());
