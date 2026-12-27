// The line to a Mac's phone desktop (loom-mac-screen's Desk.swift, or a PC's,
// loom-win-screen's desk.rs): the screen
// protocol of Screen.tsx, on the same port, with one message first that asks
// for the phone's desktop, and two of its own (ask, desk). Its pictures are
// handed on as they are decoded, for shell.ts to draw where they belong. An
// Android phone's desktop (loom-android-screen's desk.go) starts the same way
// and has messages of its own, handed on as they come (`other`).

import { forwardOn, getToken } from "./api"
import type { DesktopTarget } from "./Browser"
import { goodbye, lineKind, openDevice, openRelay, rejoiner, within, RETRY_MS, SWITCHED_OFF, type DeviceLink } from "./deviceLink"
import { p2pOn, refreshP2p, subscribeP2p } from "./p2p"

const CONFIG = 1
const FRAME = 2
const ERROR = 3
const CLIPBOARD = 4
const DESK = 6
const INPUT = 10
const KEYFRAME = 11
const SETTINGS = 12
const PASTE = 13
const ACK = 14
const PHONE = 15
const ASK = 16

// How long an open line may stay without a word from the phone's desktop
// before it is taken for a program too old to have one.
const HELLO_MS = 6000
// Asked for again meanwhile: a loom-node from before 2026-12-28 may lose what
// is said as a direct channel opens, before it has dialled the port.
const ASK_AGAIN_MS = 700
// Devices known to have one, for which silence is only a bad line.
const HAS_ONE = "loom_phone_desk_ok_"

export type LineState = "connecting" | "connected" | "again" | "off" | "lost"

export type PhoneLine = {
  ask: (body: object) => void
  input: (body: object) => void
  paste: (text: string, w?: number) => void
  /** What is copied there next. */
  copied: () => Promise<string>
  redraw: () => void
  /** The display again, its shape having changed. */
  settle: () => void
  /** Let go of, with no coming back but by hand. */
  part: () => void
  /** By hand, after it was given up or switched off. */
  again: () => void
  close: () => void
}

