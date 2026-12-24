// On Course service worker. Bump VERSION on every deploy that changes a cached file.
// No start_url in the manifest on purpose: Add to Home Screen keeps the ?j= link, and
// ignoreSearch below serves index.html for it, so the app also starts offline.
var VERSION = 'on-course-v14';
var SHELL = [
  './',
  'index.html',
  'manifest.json',
  'icon-180.png',
  'icon-192.png',
  'icon-512.png',
  'firebase-app-compat.js',
  'firebase-auth-compat.js',
  'firebase-database-compat.js'
];

// cache: 'reload' skips the browser's own 10-minute copy of each file. Without it a new version could store
// the OLD page and keep it until the next version (0.8.5).
self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(VERSION).then(function (c) { return c.addAll(SHELL.map(function (u) { return new Request(u, { cache: 'reload' }); })); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== VERSION; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

// App files come from the cache; everything else (Firebase traffic, Google Fonts) goes to the network.
self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) { return; }
  e.respondWith(caches.match(req, { ignoreSearch: true }).then(function (hit) { return hit || fetch(req); }));
});

// Reminders (version 0.6): the scheduled job in functions/ sends {title, body, tag}.
// iOS needs every push to show a notification, so one is always shown, even if the message is unreadable.
self.addEventListener('push', function (e) {
  var d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = {}; }
  e.waitUntil(self.registration.showNotification(d.title || 'On Course', {
    body: d.body || 'You have a task coming up.',
    tag: d.tag || 'on-course',
    icon: 'icon-192.png',
    badge: 'icon-192.png'
  }));
});

// Tapping a reminder brings the open app forward, or opens it.
self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) { if ('focus' in list[i]) { return list[i].focus(); } }
    return self.clients.openWindow('./');
  }));
});
