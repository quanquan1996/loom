import { t } from "./i18n"

export class UnauthorizedError extends Error {
  constructor() {
    super("unauthorized")
    this.name = "UnauthorizedError"
  }
}

// Token lives in localStorage, so it survives the app being closed. On iOS the
// only way to reload a home-screen web app is to kill it, and sessionStorage
// made every reload a password prompt. The server's 30-day max_age is what
// eventually logs a device out.
const TOKEN_KEY = "loom_token"

// Who to tell when the server stops accepting the token. Set once by `App`.
let unauthorizedListener: (() => void) | null = null

export function onUnauthorized(listener: () => void) {
  unauthorizedListener = listener
}

// A 401 means the token is dead — expired after its 30 days, or signed with a
// secret that has since changed. Kept, it would be sent forever, so it goes and
// the app falls back to the login screen.
function unauthorized(): UnauthorizedError {
  clearToken()
  unauthorizedListener?.()
  return new UnauthorizedError()
}

/**
 * Ask the server whether the token is still good, logging out if not.
 *
 * Needed because most of the app talks over the socket, and a socket refused
 * at connect only reports "error" — the same as being offline. One HTTP request
 * tells the two apart.
 */
export async function checkAuth(): Promise<void> {
  if (!getToken()) return
  const res = await fetch("/api/auth", { headers: authHeaders() }).catch(() => null)
  if (res?.status === 401) unauthorized()
  // A token from before per-device logins comes back with one of its own.
  if (res?.ok) {
    const data: AuthOverview = await res.json()
    if (data.token) setToken(data.token)
  }
}

export function getToken(): string | null {
  const token = localStorage.getItem(TOKEN_KEY)
  if (token) return token

  // A login from before the move. Carried over once rather than asking again.
  const old = sessionStorage.getItem(TOKEN_KEY)
  if (old) {
    localStorage.setItem(TOKEN_KEY, old)
    sessionStorage.removeItem(TOKEN_KEY)
  }
  return old
}

export function setToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token)
}

export function clearToken() {
  localStorage.removeItem(TOKEN_KEY)
  sessionStorage.removeItem(TOKEN_KEY)
}

/**
 * The password. `{ token }` when it got in, or `{ pending }` when a device
 * already signed in has to allow it first (see `Loom.Auth`); wait on that with
 * `pollLogin`.
 */
export type LoginResult = { token: string } | { pending: { id: string; poll: string; expiresIn: number } }

export async function login(password: string): Promise<LoginResult> {
  const res = await fetch("/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  })
  if (res.status === 401) throw new Error("invalid_password")
  if (res.status === 429) throw new Error("too_many_attempts")
  if (!res.ok) throw new Error(`login failed: ${res.status}`)
  const data = await res.json()
  if (res.status === 202) {
    return { pending: { id: data.pending, poll: data.poll, expiresIn: data.expires_in } }
  }
  setToken(data.token)
  return { token: data.token }
}

/** `"ok"` once allowed (the token is kept), `"waiting"`, `"denied"` or `"expired"`. */
export async function pollLogin(id: string, poll: string): Promise<"ok" | "waiting" | "denied" | "expired"> {
  const res = await fetch("/api/login/poll", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, poll }),
  })
  if (res.status === 202) return "waiting"
  if (res.status === 403) return "denied"
  if (res.status === 410) return "expired"
  if (!res.ok) throw new Error(`poll failed: ${res.status}`)
  setToken((await res.json()).token)
  return "ok"
}

export function cancelLogin(id: string, poll: string): void {
  fetch("/api/login/cancel", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, poll }),
  }).catch(() => {})
}

// ── Passkeys, logins, pending sign-ins; see `Loom.Auth` ─────────────────

export type AuthOptions = { passkey: boolean }

export type Passkey = {
  id: string
  name: string
  rp_id: string
  created_at: string
  last_used_at: string | null
}

export type Login = {
  id: string
  name: string
  method: string
  ip: string | null
  created_at: string
  last_seen_at: string
}

/** A password sign-in waiting for a signed-in device to allow it. */
export type PendingSignIn = {
  id: string
  name: string
  ip: string | null
  requested_at: string
  expires_in: number
}

export type AuthOverview = {
  passkeys: Passkey[]
  logins: Login[]
  pending: PendingSignIn[]
  idle_days: number
  current: string
  token?: string
}

/** What the sign-in page offers. */
export async function authOptions(): Promise<AuthOptions> {
  const res = await fetch("/api/auth/options")
  if (!res.ok) throw new Error(`authOptions failed: ${res.status}`)
  return res.json()
}

/** Whether this browser can make or use a passkey at all. */
export function passkeysSupported(): boolean {
  return typeof window.PublicKeyCredential === "function"
}

const b64url = {
  encode(buf: ArrayBuffer): string {
    let s = ""
    for (const b of new Uint8Array(buf)) s += String.fromCharCode(b)
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
  },
  decode(text: string): Uint8Array<ArrayBuffer> {
    const s = atob(text.replace(/-/g, "+").replace(/_/g, "/"))
    const out = new Uint8Array(s.length)
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
    return out
  },
}

/**
 * Sign in with a passkey: Face ID, Touch ID, Windows Hello, or a phone nearby.
 * No list of credentials is sent, so the browser offers whichever passkeys it
 * has for this site.
 */
export async function passkeyLogin(): Promise<string> {
  const ch = await fetch("/api/auth/passkey/challenge", { method: "POST" })
  if (!ch.ok) throw new Error(`challenge failed: ${ch.status}`)
  const { challenge } = await ch.json()

  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: b64url.decode(challenge),
      rpId: location.hostname,
      userVerification: "required",
      timeout: 120_000,
    },
  })) as PublicKeyCredential | null
  if (!cred) throw new Error("cancelled")
  const response = cred.response as AuthenticatorAssertionResponse

  const res = await fetch("/api/auth/passkey/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: cred.id,
      client_data: b64url.encode(response.clientDataJSON),
      authenticator_data: b64url.encode(response.authenticatorData),
      signature: b64url.encode(response.signature),
    }),
  })
  if (!res.ok) throw new Error("passkey_refused")
  const data = await res.json()
  setToken(data.token)
  return data.token
}

export async function authOverview(): Promise<AuthOverview> {
  const res = await fetch("/api/auth", { headers: authHeaders() })
  if (res.status === 401) throw unauthorized()
  if (!res.ok) throw new Error(`authOverview failed: ${res.status}`)
  return res.json()
}

/** Make a passkey on this device (or a phone nearby) and register it. */
export async function registerPasskey(password: string): Promise<Passkey> {
  const ch = await fetch("/api/auth/passkeys/challenge", { method: "POST", headers: authHeaders() })
  if (ch.status === 401) throw unauthorized()
  if (!ch.ok) throw new Error(`challenge failed: ${ch.status}`)
  const { challenge, exclude } = (await ch.json()) as { challenge: string; exclude: string[] }

  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: b64url.decode(challenge),
      rp: { id: location.hostname, name: "Loom" },
      // One user per Loom, so a fixed handle. A device that already has one
      // says so, from `excludeCredentials`.
      user: {
        id: new TextEncoder().encode("loom"),
        name: `loom@${location.hostname}`,
        displayName: "Loom",
      },
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      attestation: "none",
      excludeCredentials: exclude.map((id) => ({ type: "public-key", id: b64url.decode(id) })),
      timeout: 120_000,
    },
  })) as PublicKeyCredential | null
  if (!cred) throw new Error("cancelled")
  const response = cred.response as AuthenticatorAttestationResponse
  const publicKey = response.getPublicKey()
  if (!publicKey) throw new Error(t("This browser did not give the passkey's public key"))

  const res = await fetch("/api/auth/passkeys", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({
      id: cred.id,
      client_data: b64url.encode(response.clientDataJSON),
      authenticator_data: b64url.encode(response.getAuthenticatorData()),
      public_key: b64url.encode(publicKey),
      password,
    }),
  })
  if (res.status === 401) throw new Error(t("Wrong password"))
  if (res.status === 429) throw new Error(t("Too many tries — wait a few minutes"))
  if (res.status === 403) throw new Error(t("Reload Loom first, then try again"))
  if (!res.ok) throw new Error(t("Passkey refused: {error}", { error: (await res.json()).error }))
  return (await res.json()).passkey
}

