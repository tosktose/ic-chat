const offlineCache = 'icchat-offline-v1'
const offlinePage = '/offline.html'

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(offlineCache).then((cache) => cache.add(offlinePage)))
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(keys.filter((key) => key.startsWith('icchat-offline-') && key !== offlineCache).map((key) => caches.delete(key)))
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.mode !== 'navigate' || url.origin !== self.location.origin || request.method !== 'GET' ||
      url.search || ['/desktop-auth', '/desktop-auth.html'].includes(url.pathname)) return
  event.respondWith(fetch(request).catch(async () => (await caches.match(offlinePage)) ?? Response.error()))
})
