import { useSyncExternalStore } from "react"
import { authHeaders, type AgentBackend } from "./api"

/**
 * Which agent CLIs this Loom offers and the one "+" starts a session on: the
 * server's `Loom.Backends`, one answer for every device. A switch only takes a
 * CLI out of the menus; nothing stops a session on one that is off. The last
 * answer is kept in localStorage so the menus are right before the fetch lands.
 */
export type Backends = {
  enabled: AgentBackend[]
  default: AgentBackend
  /** Those whose CLI the server found. */
  installed: AgentBackend[]
}

export const BACKENDS: { id: AgentBackend; label: string }[] = [
  { id: "claude_code", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "kiro", label: "Kiro" },
  { id: "agy", label: "Antigravity" },
  { id: "codebuddy", label: "CodeBuddy" },
  { id: "grok", label: "Grok" },
]

const KEY = "loom_backends"
const ALL = BACKENDS.map((b) => b.id)

function cached(): Backends {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null")
    if (saved && Array.isArray(saved.enabled) && saved.enabled.length) return saved
  } catch {
    // Unreadable: as if never fetched.
  }
  return { enabled: ALL, default: "claude_code", installed: ALL }
}

let state = cached()
const listeners = new Set<() => void>()

function set(next: Backends) {
  state = next
  localStorage.setItem(KEY, JSON.stringify(next))
  for (const l of listeners) l()
}

/** Fetch the server's answer. Quiet on failure: the cached one stands. */
export async function refreshBackends() {
  try {
    const res = await fetch("/api/backends", { headers: authHeaders() })
    if (res.ok) set(await res.json())
  } catch {
    // Offline: the cached answer stands.
  }
}

/** Save the switches and the default; shown at once, corrected by the reply. */
export async function saveBackends(enabled: AgentBackend[], def: AgentBackend) {
  set({ ...state, enabled, default: enabled.includes(def) ? def : enabled[0] })
  const res = await fetch("/api/backends", {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ enabled, default: def }),
  })
  if (res.ok) set(await res.json())
  else void refreshBackends()
}

export function useBackends(): Backends {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => state,
  )
}

/** The CLIs to list in a menu: those switched on, plus `keep` (a session's own). */
export function useOffered(keep?: string): { id: AgentBackend; label: string }[] {
  const { enabled } = useBackends()
  return BACKENDS.filter((b) => enabled.includes(b.id) || b.id === keep)
}

/** One plan limit: what is left (0..1) and when it fills up again. */
export type UsageMeter = {
  group: string | null
  label: string
  remaining: number
  resets_at: string | null
  used?: number
  limit?: number
}

/** A CLI's answer to "how much is left": `GET /api/backends/:kind/usage`. */
export type Usage = { meters: UsageMeter[]; plan: string | null; note: string | null; at: number }

const USAGE_KEY = "loom_backend_usage"

/** The last answer per CLI, kept so a reopened row shows something at once. */
export function cachedUsage(id: AgentBackend): Usage | null {
  try {
    return JSON.parse(localStorage.getItem(USAGE_KEY) ?? "{}")[id] ?? null
  } catch {
    return null
  }
}

/** Ask the CLI now (a few seconds); throws the server's reason on failure. */
export async function fetchUsage(id: AgentBackend): Promise<Usage> {
  const res = await fetch(`/api/backends/${id}/usage`, { headers: authHeaders() })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`)
  try {
    const all = JSON.parse(localStorage.getItem(USAGE_KEY) ?? "{}")
    localStorage.setItem(USAGE_KEY, JSON.stringify({ ...all, [id]: body }))
  } catch {
    // Storage full or unreadable: the answer is still shown.
  }
  return body
}

/** A model as the CLI lists it: `GET /api/backends/:kind/models`. */
export type CliModel = { id: string; name: string | null }

const MODELS_KEY = "loom_backend_models"
const MODELS_EVERY_MS = 10 * 60_000

function cachedModels(): Partial<Record<AgentBackend, CliModel[]>> {
  try {
    return JSON.parse(localStorage.getItem(MODELS_KEY) ?? "{}") ?? {}
  } catch {
    return {}
  }
}

let cliModels = cachedModels()
const asked: Partial<Record<AgentBackend, number>> = {}
const modelListeners = new Set<() => void>()

/**
 * Ask the CLI which models it has now (a second or two), at most every ten
 * minutes per CLI. Quiet on failure, and for a CLI that lists none: the last
 * answer, or the built-in `MODELS`, stands.
 */
export async function refreshModels(id: AgentBackend) {
  if (Date.now() - (asked[id] ?? 0) < MODELS_EVERY_MS) return
  asked[id] = Date.now()
  try {
    const res = await fetch(`/api/backends/${id}/models`, { headers: authHeaders() })
    const body = res.ok ? await res.json() : null
    if (!Array.isArray(body?.models) || body.models.length === 0) return
    cliModels = { ...cliModels, [id]: body.models }
    localStorage.setItem(MODELS_KEY, JSON.stringify(cliModels))
    for (const l of modelListeners) l()
  } catch {
    // Offline or storage full: what is shown stands.
  }
}

/** The CLI's own list, as last fetched; null before it ever answered. */
export function useCliModels(id: AgentBackend): CliModel[] | null {
  return useSyncExternalStore(
    (l) => {
      modelListeners.add(l)
      return () => modelListeners.delete(l)
    },
    () => cliModels[id] ?? null,
  )
}