export async function deletePasskey(id: string): Promise<void> {
  await authDelete(`/api/auth/passkeys/${encodeURIComponent(id)}`)
}

export async function revokeLogin(id: string): Promise<void> {
  await authDelete(`/api/auth/logins/${encodeURIComponent(id)}`)
}

/** Allow or deny a pending password sign-in from another device. */
export async function decideSignIn(id: string, allow: boolean): Promise<void> {
  const res = await fetch(`/api/auth/pending/${encodeURIComponent(id)}/${allow ? "approve" : "deny"}`, {
    method: "POST",
    headers: authHeaders(),
  })
  if (res.status === 401) throw unauthorized()
  if (res.status === 410) throw new Error(t("That request has already expired"))
  if (res.status === 403) throw new Error(t("Reload Loom first, then try again"))
  if (!res.ok) throw new Error(`decideSignIn failed: ${res.status}`)
}

async function authDelete(path: string): Promise<void> {
  const res = await fetch(path, { method: "DELETE", headers: authHeaders() })
  if (res.status === 401) throw unauthorized()
  if (!res.ok) throw new Error(`${path} failed: ${res.status}`)
}

export function authHeaders(): Record<string, string> {
  const t = getToken()
  return t ? { Authorization: `Bearer ${t}` } : {}
}

export type SessionInfo = {
  id: string
  title: string | null
  created_at: number
  cols: number
  rows: number
  // The device the shell runs on, or null for this server.
  node: string | null
}

export async function listSessions(): Promise<SessionInfo[]> {
  const res = await fetch("/api/sessions", { headers: authHeaders() })
  if (res.status === 401) throw unauthorized()
  if (!res.ok) throw new Error(`listSessions failed: ${res.status}`)
  const data = await res.json()
  return data.sessions
}

export async function createSession(title?: string, node?: string): Promise<SessionInfo> {
  const res = await fetch("/api/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ ...(title && { title }), ...(node && { node }) }),
  })
  if (res.status === 401) throw unauthorized()
  if (!res.ok) throw new Error(`createSession failed: ${res.status}`)
  return res.json()
}

export async function deleteSession(id: string): Promise<void> {
  const res = await fetch(`/api/sessions/${id}`, {
    method: "DELETE",
    headers: authHeaders(),
  })
  if (res.status === 401) throw unauthorized()
  if (!res.ok && res.status !== 404) {
    throw new Error(`deleteSession failed: ${res.status}`)
  }
}

// Reported verbatim by whichever backend ran the turn, and the two disagree
// about almost every key. Nothing here depends on the shape, so it stays
// opaque rather than being flattened into a lowest common denominator.
export type AgentUsage = Record<string, unknown>

export type AgentBackend = "claude_code" | "codex" | "kiro" | "agy" | "codebuddy" | "grok"

/**
 * `classifying` is a new session's first message waiting for its project to be
 * picked (seconds). No turn exists yet: nothing to stop, and anything typed
 * meanwhile goes out with that first message.
 *
 * `starting` is the gap between asking the backend to begin and it saying
 * anything — a cold Claude Code process takes seconds to boot.
 * Without a state for it the UI looks hung.
 *
 * `interrupted` is not a transition but a resting state: the turn was stopped
 * and the queue is parked until the user types.
 */
export type AgentStatus = "idle" | "classifying" | "starting" | "running" | "interrupted"

/** Whether a session in `status` will start or finish a turn on its own. */
export const isBusyStatus = (status: AgentStatus | string | undefined): boolean =>
  status === "classifying" || status === "starting" || status === "running"

export type AgentInfo = {
  id: string
  title: string | null
  backend: AgentBackend
  backend_label: string
  // The project it was made in, for good; null outside any. Older servers do
  // not send it.
  project_id?: string | null
  // Shown above everything else in the sidebar.
  pinned?: boolean
  // When the user archived it (ms), or null. Only the page reads it; see
  // `isArchived`.
  archived_at?: number | null
  // When the user marked it done (ms), or null: out of the sidebar's Working.
  done_at?: number | null
  // The start of its last reply, as plain text, for a Working card.
  preview?: string | null
  // Where it got to, in a sentence, once a turn has sat unanswered for ten
  // minutes; null once the user writes again.
  recap?: string | null
  // "dream" for a scope's sleep session, which the lists leave out and the
  // moon opens; see `Sleep.tsx`. "employee_chat" and "employee_work" for a
  // virtual employee's, opened from its page; see `Employees.tsx`. "bell" for
  // the bell's chat; "task" for a task's own session, opened from the task;
  // "notice" for a bell notice's own, listed once the user wrote in it.
  // Older servers do not send it.
  kind?: "dream" | "employee_chat" | "employee_work" | "employee_setup" | "bell" | "task" | "incognito" | "notice" | null
  employee_id?: string | null
  // A voice chat (agy): the page offers a call, `Loom.Voice`; `in_call` while
  // one is going on. Older servers do not send them.
  voice?: boolean
  in_call?: boolean
  // When a safety classifier stopped the model here (ms), and why; a session
  // kept for a fixed job is then carried on in a fresh one. See
  // `Loom.Agent.flagged?/1`. Older servers do not send it.
  flagged_at?: number | null
  flagged_category?: string | null
  // The sessions this one carries on from, newest first, shown above it as
  // one thread.
  earlier?: string[]
  // How far the user has read; with `seq`, the moon's unread mark.
  seen_seq?: number
  // Where the agent last said something; past `seen_seq`, a conversation is
  // unread. Older servers do not send it.
  reply_seq?: number
  // The thinking level from the next turn on; null for the model's default.
  // See `EFFORTS` for what each agent takes. Older servers do not send it.
  effort?: string | null
  // The model from the next turn on; null for the agent's default. See
  // `MODELS`. Older servers do not send it.
  model?: string | null
  created_at: number
  // The last message either way, as ms since the epoch: what orders the
  // sidebar and what its age shows. Older servers do not send it.
  last_active_at?: number
  status: AgentStatus
  queued: number
  // The parked messages themselves, so an interrupted session can show what is
  // waiting and let the user drop a line that no longer applies.
  queue: string[]
  usage: AgentUsage | null
  // How big the conversation is now, from the backend's own last API call —
  // never the turn's cumulative token traffic, which is several times larger.
  context_tokens: number
  context_window: number | null
  turns: number
  // Orders summaries from the lobby channel: the higher one is newer.
  seq: number
}

export async function listAgents(): Promise<AgentInfo[]> {
  const res = await fetch("/api/agents", { headers: authHeaders() })
  if (res.status === 401) throw unauthorized()
  if (!res.ok) throw new Error(`listAgents failed: ${res.status}`)
  const data = await res.json()
  return data.sessions
}

// What the lobby's join left out (see `Loom.Agent.Window`): older Recents
// (`before`), a project's, the archived, or some by id. `more` and `before`
// say whether and from where Recents goes on.
export type AgentPage = { sessions: AgentInfo[]; more: boolean; before: number | null }

export async function moreAgents(
  query: { before: number } | { project: string } | { archived: true } | { ids: string[] },
): Promise<AgentPage> {
  const params = new URLSearchParams(
    "ids" in query
      ? { ids: query.ids.join(",") }
      : "before" in query
        ? { before: String(query.before) }
        : "project" in query
          ? { project: query.project }
          : { archived: "1" },
  )
  const res = await fetch(`/api/agents/more?${params}`, { headers: authHeaders() })
  if (res.status === 401) throw unauthorized()
  if (!res.ok) throw new Error(`moreAgents failed: ${res.status}`)
  return res.json()
}

// `backend` is required and permanent: the conversation lives in that engine's
// own store, so there is nothing to migrate if it changes later. So is the
// project: its workspace becomes the session's working directory.
// Incognito: out of Recents, in a sandbox of its own (see `Loom.Agent.Sandbox`).
export async function createAgent(
  backend: AgentBackend,
  projectId?: string | null,
  incognito?: boolean,
  model?: string | null,
  id?: string,
  voice?: boolean,
): Promise<AgentInfo> {
  const body: Record<string, unknown> = { backend }
  if (id) body.id = id
  if (voice) body.voice = true
  if (projectId) body.project_id = projectId
  else if (incognito) body.incognito = true
  if (model) body.model = model
  const res = await fetch("/api/agents", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(body),
    // Made in the background (see `createAgentLater`), so a weak network gets
    // an answer and a retry rather than a wait with no end.
    signal: id ? AbortSignal.timeout(20_000) : undefined,
  })
  if (res.status === 401) throw unauthorized()
  if (!res.ok) throw new Error(`createAgent failed: ${res.status}`)
  return res.json()
}

