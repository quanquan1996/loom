import type { Channel } from "phoenix"
import { useEffect, useRef, useState } from "react"
import { getSocket } from "./socket"
import { t } from "./i18n"

/**
 * A voice call in an agy session, the browser's half: the microphone goes to
 * the server as 16 kHz mono s16le, agy's voice comes back as 24 kHz and is
 * played in order; see `LoomWeb.VoiceChannel` and `Loom.Voice`.
 *
 * The channel is joined while the chat is open, so a call already going on
 * (another device, or before a reload) shows; this page's sound starts only
 * from a tap, as browsers require — `start` places the call, `rejoin` takes
 * the sound of one already live.
 */

export type Phase = "none" | "starting" | "live" | "ending" | "ended"
export type Caption = { who: "user" | "agent"; text: string }
type Server = {
  phase: Phase
  muted?: boolean
  error?: string | null
  started_at?: number
  captions?: Caption[]
  // The call so far, as agy shows it on its screen; live while it goes on.
  live?: Caption[]
}

const IN_RATE = 16000
const OUT_RATE = 24000
// Frames of this many input samples (20 ms).
const FRAME = 320

class Sound {
  ctx: AudioContext
  private stream: MediaStream | null = null
  private proc: ScriptProcessorNode | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private playing = new Set<AudioBufferSourceNode>()
  private next = 0
  private pending: number[] = []
  private pos = 0
  private out: GainNode
  // Smoothed loudness, 0..1, of each side.
  micLevel = 0
  outLevel = 0
  private outAnalyser: AnalyserNode

  constructor() {
    // In the tap's own call stack: iOS allows sound only from a gesture.
    const Ctx =
      window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    this.ctx = new Ctx()
    void this.ctx.resume()
    this.out = this.ctx.createGain()
    this.outAnalyser = this.ctx.createAnalyser()
    this.outAnalyser.fftSize = 512
    this.out.connect(this.outAnalyser)
    this.outAnalyser.connect(this.ctx.destination)
  }

  async listen(send: (pcm: ArrayBuffer) => void) {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    })
    this.source = this.ctx.createMediaStreamSource(this.stream)
    // ScriptProcessor, as the meeting's recorder: everywhere, no worklet file.
    this.proc = this.ctx.createScriptProcessor(2048, 1, 1)
    const step = this.ctx.sampleRate / IN_RATE
    this.proc.onaudioprocess = (e) => {
      const input = e.inputBuffer.getChannelData(0)
      let sum = 0
      // Linear resampling to 16 kHz, carrying the fraction across blocks.
      for (; this.pos < input.length; this.pos += step) {
        const i = Math.floor(this.pos)
        const a = input[i]
        const b = i + 1 < input.length ? input[i + 1] : a
        const v = a + (b - a) * (this.pos - i)
        this.pending.push(v)
        sum += v * v
      }
      this.pos -= input.length
      this.micLevel = this.micLevel * 0.6 + Math.min(1, Math.sqrt(sum / Math.max(1, input.length / step)) * 6) * 0.4
      while (this.pending.length >= FRAME) {
        const frame = this.pending.splice(0, FRAME)
        const pcm = new Int16Array(FRAME)
        for (let i = 0; i < FRAME; i++) pcm[i] = Math.max(-1, Math.min(1, frame[i])) * 0x7fff
        send(pcm.buffer)
      }
    }
    this.source.connect(this.proc)
    // A ScriptProcessor runs only when connected onwards; silent.
    const mute = this.ctx.createGain()
    mute.gain.value = 0
    this.proc.connect(mute)
    mute.connect(this.ctx.destination)
  }

  play(data: ArrayBuffer) {
    const pcm = new Int16Array(data)
    if (pcm.length === 0) return
    const buf = this.ctx.createBuffer(1, pcm.length, OUT_RATE)
    const ch = buf.getChannelData(0)
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000
    const node = this.ctx.createBufferSource()
    node.buffer = buf
    node.connect(this.out)
    // A little ahead after a gap, so network jitter does not stutter it.
    const now = this.ctx.currentTime
    if (this.next < now + 0.02) this.next = now + 0.08
    node.start(this.next)
    this.next += buf.duration
    this.playing.add(node)
    node.onended = () => this.playing.delete(node)
  }

  flush() {
    for (const node of this.playing) {
      try {
        node.stop()
      } catch {
        // not started yet on some browsers
      }
    }
    this.playing.clear()
    this.next = 0
  }

  speaking() {
    return this.next > this.ctx.currentTime
  }

  sample() {
    const data = new Uint8Array(this.outAnalyser.fftSize)
    this.outAnalyser.getByteTimeDomainData(data)
    let sum = 0
    for (const v of data) sum += ((v - 128) / 128) ** 2
    this.outLevel = this.outLevel * 0.6 + Math.min(1, Math.sqrt(sum / data.length) * 5) * 0.4
  }

  close() {
    this.flush()
    this.stream?.getTracks().forEach((t) => t.stop())
    this.proc?.disconnect()
    this.source?.disconnect()
    void this.ctx.close().catch(() => {})
  }
}

