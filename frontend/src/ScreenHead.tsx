import { useState, type ReactNode } from "react"
import { AppWindow, Check, ChevronLeft, Ellipsis, Maximize, Minimize, Monitor, Smartphone, X } from "lucide-react"
import type { DesktopTarget } from "./Browser"
import { t } from "./i18n"
import { popOut } from "./popOut"
import { Popup } from "./SessionMenu"

/** How a device is shown: a desktop (a phone's is AndroidDesk.tsx), or a phone (a computer's is PhoneDesk.tsx). */
export type View = "computer" | "phone"

/** What the pane around a device's screen gives its head. */
export type PaneProps = {
  device: DesktopTarget
  narrow: boolean
  maximized: boolean
  onToggleMaximized: () => void
  onClose: () => void
  /** To the other view; without it the device has only the one. */
  onView?: (view: View) => void
  // In a window of its own (DeviceWindow.tsx): no pop-out, maximize or close
  // buttons; the window has its own.
  solo?: boolean
}

/** One line of the head's menu. */
export type MenuItem = { icon: ReactNode; label: string; hint?: string; on?: boolean; run: () => void }

/**
 * The bar over a device's screen, the same in both views: what it is and how
 * it travels, the switch between the views, one menu for all else, close.
 */
export function ScreenHead({
  device,
  narrow,
  maximized,
  onToggleMaximized,
  onClose,
  onView,
  solo = false,
  view,
  state,
  hint,
  groups = [],
}: PaneProps & { view: View; state: string; hint?: string; groups?: MenuItem[][] }) {
  const [menu, setMenu] = useState<DOMRect | null>(null)
  const window_: MenuItem[] =
    narrow || solo
      ? []
      : [
          {
            icon: <AppWindow />,
            label: t("Open in a window of its own"),
            // This pane closes, so the device isn't shown twice.
            run: () => {
              popOut(device, null, view === "phone")
              onClose()
            },
          },
          { icon: maximized ? <Minimize /> : <Maximize />, label: maximized ? t("Back beside the chat") : t("Full window"), run: onToggleMaximized },
        ]
  const shown = [...groups, window_].filter((g) => g.length > 0)

  return (
    <div className="pane-head screen-head">
      <span className="pane-title">
        {narrow && (
          <button className="pane-btn" onClick={onClose} title={t("Back to the chat")}>
            <ChevronLeft />
          </button>
        )}
        <span className="screen-name">{device.name}</span>
        <span className="browser-state" title={hint}>
          {state}
        </span>
      </span>
      <span className="pane-actions">
        {onView && (
          <span className="screen-views" role="group" aria-label={t("Show it as")}>
            <button className={view === "computer" ? "on" : ""} aria-pressed={view === "computer"} title={t("As a computer")} onClick={() => view !== "computer" && onView("computer")}>
              <Monitor />
            </button>
            <button className={view === "phone" ? "on" : ""} aria-pressed={view === "phone"} title={t("As a phone")} onClick={() => view !== "phone" && onView("phone")}>
              <Smartphone />
            </button>
          </span>
        )}
        {shown.length > 0 && (
          <button
            className={"pane-btn" + (menu ? " on" : "")}
            data-menu-button
            aria-haspopup="menu"
            title={t("More")}
            onClick={(e) => setMenu(menu ? null : e.currentTarget.getBoundingClientRect())}
          >
            <Ellipsis />
          </button>
        )}
        {!narrow && !solo && (
          <button className="pane-btn" onClick={onClose} title={t("Close")}>
            <X />
          </button>
        )}
      </span>
      {menu && (
        <Popup anchor={menu} onClose={() => setMenu(null)}>
          {shown.map((group, i) => (
            <div key={i} className="screen-menu-group" role="group">
              {i > 0 && <div className="session-menu-sep" />}
              {group.map((m) => (
                <button
                  key={m.label}
                  role={m.on === undefined ? "menuitem" : "menuitemcheckbox"}
                  aria-checked={m.on}
                  title={m.hint}
                  onClick={() => {
                    setMenu(null)
                    m.run()
                  }}
                >
                  {m.icon} <span className="session-menu-label">{m.label}</span>
                  {m.on && <Check className="session-menu-more" />}
                </button>
              ))}
            </div>
          ))}
        </Popup>
      )}
    </div>
  )
}
