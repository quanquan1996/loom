// What a Loom app's page talks to Loom with: <script src="/apps/loom.js"></script>
// puts `loom` on the window. See docs/apps.md.
//
//   await loom.me()                                  this app: name, agents, jobs
//   await loom.files.list("lessons/")                [{path, size, mtime}]
//   await loom.files.json("progress.json", {})       parsed, or the fallback when absent
//   await loom.files.text("notes.md", "")
//   await loom.files.put("progress.json", {day: 3})  an object is stored as JSON
//   await loom.files.delete("old.json")
//   await loom.ask("grader", "…")                    one answer, nothing kept
//   await loom.askJSON("grader", "…")                the same, parsed
//   const s = await loom.sessions.create("tutor")    a conversation with an agent
//   await loom.sessions.send(s.id, "hi", {onText: t => …})   resolves to the reply
//   await loom.sessions.get(s.id)                    {busy, messages: [{role, text, at}]}
//   await loom.sessions.list() / .stop(id) / .delete(id)
//   await loom.jobs.run("daily")                     a manifest job, now
//   await loom.notify({summary: "…", priority: 6})   the user's bell
//   await loom.push.state()                          "on" | "off" | "denied" | "unsupported" | "install"
//   await loom.push.enable()                         this device gets the app's own notifications (from a tap)
//   await loom.push.disable()
//   await loom.push.send({title, body, path, tag})   to the app's devices, now
//   await loom.push.schedule([{key, at, title, body, path}])  booked ahead, replacing every earlier booking
//   await loom.push.scheduled()                      what is booked
//   const off = loom.events(e => …)                  {type: "files", path} | {type: "turn", session, agent, ok}
(() => {
  const app = location.pathname.split("/")[2]
  const base = `/api/apps/${app}`

  const signIn = () => {
    const here = location.pathname + location.search + location.hash
    // Under the app's own address, so an installed app stays in its window.
    location.replace(`/apps/${app}/_signin?next=` + encodeURIComponent(here))
  }

  async function call(method, path, body, headers = {}) {
    const token = localStorage.getItem("loom_token")
    if (!token) { signIn(); throw new Error("not signed in") }
    const init = { method, headers: { authorization: "Bearer " + token, ...headers } }
    if (body !== undefined) {
      const raw = typeof body === "string" || body instanceof Blob || body instanceof ArrayBuffer
      init.body = raw ? body : JSON.stringify(body)
      if (!raw) init.headers["content-type"] = "application/json"
      else if (!init.headers["content-type"]) init.headers["content-type"] = "application/octet-stream"
    }
    const res = await fetch(base + path, init)
    if (res.status === 401) { localStorage.removeItem("loom_token"); signIn() }
    return res
  }

  async function json(method, path, body) {
    const res = await call(method, path, body)
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || `Loom answered ${res.status}`)
    return data
  }

  const enc = (path) => String(path).split("/").map(encodeURIComponent).join("/")

  // Server-sent events off a fetch: EventSource cannot send the token.
  async function stream(res, on) {
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return
      buffer += decoder.decode(value, { stream: true })
      let cut
      while ((cut = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, cut)
        buffer = buffer.slice(cut + 2)
        let event = "message", data = ""
        for (const line of block.split("\n")) {
          if (line.startsWith("event: ")) event = line.slice(7)
          else if (line.startsWith("data: ")) data += line.slice(6)
        }
        if (data && on(event, JSON.parse(data)) === false) { reader.cancel(); return }
      }
    }
  }

  // The JSON in a model's answer, which often comes fenced or with a sentence around it.
  function parse(text) {
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/)
    const body = (fenced ? fenced[1] : text).trim()
    try { return JSON.parse(body) } catch {}
    const from = body.search(/[[{]/), to = Math.max(body.lastIndexOf("}"), body.lastIndexOf("]"))
    if (from >= 0 && to > from) return JSON.parse(body.slice(from, to + 1))
    throw new Error("the answer was not JSON: " + text.slice(0, 200))
  }

  const files = {
    list: async (prefix = "") => (await json("GET", "/files?prefix=" + encodeURIComponent(prefix))).files,
    async get(path) {
      const res = await call("GET", "/files/" + enc(path))
      if (res.status === 404) return null
      if (!res.ok) throw new Error(`Loom answered ${res.status}`)
      return res
    },
    async text(path, fallback = null) {
      const res = await files.get(path)
      return res ? res.text() : fallback
    },
    async json(path, fallback = null) {
      const res = await files.get(path)
      return res ? res.json() : fallback
    },
    put: (path, value, type) =>
      json("PUT", "/files/" + enc(path), value, type ? { "content-type": type } : {}),
    delete: (path) => json("DELETE", "/files/" + enc(path)),
  }

  const sessions = {
    list: async () => (await json("GET", "/sessions")).sessions,
    create: (agent, title) => json("POST", "/sessions", { agent, title }),
    get: (id) => json("GET", "/sessions/" + id),
    stop: (id) => json("POST", `/sessions/${id}/stop`),
    delete: (id) => json("DELETE", "/sessions/" + id),
    // Resolves to the whole reply; `onText` gets it piece by piece, `onTool` each tool's name.
    async send(id, text, { onText, onTool } = {}) {
      const res = await call("POST", `/sessions/${id}/messages`, { text, stream: true })
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Loom answered ${res.status}`)
      let reply = null, failure = null
      await stream(res, (event, data) => {
        if (event === "text") onText?.(data.text)
        else if (event === "tool") onTool?.(data.name)
        else if (event === "done") reply = data.text
        else if (event === "error") failure = data.error
      })
      if (failure) throw new Error(failure)
      // Cut off, or a very long turn: what it said is in the session.
      if (reply === null) {
        const { messages } = await sessions.get(id)
        const last = messages[messages.length - 1]
        reply = last && last.role === "agent" ? last.text : ""
      }
      return reply
    },
  }

  // Calls `on` with each event until the function it returns is called;
  // reconnects by itself.
  function events(on) {
    let open = true, controller = null
    ;(async () => {
      while (open) {
        try {
          controller = new AbortController()
          const token = localStorage.getItem("loom_token")
          const res = await fetch(base + "/events", {
            headers: { authorization: "Bearer " + token }, signal: controller.signal,
          })
          if (res.status === 401) return signIn()
          if (res.ok) await stream(res, (type, data) => { if (type !== "ready") on({ type, ...data }) })
        } catch {}
        if (open) await new Promise((r) => setTimeout(r, 3000))
      }
    })()
    return () => { open = false; controller?.abort() }
  }

  // The app's own notifications: a service worker of Loom's under the app's
  // address, and a subscription Loom keeps for this app alone. On an iPhone
  // only an app added to the Home Screen may have them ("install").
  const swScope = `/apps/${app}/`
  const standalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true
  const ios = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  const supported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window
  const bytes = (b64) => {
    const raw = atob((b64 + "=".repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/"))
    return Uint8Array.from(raw, (c) => c.charCodeAt(0))
  }
  const current = async () => {
    const reg = await navigator.serviceWorker.getRegistration(swScope)
    return reg ? reg.pushManager.getSubscription() : null
  }
  const push = {
    async state() {
      if (!supported()) return ios() && !standalone() ? "install" : "unsupported"
      if (Notification.permission === "denied") return "denied"
      const sub = await current().catch(() => null)
      if (!sub || Notification.permission !== "granted") return "off"
      // Sent again on every look, so a subscription the browser rotated is kept.
      json("POST", "/push/subscriptions", { subscription: sub.toJSON(), origin: location.origin }).catch(() => {})
      return "on"
    },
    // Call it from a tap: the browser asks the user only then.
    async enable({ test = true } = {}) {
      if (!supported()) throw new Error(ios() && !standalone() ? "先把这个 app 添加到主屏幕，再从主屏幕打开" : "this browser has no web push")
      const permission = await Notification.requestPermission()
      if (permission !== "granted") throw new Error("notifications were not allowed")
      const reg = await navigator.serviceWorker.register(swScope + "_sw.js", { scope: swScope })
      const { key } = await json("GET", "/push")
      const sub = (await reg.pushManager.getSubscription()) ||
        (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) }))
      await json("POST", "/push/subscriptions", { subscription: sub.toJSON(), origin: location.origin, test })
      return "on"
    },
    async disable() {
      const sub = await current().catch(() => null)
      if (sub) {
        await json("DELETE", "/push/subscriptions", { endpoint: sub.endpoint }).catch(() => {})
        await sub.unsubscribe()
      }
      return "off"
    },
    send: (n) => json("POST", "/push", n),
    schedule: async (pushes) => (await json("PUT", "/push/scheduled", { pushes })).scheduled,
    scheduled: async () => (await json("GET", "/push")).scheduled,
  }

  window.loom = {
    app,
    me: () => json("GET", "/me"),
    files,
    sessions,
    ask: async (agent, prompt) => (await json("POST", "/ask", { agent, prompt })).text,
    askJSON: async (agent, prompt) => parse(await window.loom.ask(agent, prompt)),
    jobs: { run: (name) => json("POST", `/jobs/${encodeURIComponent(name)}/run`) },
    notify: (notice) => json("POST", "/notify", notice),
    push,
    events,
    parse,
  }
})()
