import { hardReload } from "./PullReload"

// An iPhone's home-screen app may start from its own old copy of the page,
// days behind, or be brought back still running it. What was added since is
// missing then, and what it loads on demand is no longer on the server. So
// the page asks which build is live and takes it.

const TRIED = "loom_fresh"
// Out of sight this long, a phone's page may be reloaded as it comes back.
const AWAY_MS = 10 * 60_000

const entry = (html: string) => /\/assets\/index-[\w-]+\.js/.exec(html)?.[0]

/** Reload past the cache, but once a build: a reload that didn't help is not repeated. */
function renew(build: string) {
  if (sessionStorage.getItem(TRIED) === build) return
  sessionStorage.setItem(TRIED, build)
  void hardReload()
}

async function check(still: () => boolean) {
  const mine = entry(document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src ?? "")
  if (!mine) return // Under Vite's own server.
  const res = await fetch("/", { cache: "no-store", credentials: "same-origin" }).catch(() => null)
  const live = res?.ok ? entry(await res.text()) : undefined
  if (live && live !== mine && still()) renew(live)
}

export function keepFresh() {
  const opened = Date.now()
  // An answer that took long finds the user at work: next time, then.
  void check(() => Date.now() - opened < 5000)

  // A part loaded on demand that is gone: this page's build was replaced.
  window.addEventListener("vite:preloadError", () => void check(() => true))

  // Not at a desk, where a page out of sight may be recording a meeting.
  if (!window.matchMedia("(pointer: coarse)").matches) return
  let away = 0
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") away = Date.now()
    else if (away && Date.now() - away > AWAY_MS) {
      const back = Date.now()
      void check(() => Date.now() - back < 5000)
    }
  })
}
