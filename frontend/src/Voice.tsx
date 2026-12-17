import { AudioLines, Mic, MicOff, X } from "lucide-react"
import { useEffect, useState } from "react"
import type { useVoice } from "./voice"
import { t } from "./i18n"

type Voice = ReturnType<typeof useVoice>

/** Whether a call is under way, here or on another page. */
export function inCall(v: Voice) {
  return v.here || v.phase === "starting" || v.phase === "live" || v.phase === "ending"
}

/**
 * The call, where the composer was: a breathing circle that follows whoever
 * is talking, what is going on, and the two buttons a call needs. ChatGPT's
 * voice mode, in Loom's monochrome. A call going on with its sound on another
 * page (a phone, a tab before a reload) offers to take it here.
 */
export function VoiceCall({ v }: { v: Voice }) {
  const elapsed = useElapsed(v.phase === "live" ? v.startedAt : null)
  const speaking = v.level.speaking
  const level = speaking ? v.level.out : v.muted ? 0 : v.level.mic
  const status = !v.here
    ? v.phase === "live"
      ? t("In a call on another page")
      : t("Call ending…")
    : v.phase === "starting" || v.phase === "none"
      ? t("Connecting…")
      : v.phase === "ending"
        ? t("Ending…")
        : speaking
          ? t("Speaking")
          : v.muted
            ? t("Muted")
            : t("Listening")

  return (
    <div className="voice-call">
      <div className="voice-call-box">
        <div
          className={`voice-orb${v.phase === "live" && v.here ? " live" : ""}${speaking ? " speaking" : ""}`}
          style={{ transform: `scale(${1 + Math.min(1, level) * 0.35})` }}
          aria-hidden
        />
        <div className="voice-call-status">
          <span>{status}</span>
          {elapsed && <span className="voice-call-time">{elapsed}</span>}
        </div>
        {v.live.length > 0 && (
          <div className="voice-captions" aria-live="polite">
            {v.live.slice(-2).map((line, i) => (
              <p key={v.live.length - 2 + i} className={line.who}>
                {line.text}
              </p>
            ))}
          </div>
        )}
        {v.error && <div className="voice-call-error">{v.error}</div>}
        <div className="voice-call-actions">
          {v.here ? (
            <button
              className={`voice-btn${v.muted ? " on" : ""}`}
              onClick={() => v.setMuted(!v.muted)}
              disabled={v.phase !== "live"}
              title={v.muted ? t("Unmute") : t("Mute")}
            >
              {v.muted ? <MicOff /> : <Mic />}
            </button>
          ) : (
            v.phase === "live" && (
              <button className="voice-btn" onClick={v.rejoin} title={t("Take the call here")}>
                <AudioLines />
              </button>
            )
          )}
          <button className="voice-btn end" onClick={v.hangUp} title={t("Hang up")} disabled={v.phase === "ending"}>
            <X />
          </button>
        </div>
      </div>
    </div>
  )
}

/** An empty voice chat: one big thing to tap. */
export function VoiceHello({ v }: { v: Voice }) {
  return (
    <div className="voice-hello">
      <button className="voice-hello-btn" onClick={v.start} title={t("Start talking")}>
        <AudioLines />
      </button>
      <div className="voice-hello-text">{t("Tap to talk")}</div>
      <div className="voice-hello-sub">
        {t("A call with Antigravity. It can work while you talk; what was said lands here when you hang up.")}
      </div>
      {v.error && <div className="voice-call-error">{v.error}</div>}
    </div>
  )
}

/** In the composer, where send is while the box is empty. */
export function VoiceButton({ v, disabled }: { v: Voice; disabled?: boolean }) {
  return (
    <button className="composer-btn voice" onClick={v.start} disabled={disabled} title={t("Start talking")}>
      <AudioLines />
    </button>
  )
}

function useElapsed(since: number | null) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (since == null) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [since])
  if (since == null) return null
  const s = Math.max(0, Math.floor((now - since) / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`
}