// ── A new chat, open before the server has it ──────────────────────────────
//
// New chat shows the conversation at once, under an id made here, and asks
// the server for it in the background: on a slow network the user is already
// typing. The channel join, a message and its uploads wait for `whenCreated`.
// The same id may be asked for again, so a retry after a lost reply returns
// the session already made; a failed attempt is tried again by whatever needs
// it next (a resend).

type Creating = {
  info: AgentInfo
  make: () => Promise<AgentInfo>
  attempt: Promise<AgentInfo> | null
  done: boolean
}
const creating = new Map<string, Creating>()

export function newAgentId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(9))
  return "a_" + btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_")
}

/** Starts making the session; returns at once with a stand-in to show. */
export function createAgentLater(
  backend: AgentBackend,
  projectId?: string | null,
  incognito?: boolean,
  model?: string | null,
  voice?: boolean,
): { info: AgentInfo; made: Promise<AgentInfo> } {
  const id = newAgentId()
  const now = Date.now()
  const info: AgentInfo = {
    id,
    title: voice ? "Voice chat" : null,
    backend,
    backend_label: backend,
    voice: voice || undefined,
    project_id: projectId ?? null,
    kind: incognito && !projectId ? "incognito" : null,
    model: model ?? null,
    created_at: now,
    last_active_at: now,
    status: "idle",
    queued: 0,
    queue: [],
    usage: null,
    context_tokens: 0,
    context_window: null,
    turns: 0,
    // Below anything the server sends, so its own summary replaces this.
    seq: -1,
  }
  const make = (): Promise<AgentInfo> =>
    createAgent(backend, projectId, incognito, model, id, voice).then(
      (made) => {
        entry.done = true
        return made
      },
      (e) => {
        entry.attempt = null
        throw e
      },
    )
  const entry: Creating = { info, make, attempt: null, done: false }
  entry.attempt = make()
  creating.set(id, entry)
  return { info, made: entry.attempt }
}

/** Resolves once the server has the session; tries again after a failure. */
export function whenCreated(id: string): Promise<unknown> {
  const entry = creating.get(id)
  if (!entry || entry.done) return Promise.resolve()
  if (!entry.attempt) entry.attempt = entry.make()
  return entry.attempt
}

/**
 * For a request about a session, given its id or its `/api/agents/<id>` URL:
 * a new chat's waits until the server has it. A failure is the request's to
 * report, so it goes ahead either way.
 */
function untilMade(idOrUrl: string): Promise<unknown> {
  const id = idOrUrl.match(/^\/api\/agents\/(a_[^/?]+)/)?.[1] ?? idOrUrl
  return whenMade(id).catch(() => {})
}

/** `whenCreated`, tried again every 2 s for as long as a message waits (20 s). */
export async function whenMade(id: string, until = Date.now() + 20_000): Promise<unknown> {
  try {
    return await whenCreated(id)
  } catch (e) {
    if (Date.now() > until) throw e
    await new Promise((r) => setTimeout(r, 2000))
    return whenMade(id, until)
  }
}

/** Stand-ins the server does not list yet, to keep through a fresh list. */
export function stillCreating(): AgentInfo[] {
  return [...creating.values()].filter((c) => !c.done).map((c) => c.info)
}

// ── A change shown before the server has it ─────────────────────────────────
//
// The app registers how to show a session and how to say a change failed;
// `changeAgent` shows its guess through it at once, then the server's answer,
// or puts the session back and says why.

type Shown = { upsert: (s: AgentInfo) => void; oops: (message: string) => void }
let shown: Shown | null = null
export function showChangesWith(to: Shown): () => void {
  shown = to
  return () => {
    if (shown === to) shown = null
  }
}

export function changeAgent(before: AgentInfo, attrs: Parameters<typeof updateAgent>[1]): void {
  const guess: AgentInfo = { ...before }
  if (attrs.pinned !== undefined) guess.pinned = attrs.pinned
  if (attrs.archived !== undefined) guess.archived_at = attrs.archived ? Date.now() : null
  if (attrs.done) guess.done_at = Date.now()
  if (attrs.project_id !== undefined) guess.project_id = attrs.project_id
  if (attrs.seen_seq !== undefined) guess.seen_seq = attrs.seen_seq
  if (attrs.model !== undefined) guess.model = attrs.model
  if (attrs.effort !== undefined) guess.effort = attrs.effort
  shown?.upsert(guess)
  updateAgent(before.id, attrs).then(
    (s) => shown?.upsert(s),
    (e: Error) => {
      shown?.upsert(before)
      shown?.oops(t("Couldn't save that — {error}", { error: e.message }))
    },
  )
}

