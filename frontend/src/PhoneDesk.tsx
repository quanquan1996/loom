import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { reportVia } from "./deviceVia"
import { t } from "./i18n"
import { phoneLine, type LineState, type PhoneLine } from "./phoneLine"
import { ScreenHead, type PaneProps } from "./ScreenHead"
import { Shell, type App, type Field, type Shown } from "./phone/shell"

// The Mac's icons, kept between visits: an app's file time is part of the name.
const ICONS = "loom-phone-icons"
const iconUrl = (id: string, rev: string) => `/phone-icon/${encodeURIComponent(id)}/${rev}`

/**
 * A Mac or a Windows PC as a phone (`phone/shell.ts`): over the whole window, a home screen of
 * its apps, each opened on a display of its own there (loom-mac-screen's
 * Desk.swift, loom-win-screen's desk.rs), while the Mac's own desktop stays as it is. For a phone, in
 * place of the picture of the desktop (Screen.tsx), which is an icon in it.
 * On a wider page it is a phone standing in the pane, worked with the mouse
 * and this computer's keys.
 */
export function PhoneDesk({ onDesktop, ...pane }: PaneProps & { onDesktop: (back: boolean) => void }) {
  const { device, narrow, onClose, onView } = pane
  const at = useRef<HTMLDivElement>(null)
  const line = useRef<PhoneLine | null>(null)
  const [state, setState] = useState<LineState>("connecting")
  const [via, setVia] = useState<"direct" | "relay" | null>(null)
  const [error, setError] = useState<string | null>(null)
  const leave = useRef({ onDesktop, onClose, onView })
  leave.current = { onDesktop, onClose, onView }

  useEffect(() => {
    const el = at.current!
    if (typeof VideoDecoder === "undefined") return leave.current.onDesktop(false)
    let l: PhoneLine | null = null
    let again = false
    const windows = device.os === "windows"
    const key = (code: string, down: boolean) => l?.input({ t: "key", code, down })
    const combo = (...codes: string[]) => {
      codes.forEach((c) => key(c, true))
      codes.reverse().forEach((c) => key(c, false))
    }
    const shell = new Shell(el, device.name, device.id, windows ? "windows" : "mac", {
      ask: (b) => l?.ask(b),
      key,
      text: (s) => l?.input({ t: "text", s }),
      paste: () => {
        // Asked for in the tap, or Safari won't. Refused, the Mac's own clipboard is pasted.
        void Promise.resolve(navigator.clipboard?.readText?.())
          .catch(() => "")
          .then((s) => {
            if (s) l?.paste(s)
            combo(windows ? "ControlLeft" : "MetaLeft", "KeyV")
          })
      },
      copy: (cut) => {
        const c = cut ? "KeyX" : "KeyC"
        // Written in the tap, or Safari won't: the text is promised, and comes after.
        if (l && navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
          const text = l.copied().then((s) => new Blob([s], { type: "text/plain" }))
          text.catch(() => {})
          try {
            void navigator.clipboard.write([new ClipboardItem({ "text/plain": text })]).catch(() => {})
          } catch {
            // No promises taken here: it stays on the Mac's clipboard.
          }
        }
        combo(windows ? "ControlLeft" : "MetaLeft", c)
      },
      redraw: () => l?.redraw(),
      desktop: () => leave.current.onDesktop(true),
      computer: () => leave.current.onView?.("computer"),
      exit: () => leave.current.onClose(),
    })

    const icons = async (apps: App[]) => {
      const box = await caches.open(ICONS).catch(() => null)
      const show = (id: string, b: Blob) => shell.setIcon(id, URL.createObjectURL(b))
      const missing: string[] = []
      await Promise.all(
        apps.map(async (a) => {
          const hit = await box?.match(iconUrl(a.id, a.rev))
          if (hit) show(a.id, await hit.blob())
          else missing.push(a.id)
        }),
      )
      missing.sort((a, b) => Number(shell.pinned(b)) - Number(shell.pinned(a)))
      if (missing.length) l?.ask({ t: "icons", ids: missing })
    }
    const icon = async (id: string, rev: string, png: string) => {
      const b = new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], { type: "image/png" })
      shell.setIcon(id, URL.createObjectURL(b))
      const box = await caches.open(ICONS).catch(() => null)
      await box?.put(iconUrl(id, rev), new Response(b)).catch(() => {})
    }

    l = phoneLine(device, {
      size: () => {
        const v = shell.view()
        // The Mac makes windows 600 points wide, 30 under the display's top
        // (its menu bar's); Windows keeps 48 at the bottom for its taskbar.
        const h = Math.round((600 * v.height) / Math.max(1, v.width) / 2) * 2
        return { width: 1200, height: Math.min(1500, Math.max(900, h + (windows ? 48 : 30))) }
      },
      desk: (m) => {
        if (m.t === "hello") {
          l?.ask({ t: "apps" })
          if (again) shell.rejoined()
          again = true
        } else if (m.t === "apps") {
          const apps = m.apps as App[]
          shell.setApps(apps)
          void icons(apps)
        } else if (m.t === "icon") void icon(m.id as string, m.rev as string, m.png as string)
        else if (m.t === "shown") {
          setError(null)
          shell.shown(m as unknown as Shown)
        } else if (m.t === "field") shell.field(m as unknown as Field)
        else if (m.t === "typing") shell.typing(m.on as boolean, m.here as boolean)
        else if (m.t === "gone") shell.closed(m.id as string)
        else if (m.t === "failed") shell.failed(m.id as string, m.message as string)
      },
      frame: (f) => shell.frame(f),
      state: (s, via) => {
        setState(s)
        setVia(via)
        if (s === "connected") setError(null)
        shell.setLink(via === "direct" ? t("direct") : via === "relay" ? t("relay") : s === "connected" ? "" : t("reconnecting…"))
        reportVia(device.id, via)
      },
      error: setError,
      old: () => leave.current.onDesktop(false),
    })
    line.current = l

    // Standing in the pane: as large as fits there, in a phone's shape.
    const stage = narrow ? null : el.parentElement!
    if (stage) {
      let settled: number | undefined
      let was = ""
      const fit = () => {
        const h = Math.min(stage.clientHeight - 24, ((stage.clientWidth - 24) * 852) / 393)
        const size = `${Math.floor((h * 393) / 852)}px ${Math.floor(h)}px`
        if (h < 100 || size === was) return
        was = size
        ;[el.style.width, el.style.height] = size.split(" ")
        shell.resize()
        clearTimeout(settled)
        settled = window.setTimeout(() => l?.settle(), 400)
      }
      fit()
      const seen = new ResizeObserver(fit)
      seen.observe(stage)
      return () => {
        seen.disconnect()
        clearTimeout(settled)
        l?.close()
        line.current = null
        shell.destroy()
        reportVia(device.id, null)
      }
    }

    // The keyboard: Safari keeps the page's height and tells by the visual
    // viewport, Android shrinks the page. The shell keeps its size in both.
    const vv = window.visualViewport
    let width = 0
    let height = 0
    let settled: number | undefined
    const fit = () => {
      const typing = !!el.shadowRoot?.activeElement
      const seen = Math.min(vv ? vv.height : innerHeight, innerHeight)
      if (innerWidth !== width || innerHeight > height || !typing) {
        if (innerWidth !== width || innerHeight !== height) {
          width = innerWidth
          height = innerHeight
          el.style.height = height + "px"
          shell.resize()
          clearTimeout(settled)
          settled = window.setTimeout(() => l?.settle(), 400)
        }
      }
      shell.keyboard(typing && height - seen > 120 ? seen : null)
    }
    fit()
    vv?.addEventListener("resize", fit)
    window.addEventListener("resize", fit)
    return () => {
      vv?.removeEventListener("resize", fit)
      window.removeEventListener("resize", fit)
      clearTimeout(settled)
      l?.close()
      line.current = null
      shell.destroy()
      reportVia(device.id, null)
    }
  }, [device.id, device.os, device.port, narrow])

  const note =
    state === "off" ? t("Unused for a while, or switched off.") : state === "lost" ? t("Couldn't get the screen back") : state !== "connected" ? (state === "again" ? t("reconnecting…") : t("connecting…")) : error
  const told = note && (
    <div className="phone-note" role="status">
      {note}
      {(state === "off" || state === "lost") && <button onClick={() => line.current?.again()}>{t("Connect again")}</button>}
    </div>
  )
  if (!narrow)
    return (
      <div className="browser-pane phone-pane">
        <ScreenHead {...pane} view="phone" state={state === "connected" ? (via ? t(via) : "") : state === "off" || state === "lost" ? t("disconnected") : state === "again" ? t("reconnecting…") : t("connecting…")} />
        <div className="phone-stage">
          <div className="phone-desk framed" ref={at} key="framed" />
          {told}
        </div>
      </div>
    )
  return createPortal(
    <>
      <div className="phone-desk" ref={at} key="whole" />
      {told}
    </>,
    document.body,
  )
}
