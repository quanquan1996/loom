// An app's service worker, served by Loom at /apps/<id>/_sw.js with the app's
// directory as its scope: notifications only, for the app's own pushes
// (`Loom.Push.notify_app/3`). No fetch handler, so nothing is cached.
//
// Messages are Declarative Web Push (`web_push: 8030`), as Loom's own are:
// Safari 18.4+ may show one by itself; otherwise it is shown from here.

self.addEventListener("install", () => self.skipWaiting())
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()))

const scope = () => self.registration.scope // https://…/apps/<id>/

self.addEventListener("push", (event) => {
  let message = {}
  try {
    message = event.data ? event.data.json() : {}
  } catch {
    // Still shown: a push that shows nothing costs the subscription on Safari.
  }
  const n = message.notification ?? {}
  event.waitUntil(
    self.registration.showNotification(n.title || "", {
      body: n.body || "",
      tag: n.tag,
      icon: n.icon || scope() + "icon-192.png",
      badge: scope() + "icon-192.png",
      data: { navigate: n.navigate || scope() },
    }),
  )
})

// Into the app: a window of it already open is brought forward and sent
// there; otherwise the app is opened.
self.addEventListener("notificationclick", (event) => {
  event.notification.close()
  const target = event.notification.data?.navigate || scope()
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true })
      const open = windows.find((w) => w.url.startsWith(scope()))
      if (open) {
        await open.focus()
        if (open.url !== target && "navigate" in open) await open.navigate(target).catch(() => {})
        return
      }
      await self.clients.openWindow(target)
    })(),
  )
})
