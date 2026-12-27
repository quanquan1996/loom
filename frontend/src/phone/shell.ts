// A phone's desktop for a Mac or a Windows PC (said "the Mac" below): the home screen, the app library, search, the
// switcher and the windows between them, drawn and moved here, so nothing of
// it waits for the network. Only what is inside a window is the Mac's: a
// picture of the app's real window, and touches sent back to it.
//
// Plain DOM in a shadow root, not React: everything that moves follows a
// finger or a spring, frame by frame. PhoneDesk.tsx owns it and the line.

import css from "./shell.css?inline"
import wall from "./wall.jpg"
import { lang, t } from "../i18n"

export type App = { id: string; name: string; rev: string; kind: string; running: boolean }
export type Shown = { id: string; title: string; window: number; windows: { id: number; title: string }[]; width: number; height: number }

/** Whether what a finger is on is a place to type in, and which part of the window that is (0…1). */
export type Field = { n: number; on?: boolean; at?: [number, number, number, number] }

/** What the shell asks of the line to the Mac. */
export type Host = {
  /** To the Mac's phone desktop (Desk.swift). */
  ask: (body: object) => void
  key: (code: string, down: boolean) => void
  text: (s: string) => void
  /** This phone's clipboard onto the Mac's, then its paste key. */
  paste: () => void
  /** Its copy (or cut) key, and what that copies onto this phone's clipboard too. */
  copy: (cut: boolean) => void
  /** A whole picture, now. */
  redraw: () => void
  /** The Mac's own desktop instead, in the usual pane. */
  desktop: () => void
  /** The same, for good: the phone's view given up for the computer's. */
  computer: () => void
  exit: () => void
}

export type Os = "mac" | "windows"