export function phoneLine(
  device: DesktopTarget,
  on: {
    /** The Mac's display for the phone, in points. */
    size?: () => { width: number; height: number }
    desk: (m: Record<string, unknown> & { t: string }) => void
    frame?: (f: VideoFrame) => void
    /** A message this line knows nothing of; what it gives back is the frame's receipt. */
    other?: (type: number, body: Uint8Array) => Uint8Array | void
    state: (s: LineState, via: "direct" | "relay" | null) => void
    /** Why there is no picture, in the Mac's words. */
    error: (message: string) => void
    /** The program there has no phone desktop. */
    old: () => void
  },
): PhoneLine {
  const proto = location.protocol === "https:" ? "wss:" : "ws:"
  const url = `${proto}//${location.host}/devices/${device.id}/forward?token=${encodeURIComponent(getToken() ?? "")}`
  let gone = false
  let link: DeviceLink | null = null
  let channel: WebSocket | RTCDataChannel | null = null
  let config: VideoDecoderConfig | null = null
  let needKey = true
  let pending = new Uint8Array(0)
  let retry: number | undefined
  let hello: number | undefined
  let asking: number | undefined
  let tries = 0
  let touched = 0
  let greeted = false
  let settle = () => {}
  let copied: ((text: string) => void) | null = null

  const out = (type: number, body?: object | Uint8Array) => {
    const ch = channel
    if (!ch || (ch.readyState !== "open" && ch.readyState !== WebSocket.OPEN)) return
    const payload = body instanceof Uint8Array ? body : body ? new TextEncoder().encode(JSON.stringify(body)) : new Uint8Array()
    const m = new Uint8Array(5 + payload.length)
    m[0] = type
    new DataView(m.buffer).setUint32(1, payload.length)
    m.set(payload, 5)
    ch.send(m)
    // Peer to peer, loom doesn't see the user at work: tell it, now and then.
    if ((type === INPUT || type === ASK) && link?.via === "direct" && Date.now() - touched > 60_000) {
      touched = Date.now()
      if (link.ws.readyState === WebSocket.OPEN) link.ws.send(JSON.stringify({ type: "touch" }))
    }
  }

  // A decoder that failed is closed for good; the next starts from a keyframe.
  const makeDecoder = (): VideoDecoder =>
    new VideoDecoder({
      output: (f) => {
        if (!gone) on.frame?.(f)
        f.close()
      },
      error: () => {
        if (gone) return
        decoder = makeDecoder()
        if (config) decoder.configure(config)
        needKey = true
        out(KEYFRAME)
      },
    })
  let decoder = makeDecoder()

  const json = (b: Uint8Array) => JSON.parse(new TextDecoder().decode(b))
  const handle = (type: number, body: Uint8Array) => {
    if (type === CONFIG) {
      const c = json(body) as { codec: string; width: number; height: number }
      if (config && config.codec === c.codec && config.codedWidth === c.width && config.codedHeight === c.height) return
      config = { codec: c.codec, codedWidth: c.width, codedHeight: c.height, optimizeForLatency: true }
      if (decoder.state === "closed") decoder = makeDecoder()
      decoder.configure(config)
      needKey = true
    } else if (type === FRAME) {
      out(ACK, body.subarray(1, 9))
      const key = (body[0] & 1) === 1
      // Before the phone's desktop answers, it is the Mac's own screen.
      if (!greeted || decoder.state !== "configured" || (needKey && !key)) return
      needKey = false
      const pts = Number(new DataView(body.buffer, body.byteOffset + 1, 8).getBigInt64(0))
      decoder.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp: pts, data: body.subarray(9) }))
    } else if (type === ERROR) {
      if (greeted) on.error((json(body) as { message: string }).message)
    } else if (type === DESK) {
      const m = json(body)
      if (m.t !== "hello") return on.desk(m)
      greeted = true
      clearTimeout(hello)
      clearInterval(asking)
      localStorage.setItem(HAS_ONE + device.id, "1")
      rejoin.made()
      settle()
      on.state("connected", link?.via ?? null)
      on.desk(m)
    } else if (type === CLIPBOARD) {
      const text = (json(body) as { text: string }).text
      if (copied) return copied(text)
      if (!document.hasFocus()) return
      navigator.clipboard?.writeText(text).catch(() => {})
    } else {
      const got = on.other?.(type, body)
      if (got) out(ACK, got)
    }
  }

  const onData = (chunk: Uint8Array) => {
    let buf = chunk
    if (pending.length) {
      buf = new Uint8Array(pending.length + chunk.length)
      buf.set(pending)
      buf.set(chunk, pending.length)
    }
    let at = 0
    while (buf.length - at >= 5) {
      const n = new DataView(buf.buffer, buf.byteOffset + at + 1, 4).getUint32(0)
      if (buf.length - at - 5 < n) break
      handle(buf[at], buf.subarray(at + 5, at + 5 + n))
      at += 5 + n
    }
    pending = buf.slice(at)
  }

  const drop = (l: DeviceLink | null) => {
    l?.ws.close()
    l?.pc?.close()
  }

  const attach = (l: DeviceLink) => {
    const old = link
    link = l
    const ch = l.chan
    ch.binaryType = "arraybuffer"
    channel = ch
    pending = new Uint8Array(0)
    needKey = true
    greeted = false
    settle = () => {}
    const ready = async () => {
      out(PHONE)
      clearInterval(asking)
      asking = window.setInterval(() => channel === ch && !greeted && out(PHONE), ASK_AGAIN_MS)
      clearTimeout(hello)
      hello = window.setTimeout(() => {
        if (gone || channel !== ch || greeted) return
        if (!localStorage.getItem(HAS_ONE + device.id)) return on.old()
        // Begun again: closing a socket by hand is told late, or never on a dead line.
        channel = null
        link = null
        clearInterval(asking)
        drop(l)
        on.state("again", null)
        rejoin.lost()
      }, HELLO_MS)
      const line = await lineKind(l)
      if (gone || channel !== ch) return
      settle = () => {
        if (channel !== ch) return
        out(SETTINGS, on.size ? { line, display: "own", ...on.size() } : { line })
        out(KEYFRAME)
      }
      if (greeted) settle()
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
      clearTimeout(hello)
      clearInterval(asking)
      const reason = await goodbye(l)
      drop(l)
      if (gone || link !== l) return
      link = null
      if (reason === SWITCHED_OFF) return on.state("off", null)
      on.state("again", null)
      rejoin.lost()
    }
    ch.addEventListener("close", () => void ended())
    if (l.via === "direct") l.ws.addEventListener("close", () => void ended())
  }

  // Relayed with P2P on: a direct channel tried for in the background.
  const later = () => {
    clearTimeout(retry)
    if (gone || !p2pOn() || link?.via !== "relay") return
    retry = window.setTimeout(upgrade, RETRY_MS[Math.min(tries++, RETRY_MS.length - 1)])
  }
  const upgrade = async () => {
    if (gone || link?.via !== "relay") return
    const l = await openDevice(url, false).catch(() => null)
    if (gone || link?.via !== "relay") return drop(l)
    if (l) attach(l)
    else later()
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
    } else if (p2pOn()) online()
  })

  const connect = () => {
    within(1500, refreshP2p())
      .catch(() => {})
      .then(() => (p2pOn() ? openDevice(url) : openRelay(url)))
      .then(
        (l) => {
          if (gone || !l) return drop(l)
          attach(l)
          later()
        },
        () => {
          if (gone) return
          on.state("again", null)
          rejoin.lost()
        },
      )
  }
  const rejoin = rejoiner(device, connect, () => on.state("lost", null))
  connect()

  return {
    ask: (b) => out(ASK, b),
    input: (b) => out(INPUT, b),
    paste: (text, w) => out(PASTE, w ? { w, s: text } : { text }),
    copied: () =>
      within(2500, new Promise<string>((ok) => (copied = ok))).finally(() => (copied = null)),
    redraw: () => out(KEYFRAME),
    settle: () => settle(),
    part: () => {
      const l = link
      channel = null
      link = null
      clearTimeout(retry)
      clearTimeout(hello)
      drop(l)
    },
    again: () => {
      on.state("again", null)
      void within(10_000, forwardOn(device.id, device.port ?? 5960))
        .catch(() => {})
        .then(() => !gone && !link && connect())
    },
    close: () => {
      out(ASK, { t: "leave" })
      gone = true
      clearTimeout(retry)
      clearTimeout(hello)
      clearInterval(asking)
      rejoin.stop()
      window.removeEventListener("online", online)
      unsubscribe()
      channel = null
      // The last word gets a moment to leave.
      const l = link
      setTimeout(() => drop(l), 300)
      if (decoder.state !== "closed") decoder.close()
    },
  }
}
