import { ExternalLink, Maximize2, Minimize2, PanelLeft, RotateCw } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import type { LoomApp } from "./api"
import "./Apps.css"
import { t } from "./i18n"

/**
 * Where a sign-in was headed, when an app's page sent the browser here to
 * sign in (`/apps/<id>/_signin?next=/apps/<id>/…`: Loom's shell at an address
 * of the app's; see `LoomWeb.AppWebController`). Only an
 * app's page on this origin, never anywhere a link could point.
 */
export function appNext(): string | null {
  const next = new URLSearchParams(window.location.search).get("next")
  return next && /^\/apps\/[a-z0-9][a-z0-9-]*\/[^\\]*$/.test(next) ? next : null
}

// Which apps the user last left filling the window, to open them so again.
const FULL_KEY = "loom_app_full"
const fullApps = (): string[] => {
  try {
    const list = JSON.parse(localStorage.getItem(FULL_KEY) ?? "[]")
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

/**
 * One of the user's apps, three ways: in the main column under a head of
 * Loom's (as it opens); filling the whole window, with nothing of Loom's but
 * a small button to come back (remembered per app); or in a window of its
 * own, which is the app's page by itself — the one a phone adds to the Home
 * Screen.
 */
export function AppPage({
  app,
  showSidebarButton,
  onToggleSidebar,
}: {
  app: LoomApp
  showSidebarButton: boolean
  onToggleSidebar: () => void
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const url = `/apps/${app.id}/`
  const [full, setFull] = useState(() => fullApps().includes(app.id))
  const fill = (on: boolean) => {
    setFull(on)
    const rest = fullApps().filter((id) => id !== app.id)
    localStorage.setItem(FULL_KEY, JSON.stringify(on ? [...rest, app.id] : rest))
  }
  // Escape comes back, pressed in Loom or in the app: the app's page is on
  // Loom's origin, so its window can be listened to. Again after each load.
  useEffect(() => {
    if (!full) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) fill(false)
    }
    const inside = () => frame.current?.contentWindow?.addEventListener("keydown", onKey)
    window.addEventListener("keydown", onKey)
    inside()
    const el = frame.current
    el?.addEventListener("load", inside)
    return () => {
      window.removeEventListener("keydown", onKey)
      el?.removeEventListener("load", inside)
      try {
        el?.contentWindow?.removeEventListener("keydown", onKey)
      } catch {
        // The page went elsewhere.
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [full, app.id])
  // A window of its own, without the browser's bars where the browser allows.
  const own = () => window.open(url, `loom-app-${app.id}`, "popup,width=460,height=860")
  return (
    <div className={"app-page" + (full ? " full" : "")}>
      <header className="app-head">
        {showSidebarButton ? (
          <button className="tasks-round" onClick={onToggleSidebar} title={t("Show sidebar")}>
            <PanelLeft />
          </button>
        ) : (
          <span className="tasks-round-spacer" />
        )}
        <h1 title={app.description ?? undefined}>{app.name}</h1>
        <span className="app-head-actions">
          <button className="tasks-round" onClick={() => frame.current?.contentWindow?.location.reload()} title={t("Reload")}>
            <RotateCw />
          </button>
          <button className="tasks-round" onClick={() => fill(true)} title={t("Fill the window")}>
            <Maximize2 />
          </button>
          <button className="tasks-round" onClick={own} title={t("Open in a window of its own")}>
            <ExternalLink />
          </button>
        </span>
      </header>
      <iframe ref={frame} className="app-frame" src={url} title={app.name} allow="microphone; clipboard-write; autoplay" />
      {full && (
        <button className="app-exit" onClick={() => fill(false)} title={t("Back to Loom (Esc)")}>
          <Minimize2 />
        </button>
      )}
    </div>
  )
}
