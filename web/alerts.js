// Keep terminal contents and message text off the lock screen.
self.addEventListener('push', event => {
  const prompt = event.data?.text() === 'prompt'
  event.waitUntil(self.registration.showNotification(prompt ? 'Reflex needs you' : 'Reflex feed', {
    body: prompt ? 'An agent is waiting for your response.' : 'You have a new post or reply.',
    icon: '/icon-192.png',
    tag: prompt ? 'reflex-prompt' : 'reflex-feed',
    renotify: true,
  }))
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({type: 'window', includeUncontrolled: true})
    const app = windows.find(client => new URL(client.url).pathname === '/')
    if (!app) return self.clients.openWindow('/#feed')
    app.postMessage('reflex-open-feed')
    return app.focus()
  })())
})