// Local to loom — a sidebar label, never pushed to the backend.
export async function renameAgent(
  id: string,
  title: string,
): Promise<AgentInfo> {
  await untilMade(id)
  const res = await fetch(`/api/agents/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ title }),
  })
  if (res.status === 401) throw unauthorized()
  if (!res.ok) throw new Error(`renameAgent failed: ${res.status}`)
  return res.json()
}

/**
 * The thinking levels each agent takes, lowest first: Claude Code's
 * `--effort`, Codex's per-turn `effort`. Mirrors `Loom.Agent.Backend.efforts/1`;
 * Kiro has none, and Antigravity's level is part of the model id.
 */
export const EFFORTS: Record<AgentBackend, string[]> = {
  claude_code: ["low", "medium", "high", "xhigh", "max"],
  codex: ["low", "medium", "high", "xhigh"],
  kiro: [],
  agy: [],
  codebuddy: [],
  grok: [],
}

/**
 * The models offered for each agent, besides its default and "Other…" (any
 * id, typed): Bedrock's for Claude Code — `opus` and `fable` are Claude
 * Code's aliases for the newest of each, so they move on as it updates
 * (its `sonnet`/`haiku` still mean 4.5 on Bedrock, hence the full ids) — Bedrock Mantle's for Codex (`~/.codex/config.toml`), and what
 * `kiro-cli chat --list-models` and `agy models` list (agy 1.5.26, 2026-12-08). The server takes any id; this is only
 * the menu, and for agy and Kiro only until their CLI's own list arrives
 * (`refreshModels` in backends.ts).
 */
export const MODELS: Record<AgentBackend, string[]> = {
  claude_code: [
    "opus",
    "fable",
    "us.anthropic.claude-sonnet-5-5",
    "us.anthropic.claude-haiku-5-5",
  ],
  codex: ["openai.gpt-6-astra", "openai.gpt-6.1-sol", "openai.gpt-6.1-terra", "openai.gpt-6-luna", "openai.gpt-5.5"],
  // Kiro's default is "auto", which picks per task.
  kiro: [
    "claude-opus-5.5",
    "claude-fable-5.1",
    "claude-sonnet-5",
    "gpt-5.6-sol",
    "gpt-5.6-terra",
    "glm-5",
    "deepseek-3.2",
  ],
  // Antigravity's ids end in the thinking level; its default is the account's.
  agy: [
    "gemini-4-neon-high",
    "gemini-4-neon-medium",
    "gemini-4-carbon-high",
    "gemini-4-hydrogen-high",
    "claude-opus-5-5-high",
    "claude-sonnet-5-5-high",
  ],
  // From `codebuddy --help`; which of them an account may use depends on its login.
  codebuddy: ["hy4-preview", "deepseek-v4.1-flash", "glm-5.3", "kimi-k3", "gpt-6-astra", "gpt-5.6-sol", "gemini-3.5-flash"],
  // What `grok agent stdio` lists when it starts.
  grok: ["grok-4.7"],
}

/**
 * A model id as a person says it: `us.anthropic.claude-opus-5-5` and Kiro's
 * `claude-opus-5.5` are both "Opus 5.5", `openai.gpt-6-astra` "GPT-6 Astra".
 */
export function modelName(id: string): string {
  const alias = id.match(/^(opus|fable|sonnet|haiku)(\[1m\])?$/)
  if (alias) return `${alias[1][0].toUpperCase()}${alias[1].slice(1)} (latest)`
  const bare = id.replace(/\[.*\]$/, "").replace(/^(us|eu|apac|global)\./, "").replace(/^(anthropic|openai)\./, "")
  // Antigravity's: `gemini-4-neon-high` is "Gemini 4 Neon (High)", and its Claude ids keep their level too.
  const level = bare.match(/^(gemini|claude)-(.+)-(low|medium|high|xhigh)$/)
  if (level) {
    const base = level[1] === "claude" ? modelName(`claude-${level[2]}`) : "Gemini " + level[2].split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ")
    return `${base} (${level[3] === "xhigh" ? "XHigh" : level[3][0].toUpperCase() + level[3].slice(1)})`
  }
  const claude = bare.match(/^claude-([a-z]+)-(\d+)(?:[-.](\d))?(?![\d])/)
  if (claude) {
    const [, family, major, minor] = claude
    return `${family[0].toUpperCase()}${family.slice(1)} ${major}${minor ? "." + minor : ""}`
  }
  const gpt = bare.match(/^gpt-([\d.]+)(?:-(.+))?$/)
  if (gpt) return `GPT-${gpt[1]}${gpt[2] ? " " + gpt[2][0].toUpperCase() + gpt[2].slice(1) : ""}`
  return bare === "auto" ? "Auto" : bare
}

/**
 * Archived, and not used since: out of the lists, in Settings → Archived.
 * Writing in one (or a task writing in it) brings it back by itself.
 */
export const isArchived = (s: AgentInfo) =>
  s.archived_at != null && (s.last_active_at ?? 0) <= s.archived_at

/**
 * Pin or unpin a session, archive it, or move it into a project (null: out of any). A
 * move is refused mid-turn; the server says so.
 */
export function updateAgent(
  id: string,
  attrs: {
    pinned?: boolean
    archived?: boolean
    done?: boolean
    project_id?: string | null
    seen_seq?: number
    effort?: string | null
    model?: string | null
    /** false keeps an incognito session: into Recents, out of its sandbox. */
    incognito?: false
  },
): Promise<AgentInfo> {
  return apiCall(`/api/agents/${id}`, { method: "PATCH", body: JSON.stringify(attrs) })
}

/**
 * Carry a session on in a new one, which starts on a handoff summary: a copy
 * of its conversation when that is healthy, else it reads it. The new session,
 * on `backend` if given (another engine always reads it).
 */
export function continueAgent(id: string, backend?: AgentBackend): Promise<AgentInfo> {
  return apiCall(`/api/agents/${id}/continue`, {
    method: "POST",
    ...(backend ? { body: JSON.stringify({ backend }) } : {}),
  })
}

/** A session's unsent composer text, on the server; "" when there is none. */
export function getDraft(id: string): Promise<{ text: string }> {
  return apiCall(`/api/agents/${id}/draft`, { method: "GET" })
}

/** Replace it; "" clears it. `keepalive` lets it outlive the page going away. */
export function putDraft(id: string, text: string, keepalive = false): Promise<{ text: string }> {
  return apiCall(`/api/agents/${id}/draft`, { method: "PUT", body: JSON.stringify({ text }), keepalive })
}

// Permanent: the server discards the session's history too, otherwise it would
// reappear at the next boot when Bootstrap restores everything on disk.
export async function deleteAgent(id: string): Promise<void> {
  await untilMade(id)
  const res = await fetch(`/api/agents/${id}`, {
    method: "DELETE",
    headers: authHeaders(),
  })
  if (res.status === 401) throw unauthorized()
  if (!res.ok && res.status !== 404) {
    throw new Error(`deleteAgent failed: ${res.status}`)
  }
}

/**
 * A file stored under the session's own directory, as the server named it.
 *
 * `path` is absolute and goes to the model in the message it receives; the
 * backend reads it with its own tools. The server re-checks it belongs to this
 * session on submit, so a rewritten path is refused rather than read.
 */
export type AgentFile = {
  name: string
  path: string
  size: number
  content_type: string
}

/**
 * One entry of a turn's outputs: a file directly in `output/`, or a whole
 * directory (`kind: "dir"`) however many files changed in it. A directory with
 * an `index.html` is a page for the canvas. Events from before directories were
 * grouped have no `kind` and are files.
 */
export type OutputFile = AgentFile & {
  kind?: "file" | "dir"
  // Directories only: how many files, and the page to open if there is one.
  files?: number
  index?: string | null
  // Already announced by an earlier turn and rewritten since.
  updated: boolean
}

/** One file in a session's `files/` or `output/`, as the file browser lists it. */
export type TreeFile = {
  path: string
  size: number
  // Seconds since the epoch.
  mtime: number
}

/**
 * Everything the session holds: what the user attached, what the agent made,
 * and, in a project, the workspace its sessions share — capped, so
 * `workspace_truncated` says when there is more than was listed.
 */
export type SessionTree = {
  files: TreeFile[]
  output: TreeFile[]
  workspace?: TreeFile[]
  workspace_truncated?: boolean
}

export async function sessionTree(id: string): Promise<SessionTree> {
  await untilMade(id)
  const res = await fetch(`/api/agents/${id}/tree`, { headers: authHeaders() })
  if (res.status === 401) throw unauthorized()
  if (!res.ok) throw new Error(t("could not list the files: {status}", { status: res.status }))
  return res.json()
}

export function outputUrl(id: string, path: string): string {
  return `/api/agents/${id}/output/${path.split("/").map(encodeURIComponent).join("/")}`
}

/** Where an attachment can be read back. `path` is the one `store` returned. */
export function attachmentUrl(id: string, path: string): string {
  return `/api/agents/${id}/files/${encodeURIComponent(path.split("/").pop() ?? path)}`
}

// One object URL per file, for the life of the page: a transcript re-renders
// and remounts constantly, and a thumbnail must not be fetched each time.
const blobs = new Map<string, Promise<string>>()

/**
 * Whether a file of this type may be shown as a thumbnail. Not SVG: it is a
 * document that can carry script, and an object URL has loom's own origin — an
 * `<img>` would not run it, but "open image in new tab" would, with the login
 * token in reach.
 */
export const isThumbnail = (contentType: string | undefined) =>
  !!contentType?.startsWith("image/") && !contentType.startsWith("image/svg")

/**
 * An authenticated file as something `<img src>` can show.
 *
 * The routes are behind the bearer token, which an `<img>` cannot send, so the
 * file is fetched and handed over as an object URL.
 */
export function blobUrl(url: string): Promise<string> {
  let p = blobs.get(url)
  if (!p) {
    p = fetch(url, { headers: authHeaders() }).then(async (res) => {
      if (res.status === 401) throw unauthorized()
      if (!res.ok) throw new Error(`${res.status}`)
      return URL.createObjectURL(await res.blob())
    })
    // A failure is kept too: the transcript re-renders on every delta, and
    // retrying each time would be a request per streamed chunk. A reload
    // starts over.
    p.catch(() => {})
    blobs.set(url, p)
  }
  return p
}

/**
 * Hand `blobUrl` a copy it already has: the image a user just attached is on
 * this device, so its bubble needs no round trip.
 */
export function seedBlobUrl(url: string, objectUrl: string) {
  if (!blobs.has(url)) blobs.set(url, Promise.resolve(objectUrl))
}

/**
 * Download one of a session's outputs.
 *
 * Fetched rather than linked: the route is behind the bearer token, and an
 * `<a href>` cannot send one. The blob is handed to a throwaway link so the
 * browser treats it as a download under the file's own name.
 */
export async function downloadAgentOutput(id: string, path: string): Promise<void> {
  await download(outputUrl(id, path), path.split("/").pop() ?? path)
}

/** One file of the session's project workspace, by its path there. */
export async function downloadWorkspaceFile(id: string, path: string): Promise<void> {
  const url = `/api/agents/${id}/workspace/${path.split("/").map(encodeURIComponent).join("/")}`
  await download(url, path.split("/").pop() ?? path)
}

/** A project's workspace, for its page; past the cap, `truncated`. */
export async function projectTree(id: string): Promise<{ files: TreeFile[]; truncated: boolean }> {
  const res = await fetch(`/api/projects/${id}/tree`, { headers: authHeaders() })
  if (res.status === 401) throw unauthorized()
  if (!res.ok) throw new Error(t("could not list the files: {status}", { status: res.status }))
  return res.json()
}

export async function downloadProjectFile(id: string, path: string): Promise<void> {
  const url = `/api/projects/${id}/files/${path.split("/").map(encodeURIComponent).join("/")}`
  await download(url, path.split("/").pop() ?? path)
}

/** One attachment, by its stored name, handed to the browser as a download. */
export async function downloadAttachment(id: string, name: string): Promise<void> {
  await download(attachmentUrl(id, name), name)
}

/** One output directory as a zip, built by the server. */
export async function downloadAgentZip(id: string, path: string): Promise<void> {
  const url = `/api/agents/${id}/zip/${path.split("/").map(encodeURIComponent).join("/")}`
  await download(url, `${path.split("/").pop() ?? path}.zip`)
}

async function download(url: string, filename: string): Promise<void> {
  const res = await fetch(url, { headers: authHeaders() })
  if (res.status === 401) throw unauthorized()
  if (res.status === 404) throw new Error(t("the file is no longer there"))
  if (res.status === 413) throw new Error(t("too big to zip (over 1 GB)"))
  if (!res.ok) throw new Error(t("download failed: {status}", { status: res.status }))

  // Typed as opaque bytes: an HTML or SVG blob that a browser navigated to
  // instead of saving would run on loom's origin.
  const blob = new Blob([await res.blob()], { type: "application/octet-stream" })
  const href = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = href
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Revoked late: Safari reads the blob after `click()` returns.
  setTimeout(() => URL.revokeObjectURL(href), 60_000)
}

// The canvas's signed prefixes per session, re-fetched well before the
// server's one-day expiry.
export type CanvasBases = { output: string; files: string }
const canvasBases = new Map<string, { at: number; bases: Promise<CanvasBases> }>()
const CANVAS_TTL = 12 * 60 * 60 * 1000

/**
 * Where this session's outputs are served to the canvas iframe — a signed
 * `/canvas/<id>/<token>/` prefix, because an iframe cannot send the bearer
 * header — and its attachments, under `/canvas-files/<id>/<token>/`. See
 * `LoomWeb.CanvasController`.
 */
export function canvasBase(id: string): Promise<CanvasBases> {
  const cached = canvasBases.get(id)
  if (cached && Date.now() - cached.at < CANVAS_TTL) return cached.bases

  const bases = untilMade(id).then(() => fetch(`/api/agents/${id}/canvas`, { method: "POST", headers: authHeaders() })).then(
    async (res) => {
      if (res.status === 401) throw unauthorized()
      if (!res.ok) throw new Error(`canvas failed: ${res.status}`)
      const body = await res.json()
      return { output: body.base as string, files: body.files as string }
    },
  )
  bases.catch(() => canvasBases.delete(id))
  canvasBases.set(id, { at: Date.now(), bases })
  return bases
}

const projectBases = new Map<string, { at: number; base: Promise<string> }>()

/**
 * Where a project's workspace is served to the project page's viewer: a signed
 * `/project-files/<id>/<token>/` prefix, for the same reason as `canvasBase`.
 */
export function projectBase(id: string): Promise<string> {
  const cached = projectBases.get(id)
  if (cached && Date.now() - cached.at < CANVAS_TTL) return cached.base

  const base = fetch(`/api/projects/${id}/canvas`, { method: "POST", headers: authHeaders() }).then(async (res) => {
    if (res.status === 401) throw unauthorized()
    if (!res.ok) throw new Error(`viewer failed: ${res.status}`)
    return (await res.json()).base as string
  })
  base.catch(() => projectBases.delete(id))
  projectBases.set(id, { at: Date.now(), base })
  return base
}

/**
 * Upload attachments for a session.
 *
 * Over HTTP rather than the channel: a 20 MB screenshot sent as a WebSocket
 * frame would sit in front of every event and delta on the same socket.
 *
 * Small files go together in one request, all or none. A file over
 * `PART_FROM` goes alone, in parts (`uploadInParts`): a proxy in front may cap
 * a request's body, and a phone that loses its connection should not start a
 * large file over. `onProgress(i, sent)` follows those, by the file's place in
 * `files`. When anything fails, what did arrive is taken back, so a message
 * still goes with all of its files or none.
 */
export const PART_FROM = 20 * 1024 * 1024
export const PART_MAX = 500 * 1024 * 1024
const PART_SIZE = 8 * 1024 * 1024
const TOGETHER_MAX = 80 * 1024 * 1024

export async function uploadAgentFiles(
  id: string,
  files: File[],
  onProgress?: (index: number, sent: number) => void,
): Promise<AgentFile[]> {
  const tooBig = files.find((f) => f.size > PART_MAX)
  if (tooBig) throw new Error(t("{name} is larger than 500 MB", { name: tooBig.name }))

  const stored: (AgentFile | undefined)[] = files.map(() => undefined)
  // Small files share one request while they fit under a proxy's cap; the
  // ones that would push it over go in parts like a large file.
  const small: { file: File; i: number }[] = []
  let together = 0
  files.forEach((file, i) => {
    if (file.size > PART_FROM || together + file.size > TOGETHER_MAX) return
    together += file.size
    small.push({ file, i })
  })
  const inParts = files.map((_, i) => !small.some((s) => s.i === i))

  try {
    if (small.length > 0) {
      const body = new FormData()
      for (const { file } of small) body.append("files[]", file)

      // No Content-Type header: the browser has to set the multipart boundary.
      const res = await fetch(`/api/agents/${id}/files`, { method: "POST", headers: authHeaders(), body })
      if (res.status === 401) throw unauthorized()
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? t("upload failed: {status}", { status: res.status }))
      const got: AgentFile[] = (await res.json()).files
      small.forEach(({ i }, n) => (stored[i] = got[n]))
    }

    for (let i = 0; i < files.length; i++) {
      if (inParts[i]) stored[i] = await uploadInParts(id, files[i], (sent) => onProgress?.(i, sent))
    }
  } catch (e) {
    for (const file of stored) {
      if (file) fetch(attachmentUrl(id, file.path), { method: "DELETE", headers: authHeaders() }).catch(() => {})
    }
    throw e
  }
  return stored as AgentFile[]
}

/**
 * One large file as a run of `PART_SIZE` requests, each appended by the server
 * (`PUT /api/agents/:id/files/parts/:upload`). A part that fails is sent
 * again, a few times, from where the server says the file ends, so a dropped
 * connection costs one part and not the file.
 */
async function uploadInParts(id: string, file: File, onSent: (sent: number) => void): Promise<AgentFile> {
  // Not randomUUID: that needs a secure context, and a LAN address is not one.
  const upload = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("")
  const query = (offset: number) => new URLSearchParams({ offset: String(offset), size: String(file.size), name: file.name })
  let offset = 0
  let failures = 0

  for (;;) {
    let res: Response | null = null
    try {
      res = await fetch(`/api/agents/${id}/files/parts/${upload}?${query(offset)}`, {
        method: "PUT",
        headers: { ...authHeaders(), "Content-Type": "application/octet-stream" },
        body: file.slice(offset, offset + PART_SIZE),
      })
    } catch {
      // The network: counted and tried again below.
    }

    if (res?.status === 401) throw unauthorized()
    const detail = res ? await res.json().catch(() => null) : null

    if (res?.ok && detail?.file) {
      onSent(file.size)
      return detail.file as AgentFile
    }
    if ((res?.ok || res?.status === 409) && typeof detail?.received === "number") {
      // 409: the server has more or less than we thought, a reply was lost.
      if (res.ok) failures = 0
      offset = detail.received
      onSent(offset)
      if (res.ok) continue
    }
    // 4xx other than a lost reply will not get better by asking again.
    if (res && res.status >= 400 && res.status < 500 && res.status !== 409 && res.status !== 408 && res.status !== 429) {
      throw new Error(detail?.error ?? t("upload failed: {status}", { status: res.status }))
    }
    if (++failures > 5) throw new Error(detail?.error ?? t("{name} did not get through — the connection may be weak", { name: file.name }))
    await new Promise((done) => setTimeout(done, 1000 * 2 ** Math.min(failures, 4)))
  }
}

export type Tab = {
  id: string
  panes: string[] // session ids, left → right
}

export type Layout = {
  tabs: Tab[]
  active_tab: string | null
}

export async function getLayout(): Promise<Layout> {
  const res = await fetch("/api/layout", { headers: authHeaders() })
  if (res.status === 401) throw unauthorized()
  if (!res.ok) throw new Error(`getLayout failed: ${res.status}`)
  return res.json()
}

export async function putLayout(layout: Layout): Promise<Layout> {
  const res = await fetch("/api/layout", {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(layout),
  })
  if (res.status === 401) throw unauthorized()
  if (!res.ok) throw new Error(`putLayout failed: ${res.status}`)
  return res.json()
}

/** One of the user's machines, as `Loom.Nodes` describes it. */
export type Device = {
  id: string
  name: string
  // Picked when the device is added; null follows `os` (see DeviceIcon).
  icon: "windows" | "mac" | "android" | "linux" | "bot" | null
  online: boolean
  os: string | null
  arch: string | null
  hostname: string | null
  version: string | null
  created_at: string
  last_seen_at: string | null
  // Port forwarding to the device's own loopback, while switched on.
  forward: { port: number } | null
  // The port forwarding uses when switched on: 5900 until the user picks another.
  forward_port: number
  // Loom has a command that wakes it (`~/.loom/wake.json`).
  wake?: boolean
  // The remote screen's program there, once looked at (`Loom.Nodes.Screen`).
  screen?: DeviceScreen | null
}

export type DeviceScreen = {
  state: "unsupported" | "blocked" | "missing" | "outdated" | "ready" | null
  // What stands in the way: loom-node without administrator rights, an old macOS.
  why: "admin" | "macos" | null
  // How far an install is, while one runs.
  step: "sending" | "installing" | "connecting" | null
  error: string | null
  // What the user still has to allow, on the Mac itself.
  missing: ("screen" | "control")[]
}

// The server words its refusals ("there is already a device called mac", "that
// name is taken"), so they are shown as they are.
async function apiCall<T>(url: string, init: RequestInit): Promise<T> {
  await untilMade(url)
  const res = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...authHeaders() },
  })
  if (res.status === 401) throw unauthorized()
  if (res.status === 204) return undefined as T
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error ?? `request failed: ${res.status}`)
  return body
}

/**
 * Sessions with all the words of `q`, in the order to show them; see
 * `Loom.Agent.Search.ranked/2`. Tier 1: recent ones the user wrote in; 2: the
 * rest. `match`: where the words are. `snippet` is null for a title match.
 */
export type SearchHit = {
  id: string
  tier: 1 | 2
  match: "title" | "mine" | "said"
  seq: number | null
  at: number
  snippet: string | null
}
export async function searchSessions(q: string, signal?: AbortSignal): Promise<SearchHit[]> {
  const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`, { headers: authHeaders(), signal })
  if (res.status === 401) throw unauthorized()
  if (!res.ok) throw new Error(`search failed: ${res.status}`)
  return (await res.json()).results
}

