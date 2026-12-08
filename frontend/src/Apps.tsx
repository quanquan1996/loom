import { ExternalLink, PanelLeft, RotateCw } from "lucide-react"
import { useRef } from "react"
import type { LoomApp } from "./api"
import "./Apps.css"

/**
 * Where a sign-in was headed, when an app's page sent the browser here to
 * sign in (`?next=/apps/<id>/…`; see `LoomWeb.AppWebController`). Only an
 * app's page on this origin, never anywhere a link could point.
 */
export function appNext(): string | null {
  const next = new URLSearchParams(window.location.search).get("next")
  return next && /^\/apps\/[a-z0-9][a-z0-9-]*\/[^\\]*$/.test(next) ? next : null
}

/**
 * One of the user's apps in the main column: its own page, framed. The same
 * page opens by itself in a tab — where a phone can add it to the Home Screen.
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
  return (
    <div className="app-page">
      <header className="app-head">
        {showSidebarButton ? (
          <button className="tasks-round" onClick={onToggleSidebar} title="Show sidebar">
            <PanelLeft />
          </button>
        ) : (
          <span className="tasks-round-spacer" />
        )}
        <h1 title={app.description ?? undefined}>{app.name}</h1>
        <span className="app-head-actions">
          <button className="tasks-round" onClick={() => frame.current?.contentWindow?.location.reload()} title="Reload">
            <RotateCw />
          </button>
          <button className="tasks-round" onClick={() => window.open(url, "_blank")} title="Open as its own page">
            <ExternalLink />
          </button>
        </span>
      </header>
      <iframe ref={frame} className="app-frame" src={url} title={app.name} allow="microphone; clipboard-write; autoplay" />
    </div>
  )
}
