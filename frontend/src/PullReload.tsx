import { createPortal } from "react-dom"
import { useEffect, useRef, useState, type RefObject } from "react"
import { t } from "./i18n"

// How far one pull past the edge has to go, how many pulls ask, and how long
// the run may take. A deliberate tug, three times: a scroll that merely lands on
// the edge, or one bounce of it, is not a request to reload.
const PULL_PX = 50
const PULLS = 3
const WINDOW_MS = 3000

/**
 * Count a finger pulling `ref` past its `edge` — up at the bottom of the chat,
 * down at the top of the sidebar — and return true once it has been pulled
 * there PULLS times in a row. Touch only: a desktop has its own reload key.
 *
 * Passive listeners: this watches the finger and never holds up the scroll.
 * Only a pull that starts with the list already at that edge counts, and one
 * that is more sideways than along is a swipe (the drawer's), not a pull.
 */
export function usePullReload(
  ref: RefObject<HTMLElement | null>,
  edge: "top" | "bottom",
): [boolean, () => void] {
  const [asking, setAsking] = useState(false)
  const pulls = useRef<number[]>([])

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const atEdge = () =>
      edge === "top" ? el.scrollTop <= 1 : el.scrollTop + el.clientHeight >= el.scrollHeight - 2

    let start: { x: number; y: number } | null = null
    let far = 0
    const onStart = (e: TouchEvent) => {
      const t = e.touches[0]
      start = e.touches.length === 1 && atEdge() ? { x: t.clientX, y: t.clientY } : null
      far = 0
    }
    const onMove = (e: TouchEvent) => {
      if (!start) return
      const t = e.touches[0]
      const along = edge === "top" ? t.clientY - start.y : start.y - t.clientY
      const across = Math.abs(t.clientX - start.x)
      if (across > Math.abs(along)) start = null
      else far = Math.max(far, along)
    }
    const onEnd = () => {
      if (!start || far < PULL_PX) return void (start = null)
      start = null
      const now = Date.now()
      pulls.current = [...pulls.current.filter((at) => now - at < WINDOW_MS), now]
      if (pulls.current.length >= PULLS) {
        pulls.current = []
        setAsking(true)
      }
    }
    el.addEventListener("touchstart", onStart, { passive: true })
    el.addEventListener("touchmove", onMove, { passive: true })
    el.addEventListener("touchend", onEnd, { passive: true })
    el.addEventListener("touchcancel", onEnd, { passive: true })
    return () => {
      el.removeEventListener("touchstart", onStart)
      el.removeEventListener("touchmove", onMove)
      el.removeEventListener("touchend", onEnd)
      el.removeEventListener("touchcancel", onEnd)
    }
  }, [ref, edge])

  return [asking, () => setAsking(false)]
}

/**
 * Past the browser's cache, then reload: the page and every script and style
 * it loaded are fetched again from the server rather than revalidated, and the
 * service worker checks for a new copy of itself. For a home-screen app that
 * keeps showing an old build — iOS gives it no reload button of its own.
 * Nothing is signed out: the token and drafts in localStorage stay.
 */
export async function hardReload() {
  const urls = [
    location.href,
    ...Array.from(
      document.querySelectorAll<HTMLScriptElement | HTMLLinkElement>(
        "script[src], link[rel=stylesheet], link[rel=modulepreload]",
      ),
      (n) => ("src" in n ? n.src : n.href),
    ),
  ]
  const work = Promise.allSettled([
    ...urls.map((u) => fetch(u, { cache: "reload", credentials: "same-origin" })),
    "caches" in window ? caches.keys().then((ks) => Promise.all(ks.map((k) => caches.delete(k)))) : null,
    navigator.serviceWorker?.getRegistration().then((r) => r?.update()),
  ])
  // A dead network must not leave the button doing nothing.
  await Promise.race([work, new Promise((r) => setTimeout(r, 4000))])
  location.reload()
}

/** The question the pulls ask: reload, or reload past the cache. */
export function ReloadDialog({ onClose }: { onClose: () => void }) {
  const [busy, setBusy] = useState(false)
  return createPortal(
    <div className="modal-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal confirm" role="alertdialog" aria-label={t("Reload")}>
        <div className="modal-head">{t("Reload Loom?")}</div>
        <div className="confirm-body">
          <p>{t("Hard reload fetches everything fresh from the server, for when an old version keeps showing.")}</p>
          <div className="confirm-actions">
            <button className="text-btn" onClick={onClose}>
              {t("Cancel")}
            </button>
            <button
              className="text-btn"
              disabled={busy}
              onClick={() => {
                setBusy(true)
                void hardReload()
              }}
            >
              {busy ? t("Reloading…") : t("Hard reload")}
            </button>
            <button className="text-btn" disabled={busy} onClick={() => location.reload()}>
              {t("Reload")}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