/** Register a device: it comes back with its one-time install code. */
export function createDevice(name: string, icon: Device["icon"]): Promise<{ node: Device; code: string }> {
  return apiCall("/api/devices", { method: "POST", body: JSON.stringify({ name, icon }) })
}

export function renameDevice(id: string, name: string): Promise<{ node: Device }> {
  return apiCall(`/api/devices/${id}`, { method: "PATCH", body: JSON.stringify({ name }) })
}

export function deleteDevice(id: string): Promise<void> {
  return apiCall(`/api/devices/${id}`, { method: "DELETE" })
}

/** Switch a device's port forwarding on (to `port` on its loopback) or off. */
export function forwardOn(id: string, port: number): Promise<{ node: Device }> {
  return apiCall(`/api/devices/${id}/forward`, { method: "POST", body: JSON.stringify({ port }) })
}

export function setForwardPort(id: string, port: number): Promise<{ node: Device }> {
  return apiCall(`/api/devices/${id}`, { method: "PATCH", body: JSON.stringify({ forward_port: port }) })
}

export function forwardOff(id: string): Promise<{ node: Device }> {
  return apiCall(`/api/devices/${id}/forward`, { method: "DELETE" })
}

/** Send an offline device its wake-up; it is awake once it shows as online. */
export function wakeDevice(id: string): Promise<void> {
  return apiCall(`/api/devices/${id}/wake`, { method: "POST" })
}