export function useVoice(sessionId: string, enabled: boolean) {
  const [server, setServer] = useState<Server>({ phase: "none" })
  const [error, setError] = useState<string | null>(null)
  // This page has the sound (its microphone and speaker are in the call).
  const [here, setHere] = useState(false)
  const [level, setLevel] = useState({ mic: 0, out: 0, speaking: false })
  const channel = useRef<Channel | null>(null)
  const sound = useRef<Sound | null>(null)

  useEffect(() => {
    if (!enabled) return
    const ch = getSocket().channel(`voice:${sessionId}`, {})
    channel.current = ch
    ch.on("state", (s: Server) => setServer(s))
    ch.on("live", ({ lines }: { lines: Caption[] }) => setServer((s) => ({ ...s, live: lines })))
    ch.on("audio", (data: ArrayBuffer) => sound.current?.play(data))
    ch.on("flush", () => sound.current?.flush())
    ch.join().receive("ok", (s: Server) => setServer(s))
    return () => {
      ch.leave()
      channel.current = null
      sound.current?.close()
      sound.current = null
    }
  }, [sessionId, enabled])

  // The call is over: this page lets go of the microphone.
  useEffect(() => {
    if (server.phase === "ended" || server.phase === "none") {
      sound.current?.close()
      sound.current = null
      setHere(false)
    }
  }, [server.phase])

  // Levels for the picture, while this page has the sound.
  useEffect(() => {
    if (!here) return
    let raf = 0
    const tick = () => {
      const s = sound.current
      if (s) {
        s.sample()
        setLevel({ mic: s.micLevel, out: s.outLevel, speaking: s.speaking() })
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [here])

  const takeSound = async () => {
    const s = new Sound()
    sound.current = s
    setHere(true)
    try {
      await s.listen((pcm) => channel.current?.push("mic", pcm))
    } catch (e) {
      s.close()
      sound.current = null
      setHere(false)
      throw new Error(
        (e as Error).name === "NotAllowedError"
          ? t("Microphone access was refused")
          : t("No microphone: {error}", { error: (e as Error).message }),
      )
    }
  }

  const start = () => {
    setError(null)
    const ch = channel.current
    if (!ch) return
    // Sound first, in the tap: the microphone prompt comes before agy starts.
    takeSound().then(
      () =>
        ch
          .push("start", {})
          .receive("ok", (s: Server) => setServer(s))
          .receive("error", (e: { reason?: string }) => {
            setError(e.reason ?? t("Could not start the call"))
            sound.current?.close()
            sound.current = null
            setHere(false)
          }),
      (e: Error) => setError(e.message),
    )
  }

  const rejoin = () => {
    setError(null)
    takeSound().catch((e: Error) => setError(e.message))
  }

  const hangUp = () => {
    channel.current?.push("hang_up", {})
    sound.current?.flush()
  }

  const setMuted = (muted: boolean) => {
    channel.current?.push("mute", { muted })
    setServer((s) => ({ ...s, muted }))
  }

  return {
    phase: server.phase,
    muted: server.muted ?? false,
    startedAt: server.started_at ?? null,
    live: server.live ?? [],
    error: error ?? server.error ?? null,
    here,
    level,
    start,
    rejoin,
    hangUp,
    setMuted,
    dismiss: () => {
      setError(null)
      setServer({ phase: "none" })
    },
  }
}
