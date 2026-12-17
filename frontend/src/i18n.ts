/**
 * The interface's language. Strings are written in English in the code and
 * wrapped in t(); a translation table maps each English string to its
 * Chinese. A string missing from the table shows in English, so nothing
 * breaks when a new one is added untranslated.
 *
 * Tables live in locales/zh/<Source>.json, one per source file, merged here.
 * Placeholders are {name}: t("{n} hidden", { n: 3 }).
 *
 * The choice is this device's (localStorage), like the appearance; "auto"
 * follows the browser. Changing it reloads the page, so no component needs
 * to listen for it.
 */
export type Lang = "auto" | "en" | "zh"

const KEY = "loom_lang"

export function langSetting(): Lang {
  const v = localStorage.getItem(KEY)
  return v === "en" || v === "zh" ? v : "auto"
}

export function setLang(lang: Lang) {
  if (lang === langSetting()) return
  if (lang === "auto") localStorage.removeItem(KEY)
  else localStorage.setItem(KEY, lang)
  location.reload()
}

function resolve(): "en" | "zh" {
  const s = langSetting()
  if (s !== "auto") return s
  return (navigator.languages?.[0] ?? navigator.language ?? "").toLowerCase().startsWith("zh") ? "zh" : "en"
}

/** The language in effect: "en" or "zh". */
export const lang = resolve()
document.documentElement.lang = lang === "zh" ? "zh-CN" : "en"

const table: Record<string, string> = {}
if (lang === "zh") {
  const files = import.meta.glob<Record<string, string>>("./locales/zh/*.json", { eager: true, import: "default" })
  for (const f of Object.values(files)) Object.assign(table, f)
}

export function t(text: string, vars?: Record<string, string | number>): string {
  const s = table[text] ?? text
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s
}

/**
 * The same English word meaning different things in different places ("Light"
 * text vs a light effort): tc("effort", "Light") looks up "effort|Light" and
 * falls back to the plain word.
 */
export function tc(context: string, text: string, vars?: Record<string, string | number>): string {
  const key = context + "|" + text
  return t(key in table ? key : text, vars)
}

/** For toLocaleString and Intl: the locale matching the interface. */
export const locale = lang === "zh" ? "zh-CN" : "en-US"