/** Look whether an online device has the remote screen's program. */
export function checkScreen(id: string): Promise<{ node: Device }> {
  return apiCall(`/api/devices/${id}/screen`, { method: "GET" })
}

/** Install it there, or a newer one; how it goes arrives as the device's `screen`. */
export function installScreen(id: string): Promise<{ node: Device }> {
  return apiCall(`/api/devices/${id}/screen`, { method: "POST" })
}

/** A new install code for a device; using it replaces the device's token. */
export function deviceInstallCode(id: string): Promise<{ code: string }> {
  return apiCall(`/api/devices/${id}/install`, { method: "POST" })
}

/**
 * What to paste into a terminal on the device, per kind of system. One code:
 * whichever is run first uses it up.
 */
/**
 * Where devices join loom. Defaults to the domain the dashboard is served on,
 * but a deployment can send joins to a separate hostname — so the main domain
 * is not printed in any install link — by setting VITE_NODE_JOIN_ORIGIN at
 * build time. The host a device joins through is the one it keeps dialling.
 */
const joinOrigin = (import.meta.env.VITE_NODE_JOIN_ORIGIN as string | undefined) || window.location.origin

export function installCommands(code: string): { system: string; command: string }[] {
  const url = `${joinOrigin}/node/install/${code}`
  return [
    { system: "macOS, Linux, WSL", command: `curl -fsSL ${url} | sh` },
    { system: "Windows PowerShell", command: `irm ${url}/ps1 | iex` },
  ]
}

/**
 * Android is an app, not a terminal: install the Loom Node app, open it, and
 * paste the install URL into it — the app writes the token and keeps the node
 * alive with a foreground service (no Termux). Both URLs carry the same
 * one-time code, so this device's APK download dies with the code (~a day);
 * use one install method or the other.
 */
export function androidInstall(code: string): { appUrl: string; pasteUrl: string } {
  return { appUrl: `${joinOrigin}/node/app/${code}`, pasteUrl: `${joinOrigin}/node/install/${code}` }
}

// ── Projects (see Loom.Projects) ──────────────────────────────────────────

/**
 * Sessions under one name, sharing a working directory and standing
 * instructions. Loom makes the `workspace` and removes it with the project.
 */
export type Project = {
  id: string
  name: string
  instructions: string
  created_at: number
  workspace: string
}

/** One of the user's own apps (`Loom.Apps`), served under `/apps/<id>/`. */
export type LoomApp = { id: string; name: string; description: string | null; icon: string | null; project_id: string }

export async function listApps(): Promise<LoomApp[]> {
  return (await apiCall<{ apps: LoomApp[] }>("/api/apps", { method: "GET" })).apps
}

export function createProject(attrs: { name: string; instructions?: string }): Promise<Project> {
  return apiCall("/api/projects", { method: "POST", body: JSON.stringify(attrs) })
}

/** The workspace is fixed; only these change. */
export function updateProject(id: string, attrs: { name?: string; instructions?: string }): Promise<Project> {
  return apiCall(`/api/projects/${id}`, { method: "PATCH", body: JSON.stringify(attrs) })
}

/** The project and every session in it, and the workspace if Loom made it. */
export function deleteProject(id: string): Promise<void> {
  return apiCall(`/api/projects/${id}`, { method: "DELETE" })
}

// ── Sleep (see Loom.Dream, LoomWeb.DreamController) ───────────────────────
//
// A scope is a project id, or "home" for the sessions outside any project:
// Claude Code keeps one memory directory for each.

export type Dream = {
  scope: string
  // Its sleep session, once there is one.
  session: string | null
  enabled: boolean
  last_run_at: number | null
  // Newest first.
  runs: { at: number; sessions: number; undone?: boolean }[]
  can_undo: boolean
  // Sessions active since the last sleep: what the next one would go over.
  pending_sessions: number
  memory_dir: string | null
  memories: number
  // Local hours, [start, end), in `utc_offset` (minutes east of UTC).
  window: [number, number]
  utc_offset: number
}

export type Memory = {
  file: string
  name: string
  description: string | null
  type: string | null
  mtime: number
  archived: boolean
}

