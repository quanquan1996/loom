import { useEffect, useRef, useState } from "react"

// A drawn keyboard for a screen in laptop mode (Screen.tsx): keys go as
// positions, as a real one's do, so the far side's own input source makes
// the text (its Pinyin too), and its shortcuts work.

type Key = { code: string; label: string; shift?: string; w?: number; mod?: boolean }

const key = (code: string, label: string, shift?: string, w?: number): Key => ({ code, label, shift, w })
const mod = (code: string, label: string, w = 1.3): Key => ({ code, label, w, mod: true })
const letters = (s: string) => [...s].map((c) => key("Key" + c.toUpperCase(), c, c.toUpperCase()))

const DIGITS = [..."1234567890"].map((d, i) => key("Digit" + d, d, "!@#$%^&*()"[i]))
// The keys a phone's width has no room for, in the digits' place while fn is on.
const MORE = [
  key("Backquote", "`", "~"),
  key("Minus", "-", "_"),
  key("Equal", "=", "+"),
  key("BracketLeft", "[", "{"),
  key("BracketRight", "]", "}"),
  key("Backslash", "\\", "|"),
  key("Semicolon", ";", ":"),
  key("Quote", "'", '"'),
  key("Home", "⇤"),
  key("End", "⇥"),
]

function rows(mac: boolean, fn: boolean): Key[][] {
  return [
    [key("Escape", "esc", undefined, 1.2), ...(fn ? MORE : DIGITS), key(fn ? "Delete" : "Backspace", fn ? "⌦" : "⌫", undefined, 1.4)],
    [key("Tab", "tab", undefined, 1.4), ...letters("qwertyuiop")],
    [key("Fn", "fn", undefined, 1.4), ...letters("asdfghjkl"), key("Enter", "⏎", undefined, 1.6)],
    [mod("ShiftLeft", "⇧", 1.6), ...letters("zxcvbnm"), key("Comma", ",", "<"), key("Period", ".", ">"), key("Slash", "/", "?")],
    [
      ...(mac
        ? [mod("ControlLeft", "⌃"), mod("AltLeft", "⌥"), mod("MetaLeft", "⌘")]
        : [mod("ControlLeft", "ctrl"), mod("MetaLeft", "⊞"), mod("AltLeft", "alt")]),
      key("Space", "", undefined, 4),
      key("ArrowLeft", "←"),
      key("ArrowUp", "↑"),
      key("ArrowDown", "↓"),
      key("ArrowRight", "→"),
    ],
  ]
}

/**
 * `onKey` is told each key as it goes down and comes up. A modifier stays
 * down from its tap until the next key has gone (or it is tapped again), as
 * a phone has no way to hold two; a key held repeats.
 */
export function ScreenKeys({ mac, onKey }: { mac: boolean; onKey: (code: string, down: boolean) => void }) {
  const [fn, setFn] = useState(false)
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
    if (code === "Fn") return setFn((v) => !v)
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

  const shifted = latched.includes("ShiftLeft")
  return (
    <div className="screen-keys" onPointerDown={down} onPointerUp={up} onPointerCancel={up} onContextMenu={(e) => e.preventDefault()}>
      {rows(mac, fn).map((row, i) => (
        <div className="screen-keys-row" key={i}>
          {row.map((k) => (
            <div
              key={k.code}
              data-code={k.code}
              data-mod={k.mod ? "1" : undefined}
              className={"screen-key" + (latched.includes(k.code) || (k.code === "Fn" && fn) ? " on" : "")}
              style={{ flexGrow: k.w ?? 1 }}
            >
              {shifted && k.shift ? k.shift : k.label}
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}
