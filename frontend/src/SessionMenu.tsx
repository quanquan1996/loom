import { Archive, ArchiveRestore, Check, ChevronLeft, ChevronRight, CornerDownRight, Folder, FolderInput, FolderMinus, Pencil, Pin, PinOff, Trash2 } from "lucide-react"
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { isArchived, isBusyStatus, type AgentBackend, type AgentInfo, type Project } from "./api"
import { BackendIcon } from "./BackendIcon"
import { useOffered } from "./backends"
import { t } from "./i18n"

/**
 * What can be done to one session, from the `…` on its row: rename, pin,
 * continue it in a new chat, move into a project (or out of one), archive, delete. ChatGPT's menu, minus what
 * Loom has no use for.
 *
 * In a portal, placed by the button it opened from: the session list scrolls
 * and would clip it. "Move to project" swaps the list in place rather than
 * opening a submenu beside it, which a phone has no room for.
 *
 * A move is refused mid-turn (the backend cannot change directory then), so
 * it is offered only between turns, and a refusal is shown here.
 */
export function SessionMenu({
  session,
  projects,
  anchor,
  onRename,
  onPin,
  onDone,
  onContinue,
  onMove,
  onArchive,
  onDelete,
  onClose,
}: {
  session: AgentInfo
  projects: Project[]
  anchor: DOMRect
  onRename: () => void
  onPin: (pinned: boolean) => Promise<void>
  // Only for a session in the sidebar's Working group: out of it.
  onDone?: () => Promise<void>
  // Only for the user's own chats; an employee's or Dream's carry on by themselves.
  // With a backend, on that one instead of its own.
  onContinue?: (backend?: AgentBackend) => Promise<void>
  onMove: (projectId: string | null) => Promise<void>
  onArchive: (archived: boolean) => Promise<void>
  onDelete: () => void
  onClose: () => void
}) {
  const [view, setView] = useState<"main" | "move" | "continue">("main")
  const offered = useOffered(session.backend)
  const [error, setError] = useState<string | null>(null)
  const run = async (action: () => Promise<void>) => {
    try {
      await action()
      onClose()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const busy = isBusyStatus(session.status)
  const current = projects.find((p) => p.id === session.project_id) ?? null
  const archived = isArchived(session)

  return (
    <Popup anchor={anchor} view={view} onClose={onClose}>
      {view === "main" ? (
        <>
          {/* First: in Working it is what the menu is opened for most. */}
          {onDone && (
            <button role="menuitem" onClick={() => run(onDone)}>
              <Check /> {t("Done")}
            </button>
          )}
          <button
            role="menuitem"
            onClick={() => {
              onClose()
              onRename()
            }}
          >
            <Pencil /> {t("Rename")}
          </button>
          <button role="menuitem" onClick={() => run(() => onPin(!session.pinned))}>
            {session.pinned ? <PinOff /> : <Pin />} {session.pinned ? t("Unpin") : t("Pin")}
          </button>
          {onContinue && (
            // The tap carries it on as it is; the arrow picks another backend.
            <div className="new-menu-kind">
              <button role="menuitem" onClick={() => run(() => onContinue())}>
                <CornerDownRight /> <span className="session-menu-label">{t("Continue in new chat")}</span>
              </button>
              <button className="new-menu-more" title={t("Continue on another engine")} onClick={() => setView("continue")}>
                <ChevronRight />
              </button>
            </div>
          )}
          <div className="session-menu-sep" />
          <button
            role="menuitem"
            onClick={() => setView("move")}
            disabled={busy}
            title={busy ? t("Wait for the turn to end") : undefined}
          >
            {current ? (
              <>
                <Folder /> {t("Project")} <Scrolling text={current.name} />
              </>
            ) : (
              <>
                <FolderInput /> {t("Move to project")}
              </>
            )}
            <ChevronRight className="session-menu-more" />
          </button>
          <div className="session-menu-sep" />
          <button role="menuitem" onClick={() => run(() => onArchive(!archived))}>
            {archived ? <ArchiveRestore /> : <Archive />} {archived ? t("Unarchive") : t("Archive")}
          </button>
          <button
            role="menuitem"
            className="danger"
            onClick={() => {
              onClose()
              onDelete()
            }}
          >
            <Trash2 /> {t("Delete")}
          </button>
        </>
      ) : view === "continue" && onContinue ? (
        <>
          <button role="menuitem" className="session-menu-back" onClick={() => setView("main")}>
            <ChevronLeft /> {t("Continue in new chat")}
          </button>
          <div className="session-menu-sep" />
          {offered.map((b) => (
            <button key={b.id} role="menuitem" onClick={() => run(() => onContinue(b.id))}>
              <BackendIcon backend={b.id} /> <span className="session-menu-label">{b.label}</span>
              {b.id === session.backend && <Check className="session-menu-more" />}
            </button>
          ))}
        </>
      ) : (
        <>
          <button role="menuitem" className="session-menu-back" onClick={() => setView("main")}>
            <ChevronLeft /> {t("Move to project")}
          </button>
          <div className="session-menu-sep" />
          <MoveList session={session} projects={projects} onMove={(id) => void run(() => onMove(id))} />
        </>
      )}
      {error && <div className="session-menu-note failed">{error}</div>}
    </Popup>
  )
}

/**
 * Only the list of projects, for a session Loom filed in the wrong one: from
 * the line in its chat that says so.
 */
export function MoveMenu({
  session,
  busy,
  projects,
  anchor,
  onMove,
  onClose,
}: {
  session: AgentInfo
  busy: boolean
  projects: Project[]
  anchor: DOMRect
  onMove: (projectId: string | null) => Promise<void>
  onClose: () => void
}) {
  const [error, setError] = useState<string | null>(null)
  const move = (projectId: string | null) =>
    onMove(projectId).then(onClose, (e: unknown) => setError((e as Error).message))
  return (
    <Popup anchor={anchor} onClose={onClose}>
      <MoveList session={session} projects={projects} busy={busy} onMove={(id) => void move(id)} />
      {error && <div className="session-menu-note failed">{error}</div>}
    </Popup>
  )
}

/** Where a session can go: every project, and out of the one it is in. */
function MoveList({
  session,
  projects,
  busy = false,
  onMove,
}: {
  session: AgentInfo
  projects: Project[]
  busy?: boolean
  onMove: (projectId: string | null) => void
}) {
  const current = projects.find((p) => p.id === session.project_id) ?? null
  return (
    <>
      {projects.length === 0 && <div className="session-menu-note">{t("No projects yet.")}</div>}
      {projects.map((p) => (
        <button
          key={p.id}
          role="menuitem"
          disabled={busy || p.id === current?.id}
          onClick={() => onMove(p.id)}
        >
          <Folder /> <span className="session-menu-label">{p.name}</span>
          {p.id === current?.id && <Check className="session-menu-more" />}
        </button>
      ))}
      {current && (
        <>
          <div className="session-menu-sep" />
          <button role="menuitem" disabled={busy} onClick={() => onMove(null)}>
            <FolderMinus /> {t("Remove from {name}", { name: current.name })}
          </button>
        </>
      )}
      <div className="session-menu-note">
        {busy ? t("Wait for the turn to end") : t("It carries on in the project's workspace; files it already made stay where they are.")}
      </div>
    </>
  )
}

/** The menu's box: in a portal, by the button it opened from, gone on Esc or a click elsewhere. */
export function Popup({
  anchor,
  view,
  onClose,
  children,
}: {
  anchor: DOMRect
  // What it shows, when that changes its size: it is placed again.
  view?: string
  onClose: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null)

  // Below the button, right edges lined up; above it when there is no room.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const { width, height } = el.getBoundingClientRect()
    const below = anchor.bottom + 4
    const top = below + height > window.innerHeight - 8 ? Math.max(8, anchor.top - 4 - height) : below
    const left = Math.min(Math.max(8, anchor.right - width), window.innerWidth - width - 8)
    setPlace({ top, left })
  }, [anchor, view])

  useEffect(() => {
    // Not the `…` it opened from, whose click closes it on its own.
    const away = (e: MouseEvent) => {
      if (ref.current?.contains(e.target as Node)) return
      if ((e.target as Element | null)?.closest?.(".session-more, [data-menu-button]")) return
      onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      e.stopPropagation()
      onClose()
    }
    document.addEventListener("mousedown", away)
    window.addEventListener("keydown", onKey, true)
    return () => {
      document.removeEventListener("mousedown", away)
      window.removeEventListener("keydown", onKey, true)
    }
  }, [onClose])

  return createPortal(
    <div
      ref={ref}
      className="session-menu"
      role="menu"
      style={place ? { top: place.top, left: place.left } : { visibility: "hidden" }}
    >
      {children}
    </div>,
    // Full screen shows nothing but the element that has it.
    document.fullscreenElement ?? document.body,
  )
}

/** A name in the row's leftover room: when too long, it scrolls to its end and back, as the chat header's does. */
function Scrolling({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [shift, setShift] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    const run = el?.firstElementChild as HTMLElement | null
    if (el && run) setShift(Math.max(0, Math.ceil(run.offsetWidth - el.clientWidth)))
  }, [text])
  return (
    <span
      ref={ref}
      className={"session-menu-project" + (shift > 0 ? " marquee" : "")}
      style={shift > 0 ? ({ "--shift": `-${shift}px`, "--marquee-s": `${4 + shift / 30}s` } as CSSProperties) : undefined}
    >
      <span className="session-menu-project-run">{text}</span>
    </span>
  )
}
