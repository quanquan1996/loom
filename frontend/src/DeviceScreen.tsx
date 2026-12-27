import { useState } from "react"
import { PhoneDesk } from "./PhoneDesk"
import { Screen } from "./Screen"
import type { PaneProps, View } from "./ScreenHead"

// The view picked by hand for a device, in this browser.
const VIEW_KEY = "loom_screen_view_"

/**
 * A computer's screen, in one of its two views. Until one is picked by hand, a
 * phone gets the phone's and anything else the computer's; a pick is kept, for
 * this device in this browser.
 */
export function DeviceScreen(props: PaneProps) {
  const { device, narrow, onClose } = props
  const both = device.os === "darwin" || device.os === "windows"
  const [view, setView] = useState<View>(() => {
    if (!both) return "computer"
    const picked = localStorage.getItem(VIEW_KEY + device.id)
    if (picked === "computer" || picked === "phone") return picked
    return narrow && window.matchMedia("(pointer: coarse)").matches ? "phone" : "computer"
  })
  // The desktop opened by its icon on the phone's home screen: a visit, which
  // is not kept, and closing it goes back there.
  const [visit, setVisit] = useState(false)
  const pick = (v: View) => {
    localStorage.setItem(VIEW_KEY + device.id, v)
    setVisit(false)
    setView(v)
  }

  if (view === "phone")
    return (
      <PhoneDesk
        {...props}
        onView={pick}
        onDesktop={(back) => {
          setVisit(back)
          setView("computer")
        }}
      />
    )
  return <Screen {...props} onView={both ? pick : undefined} onClose={visit ? () => (setVisit(false), setView("phone")) : onClose} />
}
