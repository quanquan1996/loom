import { useEffect, useRef, useState } from "react"
import { Keyboard } from "lucide-react"
import { Desk, type App, type Status } from "./desk/desk"
import { reportVia } from "./deviceVia"
import { t } from "./i18n"
import { phoneLine, type LineState, type PhoneLine } from "./phoneLine"
import { ScreenHead, type PaneProps } from "./ScreenHead"

const CONFIG = 17
const FRAME = 18

// The apps' icons, kept between visits: an app's version is part of the name.
const ICONS = "loom-phone-icons"

/**
 * An Android phone as a desktop (`desk/desk.ts`): each of its apps in a window,
 * on a display of its own there (loom-android-screen's desk.go), worked with
 * the mouse and the keys, while the phone's own screen stays as it is.
 *
 * Every window is a picture of its own on the one line, so each has a decoder.
 */
export function AndroidDesk({ onOld, ...pane }: PaneProps & { onOld: () => void }) {
  const { device } = pane
  const at = useRef<HTMLDivElement>(null)
  const line = useRef<PhoneLine | null>(null)
  const desk = useRef<Desk | null>(null)
  const [state, setState] = useState<LineState | "taken">("connecting")
  const [via, setVia] = useState<"direct" | "relay" | null>(null)
  const old = useRef(onOld)
  old.current = onOld

  useEffect(() => {
    const el = at.current!
    if (typeof VideoDecoder === "undefined") return old.current()
    let l: PhoneLine | null = null
    let gone = false
    const d = new Desk(el, device.name, device.id, {
      ask: (b) => l?.ask(b),
      input: (b) => l?.input(b),
      paste: (w, s) => l?.paste(s, w),
    })
    desk.current = d

    // A window's decoder; one that failed is closed for good, and the next
    // starts from a keyframe.
    type Stream = { decoder: VideoDecoder; config: VideoDecoderConfig; needKey: boolean }
    const streams = new Map<number, Stream>()
    const decoder = (w: number) =>
      new VideoDecoder({
        output: (f) => {
          if (!gone) d.draw(w, f)
          f.close()
        },
        error: () => {
          const s = streams.get(w)
          if (gone || !s) return
          s.decoder = decoder(w)
          s.decoder.configure(s.config)
          s.needKey = true
          l?.redraw()
        },
      })
    const drop = (w: number) => {
      const s = streams.get(w)
      streams.delete(w)
      if (s && s.decoder.state !== "closed") s.decoder.close()
    }

    const icons = async (apps: App[]) => {
      const box = await caches.open(ICONS).catch(() => null)
      const url = (id: string, rev: string) => `/phone-icon/${encodeURIComponent(id)}/${rev}`
      const missing: string[] = []
      await Promise.all(
        apps
          .filter((a) => d.lacks(a.id))
          .map(async (a) => {
            const hit = await box?.match(url(a.id, a.rev))
            if (hit) d.setIcon(a.id, URL.createObjectURL(await hit.blob()))
            else missing.push(a.id)
          }),
      )
      if (missing.length) l?.ask({ t: "icons", ids: missing })
    }
    const icon = async (id: string, rev: string, png: string) => {
      const b = new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], { type: "image/png" })
      d.setIcon(id, URL.createObjectURL(b))
      const box = await caches.open(ICONS).catch(() => null)
      await box?.put(`/phone-icon/${encodeURIComponent(id)}/${rev}`, new Response(b)).catch(() => {})
    }

    l = phoneLine(device, {
      desk: (m) => {
        if (m.t === "hello") {
          for (const w of [...streams.keys()]) drop(w)
          l?.ask({ t: "apps" })
        } else if (m.t === "apps") {
          d.setApps(m.apps as App[])
          void icons(m.apps as App[])
        } else if (m.t === "icon") void icon(m.id as string, m.rev as string, m.png as string)
        else if (m.t === "wins") d.setWins(m.wins as { w: number; id: string; width: number; height: number }[])
        else if (m.t === "shown") d.shown(m as unknown as { w: number; id: string; width: number; height: number })
        else if (m.t === "gone") {
          drop(m.w as number)
          d.closed(m.id as string, m.w as number)
        } else if (m.t === "failed") d.failed(m.id as string, m.message as string)
        else if (m.t === "status") d.setStatus(m as unknown as Status)
        else if (m.t === "taken") {
          l?.part()
          setVia(null)
          setState("taken")
        }
      },
      other: (type, body) => {
        if (type === CONFIG) {
          const c = JSON.parse(new TextDecoder().decode(body)) as { w: number; codec: string; width: number; height: number }
          const config = { codec: c.codec, codedWidth: c.width, codedHeight: c.height, optimizeForLatency: true }
          let s = streams.get(c.w)
          if (!s) streams.set(c.w, (s = { decoder: decoder(c.w), config, needKey: true }))
          s.config = config
          s.needKey = true
          s.decoder.configure(config)
        } else if (type === FRAME) {
          const w = (body[0] << 8) | body[1]
          const s = streams.get(w)
          const key = (body[2] & 1) === 1
          if (s && s.decoder.state === "configured" && (key || !s.needKey)) {
            s.needKey = false
            const pts = Number(new DataView(body.buffer, body.byteOffset + 3, 8).getBigInt64(0))
            s.decoder.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp: pts, data: body.subarray(11) }))
          }
          // Its receipt: which window's, and its time. The phone tells by it
          // how far behind this end is.
          const got = new Uint8Array(10)
          got.set(body.subarray(0, 2))
          got.set(body.subarray(3, 11), 2)
          return got
        }
      },
      state: (s, v) => {
        setState(s)
        setVia(v)
        reportVia(device.id, v)
      },
      error: () => {},
      old: () => old.current(),
    })
    line.current = l

    const seen = new ResizeObserver(() => d.resize())
    seen.observe(el)
    return () => {
      gone = true
      seen.disconnect()
      l?.close()
      line.current = null
      desk.current = null
      for (const w of [...streams.keys()]) drop(w)
      d.destroy()
      reportVia(device.id, null)
    }
  }, [device.id, device.name, device.os, device.port])

  const stopped = state === "off" || state === "lost" || state === "taken"
  const word = state === "connected" ? (via ? t(via) : "") : stopped ? t("disconnected") : state === "again" ? t("reconnecting…") : t("connecting…")
  const note =
    state === "taken" ? t("Its desktop is open in another window.") : state === "off" ? t("Unused for a while, or switched off.") : state === "lost" ? t("Couldn't get the screen back") : state === "connected" ? null : word
  const touch = window.matchMedia("(pointer: coarse)").matches
  return (
    <div className="browser-pane android-desk">
      <ScreenHead
        {...pane}
        view="computer"
        state={word}
        // A touch screen's keyboard comes up only when asked for.
        groups={touch ? [[{ icon: <Keyboard />, label: t("Keyboard"), run: () => desk.current?.listen() }]] : []}
      />
      <div className="phone-stage">
        <div className="android-stage" ref={at} />
        {note && (
          <div className="phone-note" role="status">
            {note}
            {stopped && <button onClick={() => line.current?.again()}>{state === "taken" ? t("Use it here") : t("Connect again")}</button>}
          </div>
        )}
      </div>
    </div>
  )
}
