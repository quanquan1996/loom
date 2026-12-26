import { useEffect, useRef, useState } from "react"
import { AppWindow, ArrowRightToLine, ChevronLeft, CornerDownLeft, Delete, Expand, Keyboard, Laptop, Maximize, Monitor, Minimize, RefreshCw, Send, Shrink, X } from "lucide-react"
import { forwardOn, getToken } from "./api"
import { t } from "./i18n"
import type { DesktopTarget } from "./Browser"
import { goodbye, lineKind, openDevice, openRelay, rejoiner, within, RETRY_MS, SWITCHED_OFF, type DeviceLink } from "./deviceLink"
import { clipboardImage, pastedImage, useDeviceFiles } from "./deviceFiles"
import { reportVia, type Via } from "./deviceVia"
import { ScreenKeys } from "./ScreenKeys"
import { popOut } from "./popOut"
import { p2pOn, refreshP2p, subscribeP2p } from "./p2p"

// The screen's messages, both ways: one byte of type, four of length
// (big-endian), the payload. After upstream's loom-mac-screen (Wire.swift),
// with the clipboard added.
const CONFIG = 1
const FRAME = 2
const ERROR = 3
const CLIPBOARD = 4
const DISPLAYS = 5
const INPUT = 10
const KEYFRAME = 11
const SETTINGS = 12
const PASTE = 13
const ACK = 14

// A connection made afresh that has shown no picture: asked for one again this
// often, and given up as dead after so many asks (a display made for the pane
// may take six seconds).
const NUDGE_MS = 2000
const NUDGES = 5

const LAPTOP_KEY = "loom_screen_laptop"
// Per device: "own" when the pane asks for a screen of its own shape.
const DISPLAY_KEY = "loom_screen_display_"

// An Apple keyboard here: ⌘ where a PC has Ctrl.
const APPLE = /Mac|iPhone|iPad/.test(navigator.platform)

type Display = { id: number; name: string; width: number; height: number; current: boolean }
// Which display to show: the device's main one, one from its list, or one
// made for this pane, in its shape, beside the device's others.
type Choice = "auto" | "own" | number

/**
 * The size, in points, of a screen made to fit `pane`: its width, and the
 * height left under the head (in laptop mode, the lid's: half the pane). A little more than a point a CSS pixel, and never so
 * few that a desktop's windows don't fit.
 */
function fitting(pane: HTMLElement, laptop: boolean): { width: number; height: number } {
  const head = pane.querySelector<HTMLElement>(".pane-head")?.offsetHeight ?? 0
  const typing = pane.querySelector<HTMLElement>("form.browser-type")?.offsetHeight ?? 0
  const w = pane.clientWidth
  // In laptop mode the lid is half the pane (App.css), whatever else shows.
  const h = laptop ? pane.clientHeight / 2 : Math.max(120, pane.clientHeight - head - typing)
  const ratio = Math.min(1.25, Math.max(0.5, h / w))
  const width = Math.min(1680, Math.max(900, Math.round(w * 1.2)))
  const even = (n: number) => Math.round(n / 2) * 2
  return { width: even(width), height: even(width * ratio) }
}

/**
 * A device's screen as H.264 (loom-mac-screen on a Mac, loom-win-screen on a
 * Windows PC, each on a port of the device's loopback): decoded by the
 * browser (WebCodecs) onto a canvas, the mouse and keys sent back as they
 * happen. The line is `deviceLink.ts`'s: direct when the networks allow,
 * through loom otherwise, and moved to a direct one found later. The pane
 * tells the screen which kind it got, which sets the picture's size and rate
 * there.
 *
 * Keys go as positions (KeyboardEvent.code), so the device's own input source
 * makes the text. A phone has no keys: its text goes as text, from a field.
 * Cmd/Ctrl+V sends this clipboard's text first; what is copied there lands on
 * this clipboard.
 *
 * Laptop mode, for a phone: the picture above, a crease, and below it a
 * drawn keyboard (ScreenKeys.tsx) and a trackpad, as a laptop is laid out.
 * The phone's own keyboard stays a button away. The trackpad moves the pointer
 * from where it is: a tap clicks, two fingers tap for the other button and
 * drag to scroll, a tap and then a drag holds the button down.
 */
