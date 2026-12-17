import { AppWindow, ArrowUp, Bell, Check, CheckCircle2, Circle, Clock, History, MessageSquare, Moon, X } from "lucide-react"
import { useEffect, useState } from "react"
import { createPortal } from "react-dom"
import {
  addTodo,
  deleteTodo,
  dismissNotice,
  doneReminder,
  laterNotice,
  updateTodo,
  type Notice,
  type Reminder,
  type Reminders,
  type Todo,
  type Upcoming,
} from "./api"
import { locale, t } from "./i18n"
import "./Notices.css"

/**
 * The bell (`Loom.Notices`): what the agents working for the user want them
 * to see, most urgent first. One list; a card is who, one line, the start
 * of its brief, and its priority. Nothing is answered on the card: tapping
 * it opens the notice's own session, which opens on the whole brief and
 * passes the user's decision to where it came from. On the card, only Done,
 * and Later for an urgent or important one.
 *
 * The bands, by priority: 0–2 urgent and 3–5 important (notified at once,
 * one each; only 0 between 00:00 and 07:00), 6–10 the rest.
 *
 * Beside the notices, what the user's apps remind them of (`Loom.Apps`),
 * every app's and only there; then the user's to-dos.
 */

type Tab = "notices" | "reminders" | "todos"

/** Put off by the user, and not yet back. */
export const putOff = (n: Notice) => (n.later_until ?? 0) > Date.now()
export const urgent = (n: Notice) => n.status === "open" && n.priority <= 2 && !putOff(n)
export const important = (n: Notice) => n.status === "open" && n.priority >= 3 && n.priority <= 5 && !putOff(n)

const BANDS: { label: string; tone: string; has: (n: Notice) => boolean }[] = [
  { label: t("Urgent"), tone: "urgent", has: (n) => n.priority <= 2 },
  { label: t("Important"), tone: "important", has: (n) => n.priority >= 3 && n.priority <= 5 },
  { label: t("Other"), tone: "other", has: (n) => n.priority >= 6 },
]

/** Most urgent first, then newest. */
export const openNotices = (notices: Notice[]) =>
  notices.filter((n) => n.status === "open").sort((a, b) => a.priority - b.priority || b.created_at - a.created_at)

/** The sidebar's bell: a count of the urgent ones, else a dot for important. */
export function BellButton({ notices, reminders = 0, onClick }: { notices: Notice[]; reminders?: number; onClick: () => void }) {
  const count = notices.filter(urgent).length
  const dot = count === 0 && (notices.some(important) || reminders > 0)
  return (
    <button className="icon-btn bell-btn" onClick={onClick} title={t("Notifications")}>
      <Bell />
      {count > 0 && <span className="bell-count">{count > 9 ? "9+" : count}</span>}
      {dot && <span className="bell-dot" />}
    </button>
  )
}

