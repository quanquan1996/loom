// A device's screen in a window of its own (`/?device=<id>`), so several
// devices can be worked side by side: from the installed app, the browser
// opens it as another app window. See DeviceWindow.tsx for the page itself.
//
// A VNC login stays in memory only. The window asks its opener for it once,
// by postMessage between the two same-origin windows; it is never put in the
// address or in storage.

import type { DesktopTarget } from "./Browser"

export type Creds = { username: string; password: string }

const ASK = "loom-device-creds?"
const GIVE = "loom-device-creds"

// Logins handed over to windows opened from here, by device.
const handed = new Map<string, Creds>()

/** The device a window of its own is for, from its address. */
export function windowDevice(): DesktopTarget | null {
  const q = new URLSearchParams(window.location.search)
  const id = q.get("device")
  if (!id) return null
  const port = Number(q.get("port"))
  return { id, name: q.get("name") || id, port: port > 0 ? port : undefined, os: q.get("os") }
}

/** Open (or bring forward) the window for a device's screen. */
export function popOut(device: DesktopTarget, creds?: Creds | null, phone = false) {
  if (creds) handed.set(device.id, creds)
  else handed.delete(device.id)
  const q = new URLSearchParams({ device: device.id, name: device.name })
  if (device.port) q.set("port", String(device.port))
  if (device.os) q.set("os", device.os)
  const w = Math.min(phone ? 460 : 1440, screen.availWidth - 80)
  const h = Math.min(920, screen.availHeight - 80)
  // Named per device: a second click comes back to the same window.
  const win = window.open("/?" + q, "loom-device-" + device.id, `popup,width=${w},height=${h}`)
  win?.focus()
}

/** In the main window: answer a device window asking for its login. */
export function serveCreds(): () => void {
  const on = (e: MessageEvent) => {
    if (e.origin !== location.origin || e.data?.type !== ASK || typeof e.data.id !== "string") return
    const creds = handed.get(e.data.id) ?? null
    ;(e.source as Window | null)?.postMessage({ type: GIVE, id: e.data.id, creds }, location.origin)
  }
  window.addEventListener("message", on)
  return () => window.removeEventListener("message", on)
}

/** In a device window: the login its opener had, if any (half a second at most). */
export function fetchCreds(id: string): Promise<Creds | null> {
  const opener = window.opener as Window | null
  if (!opener) return Promise.resolve(null)
  return new Promise((ok) => {
    const done = (c: Creds | null) => {
      window.removeEventListener("message", on)
      clearTimeout(timer)
      ok(c)
    }
    const on = (e: MessageEvent) => {
      if (e.origin !== location.origin || e.source !== opener || e.data?.type !== GIVE || e.data.id !== id) return
      const c = e.data.creds
      done(c && typeof c.username === "string" && typeof c.password === "string" ? c : null)
    }
    const timer = setTimeout(() => done(null), 500)
    window.addEventListener("message", on)
    try {
      opener.postMessage({ type: ASK, id }, location.origin)
    } catch {
      done(null)
    }
  })
}
