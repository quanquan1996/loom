import { useEffect, useRef, useState } from "react"
import RFB from "@novnc/novnc"
import { AppWindow, ArrowRightToLine, ChevronLeft, CornerDownLeft, Delete, Gauge, Keyboard, Maximize, Minimize, RefreshCw, Send, X, ZoomIn, ZoomOut } from "lucide-react"
import { fetchCreds, popOut } from "./popOut"
import { forwardOn, getToken } from "./api"
import { t } from "./i18n"
import { reportVia, type Via } from "./deviceVia"
import { p2pOn, refreshP2p, subscribeP2p } from "./p2p"
import { goodbye, openDevice, openRelay, rejoiner, within, RETRY_MS, SWITCHED_OFF, type DeviceLink } from "./deviceLink"
import { clipboardImage, pastedImage, useDeviceFiles } from "./deviceFiles"

/**
 * A plain arrow for screens that send no pointer of their own: a Mac's Screen
 * Sharing neither draws it into the picture nor sends its shape to a client
 * that isn't Apple's, so without this the pointer is invisible. noVNC shows
 * its "dot" only while the server's own cursor is empty, so the arrow takes
 * the dot's place; a server that sends a cursor still has it shown.
 */
function arrowCursor() {
  const w = 13, h = 20
  const c = document.createElement("canvas")
  c.width = w
  c.height = h
  const g = c.getContext("2d")
  if (!g) return
  g.beginPath()
  for (const [x, y] of [[1, 1], [1, 16], [4.5, 12.5], [7, 18.5], [9.5, 17.5], [7, 11.5], [12, 11.5]]) g.lineTo(x, y)
  g.closePath()
  g.fillStyle = "#000"
  g.fill()
  g.strokeStyle = "#fff"
  g.lineWidth = 1.2
  g.stroke()
  const rgbaPixels = new Uint8Array(g.getImageData(0, 0, w, h).data.buffer)
  RFB.cursors.dot = { rgbaPixels, w, h, hotx: 1, hoty: 1 }
}
arrowCursor()

/**
 * Pasting into the far side: its clipboard first, then the paste key. With
 * the extended clipboard (UTF-8, what macVNC speaks) noVNC only announces the
 * text and sends it once the server asks, a round trip later, so the key
 * waits for that hand-over; a server without it gets the text at once.
 */
let afterProvide: (() => void) | null = null
const provide = RFB.messages.extendedClipboardProvide
RFB.messages.extendedClipboardProvide = function (...args: Parameters<typeof provide>) {
  provide.apply(RFB.messages, args)
  const then = afterProvide
  afterProvide = null
  then?.()
}
function pasteInto(c: RFB, text: string) {
  const press = () => {
    // The modifier the user holds has gone over already.
    c.sendKey(0x76, "KeyV", true)
    c.sendKey(0x76, "KeyV", false)
  }
  if (!text) return press()
  // noVNC 1.7.0's own record of what the server offers.
  const offers = c as unknown as {
    _sock: unknown
    _clipboardServerCapabilitiesFormats?: Record<number, unknown>
    _clipboardServerCapabilitiesActions?: Record<number, unknown>
  }
  const utf8 = !!offers._clipboardServerCapabilitiesFormats?.[1]
  const announced = utf8 && !!offers._clipboardServerCapabilitiesActions?.[0x08000000]
  // Extended clipboard without "notify" (LibVNCServer, so macVNC): noVNC
  // would fall back to Latin-1 and lose anything else, Chinese included. The
  // server takes the text handed over unasked, so hand it over.
  if (utf8 && !announced) {
    RFB.messages.extendedClipboardProvide(offers._sock, [1], [text])
    return press()
  }
  if (!announced) return c.clipboardPasteFrom(text), press()
  let done = false
  const once = () => {
    if (done) return
    done = true
    press()
  }
  afterProvide = once
  c.clipboardPasteFrom(text)
  // A server that never asks still gets the key.
  setTimeout(once, 1000)
}

const SMOOTH_KEY = "loom_vnc_smooth"

