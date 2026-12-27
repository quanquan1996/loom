import { lazy, Suspense, useEffect } from "react"
import type { DesktopTarget } from "./Browser"
import { PaneGuard } from "./PaneGuard"
import "./settings"
import "./App.css"
import "./theme.css"

const Browser = lazy(() => import("./Browser").then((m) => ({ default: m.Browser })))
const DeviceScreen = lazy(() => import("./DeviceScreen").then((m) => ({ default: m.DeviceScreen })))

// Same as App.tsx: the H.264 screen's port; any other is VNC.
const SCREEN_PORT = 5960

/**
 * One device's screen as a whole window (`/?device=<id>`, opened by
 * `popOut`): the pane alone, no chat or sidebar.
 */
export function DeviceWindow({ device }: { device: DesktopTarget }) {
  useEffect(() => {
    document.title = device.name
  }, [device.name])
  const close = () => window.close()
  const props = { device, narrow: false, maximized: true, onToggleMaximized: () => {}, onClose: close, solo: true }
  return (
    <div className="app maximized side-open device-window">
      <div className="side-column desktop-side">
        <PaneGuard onClose={close}>
          <Suspense fallback={null}>
            {device.port === SCREEN_PORT ? <DeviceScreen {...props} /> : <Browser {...props} />}
          </Suspense>
        </PaneGuard>
      </div>
    </div>
  )
}