export function Screen({
  device,
  narrow,
  maximized,
  onToggleMaximized,
  onClose,
  solo = false,
}: {
  device: DesktopTarget
  narrow: boolean
  maximized: boolean
  onToggleMaximized: () => void
  onClose: () => void
  // In a window of its own (DeviceWindow.tsx): no pop-out, maximize or close
  // buttons; the window has its own.
  solo?: boolean
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [state, setState] = useState<"connecting" | "connected" | "again" | "closed">("connecting")
  const [error, setError] = useState<string | null>(null)
  const [stats, setStats] = useState<{ fps: number; mbps: number } | null>(null)
  const [via, setVia] = useState<Via | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [typing, setTyping] = useState(false)
  const [text, setText] = useState("")
  // By hand: the forwarding switched back on first, as it may have lapsed.
  // Shown at once, so a second click doesn't start a second connection.
  const again = () => {
    setError(null)
    setState("again")
    void within(10_000, forwardOn(device.id, device.port ?? 5900))
      .catch(() => {})
      .then(() => setAttempt((n) => n + 1))
  }
  const send = useRef<(type: number, body?: object) => void>(() => {})
  const [laptop, setLaptop] = useState(() => localStorage.getItem(LAPTOP_KEY) === "1")
  // From the button in the corner: the head gone, so the picture starts at
  // the top of the window (and the window is the whole screen, where the
  // browser lets a page have it). In laptop mode the keys and trackpad stay;
  // otherwise it is the picture alone.
  const [wide, setWide] = useState(false)
  const coarse = useRef(window.matchMedia?.("(pointer: coarse)").matches ?? false).current
  // The laptop's deck is out: keys and trackpad below, no touch on the picture.
  const deck = laptop
  const laptopOn = useRef(deck)
  laptopOn.current = deck
  const [displays, setDisplays] = useState<Display[]>([])
  const windows = device.os === "windows"
  // A display of the pane's own takes a driver on Windows, which has none.
  const [choice, setChoice] = useState<Choice>(() => (!windows && localStorage.getItem(DISPLAY_KEY + device.id) === "own" ? "own" : "auto"))
  const chosen = useRef(choice)
  chosen.current = choice
  // The settings again, as they now are, on the line as it is.
  const settle = useRef<() => void>(() => {})
  const pad = useRef<HTMLDivElement>(null)
  // Where the pointer is on the picture, 0…1 each way, for the trackpad to move from.
  const pointer = useRef({ x: 0.5, y: 0.5 })
  const files = useDeviceFiles(device)
  const pasteImage = useRef(files.pasteImage)
  pasteImage.current = files.pasteImage

  useEffect(() => {
    reportVia(device.id, state === "connected" ? via : null)
    return () => reportVia(device.id, null)
  }, [device.id, via, state])

  useEffect(() => {
    const el = canvas.current
    if (!el) return
    const ctx = el.getContext("2d")!
    const proto = location.protocol === "https:" ? "wss:" : "ws:"
    const url = `${proto}//${location.host}/devices/${device.id}/forward?token=${encodeURIComponent(getToken() ?? "")}`
    let gone = false
    let link: DeviceLink | null = null
    let channel: WebSocket | RTCDataChannel | null = null
    let decoder: VideoDecoder | null = null
    let config: VideoDecoderConfig | null = null
    let needKey = true
    let frames = 0
    let bytes = 0
    let pending = new Uint8Array(0)
    let retry: number | undefined
    let tries = 0
    let touched = 0
    let watch: number | undefined
    // A picture came at some point: losing it is worth trying again for.
    let seen = false
    setState("connecting")
    setError(null)
    setStats(null)
    setVia(null)

    if (typeof VideoDecoder === "undefined") {
      setError(t("This browser can't decode video here (no WebCodecs); try a current Safari, Chrome or Edge"))
      setState("closed")
      return
    }

    const out = (type: number, body?: object | Uint8Array) => {
      const ch = channel
      if (!ch || ch.readyState !== "open" && ch.readyState !== WebSocket.OPEN) return
      const payload = body instanceof Uint8Array ? body : body ? new TextEncoder().encode(JSON.stringify(body)) : new Uint8Array()
      const m = new Uint8Array(5 + payload.length)
      m[0] = type
      new DataView(m.buffer).setUint32(1, payload.length)
      m.set(payload, 5)
      ch.send(m)
      // Peer to peer, loom doesn't see the user at work: tell it, now and then.
      if (type === INPUT && link?.via === "direct" && Date.now() - touched > 60_000) {
        touched = Date.now()
        if (link.ws.readyState === WebSocket.OPEN) link.ws.send(JSON.stringify({ type: "touch" }))
      }
    }
    send.current = out

    // A decoder that failed is closed for good; the next starts from a keyframe.
    const makeDecoder = () => {
      decoder = new VideoDecoder({
        output: (frame) => {
          ctx.drawImage(frame, 0, 0, el.width, el.height)
          frame.close()
          frames++
        },
        error: () => {
          if (gone) return
          makeDecoder()
          if (config) decoder!.configure(config)
          needKey = true
          out(KEYFRAME)
        },
      })
    }
    makeDecoder()

    const handle = (type: number, body: Uint8Array) => {
      if (type === CONFIG) {
        const c = JSON.parse(new TextDecoder().decode(body)) as { codec: string; width: number; height: number }
        if (config && config.codec === c.codec && config.codedWidth === c.width && config.codedHeight === c.height) return
        config = { codec: c.codec, codedWidth: c.width, codedHeight: c.height, optimizeForLatency: true }
        if (decoder!.state === "closed") makeDecoder()
        decoder!.configure(config)
        el.width = c.width
        el.height = c.height
        needKey = true
      } else if (type === FRAME) {
        // Its time sent back as it lands, decoded or not: the device tells by
        // it how much is queued on the way, and drops frames or sharpens them.
        out(ACK, body.subarray(1, 9))
        const key = (body[0] & 1) === 1
        if (decoder!.state !== "configured" || (needKey && !key)) return
        needKey = false
        seen = true
        clearInterval(watch)
        rejoin.made()
        const pts = Number(new DataView(body.buffer, body.byteOffset + 1, 8).getBigInt64(0))
        decoder!.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp: pts, data: body.subarray(9) }))
        setError(null)
      } else if (type === ERROR) {
        // It says why there is no picture: nothing to wait for.
        clearInterval(watch)
        setError((JSON.parse(new TextDecoder().decode(body)) as { message: string }).message)
      } else if (type === DISPLAYS) {
        setDisplays((JSON.parse(new TextDecoder().decode(body)) as { displays: Display[] }).displays)
      } else if (type === CLIPBOARD) {
        // Copied over there: onto this clipboard too. Refused (the page not
        // in front, no permission) costs nothing.
        if (!document.hasFocus()) return
        const copied = (JSON.parse(new TextDecoder().decode(body)) as { text: string }).text
        navigator.clipboard?.writeText(copied).catch(() => {})
      }
    }

    // Messages may come split, or several to a chunk: the port's bytes are a
    // stream, cut wherever the line cut them.
    const onData = (chunk: Uint8Array) => {
      bytes += chunk.length
      const buf = pending.length ? concat(pending, chunk) : chunk
      let at = 0
      while (buf.length - at >= 5) {
        const n = new DataView(buf.buffer, buf.byteOffset + at + 1, 4).getUint32(0)
        if (buf.length - at - 5 < n) break
        handle(buf[at], buf.subarray(at + 5, at + 5 + n))
        at += 5 + n
      }
      pending = at === buf.length ? new Uint8Array(0) : buf.slice(at)
    }

    const drop = (l: DeviceLink | null) => {
      l?.ws.close()
      l?.pc?.close()
    }

    // The screen went (loom restarting, the device's line or this one down):
    // get it back, the last picture left standing meanwhile. Unless it was
    // switched off, or the device never showed one and says why.
    const lost = (reason: string) => {
      if (gone) return
      setVia(null)
      if (reason !== SWITCHED_OFF && (seen || !reason)) {
        setError(null)
        setState("again")
        return rejoin.lost()
      }
      setError(reason === SWITCHED_OFF ? t("Unused for a while, or switched off. Click the picture to connect again.") : reason)
      setState("closed")
    }

    // The screen on this link from now on: a first one, or a direct one found
    // while relayed, which starts from a keyframe of its own.
    const attach = (l: DeviceLink) => {
      const old = link
      link = l
      const ch = l.chan
      ch.binaryType = "arraybuffer"
      channel = ch
      pending = new Uint8Array(0)
      needKey = true
      setVia(p2pOn() ? l.via : null)
      const ready = async () => {
        const line = await lineKind(l)
        if (gone || channel !== ch) return
        // Said again when the choice of display or the pane's shape changes.
        let picked = false
        settle.current = () => {
          if (channel !== ch) return
          const c = chosen.current
          const pane = el.closest<HTMLElement>(".browser-pane")
          if (c === "own" && pane) out(SETTINGS, { line, display: "own", ...fitting(pane, laptopOn.current) })
          else if (c !== "auto") out(SETTINGS, { line, display: c })
          else if (picked) out(SETTINGS, { line, display: "auto" })
          else {
            // A device with no display to show (a lid shut) makes one this size.
            const scale = window.devicePixelRatio || 1
            out(SETTINGS, { line, width: Math.round(el.clientWidth * scale), height: Math.round(el.clientHeight * scale) })
          }
          picked = picked || c !== "auto"
          out(KEYFRAME)
        }
        settle.current()
        setState("connected")
        drop(old)
      }
      if (ch.readyState === "open" || ch.readyState === WebSocket.OPEN) void ready()
      else ch.addEventListener("open", () => void ready())
      ch.addEventListener("message", (e) => {
        const data = (e as MessageEvent).data
        if (channel === ch && typeof data !== "string") onData(new Uint8Array(data as ArrayBuffer))
      })
      const ended = async () => {
        if (gone || channel !== ch) return
        channel = null
        clearInterval(watch)
        const reason = await goodbye(l)
        drop(l)
        if (gone || link !== l) return
        link = null
        lost(reason)
      }
      ch.addEventListener("close", () => void ended())
      // The switch going off closes the socket; a direct channel goes with it.
      if (l.via === "direct") l.ws.addEventListener("close", () => void ended())
    }

    // An open line is not yet a screen: the far side may have no picture to
    // send, and then the last one stands there looking alive. Not for a
    // direct line found while relayed: a still screen may send it nothing
    // until something moves.
    const watched = (l: DeviceLink) => {
      clearInterval(watch)
      let asked = 0
      watch = window.setInterval(() => {
        if (gone || !link || document.visibilityState !== "visible") return
        if (asked++ < NUDGES) return out(KEYFRAME)
        clearInterval(watch)
        const dead = link
        channel = null
        link = null
        drop(dead)
        lost("")
      }, NUDGE_MS)
      attach(l)
    }

    // Relayed with P2P on: try again in the background, and move over when a
    // direct channel opens.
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
      attach(l)
    }
    const online = () => {
      tries = 0
      if (link?.via === "relay") void upgrade()
    }
    window.addEventListener("online", online)
    const unsubscribe = subscribeP2p(() => {
      if (!p2pOn() && link && link.via !== "relay") {
        const old = link
        channel = null
        link = null
        drop(old)
        connect()
      } else if (p2pOn() && link?.via === "relay") {
        tries = 0
        void upgrade()
      }
    })

    const connect = () => {
      setVia(null)
      within(1500, refreshP2p())
        .catch(() => {})
        .then(() => (p2pOn() ? openDevice(url) : openRelay(url)))
        .then(
          (l) => {
            if (gone || !l) return drop(l)
            watched(l)
            later()
          },
          () => lost(""),
        )
    }
    const rejoin = rejoiner(device, connect, () => {
      setError(t("Couldn't get the screen back"))
      setState("closed")
    })
    connect()

    const timer = setInterval(() => {
      if (!gone) setStats({ fps: frames, mbps: (bytes * 8) / 1e6 })
      frames = 0
      bytes = 0
    }, 1000)

    return () => {
      gone = true
      clearInterval(timer)
      clearInterval(watch)
      clearTimeout(retry)
      rejoin.stop()
      window.removeEventListener("online", online)
      unsubscribe()
      send.current = () => {}
      settle.current = () => {}
      channel = null
      drop(link)
      if (decoder && decoder.state !== "closed") decoder.close()
    }
  }, [attempt, device.id])

  // Closed for good: a click on the picture asks for it back.
  useEffect(() => {
    const el = canvas.current
    if (!el || state !== "closed") return
    el.addEventListener("pointerdown", again, { once: true })
    return () => el.removeEventListener("pointerdown", again)
  }, [state, device.id])

  useEffect(() => {
    const el = canvas.current
    if (!el) return
    const input = (body: object) => send.current(INPUT, body)

    // Where on the picture, 0…1 each way: the canvas is fitted with its
    // proportions kept, so there may be bands either side.
    const at = (e: { clientX: number; clientY: number }) => {
      const r = el.getBoundingClientRect()
      const s = Math.min(r.width / el.width, r.height / el.height)
      const w = el.width * s
      const h = el.height * s
      return { x: (e.clientX - r.left - (r.width - w) / 2) / w, y: (e.clientY - r.top - (r.height - h) / 2) / h }
    }

    // The pointer's moves, one a frame at most: a mouse reports far more
    // often than the far side can use, and through loom each is a message.
    let moved: { x: number; y: number } | null = null
    let raf = 0
    const flush = () => {
      raf = 0
      if (moved) input({ t: "move", ...moved })
      moved = null
    }
    const move = (p: { x: number; y: number }) => {
      pointer.current = p
      moved = p
      if (!raf) raf = requestAnimationFrame(flush)
    }
    const now = (body: object) => {
      if (raf) {
        cancelAnimationFrame(raf)
        flush()
      }
      input(body)
    }

    // Fingers: one is the pointer, pressed where it lands (held back a
    // moment, in case a second follows); two scroll.
    const fingers = new Map<number, { x: number; y: number }>()
    let press: { timer: number; at: { x: number; y: number } } | null = null
    let pressed = false
    let scrolling = false
    const pressNow = () => {
      if (!press) return
      clearTimeout(press.timer)
      now({ t: "down", b: 0, ...press.at })
      pressed = true
      press = null
    }

    // In laptop mode the picture is a screen, not a touch screen: fingers
    // work the trackpad and the keys below it, and a stray touch up here
    // does nothing.
    const idle = (e: PointerEvent) => laptopOn.current && e.pointerType === "touch"
    const onDown = (e: PointerEvent) => {
      if (idle(e)) return
      el.focus()
      // ⌘ held over a click is Ctrl too: one more picked.
      commandUsed()
      pointer.current = at(e)
      el.setPointerCapture(e.pointerId)
      if (e.pointerType !== "touch") return now({ t: "down", b: e.button, ...at(e) })
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (fingers.size === 1) {
        const p = at(e)
        now({ t: "move", ...p })
        press = { at: p, timer: window.setTimeout(pressNow, 120) }
      } else {
        if (press) clearTimeout(press.timer)
        press = null
        if (pressed) now({ t: "up", b: 0, ...at(e) })
        pressed = false
        scrolling = true
      }
    }
    const onMove = (e: PointerEvent) => {
      if (idle(e)) return
      if (e.pointerType !== "touch") return move(at(e))
      const was = fingers.get(e.pointerId)
      if (!was) return
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (scrolling) {
        // The page under the fingers follows them, as on the phone itself.
        input({ t: "wheel", dx: -(e.clientX - was.x) * 2, dy: -(e.clientY - was.y) * 2 })
        return
      }
      if (press && Math.hypot(e.clientX - was.x, e.clientY - was.y) > 4) pressNow()
      move(at(e))
    }
    const onUp = (e: PointerEvent) => {
      if (idle(e) && !fingers.has(e.pointerId)) return
      if (e.pointerType !== "touch") return now({ t: "up", b: e.button, ...at(e) })
      if (!fingers.delete(e.pointerId)) return
      if (scrolling) {
        if (fingers.size === 0) scrolling = false
        return
      }
      pressNow()
      if (pressed) now({ t: "up", b: 0, ...at(e) })
      pressed = false
    }
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 800 : 1
      input({ t: "wheel", dx: e.deltaX * k, dy: e.deltaY * k })
    }

    // Cmd/Ctrl+V: this clipboard's text goes over first, then the key. Left
    // to the browser, which fires its paste event and hands over the text
    // without a permission prompt; one that doesn't (a canvas isn't
    // editable) is asked for it instead.
    // A picture instead goes onto the device's clipboard (deviceFiles.tsx),
    // which takes a moment: by then the modifier may be up, so the whole
    // chord is pressed again, with the modifier the user held.
    let pasting: number | undefined
    let modifier = "MetaLeft"
    // What of Ctrl and ⌘ is down here now.
    const mods = new Set<string>()
    const paste = (clip: string) => {
      if (clip) send.current(PASTE, { text: clip })
      // Up already, a quick hand having let go while the clipboard was read:
      // a V by itself would be typed.
      if (mods.size === 0) return chord()
      input({ t: "key", code: "KeyV", down: true })
      input({ t: "key", code: "KeyV", down: false })
    }
    const chord = () => {
      const m = modifier
      input({ t: "key", code: m, down: true })
      input({ t: "key", code: "KeyV", down: true })
      input({ t: "key", code: "KeyV", down: false })
      input({ t: "key", code: m, down: false })
    }
    const onPaste = (e: ClipboardEvent) => {
      if (pasting === undefined) return
      clearTimeout(pasting)
      pasting = undefined
      e.preventDefault()
      const image = pastedImage(e)
      if (image && !e.clipboardData?.getData("text/plain")) return void pasteImage.current(image, chord)
      paste(e.clipboardData?.getData("text/plain") ?? "")
    }
    // ⌘ for a Windows device: with another key it is Ctrl, as the hands mean
    // it (⌘C copies there too), and alone, tapped, the Windows key. Which of
    // the two shows only at the next key, so it goes over then.
    let command: "no" | "down" | "ctrl" = "no"
    const commandUsed = () => {
      if (!windows || !APPLE || command !== "down") return
      command = "ctrl"
      input({ t: "key", code: "ControlLeft", down: true })
    }
    const commandUp = () => {
      if (command === "ctrl") input({ t: "key", code: "ControlLeft", down: false })
      command = "no"
    }
    /** Whether it was seen to here, an Apple keyboard's key on its way to Windows. */
    const translated = (e: KeyboardEvent): boolean => {
      const down = e.type === "keydown"
      const tap = (code: string) => {
        input({ t: "key", code, down: true })
        input({ t: "key", code, down: false })
      }
      if (e.code === "MetaLeft" || e.code === "MetaRight") {
        if (down) {
          if (command === "no") command = "down"
        } else {
          if (command === "down") tap("MetaLeft")
          commandUp()
        }
        return true
      }
      // Told once as it goes on and once as it goes off, not down and up.
      if (e.code === "CapsLock") return tap("CapsLock"), true
      // macOS never says that a key pressed with ⌘ came up again.
      if (e.metaKey && !/^(Shift|Alt|Control)/.test(e.code)) {
        if (down) {
          commandUsed()
          tap(e.code)
        }
        return true
      }
      return false
    }
    const onKey = (e: KeyboardEvent) => {
      if (/^(Control|Meta)/.test(e.code)) mods[e.type === "keydown" ? "add" : "delete"](e.code)
      if (e.code === "KeyV" && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        if (e.type === "keyup" || e.repeat) return
        modifier = e.metaKey && !windows ? "MetaLeft" : "ControlLeft"
        if (e.metaKey) commandUsed()
        clearTimeout(pasting)
        pasting = window.setTimeout(() => {
          pasting = undefined
          const read = navigator.clipboard?.readText?.()
          if (!read) return paste("")
          read.then(
            (text) =>
              text
                ? paste(text)
                : clipboardImage().then((image) => (image ? pasteImage.current(image, chord) : paste(""))),
            () => paste(""),
          )
        }, 150)
        return
      }
      e.preventDefault()
      if (windows && APPLE && translated(e)) return
      input({ t: "key", code: e.code, down: e.type === "keydown" })
    }
    // Keys held when the focus goes would stay down over there.
    const onBlur = () => {
      command = "no"
      mods.clear()
      input({ t: "release" })
    }
    const noMenu = (e: Event) => e.preventDefault()
    el.addEventListener("pointermove", onMove)
    el.addEventListener("pointerdown", onDown)
    el.addEventListener("pointerup", onUp)
    el.addEventListener("pointercancel", onUp)
    el.addEventListener("wheel", onWheel, { passive: false })
    el.addEventListener("keydown", onKey)
    el.addEventListener("keyup", onKey)
    el.addEventListener("blur", onBlur)
    el.addEventListener("contextmenu", noMenu)
    document.addEventListener("paste", onPaste, true)
    return () => {
      if (raf) cancelAnimationFrame(raf)
      if (press) clearTimeout(press.timer)
      clearTimeout(pasting)
      el.removeEventListener("pointermove", onMove)
      el.removeEventListener("pointerdown", onDown)
      el.removeEventListener("pointerup", onUp)
      el.removeEventListener("pointercancel", onUp)
      el.removeEventListener("wheel", onWheel)
      el.removeEventListener("keydown", onKey)
      el.removeEventListener("keyup", onKey)
      el.removeEventListener("blur", onBlur)
      el.removeEventListener("contextmenu", noMenu)
      document.removeEventListener("paste", onPaste, true)
    }
  }, [windows])

  // Laptop mode takes the whole window: a column beside the chat is no laptop.
  useEffect(() => {
    const column = canvas.current?.closest(".side-column")
    if (!(laptop || wide) || !column) return
    column.classList.add("laptop-full")
    return () => column.classList.remove("laptop-full")
  }, [laptop, wide])

  // The whole screen, where the browser lets a page have it (an iPhone's
  // Safari doesn't; added to its Home Screen, Loom has it anyway).
  type Full = { fullscreenElement?: Element | null; webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void }
  const fullable = typeof document.documentElement.requestFullscreen === "function" || "webkitRequestFullscreen" in document.documentElement
  const [full, setFull] = useState(false)
  const corner = useRef(false)
  corner.current = laptop || coarse
  useEffect(() => {
    const changed = () => {
      const d = document as Document & Full
      const on = !!(d.fullscreenElement ?? d.webkitFullscreenElement)
      setFull(on)
      // At a desk the bar goes and comes back with the full screen itself,
      // however it is left; laptop mode and touch have the corner's button.
      if (!corner.current) setWide(on)
      // Esc is the device's while its screen is the whole of this one; held
      // down, it still leaves (Chromium's rule, which says so on the way in).
      const keyboard = (navigator as Navigator & { keyboard?: { lock?: (keys: string[]) => Promise<void>; unlock?: () => void } }).keyboard
      // A Windows device gets Alt+Tab and the Windows key as well, which this
      // PC would otherwise take for itself.
      const theirs = ["Escape", ...(windows ? ["Tab", "AltLeft", "AltRight", "MetaLeft", "MetaRight"] : [])]
      if (on) keyboard?.lock?.(theirs).catch(() => {})
      else keyboard?.unlock?.()
    }
    document.addEventListener("fullscreenchange", changed)
    document.addEventListener("webkitfullscreenchange", changed)
    return () => {
      document.removeEventListener("fullscreenchange", changed)
      document.removeEventListener("webkitfullscreenchange", changed)
    }
  }, [windows])
  const toggleFull = () => {
    const d = document as Document & Full
    const on = !!(d.fullscreenElement ?? d.webkitFullscreenElement)
    if (corner.current) setWide(!wide)
    if (wide) {
      if (on) void (d.exitFullscreen?.() ?? d.webkitExitFullscreen?.())
      return
    }
    if (on || !fullable) return
    const column = (canvas.current?.closest(".side-column") ?? canvas.current?.closest(".browser-pane")) as
      | (HTMLElement & { webkitRequestFullscreen?: () => void })
      | null
    if (!column) return
    if (column.requestFullscreen) column.requestFullscreen().catch(() => {})
    else column.webkitRequestFullscreen?.()
  }

  // The trackpad.
  useEffect(() => {
    const el = pad.current
    if (!laptop || !el) return
    const input = (body: object) => send.current(INPUT, body)
    const fingers = new Map<number, { x: number; y: number }>()
    let began = 0
    let travelled = 0
    let most = 0
    let dragging = false
    let lastTap = 0
    let raf = 0
    const flush = () => {
      raf = 0
      input({ t: "move", ...pointer.current })
    }
    const settle = () => {
      if (!raf) return
      cancelAnimationFrame(raf)
      flush()
    }
    const down = (e: PointerEvent) => {
      // The keyboard's field keeps the focus.
      e.preventDefault()
      el.setPointerCapture(e.pointerId)
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      most = Math.max(fingers.size, fingers.size === 1 ? 0 : most)
      if (fingers.size > 1) return
      began = e.timeStamp
      travelled = 0
      // A tap and then a touch: the button held, to drag with.
      if (e.timeStamp - lastTap < 300) {
        dragging = true
        input({ t: "down", b: 0, ...pointer.current })
      }
    }
    const move = (e: PointerEvent) => {
      const was = fingers.get(e.pointerId)
      if (!was) return
      const dx = e.clientX - was.x
      const dy = e.clientY - was.y
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      travelled += Math.hypot(dx, dy)
      if (fingers.size > 1) {
        // What is under the fingers follows them; each finger reports its own share.
        input({ t: "wheel", dx: (-dx * 3) / fingers.size, dy: (-dy * 3) / fingers.size })
        return
      }
      // Across the pad is most of the way across the screen, and a quick
      // stroke goes further than a slow one of the same length.
      const picture = canvas.current
      const ratio = picture && picture.height ? picture.width / picture.height : 16 / 9
      const gain = (0.7 * (1 + Math.min(Math.hypot(dx, dy) / 6, 2.5))) / el.clientWidth
      const p = pointer.current
      pointer.current = {
        x: Math.min(1, Math.max(0, p.x + dx * gain)),
        y: Math.min(1, Math.max(0, p.y + dy * gain * ratio)),
      }
      if (!raf) raf = requestAnimationFrame(flush)
    }
    const up = (e: PointerEvent) => {
      if (!fingers.delete(e.pointerId) || fingers.size > 0) return
      settle()
      if (dragging) {
        dragging = false
        input({ t: "up", b: 0, ...pointer.current })
        return
      }
      if (travelled > 8 || e.timeStamp - began > 250) return
      const b = most >= 2 ? 2 : 0
      input({ t: "down", b, ...pointer.current })
      input({ t: "up", b, ...pointer.current })
      if (b === 0) lastTap = e.timeStamp
    }
    el.addEventListener("pointerdown", down)
    el.addEventListener("pointermove", move)
    el.addEventListener("pointerup", up)
    el.addEventListener("pointercancel", up)
    return () => {
      if (raf) cancelAnimationFrame(raf)
      if (dragging) input({ t: "up", b: 0, ...pointer.current })
      el.removeEventListener("pointerdown", down)
      el.removeEventListener("pointermove", move)
      el.removeEventListener("pointerup", up)
      el.removeEventListener("pointercancel", up)
    }
  }, [laptop])

  // The choice of display, or the shape a screen of the pane's own should
  // have, changed: say so (once the pane has laid itself out again).
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    const timer = window.setTimeout(() => settle.current(), 300)
    return () => clearTimeout(timer)
  }, [choice, laptop, wide])
  useEffect(() => {
    if (choice !== "own") return
    let timer: number | undefined
    const resized = () => {
      clearTimeout(timer)
      timer = window.setTimeout(() => settle.current(), 600)
    }
    window.addEventListener("resize", resized)
    return () => {
      clearTimeout(timer)
      window.removeEventListener("resize", resized)
    }
  }, [choice])
  const pick = (value: string) => {
    const next: Choice = value === "auto" || value === "own" ? value : Number(value)
    if (next === "own") localStorage.setItem(DISPLAY_KEY + device.id, "own")
    else localStorage.removeItem(DISPLAY_KEY + device.id)
    setChoice(next)
  }
  const listed = displays.filter((d) => d.name !== "own")

  const toggleLaptop = () => {
    localStorage.setItem(LAPTOP_KEY, laptop ? "0" : "1")
    setLaptop(!laptop)
  }

  const tap = (code: string) => {
    send.current(INPUT, { t: "key", code, down: true })
    send.current(INPUT, { t: "key", code, down: false })
  }

  // Into a window of its own; this pane closes, so the device isn't shown twice.
  const popOutHere = () => {
    popOut(device)
    onClose()
  }

  return (
    <div className={"browser-pane screen-pane" + (wide ? " screen-wide" : "")}>
      {(laptop || coarse) && (
        <button className="screen-corner" onClick={toggleFull} title={wide ? t("Show the bar again") : t("Full screen: the picture from the top, without the bar")}>
          {wide ? <Shrink /> : <Expand />}
        </button>
      )}
      <div className="pane-head">
        <span className="pane-title">
          {narrow && (
            <button className="pane-btn" onClick={onClose} title={t("Back to the chat")}>
              <ChevronLeft />
            </button>
          )}
          {device.name}
          {state === "connected" && (
            <span
              className="browser-state"
              title={t("How the screen travels (direct: straight to the device; relay: through loom), frames drawn and data received in the last second")}
            >
              {[via === "retrying" ? t("relay · retrying") : via && t(via), stats && `${stats.fps} fps`, stats && `${stats.mbps.toFixed(1)} Mbps`]
                .filter(Boolean)
                .join(" · ")}
            </span>
          )}
          {state !== "connected" && (
            <span className="browser-state">{state === "closed" ? t("disconnected") : state === "again" ? t("reconnecting…") : t("connecting…")}</span>
          )}
        </span>
        <span className="pane-actions">
          {state === "closed" && (
            <button className="pane-btn" onClick={again} title={t("Connect again")}>
              <RefreshCw />
            </button>
          )}
          {state === "connected" && displays.length > (windows ? 1 : 0) && (
            <span className="pane-btn screen-display" title={t("Which display to show")}>
              <Monitor />
              <select
                aria-label={t("Display")}
                value={typeof choice === "number" && !listed.some((d) => d.id === choice) ? "auto" : String(choice)}
                onChange={(e) => pick(e.target.value)}
              >
                <option value="auto">{t("Main display")}</option>
                {listed.length > 1 &&
                  listed.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name === "main" ? t("Main") : d.name === "built-in" ? t("Built-in") : t("Display")} {d.width}×{d.height}
                    </option>
                  ))}
                {!windows && <option value="own">{t("A screen that fits here")}</option>}
              </select>
            </span>
          )}
          <button
            className={"pane-btn" + (laptop ? " on" : "")}
            onClick={toggleLaptop}
            title={t("Laptop mode: the screen above, a keyboard and a trackpad below")}
          >
            <Laptop />
          </button>
          <button
            className={"pane-btn" + (typing ? " on" : "")}
            onClick={() => setTyping((t) => !t)}
            title={t("Type text with this device's own keyboard")}
          >
            <Keyboard />
          </button>
          {!laptop && !coarse && fullable && (
            <button className="pane-btn" onClick={toggleFull} title={t("Full screen (hold Esc to leave)")}>
              <Expand />
            </button>
          )}
          {!narrow && !solo && device && (
            <button className="pane-btn" onClick={popOutHere} title={t("Open in a window of its own")}>
              <AppWindow />
            </button>
          )}
          {!narrow && !full && !solo && (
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
            if (text) send.current(INPUT, { t: "text", s: text })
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
          <button type="button" className="pane-btn" onClick={() => tap("Backspace")} title="Backspace">
            <Delete />
          </button>
          <button type="button" className="pane-btn" onClick={() => tap("Tab")} title="Tab">
            <ArrowRightToLine />
          </button>
          <button type="button" className="pane-btn" onClick={() => tap("Enter")} title="Enter">
            <CornerDownLeft />
          </button>
        </form>
      )}
      <div className={"browser-stage" + (deck ? " screen-lid" : "")} {...files.stageProps}>
        <canvas ref={canvas} tabIndex={0} className={"screen-canvas" + (state === "again" || state === "closed" ? " stale" : "")} />
        {files.layer}
        {error && (
          <div className="vnc-login">
            <div className="vnc-login-title">{state === "closed" ? t("Not connected") : t("No picture")}</div>
            <div className="vnc-login-hint">{error}</div>
            {state === "closed" && (
              <button className="vnc-login-go" onClick={again}>
                {t("Try again")}
              </button>
            )}
          </div>
        )}
      </div>
      {deck && (
        <>
          <div className="screen-crease" aria-hidden />
          <ScreenKeys
            mac={device.os !== "windows"}
            onKey={(code, down) => send.current(INPUT, { t: "key", code, down })}
          />
          <div className="screen-pad" ref={pad}>
            <span>{t("Trackpad")}</span>
          </div>
        </>
      )}
    </div>
  )
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length)
  out.set(a)
  out.set(b, a.length)
  return out
}
