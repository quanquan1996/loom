// A line to a port on one of the user's devices (`LoomWeb.ForwardSocket`):
// straight to it, peer to peer, when the two can reach each other, through
// loom otherwise. Shared by the screen pane (Screen.tsx) and the VNC pane
// (Browser.tsx), and kept apart so neither loads the other's decoder.

/** Public STUN servers, for the browser to learn its address beyond its NAT. */
const STUN = ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478", "stun:stun.miwifi.com:3478"]

/** A device's screen connection: straight to it, or relayed through loom. */
export type DeviceLink = { chan: WebSocket | RTCDataChannel; ws: WebSocket; pc?: RTCPeerConnection; via: "direct" | "relay" }

export function within<T>(ms: number, p: Promise<T>): Promise<T> {
  return Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error("timed out")), ms))])
}

/**
 * Open a device's forwarded port, peer to peer when the browser and the device
 * can reach each other (`LoomWeb.ForwardSocket`, "Peer to peer"): the
 * WebSocket carries the WebRTC offer and answer, then stays open beside the
 * data channel so switching forwarding off still ends it. When no channel
 * opens in a few seconds, the same WebSocket carries the screen instead — or,
 * for a retry while relayed already (`fallback` false), it closes and null.
 */
export async function openDevice(url: string, fallback = true): Promise<DeviceLink | null> {
  const ws = new WebSocket(url + "&rtc=1")
  ws.binaryType = "arraybuffer"
  // Registered before noVNC's onmessage, so a late handshake message never reaches it.
  const texts: ((m: { type: string; sdp?: string; message?: string }) => void)[] = []
  ws.addEventListener("message", (e) => {
    if (typeof e.data !== "string") return
    e.stopImmediatePropagation()
    try {
      const m = JSON.parse(e.data)
      texts.forEach((f) => f(m))
    } catch {}
  })
  await new Promise<void>((ok, no) => {
    ws.addEventListener("open", () => ok(), { once: true })
    ws.addEventListener("close", () => no(new Error("closed")), { once: true })
  })
  if (typeof RTCPeerConnection === "undefined") {
    if (!fallback) return ws.close(), null
    ws.send(JSON.stringify({ type: "fallback" }))
    return { chan: ws, ws, via: "relay" }
  }
  const pc = new RTCPeerConnection({ iceServers: [{ urls: STUN }] })
  try {
    const dc = pc.createDataChannel("vnc", { ordered: true })
    dc.binaryType = "arraybuffer"
    const opened = new Promise<void>((ok, no) => {
      dc.addEventListener("open", () => ok(), { once: true })
      dc.addEventListener("close", () => no(new Error("closed")), { once: true })
    })
    await pc.setLocalDescription(await pc.createOffer())
    // Gathering ends when every STUN server answered, or gave up on; a slow
    // or blocked one shouldn't hold the screen back for more than the cap.
    // Not done at the first public address: a network that leaves by
    // different routes for different destinations (an office sending China
    // one way and the rest of the world another) has a public address per
    // route, and the one the device can answer may come second, a second
    // later. Without it the attempt can't succeed.
    await within(
      1500,
      new Promise<void>((ok) => {
        if (pc.iceGatheringState === "complete") ok()
        pc.addEventListener("icegatheringstatechange", () => pc.iceGatheringState === "complete" && ok())
      }),
    ).catch(() => {})
    const answer = new Promise<string>((ok, no) =>
      texts.push((m) => (m.type === "answer" && m.sdp ? ok(m.sdp) : m.type === "error" && no(new Error(m.message)))),
    )
    ws.send(JSON.stringify({ type: "offer", sdp: JSON.stringify(pc.localDescription) }))
    await pc.setRemoteDescription(JSON.parse(await within(6000, answer)))
    // A first try gives up soon, the screen relayed meanwhile; a retry, while
    // the relay already shows it, waits longer: guessed ports (rtc.go) take a
    // few seconds of checks to find the one that answers.
    await within(fallback ? 5000 : 12_000, opened)
    return { chan: dc, ws, pc, via: "direct" }
  } catch {
    pc.close()
    if (!fallback) return ws.close(), null
    if (ws.readyState !== WebSocket.OPEN) throw new Error("closed")
    ws.send(JSON.stringify({ type: "fallback" }))
    return { chan: ws, ws, via: "relay" }
  }
}

// While relayed, how long until trying for a direct channel again: the network
// may change under a phone (Wi-Fi to 5G), so keep trying, ever less often.
export const RETRY_MS = [3_000, 15_000, 30_000, 60_000, 120_000, 300_000]

/**
 * What kind of line a link is, for a screen to set its picture by (see
 * loom-mac-screen's Wire.swift): "narrow" through loom, "lan" straight to a
 * device on this network, "wan" straight across the internet. Told by the
 * far end's address on the pair ICE chose: a private one is this network.
 */
export type LineKind = "lan" | "wan" | "narrow"

export async function lineKind(link: DeviceLink): Promise<LineKind> {
  if (link.via !== "direct" || !link.pc) return "narrow"
  try {
    const stats = await link.pc.getStats()
    let pair: { remoteCandidateId?: string } | undefined
    stats.forEach((r) => {
      if (r.type === "transport" && r.selectedCandidatePairId) pair = stats.get(r.selectedCandidatePairId)
    })
    // Firefox has no transport report, only the pair marked selected.
    if (!pair) stats.forEach((r) => r.type === "candidate-pair" && (r.selected || (r.nominated && r.state === "succeeded")) && (pair = r))
    const remote = pair?.remoteCandidateId ? stats.get(pair.remoteCandidateId) : undefined
    const address: string = remote?.address ?? remote?.ip ?? ""
    return isPrivate(address) ? "lan" : "wan"
  } catch {
    return "wan"
  }
}

function isPrivate(a: string): boolean {
  if (a.endsWith(".local")) return true
  if (/^(10\.|192\.168\.|169\.254\.|127\.)/.test(a)) return true
  const m = /^172\.(\d+)\./.exec(a)
  if (m && +m[1] >= 16 && +m[1] <= 31) return true
  return /^(fe80|f[cd][0-9a-f]{2}):/i.test(a)
}