const W = 393
const APPLE_TOUCH = /iP(hone|ad|od)/.test(navigator.userAgent) || (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1)
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
const lerp = (a: number, b: number, k: number) => a + (b - a) * k
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!)
const line = (d: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`
// Lucide's, as in the rest of Loom.
const ICON = {
  search: line('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.9-3.9"/>'),
  back: line('<path d="m15 6-6 6 6 6"/>'),
  minus: line('<path d="M6 12h12"/>'),
  home: line('<path d="M4 11 12 4l8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z"/>'),
  keys: line('<rect x="2.500" y="6" width="19" height="12.500" rx="2.500"/><path d="M6.500 10h.01M10.200 10h.01M13.900 10h.01M17.500 10h.01M8 14.500h8"/>'),
  cut: line('<path d="M9 9V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3z"/>'),
  cards: line('<rect x="8" y="4" width="12" height="15" rx="2.500"/><path d="M4.500 7v11a3 3 0 0 0 3 3H15"/>'),
  desk: line('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>'),
}

// The Mac's own desktop, among the apps.
const DESK = "loom:desk"
const WIDGETS = { mac: 4, cal: 4 } as const
type Item = string // an app's id, or "w:mac" / "w:cal"
type Layout = { pages: Item[][]; dock: Item[] }
const cells = (x: Item) => (x.startsWith("w:") ? WIDGETS[x.slice(2) as keyof typeof WIDGETS] : 1)

const DOCK = ["com.tencent.xinWeChat", "com.google.Chrome", "com.tencent.QQMusicMac", "com.apple.finder", "com.apple.Safari", "com.apple.mail"]
// Windows has many ids for one app: by its name there, or an id that is always the same.
const WIN_DOCK = [/^(微信|WeChat)$/, /^(Google Chrome)$/, /^QQ音乐$/, /^Microsoft\.Windows\.Explorer$/, /^MSEdge$/]
const WIN_FIRST = [
  /^Microsoft\.Windows\.Explorer$/, /^MSEdge$/, /^QQ$/, /^(WPS Office|Word)$/, /^(飞书|Feishu|Lark)$/, /^(腾讯会议|VooV Meeting)$/, /^(百度网盘)$/, /^Steam$/, /^Microsoft\.WindowsNotepad_/, /^Microsoft\.WindowsCalculator_/,
  /^windows\.immersivecontrolpanel_/, /^Microsoft\.WindowsTerminal_/, /^(任务管理器|Task Manager)$/, /^Microsoft\.WindowsStore_/, /^Microsoft\.ScreenSketch_/,
]
const WIN_KINDS: [string, RegExp][] = [
  ["Apps", /^app$/],
  ["Games", /^game$/],
  ["System tools", /./],
]
const FIRST = [
  "com.apple.Safari", "com.apple.Photos", "com.apple.Notes", "com.apple.reminders", "com.apple.iCal", "com.apple.Maps", "com.apple.Music",
  "com.apple.systempreferences", "com.apple.AppStore", "com.apple.MobileSMS", "com.apple.FaceTime", "com.apple.calculator", "com.apple.TextEdit",
  "com.apple.Terminal", "com.apple.ActivityMonitor",
]
const KINDS: [string, RegExp][] = [
  ["Social", /social/],
  ["Productivity", /productivity|business|finance|reference/],
  ["Entertainment", /music|video|entertainment|game|books|news|photo|graphics/],
  ["Utilities", /utilities|developer|travel|weather|^$/],
  ["Other", /./],
]

// A spring a value rides on; all of them on one clock.
const live = new Set<Spring>()
let last = 0
class Spring {
  v: number
  to_: number
  vel = 0
  k: number
  c: number
  cb: (v: number) => void
  end: (() => void) | null = null
  constructor(v: number, cb: (v: number) => void, k = 300, c = 30) {
    this.v = this.to_ = v
    this.cb = cb
    this.k = k
    this.c = c
  }
  set(v: number) {
    this.v = this.to_ = v
    this.vel = 0
    this.end = null
    live.delete(this)
    this.cb(v)
  }
  to(v: number, o: { vel?: number; k?: number; c?: number; end?: (() => void) | null } = {}) {
    this.to_ = v
    if (o.vel != null) this.vel = o.vel
    if (o.k) this.k = o.k
    if (o.c) this.c = o.c
    this.end = o.end ?? null
    if (!live.size) {
      last = performance.now()
      requestAnimationFrame(tick)
    }
    live.add(this)
  }
}
function tick(now: number) {
  const dt = clamp((now - last) / 1000, 0, 0.05)
  last = now
  const n = Math.max(1, Math.ceil(dt / 0.004))
  for (const s of [...live]) {
    for (let i = 0; i < n; i++) {
      s.vel += (-s.k * (s.v - s.to_) - s.c * s.vel) * (dt / n)
      s.v += s.vel * (dt / n)
    }
    if (Math.abs(s.v - s.to_) < 0.0015 * Math.max(1, Math.abs(s.to_)) && Math.abs(s.vel) < 0.02 * Math.max(1, Math.abs(s.to_))) {
      s.v = s.to_
      s.vel = 0
      live.delete(s)
      s.cb(s.v)
      const e = s.end
      s.end = null
      e?.()
    } else s.cb(s.v)
  }
  if (live.size) requestAnimationFrame(tick)
}

type Pt = { x: number; y: number }
type Rect = Pt & { w: number; h: number }
type Axis = "x" | "y"
type Drag<C> = {
  start?: (a: Pt, e: PointerEvent) => C | false
  axis?: (ax: Axis, c: C) => boolean | void
  move?: (dx: number, dy: number, c: C, ax: Axis, p: Pt) => void
  end?: (dx: number, dy: number, vx: number, vy: number, c: C, ax: Axis) => void
  tap?: (p: Pt, on: HTMLElement, c: C) => void
}

const KEY = "loom_phone_desk_"

export class Shell {
  private root: ShadowRoot
  private host: Host
  private name: string
  private key: string
  private win: boolean
  private el: HTMLElement
  private S = 1
  private H = 852
  private apps = new Map<string, App>()
  private icons = new Map<string, string>()
  private L: Layout | null = null
  private link = ""
  private page = 0
  private edit = false
  private nodes = new Map<Item, HTMLElement & { h?: string }>()
  private wins = new Map<string, Win>()
  private cur: Win | null = null
  private recents: string[] = []
  private switching = false
  private z = 1
  private hidden: HTMLElement | null = null
  private paging = 0
  /** The keyboard's top, in CSS pixels, while it is up. */
  private kb: number | null = null
  private mods = new Set<string>()
  /** What the last tap was on, until its click has come. */
  private tapped: HTMLElement | null = null
  private gone = new AbortController()

  constructor(at: HTMLElement, name: string, id: string, os: Os, host: Host) {
    this.win = os === "windows"
    this.host = host
    this.name = name
    this.key = KEY + id
    this.root = at.shadowRoot ?? at.attachShadow({ mode: "open" })
    this.root.innerHTML = `<style>${css}</style><div id="screen">
      <div class="wall" style="background-image:url(${wall})"></div>
      <div id="home"><div id="pages"></div><button id="pill" class="glass"></button><div id="dock" class="glass"></div>
        <button id="back" class="glass">${ICON.back}Loom</button><button id="mode" class="glass" title="${t("As a computer")}">${ICON.desk}</button><button id="done" class="glass">${t("Done")}</button></div>
      <div id="veil"></div><div id="search" hidden></div><div id="sw" hidden></div><div id="wins"></div>
      <div id="keys" hidden></div><textarea id="type" autocapitalize="off" autocorrect="off" autocomplete="off" spellcheck="false"></textarea>
      <div id="call" hidden></div><div id="shade" hidden></div><div id="sheet" hidden></div></div>`
    this.el = this.$("#screen")
    this.el.classList.toggle("win-icons", this.win)
    try {
      const saved = JSON.parse(localStorage.getItem(this.key) ?? "null") as { layout?: Layout } | null
      this.L = saved?.layout ?? null
    } catch {
      // Laid out afresh.
    }
    this.measure()
    this.wire()
  }

  destroy() {
    this.gone.abort()
    for (const w of this.wins.values()) w.stop()
    live.clear()
    this.root.innerHTML = ""
  }

  private $<T extends HTMLElement = HTMLElement>(q: string, r: ParentNode = this.root) {
    return r.querySelector<T>(q)!
  }

  // ---- metrics

  private measure() {
    const r = this.el.getBoundingClientRect()
    this.S = r.width / W || 1
    this.H = r.height / this.S || 852
    this.el.style.setProperty("--u", this.S * 10 + "px")
    const top = parseFloat(getComputedStyle(this.$(".page") ?? this.el).paddingTop) / this.S || 46
    this.el.style.setProperty("--row", clamp((this.H - top - 176) / 6, 74, 97) * this.S + "px")
  }

  /** What a window is shown in, in CSS pixels: its share of the Mac's display is made to this shape. */
  view(): { width: number; height: number } {
    const probe = document.createElement("div")
    probe.className = "box"
    this.el.append(probe)
    const r = { width: probe.clientWidth, height: probe.clientHeight }
    probe.remove()
    return r
  }

  resize() {
    if (this.kb !== null) return
    this.measure()
    this.cur?.put(this.full())
    this.cur?.layout()
    this.px.set(-this.page * W)
  }

  private pt(e: { clientX: number; clientY: number }): Pt {
    const r = this.el.getBoundingClientRect()
    return { x: (e.clientX - r.left) / this.S, y: (e.clientY - r.top) / this.S }
  }

  private rect(el: Element): Rect {
    const r = el.getBoundingClientRect()
    const s = this.el.getBoundingClientRect()
    return { x: (r.left - s.left) / this.S, y: (r.top - s.top) / this.S, w: r.width / this.S, h: r.height / this.S }
  }

  private drag<C extends object>(el: HTMLElement, h: Drag<C>) {
    let dragged = false
    el.addEventListener("pointerdown", (e) => {
      if (e.button || !e.isPrimary) return
      const a = this.pt(e)
      // Heard at the window later on, where the shadow root hides what was touched.
      const on = e.target as HTMLElement
      const ctx = (h.start?.(a, e) ?? ({} as C)) as C | false
      if (ctx === false) return
      let trail = [{ ...a, t: e.timeStamp }]
      let axis: Axis | null = null
      const move = (e: PointerEvent) => {
        if (!e.isPrimary) return
        const p = this.pt(e)
        const dx = p.x - a.x
        const dy = p.y - a.y
        if (!axis && Math.hypot(dx, dy) > 7) {
          axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y"
          if (h.axis?.(axis, ctx) === false) return off()
          try {
            el.setPointerCapture(e.pointerId)
          } catch {
            // Up already.
          }
        }
        trail.push({ ...p, t: e.timeStamp })
        if (trail.length > 6) trail = trail.slice(1)
        if (axis) h.move?.(dx, dy, ctx, axis, p)
      }
      const up = (e: PointerEvent) => {
        if (!e.isPrimary) return
        off()
        const p = e.type === "pointercancel" ? trail[trail.length - 1] : this.pt(e)
        if (!axis) return e.type === "pointercancel" ? undefined : ((this.tapped = on), h.tap?.(p, on, ctx))
        const q = trail.find((l) => e.timeStamp - l.t < 110) ?? trail[trail.length - 1]
        const dt = Math.max(8, e.timeStamp - q.t) / 1000
        dragged = true
        setTimeout(() => (dragged = false), 0)
        h.end?.(p.x - a.x, p.y - a.y, (p.x - q.x) / dt, (p.y - q.y) / dt, ctx, axis)
      }
      const off = () => {
        removeEventListener("pointermove", move)
        removeEventListener("pointerup", up)
        removeEventListener("pointercancel", up)
      }
      const signal = this.gone.signal
      addEventListener("pointermove", move, { signal })
      addEventListener("pointerup", up, { signal })
      addEventListener("pointercancel", up, { signal })
    })
    el.addEventListener("click", (e) => dragged && (e.stopPropagation(), e.preventDefault()), true)
  }

  // ---- what the Mac says

  setApps(list: App[]) {
    this.apps = new Map([[DESK, { id: DESK, name: this.win ? t("PC's desktop") : t("Mac's desktop"), rev: "", kind: "", running: false }], ...list.map((a) => [a.id, a] as const)])
    const has = (id: string) => this.apps.has(id)
    if (!this.L) {
      const known = (ids: string[], names: RegExp[]) => (this.win ? names.flatMap((r) => list.find((a) => r.test(a.id) || r.test(a.name))?.id ?? []) : ids)
      const first = known(FIRST, WIN_FIRST)
      const dock = known(DOCK, WIN_DOCK).filter(has).slice(0, 4)
      const others = list.filter((a) => a.running && !first.includes(a.id)).map((a) => a.id)
      const rest = [...others, ...first].filter((id) => has(id) && !dock.includes(id))
      this.L = { pages: [["w:mac", "w:cal", DESK, ...rest.slice(0, 15)]], dock }
    } else {
      // What was uninstalled leaves; what is new is in the library.
      const keep = (x: Item) => x.startsWith("w:") || has(x)
      this.L = { pages: this.L.pages.map((p) => p.filter(keep)), dock: this.L.dock.filter(keep) }
    }
    this.render()
  }

  setIcon(id: string, url: string) {
    this.icons.set(id, url)
    this.root.querySelectorAll<HTMLElement>(`.ic[data-i="${CSS.escape(id)}"]`).forEach((e) => (e.outerHTML = this.icon(id)))
    for (const n of this.nodes.values()) n.h = undefined // Drawn again at the next render.
  }

  /** How the line is, for the widget. */
  setLink(s: string) {
    if (s === this.link) return
    this.link = s
    if (this.L) this.render()
  }

  shown(m: Shown) {
    const w = this.wins.get(m.id)
    if (!w) return
    w.show(m)
    if (w === this.cur) this.host.redraw()
  }

  closed(id: string) {
    const w = this.wins.get(id)
    if (!w) return
    if (this.cur === w) this.goHome({ x: 0, y: 0 }, true)
    this.recents = this.recents.filter((i) => i !== id)
    setTimeout(() => {
      if (this.cur === w) return
      w.el.remove()
      this.wins.delete(id)
    }, 700)
  }

  failed(id: string, why?: string) {
    this.wins.get(id)?.fail(why === "locked" ? t("The PC is locked: unlock it from its desktop first.") : t("Couldn't open a window of this app."))
  }

  /** A connection made again: the Mac may have put the window back. */
  rejoined() {
    if (this.cur) this.host.ask({ t: "open", id: this.cur.id })
  }

  /** What is on the home screen, first in line for its icons. */
  pinned(id: string) {
    return !!this.find(id)
  }

  frame(f: VideoFrame) {
    this.cur?.draw(f)
  }

  /** The keyboard came up with its top here (CSS pixels from the page's top), or went. */
  keyboard(top: number | null) {
    if (top === this.kb) return
    this.kb = top
    if (top === null) this.callout(null)
    this.el.classList.toggle("keysup", top !== null)
    const bar = this.$("#keys")
    bar.hidden = top === null || !this.cur
    if (top !== null) bar.style.top = top - 46 + "px"
    else {
      this.release()
      this.$("#type").blur()
    }
    this.cur?.layout()
  }

  // ---- typing

  field(m: Field) {
    this.cur?.said(m)
  }

  /** After a tap: whether typing goes anywhere now, and whether the tap was on that. */
  typing(on: boolean, here: boolean) {
    if (on) return here ? this.cur?.late() : undefined
    // As on a phone: what was tapped is no field, and the keyboard goes.
    if (this.kb !== null) this.$("#type").blur()
  }

  /** Whether the keys go to the window now. */
  get up() {
    return this.root.activeElement?.id === "type"
  }

  /** The keyboard, from within a click: Safari brings it up for nothing less. */
  raise() {
    const f = this.$("#type")
    // Focused with no keyboard (it was refused then), focusing again would do nothing.
    if (this.up && this.kb === null) f.blur()
    f.focus({ preventScroll: true })
  }

  /** The Mac said too late that a field was tapped, and the keyboard needs one more tap. */
  hint(w: HTMLElement) {
    // Elsewhere than on iOS the tap still counts for a while.
    if (!APPLE_TOUCH && navigator.userActivation?.isActive) return this.raise()
    const b = w.querySelector<HTMLElement>('[data-b="keys"]')
    b?.animate([{ transform: "none" }, { transform: "scale(1.25)", color: "#fff" }, { transform: "none" }], { duration: 420, iterations: 3 })
  }

  /** The small menu over a field, at `p` (CSS pixels), for the caret or for what is selected; null: away with it. */
  callout(p: Pt | null, what: "caret" | "selection" = "caret", spot?: Pt) {
    const c = this.$("#call")
    c.hidden = !p
    if (!p) return
    const cmd = this.win ? "ControlLeft" : "MetaLeft"
    const all: [string, () => void][] =
      what === "caret"
        ? [
            [
              t("Select"),
              () => {
                if (spot) for (const n of [1, 2]) this.host.ask({ t: "tap", ...spot, b: 0, n })
                this.callout(p, "selection")
              },
            ],
            [
              t("Select all"),
              () => {
                for (const d of [true, false]) for (const k of d ? [cmd, "KeyA"] : ["KeyA", cmd]) this.host.key(k, d)
                this.callout(p, "selection")
              },
            ],
            [t("Paste"), () => this.host.paste()],
          ]
        : [
            [t("Cut"), () => this.host.copy(true)],
            [t("Copy"), () => this.host.copy(false)],
            [t("Paste"), () => this.host.paste()],
          ]
    c.replaceChildren(
      ...all.map(([name, run]) => {
        const b = document.createElement("button")
        b.textContent = name
        b.onclick = () => {
          c.hidden = true
          run()
          if (!this.up) this.raise()
        }
        return b
      }),
    )
    const s = this.el.getBoundingClientRect()
    const above = p.y - s.top - 46 - c.offsetHeight
    c.style.left = clamp(p.x - s.left - c.offsetWidth / 2, 8, s.width - c.offsetWidth - 8) + "px"
    c.style.top = (above > 50 ? above : p.y - s.top + 34) + "px"
  }

  // ---- the home screen

  private icon(id: string): string {
    const i = `data-i="${esc(id)}"`
    if (id === DESK) return `<div class="ic desk" ${i}>${ICON.desk}</div>`
    const url = this.icons.get(id)
    return url ? `<div class="ic" ${i}><img src="${url}" alt="" draggable="false"></div>` : `<div class="ic no" ${i}>${esc((this.apps.get(id)?.name ?? "?").slice(0, 1))}</div>`
  }

  private label(id: string) {
    return esc(this.apps.get(id)?.name ?? "")
  }

  private widget(x: Item): string {
    if (x === "w:mac")
{
      const open = [...this.apps.values()].filter((a) => a.running)
      return `<div class="wd glass"><b>${esc(this.name)}</b>${esc(this.link || t("connecting…"))} · ${t("{n} apps open", { n: open.length })}<div class="run">${open.slice(0, 8).map((a) => this.icon(a.id)).join("")}</div></div><span class="lb">${this.win ? "Windows" : "Mac"}</span>`
    }
    const d = new Date()
    const loc = lang === "zh" ? "zh-CN" : "en"
    const first = new Date(d.getFullYear(), d.getMonth(), 1).getDay()
    const n = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
    const days = Array.from({ length: 7 }, (_, i) => `<span>${new Date(2023, 0, 1 + i).toLocaleDateString(loc, { weekday: "narrow" })}</span>`).join("")
    const month = "<i></i>".repeat(first) + Array.from({ length: n }, (_, i) => `<span class="${i + 1 === d.getDate() ? "t" : ""}">${i + 1}</span>`).join("")
    return `<div class="wd cal"><b>${d.toLocaleDateString(loc, { month: "long" })}</b><div class="mo">${days}${month}</div></div><span class="lb">${t("Calendar")}</span>`
  }

  private node(x: Item) {
    let n = this.nodes.get(x)
    if (!n) this.nodes.set(x, (n = document.createElement("div")))
    n.dataset.x = x
    n.className = "it" + (x.startsWith("w:") ? " w2" : "") + (n.classList.contains("drag") ? " drag" : "")
    const h = x.startsWith("w:") ? this.widget(x) : this.icon(x) + `<span class="lb">${this.label(x)}</span>`
    if (n.h !== h) {
      n.h = h
      n.innerHTML = `<div class="in">${h}</div><span class="rmv">${ICON.minus}</span>`
    }
    return n
  }

  private render(flip = false) {
    const L = this.L
    if (!L) return
    const old = flip ? new Map([...this.nodes].filter(([, n]) => n.isConnected).map(([k, n]) => [k, this.rect(n)])) : null
    const pages = this.$("#pages")
    while (pages.children.length < L.pages.length + 1) pages.prepend(Object.assign(document.createElement("div"), { className: "page" }))
    while (pages.children.length > L.pages.length + 1) pages.children[0].remove()
    const used = new Set<Item>()
    const fill = (p: Element, xs: Item[]) => {
      xs.forEach((x, i) => {
        used.add(x)
        const n = this.node(x)
        if (p.children[i] !== n) p.insertBefore(n, p.children[i] ?? null)
      })
      while (p.children.length > xs.length) p.lastChild!.remove()
    }
    L.pages.forEach((xs, i) => fill(pages.children[i], xs))
    fill(this.$("#dock"), L.dock)
    for (const [k, n] of this.nodes) if (!used.has(k)) (n.remove(), this.nodes.delete(k))
    this.library(pages.lastElementChild as HTMLElement)
    if (old)
      for (const [k, n] of this.nodes) {
        const a = old.get(k)
        if (!a || n.classList.contains("drag")) continue
        const b = this.rect(n)
        const dx = (a.x - b.x) * this.S
        const dy = (a.y - b.y) * this.S
        if (Math.abs(dx) + Math.abs(dy) > 1) n.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: "none" }], { duration: 320, easing: "cubic-bezier(.2,.9,.25,1)" })
      }
    this.pill()
  }

  private library(el: HTMLElement) {
    el.className = "page lib"
    const left = [...this.apps.values()]
    // A Start menu comes in no order of its own, and is long.
    const odd = (a: App) => Number(!/^\p{L}/u.test(a.name))
    if (this.win) left.sort((a, b) => odd(a) - odd(b) || a.name.localeCompare(b.name, lang === "zh" ? "zh-CN" : "en"))
    const groups = (this.win ? WIN_KINDS : KINDS).map(([name, re]) => {
      const mine = left.filter((a) => re.test(a.kind))
      for (const a of mine) left.splice(left.indexOf(a), 1)
      return mine.length ? `<h3>${t(name)}</h3><div class="libg">${mine.map((a) => `<div class="it" data-app="${esc(a.id)}"><div class="in">${this.icon(a.id)}<span class="lb">${esc(a.name)}</span></div></div>`).join("")}</div>` : ""
    })
    const html = `<button class="libs glass" data-search>${ICON.search}${t("Search all apps")}</button>${groups.join("")}`
    if (el.dataset.h !== String(html.length) + this.icons.size) {
      el.dataset.h = String(html.length) + this.icons.size
      el.innerHTML = html
    }
  }

  private pill() {
    const n = (this.L?.pages.length ?? 0) + 1
    this.$("#pill").innerHTML = this.edit || this.paging ? Array.from({ length: n }, (_, i) => `<i class="${i === this.page ? "on" : ""}"></i>`).join("") : `${ICON.search}${t("Search")}`
  }

  private px = new Spring(
    0,
    (v) => {
      this.$("#pages").style.transform = `translateX(${v * this.S}px)`
      // The library has the whole height: the dock makes way.
      const k = clamp(1 - (v + W * (this.L?.pages.length ?? 1)) / W, 0, 1)
      this.$("#dock").style.transform = `translateY(${k * 160 * this.S}px)`
      this.$("#pill").style.transform = `translate(-50%,${k * 200 * this.S}px)`
    },
    260,
    31,
  )

  private toPage(i: number, vel?: number) {
    const n = this.L?.pages.length ?? 0
    this.page = clamp(i, 0, n)
    this.px.to(-this.page * W, { vel })
    clearTimeout(this.paging)
    this.paging = window.setTimeout(() => {
      this.paging = 0
      this.pill()
    }, 900)
    this.pill()
    if (this.page === n && this.edit) this.setEdit(false)
  }

  private save() {
    localStorage.setItem(this.key, JSON.stringify({ layout: this.L }))
  }

  private setEdit(on: boolean) {
    this.edit = on
    this.el.classList.toggle("edit", on)
    if (!on && this.L) {
      this.L.pages = this.L.pages.filter((p, i) => p.length || i === 0)
      this.page = Math.min(this.page, this.L.pages.length)
      this.render(true)
      this.px.to(-this.page * W)
      this.save()
    }
    this.pill()
  }

  private find(x: Item): [Item[], number] | null {
    for (const c of [...(this.L?.pages ?? []), this.L?.dock ?? []]) {
      const i = c.indexOf(x)
      if (i >= 0) return [c, i]
    }
    return null
  }

  private remove(x: Item) {
    const f = this.find(x)
    if (f) f[0].splice(f[1], 1)
    this.render(true)
    this.save()
  }

  private homeS = new Spring(1, (v) => (this.$("#home").style.transform = v === 1 ? "" : `scale(${v})`), 260, 30)
  private veilS = new Spring(0, (v) => {
    const e = this.$("#veil")
    e.style.opacity = String(clamp(v, 0, 1))
    e.style.display = v > 0.01 ? "block" : "none"
  }, 240, 30)

  private wire() {
    type C = { it: HTMLElement | null; x0: number; timer: number; lib: boolean; moved: boolean; up: boolean; pull: number; ghost?: HTMLElement; off?: Pt; over?: Item; since?: number; edge?: number; menu?: HTMLElement }
    const home = this.$("#home")
    const at = (e: Event) => e.target as HTMLElement
    this.drag<C>(home, {
      start: (a, e) => {
        const it = at(e).closest<HTMLElement>(".it")
        const c: C = { it, x0: this.px.v, timer: 0, lib: !!at(e).closest(".lib"), moved: false, up: false, pull: 0 }
        if (at(e).closest(".rmv, #back, #mode, #done")) return c
        c.timer = window.setTimeout(
          () => {
            if (c.moved || c.up) return
            if (it && c.lib) this.libMenu(it, (c.moved = true))
            else if (it) {
              if (!this.edit) this.setEdit(true)
              this.lift(c, a)
            } else if (!c.lib) this.setEdit(true)
          },
          this.edit ? 130 : 480,
        )
        const signal = this.gone.signal
        const move = (e: PointerEvent) => c.ghost && this.carry(c, this.pt(e))
        const up = () => {
          c.up = true
          clearTimeout(c.timer)
          removeEventListener("pointermove", move)
          removeEventListener("pointerup", up)
          removeEventListener("pointercancel", up)
          if (c.ghost) this.dropIt(c)
        }
        addEventListener("pointermove", move, { signal })
        addEventListener("pointerup", up, { signal })
        addEventListener("pointercancel", up, { signal })
        return c
      },
      axis: (ax, c) => {
        if (!c.ghost) {
          c.moved = true
          clearTimeout(c.timer)
        }
        if (c.lib && ax === "y") return false
      },
      move: (dx, dy, c, ax) => {
        if (c.ghost) return
        if (ax === "x") {
          const end = -(this.L?.pages.length ?? 0) * W
          let v = c.x0 + dx
          if (v > 0) v *= 0.35
          if (v < end) v = end + (v - end) * 0.35
          this.px.set(v)
        } else if (dy > 0 && !this.edit) this.veilS.set((c.pull = clamp(dy / 150, 0, 1)) * 0.7)
      },
      end: (dx, dy, vx, _vy, c, ax) => {
        if (c.ghost) return
        if (ax === "x") {
          let i = Math.round(-c.x0 / W)
          if (dx < -W * 0.35 || vx < -350) i++
          else if (dx > W * 0.35 || vx > 350) i--
          this.toPage(i, vx)
        } else if (dy > 60 && !this.edit) this.search()
        else if (c.pull) this.veilS.to(0)
      },
      tap: (_p, el, c) => {
        if (c.ghost || c.moved) return
        if (el.closest("#back")) return this.host.exit()
        if (el.closest("#mode")) return this.host.computer()
        if (el.closest("#done")) return this.setEdit(false)
        if (el.closest(".rmv")) return this.remove(c.it!.dataset.x!)
        if (this.edit) return c.it ? undefined : this.setEdit(false)
        if (el.closest("#pill, [data-search]")) return this.search()
        const x = c.it?.dataset.x ?? c.it?.dataset.app
        if (!x || x === "w:cal") return
        this.open(x === "w:mac" ? DESK : x, c.it!.querySelector<HTMLElement>(".ic"))
      },
    })

    // A tap acts as the finger lifts, and the browser's click follows, on
    // whatever is there by then: a sheet the tap opened must not take it.
    this.el.addEventListener(
      "pointerdown",
      (e) => {
        this.tapped = null
        if (!at(e).closest("#call")) this.callout(null)
      },
      true,
    )
    // The field keeps the focus, or the keyboard would go.
    this.$("#call").addEventListener("mousedown", (e) => e.preventDefault())
    this.el.addEventListener(
      "click",
      (e) => {
        const on = this.tapped
        this.tapped = null
        if (!on) return
        // A phone brings its keyboard up in a click, for nothing less.
        if (on.closest("#pill, [data-search]")) this.root.querySelector<HTMLElement>("#search input")?.focus()
        if (!on.contains(at(e))) e.stopPropagation()
      },
      true,
    )

    // The switcher.
    const sw = this.$("#sw")
    const step = this.CW + 16
    this.drag<{ s: number; id: string | undefined }>(sw, {
      start: (a) => ({ s: this.swS.v, id: this.card(a) }),
      move: (dx, dy, c, ax) => {
        if (ax === "x") this.swS.set(c.s + dx)
        else if (c.id && dy < 0) this.wins.get(c.id)!.y.set(this.slot(0).y + dy)
      },
      end: (_dx, dy, vx, vy, c, ax) => {
        const settle = (vel = 0) => this.swS.to(clamp(Math.round((this.swS.v + vel * 0.18) / step), 0, Math.max(0, this.recents.length - 1)) * step, { vel })
        if (ax === "x") return settle(vx)
        const w = c.id && this.wins.get(c.id)
        if (!w) return
        if (dy > -130 && vy > -600) return w.y.to(this.slot(0).y)
        // Off the phone, not quit: its window is back on the computer already.
        this.recents = this.recents.filter((i) => i !== w.id)
        w.y.to(-this.H, { vel: vy, end: () => (w.el.remove(), this.wins.delete(w.id)) })
        w.label?.remove()
        if (this.recents.length) {
          settle()
          this.cards(true)
        } else
          setTimeout(() => {
            this.endSwitch()
            this.homeS.to(1)
          }, 180)
      },
      tap: (p) => {
        const id = this.card(p)
        if (!id) return this.closeSwitch()
        this.endSwitch()
        this.open(id)
      },
    })

    // The text typed on this phone's keyboard. It is composed here (Pinyin
    // too) and goes over as text; one character is always kept in the field,
    // so that there is something for backspace to take.
    const field = this.$<HTMLTextAreaElement>("#type")
    const reset = () => {
      field.value = "\u200b"
      field.setSelectionRange(1, 1)
    }
    reset()
    let composing = false
    const flush = () => {
      const s = field.value.replace(/\u200b/g, "")
      const cut = !field.value.includes("\u200b")
      reset()
      if (s) this.typed(s)
      else if (cut) this.tapKey("Backspace")
    }
    field.addEventListener("compositionstart", () => (composing = true))
    field.addEventListener("compositionend", () => {
      composing = false
      // WebKit puts the text in after saying so.
      setTimeout(() => !composing && flush(), 0)
    })
    field.addEventListener("input", (e) => {
      if (!composing && !(e as InputEvent).isComposing) flush()
    })
    field.addEventListener("keydown", (e) => {
      if (composing || e.isComposing) return
      // A computer's keyboard: ⌘ or Ctrl with a key is that shortcut there,
      // with the key the other side has for it.
      if ((e.metaKey || e.ctrlKey) && !/^(Meta|Control|Shift|Alt)/.test(e.code)) {
        e.preventDefault()
        if (e.code === "KeyV" && !e.shiftKey && !e.altKey) return this.host.paste()
        const held = [this.win ? "ControlLeft" : "MetaLeft", ...(e.shiftKey ? ["ShiftLeft"] : []), ...(e.altKey ? ["AltLeft"] : [])]
        for (const k of [...held, e.code]) this.host.key(k, true)
        for (const k of [e.code, ...held.reverse()]) this.host.key(k, false)
        return
      }
      if (["Enter", "Tab", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Delete", "Home", "End", "PageUp", "PageDown"].includes(e.key)) {
        e.preventDefault()
        this.tapKey(e.key)
      }
    })
    // It going away by the keyboard's own button.
    field.addEventListener("blur", () => this.release())

    const bar = this.$("#keys")
    const MODS = (this.win ? { Ctrl: "ControlLeft", Alt: "AltLeft", Shift: "ShiftLeft", Win: "MetaLeft" } : { "⌘": "MetaLeft", "⌥": "AltLeft", "⌃": "ControlLeft", "⇧": "ShiftLeft" }) as Record<string, string>
    const KEYS = { esc: "Escape", tab: "Tab", "←": "ArrowLeft", "↑": "ArrowUp", "↓": "ArrowDown", "→": "ArrowRight" } as Record<string, string>
    bar.innerHTML = [t("Hide keys"), "esc", "tab", ...Object.keys(MODS), "←", "↑", "↓", "→"].map((k) => `<button data-k="${k}">${k}</button>`).join("")
    // The field keeps the focus, or the keyboard would go.
    bar.addEventListener("mousedown", (e) => e.preventDefault())
    bar.addEventListener("click", (e) => {
      const b = at(e).closest("button")
      const k = b?.dataset.k
      if (!b || !k) return
      if (MODS[k]) {
        if (this.mods.delete(MODS[k])) b.classList.remove("on")
        else (this.mods.add(MODS[k]), b.classList.add("on"))
      } else if (KEYS[k]) this.tapKey(KEYS[k])
      else field.blur()
    })
    this.$("#shade").addEventListener("click", () => this.sheet(null))
    this.el.addEventListener("contextmenu", (e) => e.preventDefault())
    // Safari zooms the page on a pinch whatever touch-action says.
    this.el.addEventListener("gesturestart", (e) => e.preventDefault())
  }

  // ---- moving icons about

  private lift(c: { it: HTMLElement | null; ghost?: HTMLElement; off?: Pt }, a: Pt) {
    const it = c.it!
    const r = this.rect(it)
    const g = it.cloneNode(true) as HTMLElement
    g.classList.add("ghost")
    g.style.width = r.w * this.S + "px"
    this.el.append(g)
    it.classList.add("drag")
    c.ghost = g
    c.off = { x: a.x - r.x, y: a.y - r.y }
    this.carry(c, a)
    navigator.vibrate?.(12)
  }

  private carry(c: { it: HTMLElement | null; ghost?: HTMLElement; off?: Pt; over?: Item; since?: number; edge?: number }, p: Pt) {
    const L = this.L!
    c.ghost!.style.left = (p.x - c.off!.x) * this.S + "px"
    c.ghost!.style.top = (p.y - c.off!.y) * this.S + "px"
    const x = c.it!.dataset.x!
    const now = performance.now()
    if (p.x < 16 || p.x > W - 16) {
      c.edge ??= now
      if (now - c.edge < 450) return
      c.edge = now + 500
      const d = p.x < 16 ? -1 : 1
      if (d > 0 && this.page === L.pages.length - 1 && L.pages[this.page].length > 1) {
        L.pages.push([])
        this.render()
      }
      if (this.page + d >= 0 && this.page + d < L.pages.length) this.toPage(this.page + d)
      return
    }
    c.edge = undefined
    if (Math.abs(this.px.v - this.px.to_) > 1) return
    const inDock = p.y > this.H - 122
    const list = inDock ? L.dock : L.pages[this.page]
    const from = this.find(x)
    if (!list || !from) return
    if (from[0] !== list && (inDock ? x.startsWith("w:") || list.length >= 4 : list.reduce((s, y) => s + cells(y), 0) + cells(x) > 24)) return
    const hit = list.find((y) => {
      if (y === x) return false
      const r = this.rect(this.nodes.get(y)!)
      return p.x > r.x - 10 && p.x < r.x + r.w + 10 && p.y > r.y - 4 && p.y < r.y + r.h + 8
    })
    if (!hit) {
      c.over = undefined
      if (from[0] !== list) {
        from[0].splice(from[1], 1)
        list.push(x)
        this.render(true)
      }
      return
    }
    if (c.over !== hit) {
      c.over = hit
      c.since = now
      return
    }
    if (now - c.since! < 150) return
    c.over = undefined
    const r = this.rect(this.nodes.get(hit)!)
    const after = p.x > r.x + r.w / 2 ? 1 : 0
    from[0].splice(from[1], 1)
    list.splice(list.indexOf(hit) + after, 0, x)
    this.render(true)
  }

  private dropIt(c: { it: HTMLElement | null; ghost?: HTMLElement }) {
    const it = this.nodes.get(c.it!.dataset.x!) ?? c.it!
    const g = c.ghost!
    const r = this.rect(it)
    g.style.transition = "left .28s, top .28s, transform .28s"
    g.style.left = r.x * this.S + "px"
    g.style.top = r.y * this.S + "px"
    g.style.transform = "none"
    setTimeout(() => {
      g.remove()
      it.classList.remove("drag")
    }, 290)
    this.save()
  }

  /** In the library: onto the home screen, or off it. */
  private libMenu(it: HTMLElement, _held: boolean) {
    const id = it.dataset.app!
    const on = !!this.find(id)
    this.sheet(`<div class="list"><button data-pin>${on ? t("Remove from the home screen") : t("Add to the home screen")}</button></div>`, () => {
      if (on) return this.remove(id)
      const L = this.L!
      let p = L.pages.find((p) => p.reduce((s, y) => s + cells(y), 0) < 24)
      if (!p) L.pages.push((p = []))
      p.push(id)
      this.render()
      // The library is a page further along, perhaps.
      this.page = L.pages.length
      this.px.set(-this.page * W)
      this.save()
    })
  }

  private sheet(html: string | null, done?: (b: HTMLElement) => void) {
    const s = this.$("#sheet")
    s.hidden = this.$("#shade").hidden = html === null
    if (html === null) return
    s.innerHTML = html
    s.animate([{ transform: "translateY(100%)" }, { transform: "none" }], { duration: 260, easing: "cubic-bezier(.2,.9,.25,1)" })
    s.onclick = (e) => {
      const b = (e.target as HTMLElement).closest("button")
      if (!b) return
      this.sheet(null)
      done?.(b)
    }
  }

  // ---- search

  private search() {
    const se = this.$("#search")
    se.hidden = false
    this.veilS.to(1)
    se.innerHTML = `<label class="glass">${ICON.search}<input placeholder="${t("Search all apps")}" enterkeyhint="go" autocapitalize="off" autocorrect="off" spellcheck="false"></label><div class="o"></div>`
    const i = this.$<HTMLInputElement>("input", se)
    const show = () => {
      const q = i.value.trim().toLowerCase()
      const all = [...this.apps.values()]
      const hits = q ? all.filter((a) => a.name.toLowerCase().includes(q) || a.id.toLowerCase().split(".").slice(1).join(" ").includes(q)) : all.filter((a) => a.running)
      this.$(".o", se).innerHTML = `<div class="r glass">${hits.slice(0, 6).map((a) => `<button class="row" data-app="${esc(a.id)}">${this.icon(a.id)}${esc(a.name)}</button>`).join("") || `<div class="row">${t("Nothing found")}</div>`}</div>`
    }
    i.oninput = show
    i.onkeydown = (e) => {
      if (e.key === "Enter" && !e.isComposing) se.querySelector<HTMLElement>("[data-app]")?.click()
    }
    se.onclick = (e) => {
      const a = (e.target as HTMLElement).closest<HTMLElement>("[data-app]")
      if (a) this.open(a.dataset.app!)
      else if (!(e.target as HTMLElement).closest(".glass")) this.closeSearch()
    }
    show()
    i.focus()
  }

  private closeSearch() {
    const se = this.$("#search")
    if (se.hidden) return
    this.root.querySelector<HTMLInputElement>("#search input")?.blur()
    se.hidden = true
    this.veilS.to(0)
  }

  // ---- windows

  private full(): Rect & { r: number } {
    return { x: 0, y: 0, w: W, h: this.H, r: 0 }
  }

  private open(id: string, src: HTMLElement | null = null) {
    this.closeSearch()
    if (id === DESK) return this.host.desktop()
    if (!this.apps.has(id)) return
    let w = this.wins.get(id)
    if (!w) {
      w = new Win(id, this.$("#wins"), this.icon(id), this)
      this.wins.set(id, w)
      this.windowGestures(w)
    }
    const fresh = w.el.style.visibility !== "visible"
    w.el.style.visibility = "visible"
    w.el.style.zIndex = String(++this.z)
    w.begin()
    if (fresh) {
      const r = src ? this.rect(src) : { x: W / 2 - 31, y: this.H / 2 - 31, w: 62, h: 62 }
      w.from = r.w
      w.put({ ...r, r: r.w * 0.27 })
      this.unhide()
      if (src) (this.hidden = src).style.visibility = "hidden"
    }
    this.cur = w
    this.recents = [id, ...this.recents.filter((i) => i !== id)]
    const mine = w
    w.go(this.full(), {
      k: 230,
      c: 27,
      end: () => {
        for (const o of this.wins.values()) if (o !== mine) o.el.style.visibility = "hidden"
        // Nothing behind it to paint.
        if (this.cur === mine) this.$("#home").style.visibility = "hidden"
      },
    })
    this.homeS.to(0.9)
    this.host.ask({ t: "open", id })
  }

  private unhide() {
    if (this.hidden) this.hidden.style.visibility = ""
    this.hidden = null
  }

  /** The app's icon on the page now shown, for its window to go back into. */
  private source(id: string): HTMLElement | null {
    const L = this.L
    if (!L) return null
    const el = this.$("#pages").children[this.page]
    if (el?.classList.contains("lib")) return el.querySelector<HTMLElement>(`[data-app="${CSS.escape(id)}"] .ic`)
    return [...(L.pages[this.page] ?? []), ...L.dock].includes(id) ? this.nodes.get(id)!.querySelector<HTMLElement>(".ic") : null
  }

  private goHome(vel = { x: 0, y: 0 }, closed = false) {
    if (this.switching) return this.closeSwitch()
    const w = this.cur
    this.$("#type").blur()
    this.$("#home").style.visibility = ""
    if (!w) return
    const src = this.source(w.id)
    this.unhide()
    let r: Rect = { x: W / 2 - 31, y: this.H * 0.5, w: 62, h: 62 }
    if (src) {
      // Where it will be once the home screen is back at its size.
      const a = this.rect(src)
      const s = this.homeS.v
      r = { x: W / 2 + (a.x - W / 2) / s, y: this.H / 2 + (a.y - this.H / 2) / s, w: a.w / s, h: a.h / s }
      ;(this.hidden = src).style.visibility = "hidden"
    }
    w.from = r.w
    this.cur = null
    w.go({ ...r, r: r.w * 0.27 }, { k: 210, c: 25, vel, end: () => {
      if (this.cur === w) return
      w.el.style.visibility = "hidden"
      if (this.hidden === src) this.unhide()
    } })
    this.homeS.to(1)
    // Back to its place on the computer.
    if (!closed) this.host.ask({ t: "home" })
  }

  // ---- the switcher

  private CW = W * 0.68
  private slot(i: number): Rect & { r: number } {
    const h = this.H * 0.68
    return { x: (W - this.CW) / 2 - i * (this.CW + 16) + this.swS.v, y: (this.H - h) / 2 + 14, w: this.CW, h, r: 38 }
  }
  private swS = new Spring(0, () => this.switching && this.cards(), 220, 28)
  private card(p: Pt) {
    return this.recents.find((_, i) => {
      const s = this.slot(i)
      return p.x > s.x && p.x < s.x + s.w && p.y > s.y - 40 && p.y < s.y + s.h
    })
  }
  private cards(anim = false) {
    this.recents.forEach((id, i) => {
      const w = this.wins.get(id)!
      w.el.style.visibility = "visible"
      w.el.style.zIndex = String(this.z + 50 - i)
      if (anim) w.go(this.slot(i), { k: 240, c: 28 })
      else w.put(this.slot(i))
    })
  }
  isSwitching() {
    return this.switching
  }

  private openSwitch() {
    if (!this.recents.length) return
    this.$("#type").blur()
    this.$("#home").style.visibility = ""
    this.unhide()
    this.switching = true
    const had = this.cur
    this.swS.set(0)
    const sw = this.$("#sw")
    sw.hidden = false
    sw.style.zIndex = "41"
    sw.innerHTML = this.recents.map((id) => `<div class="swl" data-id="${esc(id)}">${this.icon(id)}${this.label(id)}</div>`).join("")
    this.recents.forEach((id, i) => {
      const w = this.wins.get(id)!
      w.label = sw.children[i] as HTMLElement
      if (w !== had) w.put({ ...this.slot(i), x: this.slot(i).x - 120 })
    })
    this.cards(true)
    this.veilS.to(1)
    this.homeS.to(0.94)
    this.cur = null
  }
  private endSwitch() {
    this.switching = false
    this.$("#sw").hidden = true
    for (const w of this.wins.values()) w.label = null
    this.veilS.to(0)
  }
  private closeSwitch() {
    this.endSwitch()
    this.homeS.to(1)
    this.host.ask({ t: "home" })
    for (const id of this.recents) {
      const w = this.wins.get(id)!
      w.from = 150
      w.go({ x: W / 2 - 75, y: this.H / 2 - 150, w: 150, h: 300, r: 30 }, { k: 320, c: 34, end: () => this.cur !== w && (w.el.style.visibility = "hidden") })
    }
  }

  // ---- in a window

  private windowGestures(w: Win) {
    // The bar below: its buttons, and swiped up, the window follows the finger home.
    type B = { up: number; held: number; done: boolean }
    this.drag<B>(w.bar, {
      start: () => ({ up: 0, held: 0, done: false }),
      move: (dx, dy, c) => {
        if (c.done) return
        c.up = Math.max(0, -dy)
        clearTimeout(c.held)
        c.held = window.setTimeout(() => {
          if (c.up > 110 && !c.done) (c.done = true), this.openSwitch()
        }, 170)
        this.$("#home").style.visibility = ""
        const s = Math.max(0.42, 1 - (c.up / this.H) * 0.95)
        w.put({ x: (W - W * s) / 2 + dx * 0.8, y: (this.H - this.H * s) * 0.62 - Math.max(0, c.up - 300) * 0.4, w: W * s, h: this.H * s, r: lerp(0, 40, clamp(c.up / 120, 0, 1)) }, true)
      },
      end: (dx, dy, vx, vy, c) => {
        clearTimeout(c.held)
        if (c.done) return
        const next = Math.abs(dx) > 70 && -dy < 70 ? this.recents[this.recents.indexOf(w.id) + (dx > 0 ? 1 : -1)] : undefined
        if (next) this.open(next)
        else if (-dy > 70 || vy < -350) this.goHome({ x: vx * 0.4, y: vy * 0.5 })
        else w.go(this.full())
      },
      tap: (_p, on) => {
        const b = on.closest<HTMLElement>("button")?.dataset.b
        if (b === "home") this.goHome()
        if (b === "cards") this.openSwitch()
        if (b === "cut") this.shortcuts(w)
      },
    })
    // In a click of its own: a phone brings its keyboard up for nothing less.
    w.bar.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest('[data-b="keys"]')) this.$("#type").focus({ preventScroll: true })
    })
  }

  private shortcuts(w: Win) {
    const [cmd, sign] = this.win ? ["ControlLeft", "Ctrl"] : ["MetaLeft", "⌘"]
    const rows: [string, string, string[]][] = [
      [t("Copy"), "⌘ C", [cmd, "KeyC"]],
      [t("Paste"), "⌘ V", []],
      [t("Undo"), "⌘ Z", [cmd, "KeyZ"]],
      [t("Select all"), "⌘ A", [cmd, "KeyA"]],
      [t("Find"), "⌘ F", [cmd, "KeyF"]],
      [t("Save"), "⌘ S", [cmd, "KeyS"]],
      [t("New"), "⌘ N", [cmd, "KeyN"]],
      [this.win ? t("Close tab") : t("Close window"), "⌘ W", [cmd, "KeyW"]],
      this.win ? [t("Close window"), "Alt F4", ["AltLeft", "F4"]] : [t("Quit app"), "⌘ Q", [cmd, "KeyQ"]],
    ]
    const m = w.meta
    const windows = m && m.windows.length > 1 ? `<h4>${t("Open windows")}</h4><div class="list">${m.windows.map((x) => `<button data-w="${x.id}" class="${x.id === m.window ? "on" : ""}">${esc(x.title || t("Untitled"))}</button>`).join("")}</div>` : ""
    this.sheet(`${windows}<h4>${t("Shortcuts")}</h4><div class="grid">${rows.map((r, i) => `<button data-i="${i}">${r[0]}<small>${r[1].replace("⌘", sign)}</small></button>`).join("")}</div>`, (b) => {
      if (b.dataset.w) {
        w.begin()
        return this.host.ask({ t: "open", id: w.id, window: Number(b.dataset.w) })
      }
      const keys = rows[Number(b.dataset.i)][2]
      if (!keys.length) return this.host.paste()
      if (keys[1] === "KeyC") return this.host.copy(false)
      for (const k of keys) this.host.key(k, true)
      for (const k of [...keys].reverse()) this.host.key(k, false)
    })
  }

  private tapKey(code: string) {
    for (const m of this.mods) this.host.key(m, true)
    this.host.key(code, true)
    this.host.key(code, false)
    for (const m of this.mods) this.host.key(m, false)
    this.release()
  }

  private typed(s: string) {
    // With ⌘ and the like on, a letter is a key, not text.
    if (this.mods.size && /^[a-z0-9]$/i.test(s)) return this.tapKey(/\d/.test(s) ? "Digit" + s : "Key" + s.toUpperCase())
    this.release()
    // The far side has a key for a new line; pasted in, it would be text.
    s.split("\n").forEach((part, i) => {
      if (i) this.tapKey("Enter")
      if (part) this.host.text(part)
    })
  }

  private release() {
    this.mods.clear()
    this.root.querySelectorAll("#keys .on").forEach((b) => b.classList.remove("on"))
  }

  // ---- for Win

  get scale() {
    return this.S
  }
  get send() {
    return this.host.ask
  }
  /** The typing field, so that this computer's keys go to the window. */
  listen() {
    this.$("#type").focus({ preventScroll: true })
  }
  /** How much of a window's box the keyboard and its row leave, in CSS pixels. */
  room(box: HTMLElement): number {
    const r = box.getBoundingClientRect()
    return this.kb === null ? box.clientHeight : Math.min(box.clientHeight, this.kb - 46 - r.top)
  }
}

/** One app's window on the phone: its picture, and the fingers on it. */
class Win {
  id: string
  el: HTMLElement
  bar: HTMLElement
  meta: Shown | null = null
  label: HTMLElement | null = null
  from = 62
  private shell: Shell
  private box: HTMLElement
  private canvas: HTMLCanvasElement
  private cover: HTMLElement
  private note: HTMLElement
  private ready = false
  /** The picture in its box: CSS pixels a point, and where its corner is. */
  private k = 1
  private ox = 0
  private oy = 0
  private least = 1
  private touchedAt = 0.3
  /** The finger's number, and what the Mac said of the spot under it. */
  private n = 0
  private on: boolean | undefined
  /** Fields it told of in this window, for when its answer comes late. */
  private fields: { window: number; at: [number, number, number, number] }[] = []
  /** A tap whose click came before its answer. */
  private waits = false
  private fling = 0
  x: Spring
  y: Spring
  w: Spring
  h: Spring
  r: Spring

  constructor(id: string, at: HTMLElement, icon: string, shell: Shell) {
    this.id = id
    this.shell = shell
    const e = (this.el = document.createElement("section"))
    e.className = "win"
    const b = (k: string, i: string, s: string) => `<button data-b="${k}">${i}${s}</button>`
    e.innerHTML = `<div class="box"><canvas></canvas></div><div class="tb">${b("home", ICON.home, t("Home"))}${b("keys", ICON.keys, t("Keyboard"))}${b("cut", ICON.cut, t("Shortcuts"))}${b("cards", ICON.cards, t("Switch"))}</div><div class="wi">${icon}<p></p></div>`
    at.append(e)
    this.box = e.querySelector(".box")!
    this.canvas = e.querySelector("canvas")!
    this.bar = e.querySelector(".tb")!
    this.cover = e.querySelector(".wi")!
    this.note = e.querySelector(".wi p")!
    const q = () => this.paint()
    this.x = new Spring(0, q)
    this.y = new Spring(0, q)
    this.w = new Spring(62, q)
    this.h = new Spring(62, q)
    this.r = new Spring(17, q)
    this.fingers()
  }

  stop() {
    cancelAnimationFrame(this.fling)
  }

  put(r: Rect & { r: number }, _held = false) {
    for (const k of ["x", "y", "w", "h", "r"] as const) this[k].set(r[k])
  }

  go(r: Rect & { r: number }, o: { k?: number; c?: number; vel?: Pt; end?: () => void } = {}) {
    for (const k of ["x", "y", "w", "h", "r"] as const)
      this[k].to(r[k], { k: o.k ?? 300, c: o.c ?? 30, vel: k === "x" || k === "y" ? o.vel?.[k] : undefined, end: k === "w" ? o.end : null })
  }

  private paint() {
    const S = this.shell.scale
    const s = this.w.v / W
    const e = this.el
    e.style.transform = `translate(${this.x.v * S}px,${this.y.v * S}px) scale(${s})`
    const H = e.clientHeight / S
    e.style.clipPath = `inset(0 0 ${Math.max(0, H - this.h.v / s) * S}px 0 round ${(this.r.v / s) * S}px)`
    this.shade()
    if (this.label) this.label.style.transform = `translate(${(this.x.v + 12) * S}px,${(this.y.v - 40) * S}px)`
  }

  /** The icon over the picture: while it grows out of it, and until there is a picture. */
  private shade() {
    const k = this.shell.isSwitching() && this.canvas.width > 300 ? 0 : clamp(1 - (this.w.v - this.from) / (W * 0.3), 0, 1)
    this.cover.style.opacity = String(this.ready ? k : 1)
  }

  // ---- the picture

  /** Asked for: what comes from now on is another window's until the Mac says it is this one's. */
  begin() {
    this.note.textContent = ""
    this.meta = null
    this.el.classList.toggle("wait", !this.ready)
  }

  fail(why: string) {
    this.ready = false
    this.el.classList.remove("wait")
    this.note.textContent = why
    this.shade()
  }

  said(m: Field) {
    if (m.on && m.at && this.meta) {
      const window = this.meta.window
      const at = m.at
      this.fields = [{ window, at }, ...this.fields.filter((f) => f.window !== window || Math.abs(f.at[1] - at[1]) > 0.01 || Math.abs(f.at[0] - at[0]) > 0.01)].slice(0, 12)
    }
    if (m.n !== this.n) return
    this.on = m.on
    if (m.on) this.late()
  }

  /** The tap before was on a field after all. */
  late() {
    if (!this.waits) return
    this.waits = false
    if (!this.shell.up) this.shell.hint(this.el)
  }

  private isField(p: Pt): boolean {
    const m = this.meta
    if (this.on !== undefined || !m) return !!this.on
    return this.fields.some(({ window, at: [x, y, w, h] }) => window === m.window && p.x >= x && p.x <= x + w && p.y >= y && p.y <= y + h)
  }

  show(m: Shown) {
    const same = this.meta && this.meta.width === m.width && this.meta.height === m.height
    this.meta = m
    if (!same) this.fit()
  }

  draw(f: VideoFrame) {
    const m = this.meta
    // Still the last window's shape: not this one's yet.
    if (!m || Math.abs(f.displayWidth / f.displayHeight - m.width / m.height) > 0.02) return
    if (this.canvas.width !== f.displayWidth || this.canvas.height !== f.displayHeight) {
      this.canvas.width = f.displayWidth
      this.canvas.height = f.displayHeight
    }
    this.canvas.getContext("2d")!.drawImage(f, 0, 0)
    if (this.ready) return
    this.ready = true
    this.el.classList.remove("wait")
    this.shade()
  }

  /** A window as wide as the phone's fills it; a wider one is as large to read, and slid sideways. */
  private fit() {
    const m = this.meta
    if (!m) return
    const w = this.box.clientWidth
    const h = this.box.clientHeight
    this.least = Math.min(w / m.width, 1.4)
    this.k = Math.max(this.least, Math.min(w / 600, h / m.height))
    this.ox = 0
    this.oy = 0
    this.canvas.style.width = m.width + "px"
    this.canvas.style.height = m.height + "px"
    this.place()
  }

  layout() {
    if (!this.meta) return
    // With the keyboard up, what was touched last (a field, most likely) stays in sight.
    const room = this.shell.room(this.box)
    const y = this.oy + this.touchedAt * this.meta.height * this.k
    if (y > room - 60) this.oy -= y - room * 0.6
    this.place()
  }

  private place() {
    const m = this.meta
    if (!m) return
    const w = this.box.clientWidth
    const h = this.shell.room(this.box)
    const pw = m.width * this.k
    const ph = m.height * this.k
    this.ox = pw <= w ? (w - pw) / 2 : clamp(this.ox, w - pw, 0)
    this.oy = ph <= h ? 0 : clamp(this.oy, h - ph, 0)
    this.canvas.style.transform = `translate(${this.ox}px,${this.oy}px) scale(${this.k})`
  }

  // ---- fingers

  /**
   * A tap clicks where it lands; held and let go is the other button, held
   * and moved drags. One finger scrolls (first the picture, where it is
   * larger than its box, then what is in the window), two zoom.
   *
   * On a place to type in it is as on a phone: a tap brings the keyboard up,
   * held puts the caret there and offers its menu, held and moved selects. The
   * Mac says which it is while the finger is still down (`touch`, `said`).
   */
  private fingers() {
    const at = new Map<number, Pt>()
    let start: Pt = { x: 0, y: 0 }
    let began = 0
    let moved = false
    let two = false
    let held = 0
    let dragging = false
    let speed = { x: 0, y: 0, t: 0 }
    let wheel = { x: 0, y: 0 }
    let raf = 0
    let was: Pt | null = null
    let taps = { t: 0, x: 0, y: 0, n: 0, at: { x: 0, y: 0 } }

    const spot = (p: Pt) => {
      const r = this.box.getBoundingClientRect()
      const m = this.meta!
      return { x: clamp((p.x - r.left - this.ox) / (m.width * this.k), 0, 1), y: clamp((p.y - r.top - this.oy) / (m.height * this.k), 0, 1) }
    }
    const flush = () => {
      raf = 0
      const dx = Math.trunc(wheel.x)
      const dy = Math.trunc(wheel.y)
      if ((!dx && !dy) || !this.meta) return
      wheel = { x: wheel.x - dx, y: wheel.y - dy }
      this.shell.send({ t: "scroll", ...spot(start), dx, dy })
    }
    const scroll = (dx: number, dy: number) => {
      const x = this.ox
      const y = this.oy
      this.ox += dx
      this.oy += dy
      this.place()
      wheel.x -= (dx - (this.ox - x)) / this.k
      wheel.y -= (dy - (this.oy - y)) / this.k
      if (!raf) raf = requestAnimationFrame(flush)
    }
    const dot = (p: Pt) => {
      const d = document.createElement("div")
      const r = this.box.getBoundingClientRect()
      d.className = "dot"
      d.style.left = p.x - r.left + "px"
      d.style.top = p.y - r.top + "px"
      this.box.append(d)
      setTimeout(() => d.remove(), 420)
    }

    const down = (e: PointerEvent) => {
      if (!this.meta || !this.ready) return
      // The typing field keeps the focus, and the keyboard its place.
      e.preventDefault()
      if (e.pointerType === "mouse") {
        // The keys are at hand, with nothing to bring up: they go to what is clicked.
        this.shell.listen()
        if (e.button === 2) this.shell.send({ t: "tap", ...spot({ x: e.clientX, y: e.clientY }), b: 2, n: 1 })
        if (e.button) return
      }
      cancelAnimationFrame(this.fling)
      this.box.setPointerCapture(e.pointerId)
      at.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (at.size > 1) {
        two = true
        clearTimeout(held)
        return
      }
      start = { x: e.clientX, y: e.clientY }
      began = e.timeStamp
      moved = two = dragging = caret = false
      this.waits = false
      this.on = undefined
      if (e.pointerType !== "mouse") this.shell.send({ t: "touch", n: ++this.n, ...spot(start) })
      speed = { x: 0, y: 0, t: e.timeStamp }
      held = window.setTimeout(() => {
        if (moved || two || at.size !== 1) return
        dragging = true
        navigator.vibrate?.(10)
        dot(start)
        const s = spot(start)
        if (e.pointerType === "mouse" || !this.isField(s)) return
        caret = true
        this.touchedAt = s.y
        this.shell.send({ t: "tap", ...s, b: 0, n: 1 })
      }, 430)
    }
    let pressed = false
    // Held on a field: the caret was put there.
    let caret = false
    // Just let go, a tap: its click follows.
    let tapped = false
    const move = (e: PointerEvent) => {
      const was = at.get(e.pointerId)
      if (!was) return
      const dx = e.clientX - was.x
      const dy = e.clientY - was.y
      if (at.size > 1) {
        const other = [...at].find(([id]) => id !== e.pointerId)![1]
        const before = Math.hypot(was.x - other.x, was.y - other.y)
        const now = Math.hypot(e.clientX - other.x, e.clientY - other.y)
        at.set(e.pointerId, { x: e.clientX, y: e.clientY })
        const r = this.box.getBoundingClientRect()
        const cx = (e.clientX + other.x) / 2 - r.left
        const cy = (e.clientY + other.y) / 2 - r.top
        const k = clamp((this.k * now) / Math.max(1, before), this.least, 4)
        this.ox = cx - ((cx - this.ox) * k) / this.k + dx / 2
        this.oy = cy - ((cy - this.oy) * k) / this.k + dy / 2
        this.k = k
        return this.place()
      }
      if (!moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 10) return
      moved = true
      clearTimeout(held)
      at.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (dragging) {
        if (!pressed) this.shell.send({ t: "drag", p: "down", ...spot(start) })
        pressed = true
        return this.shell.send({ t: "drag", p: "move", ...spot({ x: e.clientX, y: e.clientY }) })
      }
      // Left over from two fingers: not a scroll.
      if (two) return
      const dt = Math.max(1, e.timeStamp - speed.t)
      speed = { x: lerp(speed.x, dx / dt, 0.5), y: lerp(speed.y, dy / dt, 0.5), t: e.timeStamp }
      scroll(dx, dy)
    }
    const up = (e: PointerEvent) => {
      if (!at.delete(e.pointerId) || at.size) return
      clearTimeout(held)
      const p = { x: e.clientX, y: e.clientY }
      if (pressed) {
        pressed = false
        this.shell.send({ t: "drag", p: "up", ...spot(p) })
        if (caret) this.shell.callout(p, "selection")
        return
      }
      if (e.type === "pointercancel" || two || !this.meta) return
      if (!moved) {
        const again = !dragging && began - taps.t < 400 && Math.hypot(p.x - taps.x, p.y - taps.y) < 32
        // A finger never lands twice on one spot, and a Mac takes two clicks
        // a few points apart for two single ones: the second goes where the first did.
        const s = again ? taps.at : spot(p)
        this.touchedAt = s.y
        if (caret) return this.shell.callout(p, "caret", spot(start))
        if (dragging) return this.shell.send({ t: "tap", ...s, b: 2, n: 1 })
        taps = { t: e.timeStamp, x: p.x, y: p.y, n: again ? taps.n + 1 : 1, at: s }
        dot(p)
        this.shell.send({ t: "tap", ...s, b: 0, n: taps.n })
        tapped = e.pointerType !== "mouse"
        const before = was
        was = p
        if (!tapped || !this.isField(s)) return
        // Twice is a word; once more where the caret is, its menu.
        if (taps.n === 2) this.shell.callout(p, "selection")
        else if (taps.n === 1 && this.shell.up && before && Math.hypot(p.x - before.x, p.y - before.y) < 24) this.shell.callout(p, "caret", s)
        return
      }
      if (dragging || e.timeStamp - speed.t > 80) return
      // On by itself, slower and slower, as a phone's own pages do.
      let { x, y } = speed
      let t0 = performance.now()
      const coast = (now: number) => {
        const dt = Math.min(40, now - t0)
        t0 = now
        const f = Math.exp(-dt / 325)
        x *= f
        y *= f
        if (Math.hypot(x, y) < 0.03) return
        scroll(x * dt, y * dt)
        this.fling = requestAnimationFrame(coast)
      }
      this.fling = requestAnimationFrame(coast)
    }
    this.box.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault()
        if (!this.meta || !this.ready) return
        cancelAnimationFrame(this.fling)
        if (!at.size) start = { x: e.clientX, y: e.clientY }
        const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1
        scroll(-e.deltaX * k, -e.deltaY * k)
      },
      { passive: false },
    )
    // With the keyboard up, no mouse events after the touch: they would take
    // the focus, and the keyboard with it. Otherwise the click is wanted: only
    // in one does a phone bring its keyboard up.
    this.box.addEventListener("touchstart", (e) => this.shell.up && e.preventDefault(), { passive: false })
    this.box.addEventListener("mousedown", (e) => e.preventDefault())
    this.box.addEventListener("click", () => {
      if (!tapped || this.shell.up) return
      tapped = false
      if (this.isField(taps.at)) this.shell.raise()
      else this.waits = true
    })
    this.box.addEventListener("pointerdown", down)
    this.box.addEventListener("pointermove", move)
    this.box.addEventListener("pointerup", up)
    this.box.addEventListener("pointercancel", up)
  }
}
