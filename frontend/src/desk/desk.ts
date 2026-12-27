// A phone as a desktop: its apps in windows, each on a display of its own
// there (loom-android-screen's desk.go), with a dock, a bar and a mouse. Drawn
// here, in a shadow root; the phone sends each window's picture and takes the
// mouse and the keys for it.

import { t } from "../i18n"
import wall from "../phone/wall.jpg"
import css from "./desk.css?inline"
import { ICONS } from "./icons"

export type App = { id: string; pkg: string; name: string; rev: string; system: boolean }
export type Status = { battery: number; charging: boolean }

/** What the desktop asks of the line to the phone. */
export type Host = {
  /** To the phone's desktop (desk.go). */
  ask: (body: object) => void
  /** The mouse, a finger, a key, text: for a window. */
  input: (body: object) => void
  /** This computer's clipboard onto the phone's, and pasted into the window. */
  paste: (w: number, text: string) => void
}

type Box = { x: number; y: number; w: number; h: number }

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!)
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
const line = (d: string, w = 1.8) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`
const GRID = `<svg viewBox="0 0 24 24" fill="currentColor"><rect x="3" y="3" width="7.500" height="7.500" rx="2"/><rect x="13.500" y="3" width="7.500" height="7.500" rx="2"/><rect x="3" y="13.500" width="7.500" height="7.500" rx="2"/><rect x="13.500" y="13.500" width="7.500" height="7.500" rx="2"/></svg>`

const BAR = 30
const TITLE = 38
/** The desk is laid out at least this wide, and drawn smaller where there is less room. */
const LEAST = 1000

// The dock as it comes: those of these the phone has.
const DOCK = ["com.android.settings", "com.coloros.filemanager", "com.coloros.gallery3d", "com.android.mms", "com.coloros.calendar", "com.tencent.mm", "com.android.chrome", "com.dragon.read"]
// Apps laid out for a wide window; the rest open in a phone's shape.
const WIDE = /settings|filemanager|gallery|calendar|documentsui|chrome|browser|notes|mail|office|wps/i
const KEY = "loom_android_desk_"

type Saved = { dock?: string[]; boxes?: Record<string, Box> }

const APPLE = /Mac|iPhone|iPad/.test(navigator.platform)

export class Desk {
  private root: ShadowRoot
  private el: HTMLElement
  private host: Host
  private key: string
  private saved: Saved = {}
  private apps = new Map<string, App>()
  private icons = new Map<string, string>()
  private wins = new Map<string, Win>()
  private front: Win | null = null
  private z = 10
  private gone = new AbortController()
  private clock = 0
  private held = new Set<string>()
  W = LEAST
  H = 700
  /** CSS pixels on the page to one of the desk's. */
  k = 1

  /** The bar's, with no window in front: the phone's name. */
  private title: string

  constructor(at: HTMLElement, name: string, id: string, host: Host) {
    this.title = name
    this.host = host
    this.key = KEY + id
    try {
      this.saved = JSON.parse(localStorage.getItem(this.key) ?? "{}") as Saved
    } catch {
      // Laid out afresh.
    }
    this.root = at.shadowRoot ?? at.attachShadow({ mode: "open" })
    this.root.innerHTML = `<style>${css}</style><div id="desk" style="background-image:url(${wall})">
      <div id="bar"><b>${esc(name)}</b><span class="bat" hidden><span></span><i><u></u></i></span><span class="time"></span></div>
      <div id="all" hidden></div><div id="edge"></div><div id="dock" class="glass"></div><div id="menu" hidden></div>
      <textarea id="type" autocapitalize="off" autocorrect="off" autocomplete="off" spellcheck="false" aria-label="${t("Keyboard")}"></textarea></div>`
    this.el = this.$("#desk")
    this.resize()
    this.wire()
    this.typing()
    const tick = () => {
      const now = new Date()
      this.$("#bar .time").textContent = now.toLocaleDateString(undefined, { month: "short", day: "numeric", weekday: "short" }) + "  " + now.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false })
    }
    tick()
    this.clock = window.setInterval(tick, 5000)
  }

  destroy() {
    this.gone.abort()
    clearInterval(this.clock)
    this.root.innerHTML = ""
  }

  private $<T extends HTMLElement = HTMLElement>(q: string, r: ParentNode = this.root) {
    return r.querySelector<T>(q)!
  }

  private save() {
    localStorage.setItem(this.key, JSON.stringify(this.saved))
  }

  resize() {
    const r = this.root.host.getBoundingClientRect()
    if (r.width < 10 || r.height < 10) return
    this.k = Math.min(1, r.width / LEAST)
    this.W = Math.round(r.width / this.k)
    this.H = Math.round(r.height / this.k)
    this.el.style.width = this.W + "px"
    this.el.style.height = this.H + "px"
    this.el.style.transform = this.k === 1 ? "" : `scale(${this.k})`
    for (const w of this.wins.values()) w.fit()
  }

  /** Where on the desk. */
  pt(e: { clientX: number; clientY: number }) {
    const r = this.el.getBoundingClientRect()
    return { x: (e.clientX - r.left) / this.k, y: (e.clientY - r.top) / this.k }
  }

  get ask() {
    return this.host.ask
  }
  get input() {
    return this.host.input
  }

  // ---- what the phone says

  setApps(list: App[]) {
    this.apps = new Map(list.map((a) => [a.id, a]))
    this.dock()
    for (const w of this.wins.values()) w.named(this.name(w.id))
    if (this.front) this.$("#bar b").textContent = this.name(this.front.id)
    if (!this.$("#all").hidden) this.grid()
  }

  setIcon(id: string, url: string) {
    this.icons.set(id, url)
    this.root.querySelectorAll(`.ic[data-i="${CSS.escape(id)}"]`).forEach((e) => (e.outerHTML = this.icon(id)))
  }

  setStatus(s: Status) {
    const b = this.$("#bar .bat")
    b.hidden = s.battery < 0
    b.classList.toggle("low", s.battery <= 20 && !s.charging)
    b.classList.toggle("charging", s.charging)
    this.$("span", b).textContent = s.battery + "%"
    this.$("u", b).style.width = s.battery + "%"
  }

  /** The windows there are over there, on coming (back): ours, unless they have gone. */
  setWins(list: { w: number; id: string; width: number; height: number }[]) {
    const lost = [...this.wins.values()].filter((w) => !list.some((x) => x.id === w.id))
    for (const w of lost) this.remove(w)
    for (const x of list) this.shown(x)
    // Being opened as the line went: asked for again.
    for (const w of lost) if (!w.n && !w.failed) this.open(w.id)
  }

  shown(m: { w: number; id: string; width: number; height: number }) {
    let w = this.wins.get(m.id)
    if (!w) w = this.add(m.id, this.place(m.id, m))
    w.n = m.w
    if (w.min) this.host.ask({ t: "hide", w: w.n, on: true })
    if (Math.abs(w.box.w - m.width) > 1 || Math.abs(w.box.h - TITLE - m.height) > 1) w.sized()
  }

  /** Gone over there. Not the window opened since, of the same app. */
  closed(id: string, n: number) {
    const w = this.wins.get(id)
    if (w && w.n === n) this.remove(w)
  }

  failed(id: string, why: string) {
    this.wins.get(id)?.fail(why === "full" ? t("Too many windows are open; close one first.") : t("This app wouldn't open here."))
  }

  draw(n: number, f: VideoFrame) {
    this.byN(n)?.draw(f)
  }

  private byN(n: number) {
    for (const w of this.wins.values()) if (w.n === n) return w
  }

  // ---- windows

  private name(id: string) {
    return this.apps.get(id)?.name ?? id.split("/")[0]
  }

  private place(id: string, size?: { width: number; height: number }): Box {
    const old = this.saved.boxes?.[id]
    const wide = WIDE.test(id)
    const room = this.H - BAR - 90
    const h = Math.round(size ? size.height + TITLE : (old?.h ?? Math.min(room, wide ? 620 : 780)))
    const w = Math.round(size ? size.width : (old?.w ?? (wide ? 860 : Math.min(410, (h - TITLE) * 0.56))))
    const n = this.wins.size
    const box = old ? { ...old, w, h } : { x: 60 + ((n * 150) % Math.max(1, this.W - w - 80)), y: Math.max(BAR + 6, Math.min(BAR + 22 + ((n * 34) % 140), this.H - 84 - h)), w, h }
    return this.inside(box)
  }

  /** Not larger than the desk, and its title within reach. */
  inside(b: Box): Box {
    const w = clamp(b.w, 280, this.W)
    const h = clamp(b.h, 240, this.H - BAR)
    return { w, h, x: clamp(b.x, 80 - w, this.W - 80), y: clamp(b.y, BAR, this.H - TITLE) }
  }

  open(id: string) {
    this.all(false)
    const old = this.wins.get(id)
    if (old) {
      if (old.failed) this.remove(old)
      else return this.focus(old)
    }
    const w = this.add(id, this.place(id))
    this.host.ask({ t: "open", id, width: w.box.w, height: w.box.h - TITLE, scale: Math.max(1, window.devicePixelRatio || 1), system: !!this.apps.get(id)?.system && !/filemanager/.test(id) })
  }

  private add(id: string, box: Box) {
    const w = new Win(this, id, this.name(id), this.icon(id), box)
    this.wins.set(id, w)
    this.el.insertBefore(w.el, this.$("#all"))
    this.focus(w)
    this.dock()
    return w
  }

  private remove(w: Win) {
    this.wins.delete(w.id)
    w.el.remove()
    if (this.front === w) {
      this.front = null
      this.next()
    }
    this.dock()
    this.full()
  }

  close(w: Win) {
    if (w.n) this.host.ask({ t: "close", w: w.n })
    this.remove(w)
  }

  minimize(w: Win) {
    w.setMin(true)
    this.next()
    this.full()
  }

  /** The window under it, once the front one is out of the way. */
  private next() {
    this.release()
    const left = [...this.wins.values()].filter((w) => !w.min).sort((a, b) => b.z - a.z)
    this.front = null
    if (left[0]) this.focus(left[0])
    else this.$("#bar b").textContent = this.title
  }

  focus(w: Win) {
    if (this.front !== w) this.release()
    this.front = w
    w.setMin(false)
    w.z = ++this.z
    w.el.style.zIndex = String(w.z)
    for (const x of this.wins.values()) x.el.classList.toggle("front", x === w)
    this.$("#bar b").textContent = this.name(w.id)
    this.full()
    // With a mouse the keys are at hand; on a touch screen this would bring up its keyboard.
    if (!matchMedia("(pointer: coarse)").matches) this.listen()
  }

  /** The keys from here on go to the front window. */
  listen() {
    this.$("#type").focus({ preventScroll: true })
  }

  remember(w: Win) {
    ;(this.saved.boxes ??= {})[w.id] = w.box
    this.save()
  }

  full() {
    this.el.classList.toggle("full", !!this.front?.max && !this.front.min)
    this.$("#dock").classList.remove("up")
  }

  // ---- the dock, all apps

  private icon(id: string): string {
    const pkg = id.split("/")[0]
    const i = `data-i="${esc(id)}"`
    if (pkg === "com.coloros.calendar") {
      const d = new Date()
      return `<div class="ic cal" ${i}><small>${esc(d.toLocaleDateString(undefined, { weekday: "short" }))}</small><span>${d.getDate()}</span></div>`
    }
    const own = ICONS[id] ?? ICONS[pkg]
    if (own) return `<div class="ic" ${i} style="background:${own[0]}"><svg viewBox="0 0 120 120">${own[1]}</svg></div>`
    const url = this.icons.get(id)
    return url ? `<div class="ic" ${i}><img src="${url}" alt="" draggable="false"></div>` : `<div class="ic no" ${i}>${esc(this.name(id).slice(0, 1))}</div>`
  }

  /** Whether the phone is to be asked for this one's icon. */
  lacks(id: string) {
    const pkg = id.split("/")[0]
    return !ICONS[id] && !ICONS[pkg] && pkg !== "com.coloros.calendar"
  }

  private pins(): string[] {
    const all = [...this.apps.values()]
    if (this.saved.dock) return this.saved.dock.filter((id) => this.apps.has(id))
    return DOCK.flatMap((p) => all.find((a) => a.pkg === p)?.id ?? []).slice(0, 7)
  }

  private dock() {
    const pins = this.pins()
    const more = [...this.wins.keys()].filter((id) => !pins.includes(id))
    const b = (id: string) => `<button class="a${this.wins.has(id) ? " run" : ""}" data-id="${esc(id)}">${this.icon(id)}<span class="tip">${esc(this.name(id))}</span></button>`
    this.$("#dock").innerHTML = `<button class="a" data-all><div class="ic all">${GRID}</div><span class="tip">${t("All apps")}</span></button>${pins.map(b).join("")}${more.length ? `<span class="sep"></span>${more.map(b).join("")}` : ""}`
  }

  private all(on: boolean) {
    const a = this.$("#all")
    if (a.hidden === !on) return
    a.hidden = !on
    if (!on) return void (a.innerHTML = "")
    a.innerHTML = `<input placeholder="${t("Search")}" autocomplete="off" spellcheck="false"><div class="grid"></div>`
    this.grid()
    const i = this.$<HTMLInputElement>("input", a)
    i.oninput = () => this.grid()
    i.onkeydown = (e) => {
      e.stopPropagation()
      if (e.key === "Escape") this.all(false)
      if (e.key === "Enter" && !e.isComposing) this.$(".grid button", a)?.click()
    }
    if (!matchMedia("(pointer: coarse)").matches) i.focus()
  }

  private grid() {
    const a = this.$("#all")
    const q = this.$<HTMLInputElement>("input", a).value.trim().toLowerCase()
    const list = [...this.apps.values()].filter((x) => x.name.toLowerCase().includes(q) || x.pkg.includes(q)).sort((x, y) => x.name.localeCompare(y.name))
    this.$(".grid", a).innerHTML = list.map((x) => `<button data-id="${esc(x.id)}">${this.icon(x.id)}<span>${esc(x.name)}</span></button>`).join("")
  }

  private menu(id: string, p: { x: number; y: number }) {
    const m = this.$("#menu")
    const pins = this.pins()
    const on = pins.includes(id)
    const w = this.wins.get(id)
    m.innerHTML = `<button data-m="open">${t("Open")}</button><button data-m="pin">${on ? t("Remove from the dock") : t("Keep in the dock")}</button>${w ? `<button data-m="close">${t("Close window")}</button>` : ""}`
    m.hidden = false
    m.style.left = clamp(p.x, 8, this.W - m.offsetWidth - 8) + "px"
    m.style.top = clamp(p.y, BAR, this.H - m.offsetHeight - 8) + "px"
    m.onclick = (e) => {
      const k = (e.target as HTMLElement).dataset.m
      m.hidden = true
      if (k === "open") this.open(id)
      if (k === "close" && w) this.close(w)
      if (k === "pin") {
        this.saved.dock = on ? pins.filter((x) => x !== id) : [...pins, id]
        this.save()
        this.dock()
      }
    }
  }

  private wire() {
    const signal = this.gone.signal
    const at = (e: Event) => e.target as HTMLElement
    this.el.addEventListener("click", (e) => {
      const b = at(e).closest<HTMLElement>("#dock .a, #all .grid button")
      if (b?.dataset.all !== undefined) return this.all(!!this.$("#all").hidden)
      if (b?.dataset.id) {
        const w = this.wins.get(b.dataset.id)
        // The front one's icon puts it away, as a taskbar's does.
        if (w && w === this.front && !w.min && b.closest("#dock")) return this.minimize(w)
        return this.open(b.dataset.id)
      }
      if (at(e).closest("#all") && !at(e).closest("input")) this.all(false)
    })
    this.el.addEventListener("pointerdown", (e) => {
      if (!at(e).closest("#menu")) this.$("#menu").hidden = true
    }, true)
    this.el.addEventListener("contextmenu", (e) => {
      e.preventDefault()
      const b = at(e).closest<HTMLElement>("#dock [data-id], #all .grid [data-id]")
      if (b) this.menu(b.dataset.id!, this.pt(e))
    })
    // The desk's own buttons leave the keys with the window.
    this.el.addEventListener("mousedown", (e) => !at(e).closest("input") && e.preventDefault())
    this.el.addEventListener("touchstart", (e) => at(e).closest(".c, .t, .e") && e.preventDefault(), { passive: false })
    const dock = this.$("#dock")
    this.$("#edge").addEventListener("pointerenter", () => dock.classList.add("up"))
    this.$("#edge").addEventListener("pointerdown", () => dock.classList.add("up"))
    dock.addEventListener("pointerleave", (e) => e.pointerType === "mouse" && dock.classList.remove("up"))
    window.addEventListener("blur", () => this.release(), { signal })
  }

  // ---- the keyboard

  private send(code: string, down: boolean, repeat = 0) {
    if (!this.front?.n) return
    this.held[down ? "add" : "delete"](code)
    this.host.input({ t: "key", w: this.front.n, code, down, repeat })
  }

  /** Keys held here when the window, or this page, loses them: up over there too. */
  private release() {
    if (this.front?.n) for (const c of this.held) this.host.input({ t: "key", w: this.front.n, code: c, down: false, repeat: 0 })
    this.held.clear()
  }

  /**
   * Keys go as keys, down and up, for the phone to make of them what it does
   * of a keyboard's. What an input method composes (Pinyin) goes as text, and
   * so does a soft keyboard's. ⌘ is Ctrl there.
   */
  private typing() {
    const f = this.$<HTMLTextAreaElement>("#type")
    const empty = () => {
      f.value = "\u200b"
      f.setSelectionRange(1, 1)
    }
    empty()
    let composing = false
    let pasting = 0
    const swap = (c: string) => (APPLE ? c.replace(/^Meta/, "Control") : c)
    const flush = () => {
      const s = f.value.replace(/\u200b/g, "")
      const cut = !f.value.includes("\u200b")
      empty()
      if (!this.front?.n) return
      if (s) this.host.input({ t: "text", w: this.front.n, s })
      else if (cut) (this.send("Backspace", true), this.send("Backspace", false))
    }
    f.addEventListener("compositionstart", () => (composing = true))
    f.addEventListener("compositionend", () => {
      composing = false
      // WebKit puts the text in after saying so.
      setTimeout(() => !composing && flush(), 0)
    })
    f.addEventListener("input", (e) => {
      if (!composing && !(e as InputEvent).isComposing) flush()
    })
    f.addEventListener("keydown", (e) => {
      // The input method's (229, "Process"), or a soft keyboard's, which has no codes.
      if (composing || e.isComposing || e.keyCode === 229 || !e.code) return
      if (!this.front) return
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.code === "KeyV" && !e.altKey && !e.shiftKey) {
        // The browser's paste event brings the text, with no question asked.
        clearTimeout(pasting)
        pasting = window.setTimeout(() => (pasting = 0), 400)
        return
      }
      e.preventDefault()
      if (e.code === "CapsLock") return
      const code = swap(e.code)
      this.send(code, true, e.repeat ? 1 : 0)
      // macOS never says that a key pressed with ⌘ came up again.
      if (APPLE && e.metaKey && !/^(Meta|Shift|Alt|Control)/.test(e.code)) this.send(code, false)
    })
    f.addEventListener("keyup", (e) => {
      const code = swap(e.code)
      if (!this.held.has(code)) return
      e.preventDefault()
      this.send(code, false)
    })
    f.addEventListener("paste", (e) => {
      e.preventDefault()
      clearTimeout(pasting)
      pasting = 0
      const s = e.clipboardData?.getData("text/plain")
      if (!s || !this.front?.n) return
      this.release()
      this.host.paste(this.front.n, s)
    })
    f.addEventListener("blur", () => this.release())
  }
}

/** One app's window: its frame here, and its picture from there. */
class Win {
  id: string
  /** Its number over there, once it is open. */
  n = 0
  el: HTMLElement
  box: Box
  z = 0
  min = false
  max = false
  failed = false
  private desk: Desk
  private canvas: HTMLCanvasElement
  private c: HTMLElement
  private ctx: CanvasRenderingContext2D
  private asked = ""
  private later = 0

  constructor(desk: Desk, id: string, name: string, icon: string, box: Box) {
    this.desk = desk
    this.id = id
    this.box = box
    const e = (this.el = document.createElement("section"))
    e.className = "w opening"
    e.setAttribute("aria-label", name)
    e.innerHTML = `<div class="t"><span class="lights"><button data-b="close" title="${t("Close")}">${line('<path d="m6 6 12 12M18 6 6 18"/>', 3)}</button><button data-b="min" title="${t("Minimize")}">${line('<path d="M5 12h14"/>', 3)}</button><button data-b="max" title="${t("Maximize")}">${line('<path d="M12 5v14M5 12h14"/>', 3)}</button></span><button class="back" data-b="back" title="${t("Back")} (Esc)">${line('<path d="m15 5-7 7 7 7"/>', 2)}</button><span class="name"></span></div>
      <div class="c"><canvas></canvas><div class="wait">${icon}<p></p></div></div>${["n", "s", "west", "east", "sw", "se"].map((k) => `<div class="e ${k}" data-e="${k}"></div>`).join("")}`
    this.c = e.querySelector(".c")!
    this.canvas = e.querySelector("canvas")!
    this.ctx = this.canvas.getContext("2d")!
    this.named(name)
    this.lay()
    this.asked = `${box.w}x${box.h}`
    this.frame()
    this.pointer()
  }

  named(s: string) {
    this.el.querySelector(".name")!.textContent = s
  }

  fail(why: string) {
    this.failed = true
    this.el.classList.remove("opening")
    this.el.querySelector(".wait p")!.textContent = why
  }

  draw(f: VideoFrame) {
    if (this.canvas.width !== f.displayWidth || this.canvas.height !== f.displayHeight) {
      this.canvas.width = f.displayWidth
      this.canvas.height = f.displayHeight
      this.turned(f.displayWidth / f.displayHeight)
    }
    this.ctx.drawImage(f, 0, 0)
    if (this.el.classList.contains("opening")) {
      this.el.classList.remove("opening")
      this.el.classList.add("on")
    }
  }

  /** The app turned its display (a video gone to full screen): the window turns with it. */
  private turned(ratio: number) {
    const h = this.box.h - TITLE
    if (this.max || ratio > 1 === this.box.w > h || Math.abs(ratio - 1) < 0.05) return
    const area = this.box.w * h
    const w = Math.min(Math.sqrt(area * ratio), this.desk.W - 40)
    this.box = this.desk.inside({ ...this.box, w: Math.round(w), h: Math.round(w / ratio) + TITLE })
    this.asked = `${this.box.w}x${this.box.h}`
    this.lay()
  }

  setMin(on: boolean) {
    if (on === this.min) return
    this.min = on
    this.el.classList.toggle("min", on)
    if (this.n) this.desk.ask({ t: "hide", w: this.n, on })
  }

  private toggleMax() {
    this.max = !this.max
    this.el.classList.toggle("max", this.max)
    this.lay()
    this.sized()
    this.desk.full()
  }

  /** The desk changed size. */
  fit() {
    if (!this.max) this.box = this.desk.inside(this.box)
    this.lay()
    clearTimeout(this.later)
    this.later = window.setTimeout(() => this.sized(), 250)
  }

  private now(): Box {
    return this.max ? { x: 0, y: BAR, w: this.desk.W, h: this.desk.H - BAR } : this.box
  }

  private lay() {
    const b = this.now()
    Object.assign(this.el.style, { left: b.x + "px", top: b.y + "px", width: b.w + "px", height: b.h + "px" })
  }

  /** The display over there, to the window's size. */
  sized() {
    const b = this.now()
    const s = `${b.w}x${b.h}`
    if (!this.n || s === this.asked) return
    this.asked = s
    this.desk.ask({ t: "size", w: this.n, width: b.w, height: b.h - TITLE })
  }

  // ---- the frame

  private frame() {
    const hold = (el: HTMLElement, start: (e: PointerEvent) => ((dx: number, dy: number) => void) | null, end: () => void) => {
      el.addEventListener("pointerdown", (e) => {
        if (e.button || !e.isPrimary) return
        const move = start(e)
        if (!move) return
        el.setPointerCapture(e.pointerId)
        const a = this.desk.pt(e)
        const on = (e: PointerEvent) => {
          const p = this.desk.pt(e)
          move(p.x - a.x, p.y - a.y)
        }
        const up = () => {
          el.removeEventListener("pointermove", on)
          el.removeEventListener("pointerup", up)
          el.removeEventListener("pointercancel", up)
          end()
        }
        el.addEventListener("pointermove", on)
        el.addEventListener("pointerup", up)
        el.addEventListener("pointercancel", up)
      })
    }
    this.el.addEventListener("pointerdown", () => this.desk.focus(this), true)
    const title = this.el.querySelector<HTMLElement>(".t")!
    hold(
      title,
      (e) => {
        if ((e.target as Element).closest("button") || this.max) return null
        const b = this.box
        return (dx, dy) => {
          this.box = this.desk.inside({ ...b, x: b.x + dx, y: b.y + dy })
          this.lay()
        }
      },
      () => this.desk.remember(this),
    )
    // A touch's own click is held back with its scrolling (desk.ts, touchstart).
    let last = 0
    title.addEventListener("pointerup", (e) => {
      const b = (e.target as Element).closest<HTMLElement>("button")?.dataset.b
      if (b === "close") return this.desk.close(this)
      if (b === "min") return this.desk.minimize(this)
      if (b === "max") return this.toggleMax()
      if (b === "back") {
        if (!this.n) return
        this.desk.input({ t: "key", w: this.n, code: "Escape", down: true, repeat: 0 })
        return this.desk.input({ t: "key", w: this.n, code: "Escape", down: false, repeat: 0 })
      }
      if (e.timeStamp - last < 350) this.toggleMax()
      last = e.timeStamp
    })
    this.el.querySelectorAll<HTMLElement>(".e").forEach((el) => {
      const k = el.dataset.e!
      hold(
        el,
        () => {
          const b = this.box
          return (dx, dy) => {
            const n = { ...b }
            if (k === "east" || k === "se") n.w = Math.max(280, b.w + dx)
            if (k === "west" || k === "sw") {
              n.w = Math.max(280, b.w - dx)
              n.x = b.x + b.w - n.w
            }
            if (k === "s" || k === "se" || k === "sw") n.h = Math.max(240, b.h + dy)
            if (k === "n") {
              n.h = clamp(b.h - dy, 240, b.y + b.h - BAR)
              n.y = b.y + b.h - n.h
            }
            this.box = { x: Math.round(n.x), y: Math.round(n.y), w: Math.round(Math.min(n.w, this.desk.W)), h: Math.round(Math.min(n.h, this.desk.H - BAR)) }
            this.lay()
          }
        },
        () => {
          this.sized()
          this.desk.remember(this)
        },
      )
    })
  }

  // ---- the mouse, and fingers

  private pointer() {
    const c = this.c
    const spot = (e: { clientX: number; clientY: number }) => {
      const r = c.getBoundingClientRect()
      return { x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp((e.clientY - r.top) / r.height, 0, 1) }
    }
    // Moves go one a frame, and before anything that comes after them.
    const moves = new Map<number, object>()
    let raf = 0
    const flush = () => {
      cancelAnimationFrame(raf)
      raf = 0
      for (const m of moves.values()) this.desk.input(m)
      moves.clear()
    }
    const move = (id: number, body: object) => {
      moves.set(id, body)
      if (!raf) raf = requestAnimationFrame(flush)
    }
    const now = (body: object) => {
      flush()
      this.desk.input(body)
    }
    const ready = () => this.n > 0 && !this.min
    const fingers = new Map<number, number>()
    // Several buttons, or fingers, at once: each is told apart.
    const BUTTONS = [0, 1, 2, 3, 4]
    let down = new Set<number>()
    const mouse = (k: string, e: PointerEvent | MouseEvent, b = 0) => ({ t: "mouse", w: this.n, k, b, ...spot(e) })
    const buttons = (e: PointerEvent) => {
      // A second button going down or up comes as a move (Pointer Events).
      const is = new Set(BUTTONS.filter((b) => e.buttons & [1, 4, 2, 8, 16][b]))
      for (const b of is) if (!down.has(b)) now(mouse("down", e, b))
      for (const b of down) if (!is.has(b)) now(mouse("up", e, b))
      down = is
    }
    c.addEventListener("pointerdown", (e) => {
      if (!ready()) return
      e.preventDefault()
      c.setPointerCapture(e.pointerId)
      if (e.pointerType === "touch") {
        let i = 0
        while ([...fingers.values()].includes(i)) i++
        fingers.set(e.pointerId, i)
        return now({ t: "finger", w: this.n, k: "down", i, ...spot(e) })
      }
      buttons(e)
    })
    c.addEventListener("pointermove", (e) => {
      if (!ready()) return
      if (e.pointerType === "touch") {
        const i = fingers.get(e.pointerId)
        if (i !== undefined) move(e.pointerId, { t: "finger", w: this.n, k: "move", i, ...spot(e) })
        return
      }
      buttons(e)
      move(-1, mouse("move", e))
    })
    const up = (e: PointerEvent) => {
      const i = fingers.get(e.pointerId)
      if (i !== undefined) {
        fingers.delete(e.pointerId)
        return now({ t: "finger", w: this.n, k: "up", i, ...spot(e) })
      }
      if (e.pointerType !== "touch") buttons(e)
    }
    c.addEventListener("pointerup", up)
    c.addEventListener("pointercancel", up)
    c.addEventListener("pointerleave", (e) => {
      if (ready() && e.pointerType !== "touch" && !down.size) now(mouse("leave", e))
    })
    c.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault()
        if (!ready()) return
        // A notch of a wheel is 100 pixels here and 1 there.
        const k = e.deltaMode === 1 ? 1 / 3 : e.deltaMode === 2 ? 5 : 1 / 100
        now({ ...mouse("wheel", e), dx: -e.deltaX * k, dy: -e.deltaY * k })
      },
      { passive: false },
    )
    // The browser's own for the side buttons is to go back a page.
    c.addEventListener("mouseup", (e) => e.button > 2 && e.preventDefault())
  }
}
