import { useEffect, useRef, useState } from "react"

// A drawn keyboard for a screen in laptop mode (Screen.tsx): keys go as
// positions, as a real one's do, so the far side's own input source makes
// the text (its Pinyin too), and its shortcuts work.

type Key = { code: string; label: string; shift?: string; w?: number; mod?: boolean; small?: boolean }
// Two half-height keys in one key's place (the arrows' inverted T), the upper one perhaps absent.
type Cell = Key | { stack: [Key | null, Key] }

const key = (code: string, label: string, shift?: string, w?: number): Key => ({ code, label, shift, w })
const mod = (code: string, label: string, w = 1): Key => ({ code, label, w, mod: true })
const letters = (s: string) => [...s].map((c) => key("Key" + c.toUpperCase(), c, c.toUpperCase()))
const small = (k: Key): Key => ({ ...k, small: true })

const DIGITS = [..."1234567890"].map((d, i) => key("Digit" + d, d, "!@#$%^&*()"[i]))
const FUNCTIONS = Array.from({ length: 12 }, (_, i) => small(key("F" + (i + 1), "F" + (i + 1))))

// A MacBook's keyboard, key for key (its legends as glyphs, as on the
// international ones: a phone's width has no room for words). A PC's differs
// in the bottom row.
function rows(mac: boolean): Cell[][] {
  return [
    [small(key("Escape", "esc", undefined, 1.5)), ...FUNCTIONS],
    [key("Backquote", "`", "~"), ...DIGITS, key("Minus", "-", "_"), key("Equal", "=", "+"), key("Backspace", "⌫", undefined, 1.5)],
    [key("Tab", "⇥", undefined, 1.5), ...letters("qwertyuiop"), key("BracketLeft", "[", "{"), key("BracketRight", "]", "}"), key("Backslash", "\\", "|")],
    [key("CapsLock", "⇪", undefined, 1.75), ...letters("asdfghjkl"), key("Semicolon", ";", ":"), key("Quote", "'", '"'), key("Enter", "⏎", undefined, 1.75)],
    [mod("ShiftLeft", "⇧", 2.25), ...letters("zxcvbnm"), key("Comma", ",", "<"), key("Period", ".", ">"), key("Slash", "/", "?"), mod("ShiftRight", "⇧", 2.25)],
    [
      ...(mac
        ? [mod("Fn", "fn"), mod("ControlLeft", "⌃"), mod("AltLeft", "⌥"), mod("MetaLeft", "⌘", 1.25)]
        : [mod("ControlLeft", "ctrl", 1.25), mod("MetaLeft", "⊞"), mod("AltLeft", "alt", 1.25)]),
      key("Space", "", undefined, mac ? 5 : 5.75),
      ...(mac ? [mod("MetaRight", "⌘", 1.25), mod("AltRight", "⌥")] : [mod("AltRight", "alt", 1.25), mod("ControlRight", "ctrl", 1.25)]),
      { stack: [null, key("ArrowLeft", "◀")] },
      { stack: [key("ArrowUp", "▲"), key("ArrowDown", "▼")] },
      { stack: [null, key("ArrowRight", "▶")] },
    ],
  ]
}

/**
 * `onKey` is told each key as it goes down and comes up. A modifier stays
 * down from its tap until the next key has gone (or it is tapped again), as
 * a phone has no way to hold two; a key held repeats.
 */
export function ScreenKeys({ mac, onKey }: { mac: boolean; onKey: (code: string, down: boolean) => void }) {
  const [latched, setLatched] = useState<string[]>([])
  const mods = useRef<string[]>([])
  const held = useRef(new Map<number, { code: string; el: HTMLElement; timer: number; every?: number }>())
  const send = useRef(onKey)
  send.current = onKey

  const latch = (next: string[]) => {
    mods.current = next
    setLatched(next)
  }

  useEffect(() => {
    const all = held.current
    return () => {
      for (const h of all.values()) {
        clearTimeout(h.timer)
        clearInterval(h.every)
        send.current(h.code, false)
      }
      for (const m of mods.current) send.current(m, false)
    }
  }, [])

  const down = (e: React.PointerEvent) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-code]")
    if (!el) return
    e.preventDefault()
    const code = el.dataset.code!
    if (el.dataset.mod) {
      const on = mods.current.includes(code)
      send.current(code, !on)
      return latch(on ? mods.current.filter((m) => m !== code) : [...mods.current, code])
    }
    el.setPointerCapture(e.pointerId)
    el.classList.add("down")
    send.current(code, true)
    const h: { code: string; el: HTMLElement; timer: number; every?: number } = {
      code,
      el,
      timer: window.setTimeout(() => (h.every = window.setInterval(() => send.current(code, true), 60)), 400),
    }
    held.current.set(e.pointerId, h)
  }
  const up = (e: React.PointerEvent) => {
    const h = held.current.get(e.pointerId)
    if (!h) return
    held.current.delete(e.pointerId)
    clearTimeout(h.timer)
    clearInterval(h.every)
    h.el.classList.remove("down")
    send.current(h.code, false)
    if (mods.current.length) {
      for (const m of mods.current) send.current(m, false)
      latch([])
    }
  }

  const shifted = latched.includes("ShiftLeft") || latched.includes("ShiftRight")
  const cap = (k: Key, half = false) => (
    <div
      key={k.code}
      data-code={k.code}
      data-mod={k.mod ? "1" : undefined}
      className={"screen-key" + (latched.includes(k.code) ? " on" : "") + (half ? " half" : "") + (k.small || k.label.length > 1 ? " small" : "")}
      style={half ? undefined : { flexGrow: k.w ?? 1 }}
    >
      {shifted && k.shift ? k.shift : k.label}
    </div>
  )
  return (
    <div className="screen-keys" onPointerDown={down} onPointerUp={up} onPointerCancel={up} onContextMenu={(e) => e.preventDefault()}>
      {rows(mac).map((row, i) => (
        <div className="screen-keys-row" key={i}>
          {row.map((c, n) =>
            "stack" in c ? (
              <div className="screen-key-stack" key={n}>
                {c.stack[0] ? cap(c.stack[0], true) : <div className="screen-key-gap" />}
                {cap(c.stack[1], true)}
              </div>
            ) : (
              cap(c)
            ),
          )}
        </div>
      ))}
    </div>
  )
}