export function getDream(scope: string): Promise<Dream> {
  return apiCall(`/api/dreams/${scope}`, { method: "GET" })
}

/** The scope's sleep session, made if there is none yet. */
export async function openDream(scope: string): Promise<AgentInfo> {
  const { session } = await apiCall<{ session: AgentInfo }>(`/api/dreams/${scope}/session`, { method: "POST" })
  return session
}

export function runDream(scope: string): Promise<Dream> {
  return apiCall(`/api/dreams/${scope}/run`, { method: "POST" })
}

export function undoDream(scope: string): Promise<Dream> {
  return apiCall(`/api/dreams/${scope}/undo`, { method: "POST" })
}

/** `enabled` is the scope's; `window` and `utc_offset` are every scope's. */
export function updateDream(
  scope: string,
  attrs: Partial<Pick<Dream, "enabled" | "window" | "utc_offset">>,
): Promise<Dream> {
  return apiCall(`/api/dreams/${scope}`, { method: "PATCH", body: JSON.stringify(attrs) })
}

export async function dreamMemories(scope: string): Promise<Memory[]> {
  const { memories } = await apiCall<{ memories: Memory[] }>(`/api/dreams/${scope}/memories`, { method: "GET" })
  return memories
}

// ── Tasks (see Loom.Cron, LoomWeb.TaskController) ─────────────────────────

/**
 * A prompt sent to a session on a schedule. `cron` is five fields in the
 * task's own wall-clock time, `utc_offset` minutes east of UTC (Shanghai,
 * 480, unless set). `target` is the session its runs land in.
 */
export type Task = {
  id: string
  name: string
  prompt: string
  cron: string
  utc_offset: number
  paused: boolean
  target: string
  target_title: string | null
  next_at: string | null
  last_run_at: string | null
  last_error: string | null
}

export function listTasks(): Promise<{ tasks: Task[]; utc_offset: number }> {
  return apiCall("/api/tasks", { method: "GET" })
}

/** From fields, or `{text}`: the task said in words, which the server reads. */
export function createTask(
  attrs: { name?: string; prompt: string; cron: string } | { text: string },
): Promise<Task> {
  return apiCall("/api/tasks", { method: "POST", body: JSON.stringify(attrs) })
}

export function updateTask(
  id: string,
  attrs: Partial<Pick<Task, "name" | "prompt" | "cron" | "paused">>,
): Promise<Task> {
  return apiCall(`/api/tasks/${id}`, { method: "PATCH", body: JSON.stringify(attrs) })
}

/** Now, off its schedule; the reply lands in its session. */
export function runTask(id: string): Promise<Task> {
  return apiCall(`/api/tasks/${id}/run`, { method: "POST" })
}

/** The task only: its session stays. */
export function deleteTask(id: string): Promise<void> {
  return apiCall(`/api/tasks/${id}`, { method: "DELETE" })
}

// ── Notifications (see push.ts) ───────────────────────────────────────────

/** The key the server signs pushes with, base64url, to subscribe against. */
export function pushKey(): Promise<{ key: string }> {
  return apiCall("/api/push", { method: "GET" })
}

export function savePushSubscription(subscription: PushSubscriptionJSON, test: boolean): Promise<void> {
  return apiCall("/api/push/subscriptions", {
    method: "POST",
    body: JSON.stringify({ subscription, origin: window.location.origin, test }),
  })
}

export function deletePushSubscription(endpoint: string): Promise<void> {
  return apiCall("/api/push/subscriptions", { method: "DELETE", body: JSON.stringify({ endpoint }) })
}

// ── Files in the canvas's tree ─────────────────────────────────────────────

/** Renamed where it is; comes back as its new path. */
export function renameOutput(id: string, path: string, name: string): Promise<{ path: string }> {
  return apiCall(outputUrl(id, path), { method: "PATCH", body: JSON.stringify({ new_name: name }) })
}

/** A file, or a directory and everything in it. */
export function deleteOutput(id: string, path: string): Promise<void> {
  return apiCall(outputUrl(id, path), { method: "DELETE" })
}

export function renameAttachment(id: string, name: string, newName: string): Promise<{ path: string }> {
  return apiCall(attachmentUrl(id, name), { method: "PATCH", body: JSON.stringify({ new_name: newName }) })
}

export function deleteAttachment(id: string, name: string): Promise<void> {
  return apiCall(attachmentUrl(id, name), { method: "DELETE" })
}

/** Either side of the tree: an output by its path, an attachment by its name. */
export function renameAgentOutputOrAttachment(
  id: string,
  source: "output" | "files",
  path: string,
  name: string,
): Promise<{ path: string }> {
  return source === "files" ? renameAttachment(id, path, name) : renameOutput(id, path, name)
}

export function deleteAgentOutputOrAttachment(
  id: string,
  source: "output" | "files",
  path: string,
): Promise<void> {
  return source === "files" ? deleteAttachment(id, path) : deleteOutput(id, path)
}

// ── Virtual employees (see Loom.Employees, LoomWeb.EmployeeController) ────

export type EmployeeStatus = "working" | "sleeping" | "paused" | "approval" | "blocked" | "offline"
export type KpiStatus = "todo" | "doing" | "review" | "done" | "parked"
export type Priority = "high" | "normal" | "low"

export type Kpi = {
  id: string
  title: string
  detail: string | null
  // What done means.
  criteria: string | null
  due: string | null
  priority: Priority
  progress: number
  status: KpiStatus
  // The employee's latest word on it.
  note: string | null
  created_at: number
  updated_at: number
}

export type Report = { level: "info" | "important" | "urgent"; text: string; at?: number }

export type Employee = {
  id: string
  name: string
  role: string
  persona: string
  language: string
  project_ids: string[]
  projects: { id: string; name: string }[]
  // Local hours [from, to), or null for all day.
  hours: [number, number] | null
  heartbeat_min: number
  min_gap_min: number
  max_turn_min: number
  budget_usd: number
  // ISO weekday, 1 is Monday.
  weekly_report: { day: number; time: string }
  ask_first: string[]
  // Chosen at hiring, for good.
  backend: AgentBackend
  model: string
  // Where the backend reports no cost (Codex, Kiro), the budget is turns.
  budget_turns: number
  budget_unit: "usd" | "turns"
  paused: boolean
  // A device's id: where what it does happens (null: this server). Its name
  // is kept when the device is removed.
  workstation: string | null
  workstation_name: string | null
  // Hard limits Claude Code holds it to, set from a setup chat only; the page
  // shows the summary. Null: every tool, as any session.
  permissions: { summary: string } | null
  status: EmployeeStatus
  chat_session: string
  work_session: string
  // Its earlier work sessions, newest first: one a day, shown above the
  // current one as a single thread.
  past_work?: string[]
  // And its earlier chats: one a day, or one a safety classifier stopped.
  past_chat?: string[]
  created_at: number
  kpis: Kpi[]
  // Newest first: one line per work turn.
  log: { at: number; summary?: string; report?: Report }[]
  wake_at: number | null
  wake_reason: string | null
  last_wake_at: number | null
  attention: Report | null
  // In `budget_unit`.
  spent_today: number
  cap_today: number
  // Dollars, where the backend reports them.
  usd_today: number
  // Day (YYYY-MM-DD, the user's) to dollars, and to turns.
  spend_days: Record<string, number>
  turn_days: Record<string, number>
  workspace: string
  // Things waiting for its next wake-up.
  pending_notes: number
}

export type EmployeeSettings = Partial<
  Pick<
    Employee,
    | "name"
    | "role"
    | "persona"
    | "language"
    | "project_ids"
    | "hours"
    | "heartbeat_min"
    | "min_gap_min"
    | "max_turn_min"
    | "budget_usd"
    | "budget_turns"
    | "backend"
    | "weekly_report"
    | "ask_first"
    | "model"
    | "workstation"
  >
>

export type EmployeeReport = { file: string; kind: "daily" | "weekly"; title: string; mtime: number; size: number }

const one = async (call: Promise<{ employee: Employee }>) => (await call).employee

export function createEmployee(attrs: EmployeeSettings): Promise<Employee> {
  return one(apiCall("/api/employees", { method: "POST", body: JSON.stringify(attrs) }))
}

