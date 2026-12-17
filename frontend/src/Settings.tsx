import { ArchiveRestore, ChevronLeft, ChevronRight, Moon, RefreshCw, Sun, Trash2, X } from "lucide-react"
import { saveP2p, useP2p } from "./p2p"
import { useEffect, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import type { AgentBackend, AgentInfo, Project } from "./api"
import type { Appearance, Settings } from "./settings"
import { Slider } from "./Slider"
import { BACKENDS, cachedUsage, fetchUsage, saveBackends, useBackends, type Usage } from "./backends"
import { BackendIcon } from "./BackendIcon"
import { BossPage, BossRow } from "./Boss"
import { lastActive } from "./useLobby"
import { SignInPage } from "./SignIn"
import { TunnelsPage } from "./Tunnels"
import { authHeaders } from "./api"
import { langSetting, locale, setLang, t, type Lang } from "./i18n"

/**
 * The gear at the foot of the sidebar: this device's appearance and text sizes, the
 * agents this Loom offers and the default one, the boss profile the employees share, and
 * the archived and the incognito sessions. Each choice takes
 * effect as it is made; there is nothing to save.
 */
export function SettingsDialog({
  settings,
  onChange,
  onClose,
  archived,
  projects,
  onOpen,
  onUnarchive,
  incognito,
  onKeep,
  onDelete,
}: {
  settings: Settings
  onChange: (patch: Partial<Settings>) => void
  onClose: () => void
  archived: AgentInfo[]
  projects: Project[]
  onOpen: (id: string) => void
  onUnarchive: (id: string) => Promise<void>
  incognito: AgentInfo[]
  onKeep: (id: string) => void
  onDelete: (id: string) => void
}) {
  // A page opened from a row, in place of the list, with a way back.
  const [page, setPage] = useState<"boss" | "archived" | "incognito" | "signin" | "tunnels" | null>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && (page ? setPage(null) : onClose())
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [onClose, page])

  return createPortal(
    <div className="modal-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal settings-dialog" role="dialog" aria-label={t("Settings")}>
        <div className="modal-head">
          {page ? (
            <button className="settings-back" onClick={() => setPage(null)}>
              <ChevronLeft />
              {page === "boss"
                ? t("Boss profile")
                : page === "archived"
                  ? t("Archived")
                  : page === "signin"
                    ? t("Sign-in")
                    : page === "tunnels"
                      ? t("P2P tunnels")
                      : t("Incognito")}
            </button>
          ) : (
            <span>{t("Settings")}</span>
          )}
          <button className="icon-btn" onClick={onClose} title={t("Close")}>
            <X />
          </button>
        </div>

        {page === "boss" ? (
          <div className="settings-body">
            <BossPage />
          </div>
        ) : page === "archived" ? (
          <div className="settings-body">
            <Archived sessions={archived} projects={projects} onOpen={onOpen} onUnarchive={onUnarchive} />
          </div>
        ) : page === "tunnels" ? (
          <div className="settings-body">
            <TunnelsPage />
          </div>
        ) : page === "signin" ? (
          <div className="settings-body">
            <SignInPage />
          </div>
        ) : page === "incognito" ? (
          <div className="settings-body">
            <Incognito sessions={incognito} onOpen={onOpen} onKeep={onKeep} onDelete={onDelete} />
          </div>
        ) : (
          <div className="settings-body">
            <Row label={t("Appearance")} hint={t("On this device.")}>
              <Segmented<Appearance>
                value={settings.appearance}
                options={[
                  ["light", t("Light"), <Sun key="s" />],
                  ["dark", t("Dark"), <Moon key="m" />],
                ]}
                onChange={(appearance) => onChange({ appearance })}
              />
            </Row>

            <Row label={t("Language")} hint={t("On this device. Auto follows the system.")}>
              <Segmented<Lang>
                value={langSetting()}
                options={[
                  ["auto", t("Auto")],
                  ["en", "English"],
                  ["zh", "中文"],
                ]}
                onChange={setLang}
              />
            </Row>

            <TextSizes settings={settings} onChange={onChange} />

            <Agents />

            <P2pRow />

            <PageRow
              label={t("P2P tunnels")}
              hint={t("A port on one device reaching another's, directly. On for an hour at a time.")}
              onOpen={() => setPage("tunnels")}
            />

            <MeetingRows />

            <BossRow onOpen={() => setPage("boss")} />

            <PageRow
              label={t("Archived")}
              hint={archived.length ? t("{n}, hidden from the lists.", { n: archived.length }) : t("None.")}
              onOpen={() => setPage("archived")}
            />

            <PageRow
              label={t("Sign-in")}
              hint={t("Passkeys, and the devices signed in.")}
              onOpen={() => setPage("signin")}
            />

            <PageRow
              label={t("Incognito")}
              hint={incognito.length ? t("{n}, out of Recents, with no memory.", { n: incognito.length }) : t("None.")}
              onOpen={() => setPage("incognito")}
            />
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}

// The interface in px, as it is set; each area in percent of it.
const AREAS: {
  key: "sidebarScale" | "chatScale" | "codeScale" | "cardTitleScale" | "cardTextScale" | "cardBodyScale"
  label: string
}[] = [
  { key: "sidebarScale", label: t("Sidebar") },
  { key: "chatScale", label: t("Messages") },
  { key: "codeScale", label: t("Code") },
  // The phone's switcher cards; the recap is also a Working row's second line.
  { key: "cardTitleScale", label: t("Card title") },
  { key: "cardTextScale", label: t("Card summary") },
  { key: "cardBodyScale", label: t("Card text") },
]

/**
 * Text size: the whole interface, then the sidebar, the conversation and its
 * code each on top of it. Sliders, applied as they move, so the page behind
 * the dialog is the preview. Folded until asked for: eight sliders are a lot
 * of dialog for something set once.
 */
function TextSizes({ settings, onChange }: { settings: Settings; onChange: (patch: Partial<Settings>) => void }) {
  const px = Math.round(16 * settings.fontScale)
  const changed = settings.fontScale !== 1 || AREAS.some(({ key }) => settings[key] !== 1)
  const [open, setOpen] = useState(false)
  return (
    <div className="settings-row text-sizes">
      <div className="settings-text">
        <button className={"text-sizes-toggle" + (open ? " open" : "")} onClick={() => setOpen(!open)} aria-expanded={open}>
          <span className="settings-label">{t("Text size")}</span>
          <ChevronRight />
        </button>
        <span className="settings-hint">{t("On this device.")}</span>
        {changed && (
          <button
            className="settings-reset"
            onClick={() =>
              onChange({
                fontScale: 1,
                sidebarScale: 1,
                chatScale: 1,
                codeScale: 1,
                cardTitleScale: 1,
                cardTextScale: 1,
                cardBodyScale: 1,
              })
            }
          >
            {t("Reset")}
          </button>
        )}
      </div>
      {open && (
      <div className="size-rows">
        <div className="size-row">
          <span className="size-name">{t("Interface")}</span>
          <Slider
            min={12}
            max={20}
            step={1}
            value={px}
            label={t("Interface text size")}
            valueText={`${px}px`}
            onChange={(v) => onChange({ fontScale: v / 16 })}
          />
          <span className="size-value">{px}px</span>
        </div>
        {AREAS.map(({ key, label }) => {
          const pct = Math.round(settings[key] * 100)
          return (
            <div className="size-row" key={key}>
              <span className="size-name">{label}</span>
              <Slider
                min={80}
                max={140}
                step={5}
                value={pct}
                label={t("{label} text size", { label })}
                valueText={`${pct}%`}
                onChange={(v) => onChange({ [key]: v / 100 })}
              />
              <span className="size-value">{pct}%</span>
            </div>
          )
        })}
      </div>
      )}
    </div>
  )
}

/** A row that opens a page of its own, like Boss profile's. */
/**
 * The agent CLIs: a switch each, and which one "+" starts a session on. For
 * the whole Loom, not this device. Off only takes it out of the menus; the
 * last one on cannot be switched off.
 */
function Agents() {
  const { enabled, default: def, installed } = useBackends()
  const toggle = (id: AgentBackend) => {
    const next = enabled.includes(id) ? enabled.filter((b) => b !== id) : [...enabled, id]
    if (next.length) void saveBackends(next, def)
  }
  // Folded by default: set once, rarely touched.
  const [open, setOpen] = useState(false)
  // The one row whose usage is shown.
  const [shown, setShown] = useState<AgentBackend | null>(null)
  const defLabel = BACKENDS.find((b) => b.id === def)?.label ?? def
  return (
    <div className="settings-row agents">
      <div className="settings-text agents-head">
        <button className={"text-sizes-toggle" + (open ? " open" : "")} onClick={() => setOpen(!open)} aria-expanded={open}>
          <span className="settings-label">{t("Backend agents")}</span>
          <ChevronRight />
        </button>
        <span className="settings-hint">
          {open
            ? t("Switch off the ones you don't use and the menus get shorter. New chats start on the default.")
            : t("Default: {name} · {n} on.", { name: defLabel, n: enabled.length })}
        </span>
      </div>
      {open && (
      <div className="agent-list">
        {BACKENDS.map((b) => {
          const on = enabled.includes(b.id)
          return (
            <div key={b.id} className="agent-item">
            <div className={"agent-row" + (on ? "" : " off")}>
              <button
                className={"agent-open" + (shown === b.id ? " open" : "")}
                onClick={() => setShown(shown === b.id ? null : b.id)}
                aria-expanded={shown === b.id}
              >
                <BackendIcon backend={b.id} />
                <span className="agent-name">
                  {b.label}
                  {!installed.includes(b.id) && <small> · {t("not installed")}</small>}
                </span>
                <ChevronRight className="agent-fold" />
              </button>
              {on &&
                (b.id === def ? (
                  <span className="agent-default on">{t("Default")}</span>
                ) : (
                  <button className="agent-default" onClick={() => void saveBackends(enabled, b.id)}>
                    {t("Set default")}
                  </button>
                ))}
              <button
                role="switch"
                aria-checked={on}
                aria-label={b.label}
                className={"switch" + (on ? " on" : "")}
                disabled={on && enabled.length === 1}
                onClick={() => toggle(b.id)}
              />
            </div>
            {shown === b.id && <AgentUsage id={b.id} />}
            </div>
          )
        })}
      </div>
      )}
    </div>
  )
}

/**
 * What an agent CLI's plan has left, asked of the CLI when the row opens and
 * again on Refresh. The last answer shows meanwhile.
 */
function AgentUsage({ id }: { id: AgentBackend }) {
  const [usage, setUsage] = useState<Usage | null>(() => cachedUsage(id))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const load = () => {
    setBusy(true)
    setError(null)
    fetchUsage(id)
      .then(setUsage, (e: Error) => setError(e.message))
      .finally(() => setBusy(false))
  }
  useEffect(load, [id])
  return (
    <div className="agent-usage">
      {usage?.plan && <div className="usage-plan">{usage.plan}</div>}
      {usage?.meters.map((m, i) => (
        <div key={i} className="usage-meter">
          <div className="usage-line">
            <span>{m.group ? `${m.group} · ${m.label}` : m.label}</span>
            <span>
              {m.limit != null && m.used != null
                ? t("{used} / {limit} used", { used: fmtNum(m.used), limit: fmtNum(m.limit) })
                : t("{pct}% left", { pct: Math.round(m.remaining * 100) })}
            </span>
          </div>
          <div className="usage-bar">
            <i style={{ width: `${Math.max(0, Math.min(1, m.remaining)) * 100}%` }} />
          </div>
          {m.resets_at && <div className="usage-reset">{t("Resets {when}", { when: fmtReset(m.resets_at) })}</div>}
        </div>
      ))}
      {usage?.note && <div className="usage-note">{usage.note}</div>}
      {error && <div className="usage-note usage-error">{t("Couldn't read usage: {error}", { error })}</div>}
      <div className="usage-foot">
        <span>{busy ? t("Checking…") : usage ? t("Updated {ago}", { ago: fmtAgo(usage.at) }) : ""}</span>
        <button className="usage-refresh" onClick={load} disabled={busy} aria-label={t("Refresh usage")}>
          <RefreshCw className={busy ? "spin" : ""} />
          {t("Refresh")}
        </button>
      </div>
    </div>
  )
}

function fmtNum(n: number) {
  return n.toLocaleString(locale, { maximumFractionDigits: n < 100 ? 2 : 0 })
}

/** "in 4 h 12 min · Dec 8, 10:48" — a date alone stays a date. */
function fmtReset(when: string) {
  const at = new Date(/^\d{4}-\d{2}-\d{2}$/.test(when) ? when + "T00:00:00" : when)
  if (isNaN(at.getTime())) return when
  const mins = Math.round((at.getTime() - Date.now()) / 60000)
  const date = /^\d{4}-\d{2}-\d{2}$/.test(when)
    ? at.toLocaleDateString(locale, { month: "short", day: "numeric", year: "numeric" })
    : at.toLocaleString(locale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
  if (mins <= 0) return date
  const d = Math.floor(mins / 1440)
  const h = Math.floor((mins % 1440) / 60)
  const m = mins % 60
  const rel = d ? t("{d} d {h} h", { d, h }) : h ? t("{h} h {m} min", { h, m }) : t("{m} min", { m })
  return t("in {rel} · {date}", { rel, date })
}

function fmtAgo(at: number) {
  const s = Math.round((Date.now() - at) / 1000)
  if (s < 60) return t("just now")
  if (s < 3600) return t("{n} min ago", { n: Math.floor(s / 60) })
  if (s < 86400) return t("{n} h ago", { n: Math.floor(s / 3600) })
  return new Date(at).toLocaleDateString(locale)
}

function PageRow({ label, hint, onOpen }: { label: string; hint: string; onOpen: () => void }) {
  return (
    <div className="settings-row archived">
      <button className="settings-text archived-head" onClick={onOpen}>
        <span className="settings-label">{label}</span>
        <span className="settings-hint">{hint}</span>
        <ChevronRight className="archived-fold" />
      </button>
    </div>
  )
}

/**
 * The archived sessions: out of the sidebar's lists, nothing else changed.
 * A row each — tap to open it, or bring it back.
 */
function Archived({
  sessions,
  projects,
  onOpen,
  onUnarchive,
}: {
  sessions: AgentInfo[]
  projects: Project[]
  onOpen: (id: string) => void
  onUnarchive: (id: string) => Promise<void>
}) {
  const name = (id?: string | null) => (id ? (projects.find((p) => p.id === id)?.name ?? "") : "")
  return (
    <div className="archived-list">
      <p className="settings-hint">{t("Hidden from the lists. Writing in one brings it back.")}</p>
      {sessions.length === 0 && <p className="settings-hint">{t("None.")}</p>}
      {sessions.map((s) => (
        <div className="archived-item" key={s.id}>
          <button className="archived-open" onClick={() => onOpen(s.id)}>
            <span className="archived-title">{s.title || t("Untitled")}</span>
            {s.project_id && <span className="archived-project">{name(s.project_id)}</span>}
          </button>
          <button className="icon-btn" title={t("Unarchive")} onClick={() => void onUnarchive(s.id)}>
            <ArchiveRestore />
          </button>
        </div>
      ))}
    </div>
  )
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * The incognito sessions, listed nowhere else: each deleted 30 days after its
 * last message (`Loom.Agent.Incognito`), unless kept — into Recents, out of
 * its sandbox, after a confirmation (the app's).
 */
function Incognito({
  sessions,
  onOpen,
  onKeep,
  onDelete,
}: {
  sessions: AgentInfo[]
  onOpen: (id: string) => void
  onKeep: (id: string) => void
  onDelete: (id: string) => void
}) {
  const left = (s: AgentInfo) => Math.max(0, 30 - Math.floor((Date.now() - lastActive(s)) / DAY_MS))
  return (
    <div className="archived-list">
      <p className="settings-hint">
        {t("No memory, not in Recents. Each is deleted 30 days after its last message unless pinned or kept.")}
      </p>
      {sessions.length === 0 && <p className="settings-hint">{t("None. New chat → Incognito chat starts one.")}</p>}
      {sessions.map((s) => (
        <div className="archived-item" key={s.id}>
          <button className="archived-open" onClick={() => onOpen(s.id)}>
            <span className="archived-title">{s.title || t("Untitled")}</span>
            <span className="archived-project">{s.pinned ? t("pinned") : t("{n}d left", { n: left(s) })}</span>
          </button>
          <button className="keep-btn" title={t("Keep it: into Recents")} onClick={() => onKeep(s.id)}>
            {t("Keep")}
          </button>
          <button className="icon-btn" title={t("Delete")} onClick={() => onDelete(s.id)}>
            <Trash2 />
          </button>
        </div>
      ))}
    </div>
  )
}

function P2pRow() {
  const on = useP2p()
  return (
    <Row label="P2P" hint={t("A device's screen goes straight to it when the network allows; through loom otherwise.")}>
      <button
        role="switch"
        aria-checked={on}
        aria-label="P2P"
        className={"switch" + (on ? " on" : "")}
        onClick={() => void saveP2p(!on)}
      />
    </Row>
  )
}

function Row({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <div className="settings-row">
      <div className="settings-text">
        <span className="settings-label">{label}</span>
        <span className="settings-hint">{hint}</span>
      </div>
      {children}
    </div>
  )
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T
  options: [T, string, ReactNode?][]
  onChange: (value: T) => void
}) {
  return (
    <div className="segmented" role="radiogroup">
      {options.map(([v, label, icon]) => (
        <button
          key={v}
          role="radio"
          aria-checked={v === value}
          className={v === value ? "on" : ""}
          onClick={() => onChange(v)}
        >
          {icon}
          {label}
        </button>
      ))}
    </div>
  )
}

type Recognizer = {
  place: "browser" | "server"
  model: string
  python: { ok: boolean; version?: string; error?: string }
  models: Record<string, { label: string; installed: boolean; size: number }>
  job: { model: string; got: number; total: number; step: string; error: string | null } | null
  server: boolean
}

const MODEL_HINTS: Record<string, string> = {
  qwen3: t("Most accurate, and learns hotwords. About 1.5 CPU cores while a meeting runs."),
  sensevoice: t("Lighter and faster, less accurate; no hotwords."),
}

/** Meeting mode: where speech becomes text (`Loom.Meeting.Recognizer`), and the server's model. */
function MeetingRows() {
  const [r, setR] = useState<Recognizer | null>(null)
  const call = async (method: string, path = "", body?: object) => {
    const res = await fetch("/api/meeting/recognizer" + path, {
      method,
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: body && JSON.stringify(body),
    }).catch(() => null)
    if (res?.ok) setR(await res.json())
  }
  useEffect(() => {
    void call("GET")
  }, [])
  const installing = !!r?.job && !r.job.error
  useEffect(() => {
    if (!installing) return
    const iv = setInterval(() => void call("GET"), 1000)
    return () => clearInterval(iv)
  }, [installing])
  if (!r) return null

  const m = r.models[r.model]
  const job = r.job?.model === r.model ? r.job : null
  const mb = (n: number) => `${Math.round(n / 1048576)} MB`
  let state: ReactNode
  if (!r.python.ok) state = t("The server can't: {error}. Meetings use this device.", { error: r.python.error ?? "" })
  else if (job?.error) state = t("Install failed: {error}", { error: job.error })
  else if (job) state = job.step === "unpacking" ? t("Unpacking…") : t("Installing… {got} / {total}", { got: mb(job.got), total: mb(job.total) })
  else state = t("Not installed (about {size}). Meetings use this device until it is.", { size: mb(m?.size ?? 0) })

  return (
    <>
      <Row
        label={t("Meeting transcription")}
        hint={t("Where meeting mode turns speech into text. On the server, this device only listens: less battery, a better model.")}
      >
        <Segmented<Recognizer["place"]>
          value={r.place}
          options={[
            ["browser", t("This device")],
            ["server", t("Server")],
          ]}
          onChange={(place) => void call("PUT", "", { place })}
        />
      </Row>
      {r.place === "server" && (
        <Row label={t("Server model")} hint={(MODEL_HINTS[r.model] ?? "") + (m?.installed ? t(" Installed.") : "")}>
          <Segmented<string>
            value={r.model}
            options={Object.entries(r.models).map(([k, v]) => [k, v.label] as [string, string])}
            onChange={(model) => void call("PUT", "", { model })}
          />
        </Row>
      )}
      {r.place === "server" && !m?.installed && (
        <div className="settings-row">
          <span className="settings-hint meeting-install-state">{state}</span>
          {r.python.ok && !installing && (
            <button className="settings-action" onClick={() => void call("POST", "/install", { model: r.model })}>
              {job?.error ? t("Retry") : t("Install")}
            </button>
          )}
        </div>
      )}
    </>
  )
}
