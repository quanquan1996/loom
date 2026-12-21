import { lazy, Suspense, useEffect } from "react"
import { forwardOn } from "./api"
import type { DesktopTarget } from "./Browser"
import "./settings"
import "./App.css"
import "./theme.css"

const Browser = lazy(() => import("./Browser").then((m) => ({ default: m.Browser })))
const Screen = lazy(() => import("./Screen").then((m) => ({ default: m.Screen })))

// Same as App.tsx: the H.264 screen's port; any other is VNC.
const SCREEN_PORT = 5960

/**
 * One device's screen as a whole window (`/?device=<id>`, opened by
 * `popOut`): the pane alone, no chat or sidebar. Connecting again switches the
 * device's forwarding back on first, since it may have lapsed (30 idle
 * minutes, or loom restarting) while the window sat there.
 */
export function DeviceWindow({ device }: { device: DesktopTarget }) {
  useEffect(() => {
    document.title = device.name
  }, [device.name])
  const reconnect = async () => {
    await forwardOn(device.id, device.port ?? 5900).catch(() => {})
  }
  const close = () => window.close()
  const props = { device, narrow: false, maximized: true, onToggleMaximized: () => {}, onClose: close, solo: true, reconnect }
  return (
    <div className="app maximized side-open device-window">
      <div className="side-column desktop-side">
        <Suspense fallback={null}>
          {device.port === SCREEN_PORT ? <Screen {...props} /> : <Browser {...props} />}
        </Suspense>
      </div>
    </div>
  )
}