/** A setup chat: hire in conversation, or with an id, change that employee. Its session id. */
export async function employeeSetup(employeeId?: string): Promise<string> {
  const body = employeeId ? { employee_id: employeeId } : {}
  return (await apiCall<{ session: string }>("/api/employees/setup", { method: "POST", body: JSON.stringify(body) }))
    .session
}

export function updateEmployee(id: string, attrs: EmployeeSettings): Promise<Employee> {
  return one(apiCall(`/api/employees/${id}`, { method: "PATCH", body: JSON.stringify(attrs) }))
}

/** Its sessions and workspace go with it. */
export function deleteEmployee(id: string): Promise<void> {
  return apiCall(`/api/employees/${id}`, { method: "DELETE" })
}

export function pauseEmployee(id: string, paused: boolean): Promise<Employee> {
  return one(apiCall(`/api/employees/${id}/pause`, { method: "POST", body: JSON.stringify({ paused }) }))
}

export function wakeEmployee(id: string, note?: string): Promise<Employee> {
  return one(apiCall(`/api/employees/${id}/wake`, { method: "POST", body: JSON.stringify({ note }) }))
}

/** What it reported has been read: the banner goes. */
export function employeeSeen(id: string): Promise<Employee> {
  return one(apiCall(`/api/employees/${id}/seen`, { method: "POST" }))
}

/** More budget, for today only. */
export function approveEmployee(id: string, usd: number): Promise<Employee> {
  return one(apiCall(`/api/employees/${id}/approve`, { method: "POST", body: JSON.stringify({ usd }) }))
}

export type KpiAttrs = Partial<Pick<Kpi, "title" | "detail" | "criteria" | "due" | "priority" | "progress" | "status" | "note">>

export function addKpi(id: string, attrs: KpiAttrs): Promise<Employee> {
  return one(apiCall(`/api/employees/${id}/kpis`, { method: "POST", body: JSON.stringify(attrs) }))
}

export function updateKpi(id: string, kpi: string, attrs: KpiAttrs): Promise<Employee> {
  return one(apiCall(`/api/employees/${id}/kpis/${kpi}`, { method: "PATCH", body: JSON.stringify(attrs) }))
}

export function deleteKpi(id: string, kpi: string): Promise<Employee> {
  return one(apiCall(`/api/employees/${id}/kpis/${kpi}`, { method: "DELETE" }))
}

/** Accept a KPI put up for review, or send it back with a note. */
export function reviewKpi(id: string, kpi: string, accept: boolean, note?: string): Promise<Employee> {
  return one(
    apiCall(`/api/employees/${id}/kpis/${kpi}/review`, { method: "POST", body: JSON.stringify({ accept, note }) }),
  )
}

export async function employeeReports(id: string): Promise<EmployeeReport[]> {
  const { reports } = await apiCall<{ reports: EmployeeReport[] }>(`/api/employees/${id}/reports`, { method: "GET" })
  return reports
}

export async function employeeReport(id: string, file: string): Promise<string> {
  const { text } = await apiCall<{ text: string }>(`/api/employees/${id}/reports/${encodeURIComponent(file)}`, {
    method: "GET",
  })
  return text
}

// ── The boss profile, all employees' one ─────────────────────────────────

/** A fact or rule about the user, a sentence; `by_name` the employee who heard it, null when the user wrote it. */
export type BossLine = { id: string; text: string; by: string | null; by_name: string | null; at: number }

const boss = async (call: Promise<{ boss: BossLine[] }>) => (await call).boss

export function bossProfile(): Promise<BossLine[]> {
  return boss(apiCall("/api/boss", { method: "GET" }))
}

export function addBossLine(text: string): Promise<BossLine[]> {
  return boss(apiCall("/api/boss", { method: "POST", body: JSON.stringify({ text }) }))
}

export function updateBossLine(id: string, text: string): Promise<BossLine[]> {
  return boss(apiCall(`/api/boss/${id}`, { method: "PATCH", body: JSON.stringify({ text }) }))
}

export function deleteBossLine(id: string): Promise<BossLine[]> {
  return boss(apiCall(`/api/boss/${id}`, { method: "DELETE" }))
}

// ── The bell (`Loom.Notices`) ────────────────────────────────────────────

/** What an agent wants the user to see, 0 (most urgent) to 10. */
export type Notice = {
  id: string
  source: { kind: "employee" | "dream" | "session"; id: string; name: string }
  // The session it came from, which its decision is passed to.
  session: string | null
  // Its own session, which opens on its brief: where it is asked about and
  // decided. Older notices have none, and open where they came from.
  chat?: string | null
  summary: string
  priority: number
  key: string | null
  needs: "read" | "reply" | "approve"
  status: "open" | "done" | "expired" | "withdrawn"
  // Why Loom changed or settled it: lowered, answered in chat, expired…
  note: string | null
  // "approve", "reject", or what the user wrote back from the bell.
  answer?: string
  // Its brief, markdown: what its own session opens on.
  detail?: string | null
  // The `seq` of the message that started the turn it came from.
  anchor?: number | null
  // Put off until then (ms); back in the list after.
  later_until?: number | null
  created_at: number
  updated_at: number
  done_at?: number
}

const notice = async (call: Promise<{ notice: Notice }>) => (await call).notice

/** Opened: done, if it only asked to be read. */
export function readNotice(id: string): Promise<Notice> {
  return notice(apiCall(`/api/notices/${id}/read`, { method: "POST" }))
}

/** Put off until `until` (ms): out of the list until then, then notified again. */
export function laterNotice(id: string, until: number): Promise<Notice> {
  return notice(apiCall(`/api/notices/${id}/later`, { method: "POST", body: JSON.stringify({ until }) }))
}

/** Settled by hand: nothing more to do about it. */
export function dismissNotice(id: string): Promise<Notice> {
  return notice(apiCall(`/api/notices/${id}/dismiss`, { method: "POST" }))
}

/** What the user's apps tell them (`Loom.Apps`): the bell's Reminders tab. */
export type Reminder = {
  id: string
  app: string
  app_name: string
  icon: string | null
  title: string
  body: string
  tag: string
  at: number
}
/** A reminder an app booked, not yet due: the next one of each app. */
export type Upcoming = Omit<Reminder, "id">
export type Reminders = { open: Reminder[]; upcoming: Upcoming[] }

export async function doneReminder(id: string): Promise<void> {
  await apiCall(`/api/reminders/${id}/done`, { method: "POST" })
}

/** The user's own list, beside the bell: added by them, or by an agent they told to. */
export type Todo = {
  id: string
  text: string
  due: string | null
  // The session it was added from, if an agent added it.
  session: string | null
  // "you", or the agent's name.
  by: string
  done: boolean
  done_at?: number
  created_at: number
}

const todo = async (call: Promise<{ todo: Todo }>) => (await call).todo

export function addTodo(text: string, due: string | null): Promise<Todo> {
  return todo(apiCall("/api/todos", { method: "POST", body: JSON.stringify({ text, due }) }))
}

export function updateTodo(id: string, attrs: Partial<Pick<Todo, "done" | "text" | "due">>): Promise<Todo> {
  return todo(apiCall(`/api/todos/${id}`, { method: "PATCH", body: JSON.stringify(attrs) }))
}

export async function deleteTodo(id: string): Promise<void> {
  await apiCall(`/api/todos/${id}`, { method: "DELETE" })
}

/**
 * Draw a rendered page of the conversation as one long PNG on the server
 * (headless Chrome; no network, no script). See `Loom.Snapshot`.
 */
export async function shareImage(id: string, html: string, css: string): Promise<Blob> {
  const body = new FormData()
  body.append("css", css)
  body.append("page", new Blob([html], { type: "text/html" }), "page.html")
  const res = await fetch(`/api/agents/${id}/image`, { method: "POST", headers: authHeaders(), body })
  if (res.status === 401) throw unauthorized()
  if (!res.ok) {
    const err = await res.json().catch(() => null)
    throw new Error(err?.error ?? `image failed: ${res.status}`)
  }
  return res.blob()
}

/** A chat of the user's own: Recents' plain ones, and a bell notice's once they wrote in it.
 *  These may be continued in a new chat and referenced from another. */
export const isOwnChat = (s: Pick<AgentInfo, "kind" | "employee_id" | "turns">) =>
  !s.employee_id && (s.kind == null || (s.kind === "notice" && s.turns > 0))