/** One of the user's devices whose screen the pane shows instead, over its forwarded port. */
export type DesktopTarget = { id: string; name: string; port?: number; os?: string | null }

/**
 * Loom's own browser — the Chromium that agents drive over CDP — shown here so
 * the user can take it over: log in to a site once, get past a check that
 * wants a human. Over VNC: `LoomWeb.VncSocket` carries it, noVNC draws it.
 *
 * On a phone the pane asks for a window of its own shape (see
 * `Loom.Browser`), so sites lay themselves out for a narrow screen and the
 * page fills the pane, rather than a desktop screen shrunk to unreadable.
 *
 * Given a `device`, the same pane shows that device's own screen instead: the
 * VNC server on it, through its forwarded port (`LoomWeb.ForwardSocket`). Its
 * VNC asks for its own password (a Mac's, its account name and password).
 *
 * Mounted only while shown, so a closed pane holds no connection open.
 */
export function Browser({
  narrow,
  maximized,
  onToggleMaximized,
  onClose,
  device,
  solo = false,
}: {
  narrow: boolean
  maximized: boolean
  onToggleMaximized: () => void
  onClose: () => void
  device?: DesktopTarget
  // In a window of its own (DeviceWindow.tsx): no pop-out, maximize or close
  // buttons; the window has its own.
  solo?: boolean
}) {
  const screen = useRef<HTMLDivElement>(null)
  const rfb = useRef<RFB | null>(null)
  const files = useDeviceFiles(device ?? { id: "", name: "" })
  const pasteImage = useRef(files.pasteImage)
  pasteImage.current = files.pasteImage
  const [state, setState] = useState<"connecting" | "connected" | "again" | "closed">("connecting")
  const [attempt, setAttempt] = useState(0)
  // By hand: a device's forwarding switched back on first, as it may have lapsed.
  const again = () =>
    void (device ? forwardOn(device.id, device.port ?? 5900).catch(() => {}) : Promise.resolve()).then(() =>
      setAttempt((n) => n + 1),
    )
  // Fit the whole screen in the pane, or show it at 1:1 and pan by dragging.
  const [fit, setFit] = useState(true)
  // Smooth: coarser JPEG and harder compression, about half the bytes for a
  // moving picture, so video or animation over a home uplink doesn't fill it.
  // Kept per browser.
  const [smooth, setSmooth] = useState(() => localStorage.getItem(SMOOTH_KEY) === "1")
  // Each new connection under the pane, for the view settings to reach it.
  const [gen, setGen] = useState(0)
  const [typing, setTyping] = useState(false)
  const [text, setText] = useState("")
  // What the device's VNC asks for before it shows the screen.
  const [asked, setAsked] = useState<string[] | null>(null)
  const [user, setUser] = useState("")
  const [pass, setPass] = useState("")
  const [why, setWhy] = useState<string | null>(null)
  // How a device's screen travels: straight to it, or through loom.
  const [via, setVia] = useState<Via | null>(null)
  useEffect(() => {
    if (!device) return
    reportVia(device.id, state === "connected" ? via : null)
    return () => reportVia(device.id, null)
  }, [device?.id, via, state])
  // What the user logged in with, for this pane only: moving to a direct
  // channel, or back after a drop, logs in again without asking.
  const creds = useRef<{ username: string; password: string } | null>(null)
  // In a window of its own: the login the pane it came from had, asked of
  // the window that opened it before the device's VNC is answered.
  const handed = useRef<Promise<void> | null>(null)
  if (solo && device && !handed.current)
    handed.current = fetchCreds(device.id).then((c) => {
      if (c && !creds.current) creds.current = c
    })

  useEffect(() => {
    const el = screen.current
    if (!el) return
    const proto = location.protocol === "https:" ? "wss:" : "ws:"
    const token = encodeURIComponent(getToken() ?? "")
    let url = device
      ? `${proto}//${location.host}/devices/${device.id}/forward?token=${token}`
      : `${proto}//${location.host}/browser/vnc?token=${token}`
    if (narrow && !device) url += `&w=${el.clientWidth}&h=${el.clientHeight}`
    let r: RFB | null = null
    let link: DeviceLink | null = null
    let gone = false
    let touched = 0
    // It was shown at some point: losing it is worth trying again for.
    let seen = false
    // Waiting on the user for a login, or turned down: theirs to try again.
    let theirs = false
    let retry: number | undefined
    let tries = 0
    // Peer to peer, loom doesn't see the user's keys: tell it they're at work.
    const touch = () => {
      const now = Date.now()
      if (link?.via !== "direct" || now - touched < 60_000) return
      touched = now
      if (link.ws.readyState === WebSocket.OPEN) link.ws.send(JSON.stringify({ type: "touch" }))
    }
    el.addEventListener("pointerdown", touch, true)
    el.addEventListener("keydown", touch, true)

    // Cmd/Ctrl+V on the screen pastes this computer's clipboard there. Kept
    // from noVNC, which would cancel it, so the browser fires its paste event
    // and hands over the text without a permission prompt; a browser that
    // doesn't (a canvas isn't editable) is asked for it instead.
    //
    // A picture, on a device's screen, goes onto its clipboard instead
    // (deviceFiles.tsx); that takes a moment, so the chord is pressed again
    // afterwards with the modifier the user held.
    let pasting: number | undefined
    let meta = true
    const chord = (c: RFB) => () => {
      if (rfb.current !== c) return
      const [sym, code] = meta ? [0xffeb, "MetaLeft"] : [0xffe3, "ControlLeft"]
      c.sendKey(sym, code, true)
      c.sendKey(0x76, "KeyV", true)
      c.sendKey(0x76, "KeyV", false)
      c.sendKey(sym, code, false)
    }
    const pasteKey = (e: KeyboardEvent) => {
      if (e.code !== "KeyV" || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || !rfb.current) return
      e.stopPropagation()
      meta = e.metaKey
      clearTimeout(pasting)
      pasting = window.setTimeout(() => {
        pasting = undefined
        const c = rfb.current
        if (!c) return
        const read = navigator.clipboard?.readText?.()
        if (!read) return pasteInto(c, "")
        read.then(
          (t) => {
            if (rfb.current !== c) return
            if (t || !device) return pasteInto(c, t)
            clipboardImage().then((image) => (image ? pasteImage.current(image, chord(c)) : pasteInto(c, "")))
          },
          () => rfb.current === c && pasteInto(c, ""),
        )
      }, 150)
    }
    const onPaste = (e: ClipboardEvent) => {
      if (pasting === undefined) return
      clearTimeout(pasting)
      pasting = undefined
      e.preventDefault()
      const c = rfb.current
      if (!c) return
      const text = e.clipboardData?.getData("text/plain") ?? ""
      const image = device && !text ? pastedImage(e) : null
      if (image) return void pasteImage.current(image, chord(c))
      pasteInto(c, text)
    }
    el.addEventListener("keydown", pasteKey, true)
    document.addEventListener("paste", onPaste, true)

    const drop = (l: DeviceLink | null) => {
      l?.ws.close()
      l?.pc?.close()
    }

    // A device's screen went (loom restarting, its line or this one down):
    // get it back. Not when it was switched off, waits for a login, or never
    // showed and says why.
    const lost = (reason: string) => {
      if (gone) return
      setVia(null)
      if (rejoin && !theirs && reason !== SWITCHED_OFF && (seen || !reason)) {
        setState("again")
        return rejoin.lost()
      }
      if (reason && !theirs) setWhy(reason === SWITCHED_OFF ? t("Unused for a while, or switched off. Click the picture to connect again.") : reason)
      setState("closed")
    }

    // `behind`: moving a screen already shown to a new channel (relayed to
    // direct). The new connection logs in out of sight under the old one,
    // which stays on screen and in use until the new one is ready: no blank,
    // no flash. Should the new one fail first, the old one simply carries on.
    const start = (target: string | WebSocket | RTCDataChannel, behind?: DeviceLink) => {
      const c = new RFB(el, target as string, { wsProtocols: [] })
      const old = r
      r = c
      c.background = "transparent"
      c.showDotCursor = true
      // Copied over there: onto this clipboard too. Refused (the page not in
      // front, no permission) costs nothing.
      c.addEventListener("clipboard", (e) => {
        if (rfb.current !== c || !document.hasFocus()) return
        navigator.clipboard?.writeText((e as CustomEvent<{ text: string }>).detail.text).catch(() => {})
      })
      const hidden = behind && old ? (el.lastElementChild as HTMLElement | null) : null
      if (hidden) Object.assign(hidden.style, { position: "absolute", inset: "0", visibility: "hidden" })
      // A replaced connection's goodbye arrives after its successor started.
      c.addEventListener("connect", () => {
        if (rfb.current !== c) return
        seen = true
        theirs = false
        rejoin?.made()
        setState("connected")
        setAsked(null)
        setWhy(null)
        if (!hidden) return
        // A moment for the first frame to land before it shows.
        setTimeout(() => {
          if (rfb.current !== c) return
          Object.assign(hidden.style, { position: "", inset: "", visibility: "" })
          old?.disconnect()
          drop(behind!)
        }, 300)
      })
      c.addEventListener("disconnect", async () => {
        if (rfb.current !== c) return
        if (hidden && hidden.style.visibility === "hidden" && old) {
          // Failed out of sight: back to the old connection, still shown.
          drop(link)
          link = behind!
          r = old
          rfb.current = old
          setGen((n) => n + 1)
          setVia("relay")
          later()
          return
        }
        const l = link
        const reason = l ? await goodbye(l) : ""
        drop(l)
        if (gone || rfb.current !== c || link !== l) return
        link = null
        lost(reason)
      })
      c.addEventListener("credentialsrequired", (e) => {
        const types = (e as CustomEvent<{ types: string[] }>).detail.types
        void (handed.current ?? Promise.resolve()).then(() => {
          if (rfb.current !== c) return
          // Moving to a direct channel, or back after a drop: log in as before.
          if (creds.current) return c.sendCredentials(creds.current)
          theirs = true
          setAsked(types)
        })
      })
      c.addEventListener("securityfailure", (e) => {
        if (rfb.current !== c) return
        creds.current = null
        theirs = true
        const detail = (e as CustomEvent<{ reason?: string }>).detail
        setWhy(detail.reason || t("wrong name or password"))
      })
      rfb.current = c
      setGen((n) => n + 1)
      if (!hidden) old?.disconnect()
    }

    // Relayed with P2P on: try again in the background, and move over when
    // a direct channel opens.
    const later = () => {
      clearTimeout(retry)
      if (gone || !p2pOn() || link?.via !== "relay") return
      retry = window.setTimeout(upgrade, RETRY_MS[Math.min(tries++, RETRY_MS.length - 1)])
    }
    const upgrade = async () => {
      if (gone || link?.via !== "relay") return
      setVia("retrying")
      const l = await openDevice(url, false).catch(() => null)
      if (gone || link?.via !== "relay") return drop(l)
      if (!l) return setVia("relay"), later()
      const old = link
      link = l
      setVia("direct")
      l.ws.addEventListener("close", () => l.pc?.close())
      // Logged in already: swap out of sight. Not yet: nothing to keep.
      if (creds.current && old) start(l.chan, old)
      else start(l.chan), drop(old)
    }
    const online = () => {
      tries = 0
      if (link?.via === "relay") upgrade()
    }
    window.addEventListener("online", online)
    // P2P switched in Settings while the screen is open: off closes a direct
    // channel at once (back through loom); on tries for one.
    const unsubscribe = subscribeP2p(() => {
      if (!p2pOn() && link && link.via !== "relay") {
        // Unhooked first, so its goodbye doesn't read as the screen closing.
        rfb.current = null
        r?.disconnect()
        const old = link
        link = null
        drop(old)
        connect()
      } else if (p2pOn() && link?.via === "relay") {
        tries = 0
        upgrade()
      }
    })

    const connect = () => {
      setVia(null)
      if (!device) return start(url)
      // Settings' switch, as it is now: another tab may have turned it on.
      const opening = within(1500, refreshP2p())
        .catch(() => {})
        .then(() => (p2pOn() ? openDevice(url) : openRelay(url)))
      opening.then(
        (l) => {
          if (gone || !l) return drop(l)
          link = l
          setVia(p2pOn() ? l.via : null)
          // The switch going off closes the socket; a direct channel goes with it.
          if (l.via === "direct") l.ws.addEventListener("close", () => l.pc?.close())
          start(l.chan)
          later()
        },
        () => lost(""),
      )
    }
    const rejoin = device
      ? rejoiner(device, connect, () => {
          setWhy(t("Couldn't get the screen back"))
          setState("closed")
        })
      : null
    setState("connecting")
    setWhy(null)
    connect()

    return () => {
      gone = true
      clearTimeout(retry)
      rejoin?.stop()
      window.removeEventListener("online", online)
      unsubscribe()
      el.removeEventListener("pointerdown", touch, true)
      el.removeEventListener("keydown", touch, true)
      el.removeEventListener("keydown", pasteKey, true)
      document.removeEventListener("paste", onPaste, true)
      clearTimeout(pasting)
      rfb.current = null
      r?.disconnect()
      drop(link)
    }
    // A device's screen is the size it is, so the pane's shape doesn't matter
    // to it: turning the phone (which crosses `narrow`) only rescales, rather
    // than reconnecting and asking for the password again.
  }, [attempt, device ? device.id : narrow])

  // A device's screen closed for good: a click on it asks for it back.
  useEffect(() => {
    const el = screen.current
    if (!el || !device || state !== "closed") return
    el.addEventListener("pointerdown", again, { once: true })
    return () => el.removeEventListener("pointerdown", again)
  }, [state, device?.id])

  // A phone turned on its side wants a window of the other shape. The screen's
  // orientation, not the pane's: the keyboard coming up squashes the pane
  // without the phone having turned. Connect again once the pane has settled.
  useEffect(() => {
    if (!narrow || device) return
    let timer: number | undefined
    const turned = () => {
      clearTimeout(timer)
      timer = window.setTimeout(() => setAttempt((n) => n + 1), 400)
    }
    // Older iOS has no `screen.orientation`, only the window's event.
    const [target, event] = window.screen.orientation
      ? [window.screen.orientation, "change"]
      : [window, "orientationchange"]
    target.addEventListener(event, turned)
    return () => {
      clearTimeout(timer)
      target.removeEventListener(event, turned)
    }
  }, [narrow, device])

  useEffect(() => {
    const r = rfb.current
    if (!r) return
    r.scaleViewport = fit
    r.clipViewport = !fit
    r.dragViewport = !fit && narrow
    r.qualityLevel = smooth ? 3 : 6
    r.compressionLevel = smooth ? 6 : 2
  }, [fit, smooth, narrow, attempt, state, gen])

  // A phone's keyboard won't come up for a canvas, so text goes in through a
  // field of our own and is typed into the page key by key.
  const send = (s: string) => {
    const r = rfb.current
    if (!r) return
    for (const ch of s) {
      const code = ch.codePointAt(0)!
      // X keysyms: Latin-1 is its own code point; the rest of Unicode is offset.
      r.sendKey(code < 0x100 ? code : 0x01000000 + code, null)
    }
  }
  const key = (keysym: number) => rfb.current?.sendKey(keysym, null)
  // Into a window of its own, with this pane's login; this pane closes, so
  // the device isn't shown twice.
  const popOutHere = () => {
    if (!device) return
    popOut(device, creds.current)
    onClose()
  }

  return (
    <div className="browser-pane">
      <div className="pane-head">
        <span className="pane-title">
          {narrow && (
            <button className="pane-btn" onClick={onClose} title={t("Back to the chat")}>
              <ChevronLeft />
            </button>
          )}
          {device ? device.name : t("browser")}
          {device && via && state === "connected" && (
            <span
              className="browser-state"
              title={
                via === "direct"
                  ? t("Straight to the device, peer to peer")
                  : t("Through loom: no direct path yet; trying again now and then")
              }
            >
              {via === "retrying" ? t("relay · retrying") : t(via)}
            </span>
          )}
          {state !== "connected" && (
            <span className="browser-state">
              {state === "closed" ? t("disconnected") : state === "again" ? t("reconnecting…") : asked ? t("password needed") : t("connecting…")}
            </span>
          )}
        </span>
        <span className="pane-actions">
          {state === "closed" && (
            <button className="pane-btn" onClick={again} title={t("Connect again")}>
              <RefreshCw />
            </button>
          )}
          <button
            className={"pane-btn" + (typing ? " on" : "")}
            onClick={() => setTyping((t) => !t)}
            title={t("Type text into the page")}
          >
            <Keyboard />
          </button>
          <button
            className={"pane-btn" + (smooth ? " on" : "")}
            onClick={() =>
              setSmooth((v) => {
                localStorage.setItem(SMOOTH_KEY, v ? "0" : "1")
                return !v
              })
            }
            title={smooth ? t("Smooth: lighter picture for video and animation (click for sharp)") : t("Sharp picture (click for smooth: lighter, for video and animation)")}
          >
            <Gauge />
          </button>
          <button
            className="pane-btn"
            onClick={() => setFit((f) => !f)}
            title={fit ? t("Actual size; drag to pan on a touch screen") : t("Fit the screen in the pane")}
          >
            {fit ? <ZoomIn /> : <ZoomOut />}
          </button>
          {!narrow && !solo && device && (
            <button className="pane-btn" onClick={popOutHere} title={t("Open in a window of its own")}>
              <AppWindow />
            </button>
          )}
          {!narrow && !solo && (
            <button
              className="pane-btn"
              onClick={onToggleMaximized}
              title={maximized ? t("Back beside the chat") : t("Full window")}
            >
              {maximized ? <Minimize /> : <Maximize />}
            </button>
          )}
          {!narrow && !solo && (
            <button className="pane-btn" onClick={onClose} title={t("Close")}>
              <X />
            </button>
          )}
        </span>
      </div>
      {typing && (
        <form
          className="browser-type"
          onSubmit={(e) => {
            e.preventDefault()
            send(text)
            setText("")
          }}
        >
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t("Text for the focused field")}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
          />
          <button type="submit" className="pane-btn" title={t("Type it")}>
            <Send />
          </button>
          <button type="button" className="pane-btn" onClick={() => key(0xff08)} title="Backspace">
            <Delete />
          </button>
          <button type="button" className="pane-btn" onClick={() => key(0xff09)} title="Tab">
            <ArrowRightToLine />
          </button>
          <button type="button" className="pane-btn" onClick={() => key(0xff0d)} title="Enter">
            <CornerDownLeft />
          </button>
        </form>
      )}
      <div className="browser-stage" {...(device ? files.stageProps : {})}>
        <div className="browser-screen" ref={screen} />
        {device && files.layer}
        {asked && state !== "closed" && (
          <form
            className="vnc-login"
            onSubmit={(e) => {
              e.preventDefault()
              creds.current = { username: user, password: pass }
              rfb.current?.sendCredentials(creds.current)
              setPass("")
              setAsked(null)
            }}
          >
            <div className="vnc-login-title">{device ? t("Log in to {name}", { name: device.name }) : t("Log in to the screen")}</div>
            <div className="vnc-login-hint">
              {asked.includes("username")
                ? t("Its own account name and password")
                : t("The password of its VNC server")}
            </div>
            {asked.includes("username") && (
              <input
                value={user}
                onChange={(e) => setUser(e.target.value)}
                placeholder={t("Account name")}
                autoCapitalize="off"
                autoCorrect="off"
                autoComplete="username"
                spellCheck={false}
              />
            )}
            <input
              type="password"
              value={pass}
              onChange={(e) => setPass(e.target.value)}
              placeholder={t("Password")}
              autoComplete="current-password"
              autoFocus
            />
            <button type="submit" className="vnc-login-go" disabled={pass === ""}>
              {t("Connect")}
            </button>
          </form>
        )}
        {why && state === "closed" && (
          <div className="vnc-login">
            <div className="vnc-login-title">{t("Not connected")}</div>
            <div className="vnc-login-hint">{why}</div>
            <button className="vnc-login-go" onClick={again}>
              {t("Try again")}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