export function NoticesSheet({
  notices,
  todos,
  reminders,
  onOpen,
  onOpenApp,
  onAnswered,
  onClose,
}: {
  notices: Notice[]
  todos: Todo[]
  reminders: Reminders
  onOpen: (n: Notice) => void
  onOpenApp: (app: string) => void
  onAnswered: (n: Notice) => void
  onClose: () => void
}) {
  const [tab, setTab] = useState<Tab>("notices")
  const [history, setHistory] = useState(false)
  const all = openNotices(notices)
  const open = all.filter((n) => !putOff(n))
  const later = all.filter(putOff).sort((a, b) => (a.later_until ?? 0) - (b.later_until ?? 0))
  const settled = notices.filter((n) => n.status !== "open").sort((a, b) => (b.done_at ?? 0) - (a.done_at ?? 0))
  const openTodos = todos.filter((t) => !t.done).length

  return createPortal(
    <div className="search-sheet" onClick={onClose}>
      <div className={"search-panel bell-panel"} onClick={(e) => e.stopPropagation()}>
        <div className="bell-head">
          <div className="bell-tabs" role="tablist">
            <button role="tab" aria-selected={tab === "notices"} className={tab === "notices" ? "on" : ""} onClick={() => setTab("notices")}>
              {t("Notifications")}{open.length > 0 && <span className="bell-tab-n">{open.length}</span>}
            </button>
            <button role="tab" aria-selected={tab === "reminders"} className={tab === "reminders" ? "on" : ""} onClick={() => setTab("reminders")}>
              {t("Reminders")}{reminders.open.length > 0 && <span className="bell-tab-n">{reminders.open.length}</span>}
            </button>
            <button role="tab" aria-selected={tab === "todos"} className={tab === "todos" ? "on" : ""} onClick={() => setTab("todos")}>
              {t("To-do")}{openTodos > 0 && <span className="bell-tab-n">{openTodos}</span>}
            </button>
          </div>
          {tab === "notices" && (
            <button
              className={"icon-btn" + (history ? " on" : "")}
              onClick={() => setHistory((h) => !h)}
              title={history ? t("Back to the open ones") : t("History")}
            >
              <History />
            </button>
          )}
          <button className="icon-btn" onClick={onClose} title={t("Close")}>
            <X />
          </button>
        </div>
        {tab === "todos" ? (
          <TodoList todos={todos} />
        ) : tab === "reminders" ? (
          <ReminderList reminders={reminders} onOpenApp={(app) => { onOpenApp(app); onClose() }} />
        ) : (
          <div className="search-results bell-list">
            {history ? (
              settled.length ? (
                settled.map((n) => <Card key={n.id} n={n} onOpen={onOpen} onAnswered={onAnswered} />)
              ) : (
                <div className="search-empty">{t("Nothing yet.")}</div>
              )
            ) : all.length ? (
              <>
                {BANDS.map((band) => {
                  const inBand = open.filter(band.has)
                  return (
                    inBand.length > 0 && (
                      <section key={band.label}>
                        <div className={"bell-band " + band.tone}>{band.label}</div>
                        {inBand.map((n) => (
                          <Card key={n.id} n={n} onOpen={onOpen} onAnswered={onAnswered} />
                        ))}
                      </section>
                    )
                  )
                })}
                {later.length > 0 && (
                  <section>
                    <div className="bell-band later">{t("Later")}</div>
                    {later.map((n) => (
                      <Card key={n.id} n={n} onOpen={onOpen} onAnswered={onAnswered} />
                    ))}
                  </section>
                )}
              </>
            ) : (
              <div className="bell-empty">
                <CheckCircle2 />
                <span>{t("All caught up")}</span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}

/**
 * What the apps said, newest first: a tap opens the app (and is done with
 * it), Done clears it. Below, the next one each app has booked.
 */
function ReminderList({ reminders, onOpenApp }: { reminders: Reminders; onOpenApp: (app: string) => void }) {
  // Cleared on the tap; the server's next list settles it either way.
  const [gone, setGone] = useState<Set<string>>(new Set())
  useEffect(() => setGone(new Set()), [reminders])
  const open = reminders.open.filter((r) => !gone.has(r.id))
  const done = (r: Reminder) => {
    setGone((g) => new Set(g).add(r.id))
    doneReminder(r.id).catch(() => setGone((g) => { const n = new Set(g); n.delete(r.id); return n }))
  }
  return (
    <div className="search-results bell-list">
      {open.length ? (
        open.map((r) => (
          <div key={r.id} className="bell-card reminder" role="button" onClick={() => { done(r); onOpenApp(r.app) }}>
            <div className="bell-card-head">
              <AppMark r={r} />
              <span className="bell-source">{r.app_name}</span>
              <span className="bell-age">· {when(r.at)}</span>
            </div>
            {r.title !== r.app_name && <div className="bell-summary">{r.title}</div>}
            <div className={r.title !== r.app_name ? "bell-detail" : "bell-summary"}>{r.body}</div>
            <div className="bell-acts" onClick={(e) => e.stopPropagation()}>
              <button className="bell-btn" onClick={() => done(r)}>
                <Check /> {t("Done")}
              </button>
            </div>
          </div>
        ))
      ) : (
        <div className="bell-empty">
          <CheckCircle2 />
          <span>{t("No reminders")}</span>
        </div>
      )}
      {reminders.upcoming.length > 0 && (
        <section>
          <div className="bell-band">{t("Coming up")}</div>
          {reminders.upcoming.map((u) => (
            <div key={u.app} className="bell-card reminder upcoming" role="button" onClick={() => onOpenApp(u.app)}>
              <div className="bell-card-head">
                <AppMark r={u} />
                <span className="bell-source">{u.app_name}</span>
                <span className="bell-age">· {clock(u.at)}</span>
              </div>
              <div className="bell-detail">{u.body}</div>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}

function AppMark({ r }: { r: Reminder | Upcoming }) {
  const [broken, setBroken] = useState(false)
  return r.icon && !broken ? (
    <img className="bell-mark bell-app-icon" src={r.icon} alt="" onError={() => setBroken(true)} />
  ) : (
    <AppWindow className="bell-mark" />
  )
}

/** The user's own list: added here, or by an agent told to; ticked off here. */
function TodoList({ todos: given }: { todos: Todo[] }) {
  const [text, setText] = useState("")
  const [due, setDue] = useState("")
  const [showDone, setShowDone] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // A tick or a removal shows on the tap, before the server's list comes back
  // with it; the next list from the server replaces these guesses.
  const [guess, setGuess] = useState<Record<string, boolean | "gone">>({})
  // Added here and not yet in the server's list.
  const [adding, setAdding] = useState<Todo[]>([])
  useEffect(() => {
    setGuess({})
    setAdding((a) => a.filter((t) => !given.some((g) => g.text === t.text && g.due === t.due)))
  }, [given])
  const todos = [...given, ...adding]
    .filter((t) => guess[t.id] !== "gone")
    .map((t) => (typeof guess[t.id] === "boolean" ? { ...t, done: guess[t.id] as boolean } : t))
  const open = todos.filter((t) => !t.done)
  const done = todos.filter((t) => t.done)
  const today = new Date().toLocaleDateString("sv")

  const run = (id: string, change: boolean | "gone", call: Promise<unknown>) => {
    setError(null)
    setGuess((g) => ({ ...g, [id]: change }))
    call.catch((err) => {
      setGuess((g) => {
        const { [id]: _, ...rest } = g
        return rest
      })
      setError((err as Error).message)
    })
  }
  // The field clears on the tap; what was typed comes back if it failed.
  const add = () => {
    const what = text.trim()
    if (!what) return
    const when = due
    setText("")
    setDue("")
    setError(null)
    const row: Todo = { id: `adding-${Date.now()}`, text: what, due: when || null, session: null, by: "you", done: false, created_at: Date.now() }
    setAdding((a) => [...a, row])
    addTodo(what, when || null).catch((err) => {
      setAdding((a) => a.filter((t) => t !== row))
      setText(what)
      setDue(when)
      setError((err as Error).message)
    })
  }

  const row = (td: Todo) => (
    <div key={td.id} className={"todo-row" + (td.done ? " done" : "")}>
      <button className="todo-check" onClick={() => run(td.id, !td.done, updateTodo(td.id, { done: !td.done }))} title={td.done ? t("Not done") : t("Done")}>
        {td.done ? <CheckCircle2 /> : <Circle />}
      </button>
      <span className="todo-text">
        {td.text}
        {(td.due || td.by !== "you") && (
          <span className="todo-meta">
            {td.due && <span className={!td.done && td.due < today ? "late" : td.due === today ? "today" : ""}>{td.due}</span>}
            {td.by !== "you" && <span>{t("via {name}", { name: td.by })}</span>}
          </span>
        )}
      </span>
      <button className="todo-rm" onClick={() => run(td.id, "gone", deleteTodo(td.id))} title={t("Remove")}>
        <X />
      </button>
    </div>
  )

  return (
    <div className="search-results bell-list">
      <form
        className="todo-add"
        onSubmit={(e) => {
          e.preventDefault()
          add()
        }}
      >
        <input value={text} placeholder={t("Add a to-do")} enterKeyHint="done" onChange={(e) => setText(e.target.value)} />
        <input className="todo-due" type="date" value={due} onChange={(e) => setDue(e.target.value)} title={t("Due")} />
        <button className="bell-send" type="submit" disabled={!text.trim()} title={t("Add")}>
          <ArrowUp />
        </button>
      </form>
      {error && <div className="bell-note bell-error">{error}</div>}
      {open.map(row)}
      {open.length === 0 && <div className="search-empty">{t("Nothing to do.")}</div>}
      {done.length > 0 && (
        <>
          <button className="bell-band todo-done-toggle" onClick={() => setShowDone((v) => !v)}>
            {t("Done")} · {done.length}
          </button>
          {showDone && done.map(row)}
        </>
      )}
    </div>
  )
}

/**
 * One notice, as the bell shows it; also under the turn it came from. Who,
 * one line, the start of its brief; tapping it opens the notice's own
 * session, where it is asked about and decided. Here only Later and Done.
 */
export function Card({
  n,
  onOpen,
  onAnswered,
}: {
  n: Notice
  onOpen?: (n: Notice) => void
  onAnswered: (n: Notice) => void
}) {
  const [busy, setBusy] = useState(false)
  const [choosingLater, setChoosingLater] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // What a tap will make of it, shown at once; the server's answer replaces
  // it, a refusal puts the card back as it was, with why.
  const [guess, setGuess] = useState<Partial<Notice> | null>(null)
  n = guess ? { ...n, ...guess } : n
  const tone = n.priority <= 2 ? "urgent" : n.priority <= 5 ? "important" : "other"
  const act = async (call: () => Promise<Notice>, shown: Partial<Notice> = {}) => {
    setBusy(true)
    setError(null)
    setGuess(shown)
    setChoosingLater(false)
    try {
      onAnswered(await call())
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setGuess(null)
      setBusy(false)
    }
  }
  // What the user decided, beside "Approved in its chat" and the like.
  const said = n.answer && n.answer !== "approve" && n.answer !== "reject" ? `: ${n.answer}` : ""
  const canLater = n.status === "open" && n.priority <= 5 && !putOff(n)
  const opens = onOpen && (n.chat || n.session)

  return (
    <div
      className={"bell-card " + tone + (n.status === "open" ? "" : " settled") + (opens ? "" : " inline")}
      role={opens ? "button" : undefined}
      onClick={() => opens && onOpen?.(n)}
    >
      <div className="bell-card-head">
        <SourceMark n={n} />
        <span className="bell-source">{n.source.name}</span>
        <span className="bell-age">· {when(n.updated_at)}</span>
        <span className={"bell-p " + tone}>P{n.priority}</span>
      </div>
      <div className="bell-summary">{n.summary}</div>
      {n.detail && <div className="bell-detail">{plain(n.detail)}</div>}
      {n.note && (
        <div className="bell-note">
          {n.note}
          {said}
        </div>
      )}
      {n.status === "open" && putOff(n) && <div className="bell-note">{t("Later · back at {time}", { time: clock(n.later_until!) })}</div>}
      {/* Put off, or done with: the rest is decided in its own session. */}
      {n.status === "open" && (
        <div className="bell-acts" onClick={(e) => e.stopPropagation()}>
          {choosingLater ? (
            <>
              {laterChoices().map(([label, at]) => (
                <button
                  key={label}
                  className="bell-btn"
                  disabled={busy}
                  onClick={() => act(() => laterNotice(n.id, at), { later_until: at })}
                >
                  {label}
                </button>
              ))}
              <button className="bell-btn bell-icon" onClick={() => setChoosingLater(false)} title={t("Cancel")}>
                <X />
              </button>
            </>
          ) : (
            <>
              {canLater && (
                <button className="bell-btn" disabled={busy} onClick={() => setChoosingLater(true)}>
                  <Clock /> {t("Later")}
                </button>
              )}
              <button className="bell-btn" disabled={busy} onClick={() => act(() => dismissNotice(n.id), { status: "done", note: "Dismissed" })}>
                <Check /> {t("Done")}
              </button>
            </>
          )}
        </div>
      )}
      {error && <div className="bell-note bell-error">{error}</div>}
    </div>
  )
}

/** Where "Later" can put a notice: in an hour or three, tonight, tomorrow morning. */
function laterChoices(): [string, number][] {
  const now = new Date()
  const at = (days: number, hour: number) => {
    const d = new Date(now)
    d.setDate(d.getDate() + days)
    d.setHours(hour, 0, 0, 0)
    return d.getTime()
  }
  const hour = 3_600_000
  const choices: [string, number][] = [
    [t("1 h"), now.getTime() + hour],
    [t("3 h"), now.getTime() + 3 * hour],
  ]
  if (now.getHours() < 19) choices.push([t("Tonight"), at(0, 20)])
  choices.push([t("Tomorrow"), at(1, 9)])
  return choices
}

/** The brief is markdown; on the card, only its words. */
function plain(md: string): string {
  return md
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>|]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
}

function clock(ms: number): string {
  const d = new Date(ms)
  const time = d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hour12: false })
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString(locale, { weekday: "short" })} ${time}`
}

function SourceMark({ n }: { n: Notice }) {
  if (n.source.kind === "dream") return <Moon className="bell-mark" />
  if (n.source.kind === "employee") return <span className="emp-avatar sm">{[...n.source.name.trim()][0] ?? "?"}</span>
  return <MessageSquare className="bell-mark" />
}

function when(ms: number): string {
  const mins = Math.floor((Date.now() - ms) / 60000)
  if (mins < 1) return t("now")
  if (mins < 60) return t("{n}m", { n: mins })
  const hours = Math.floor(mins / 60)
  if (hours < 24) return t("{n}h", { n: hours })
  return t("{n}d", { n: Math.floor(hours / 24) })
}
