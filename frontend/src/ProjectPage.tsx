import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Folder,
  FolderOpen,
  MessageSquare,
  MoreHorizontal,
  PanelLeft,
  Pin,
  Plus,
  Settings,
} from "lucide-react"
import { useEffect, useMemo, useState, type ReactNode } from "react"
import {
  downloadProjectFile,
  projectBase,
  projectTree,
  type AgentBackend,
  type AgentInfo,
  type Project,
  type TreeFile,
  isOwnChat,
} from "./api"
import { View } from "./Canvas"
import { previewable } from "./canvasItems"
import { RenameInput } from "./Confirm"
import { build, formatTime, iconFor, type Node as TreeNode } from "./FileBrowser"
import { formatBytes } from "./format"
import { SessionMenu } from "./SessionMenu"
import { unread, when } from "./Sidebar"
import { MoonButton } from "./Sleep"
import { NewMenu } from "./NewMenu"
import { lastActive } from "./useLobby"
import "./ProjectPage.css"
import { locale, t } from "./i18n"

export type ProjectTab = "files" | "sessions"

/**
 * A project's own page, opened from its row in the sidebar instead of
 * unfolding it there: its workspace as a tree, and its sessions, a tab each.
 * The head carries what the row used to: a new session, the project's dream,
 * its settings.
 */
export function ProjectPage({
  project,
  projects,
  sessions,
  dream,
  activeId,
  tab,
  onTab,
  showSidebarButton,
  onToggleSidebar,
  onOpenSession,
  onCreate,
  onEdit,
  onOpenDream,
  renamingId,
  onRenamed,
  onRename,
  onPin,
  onContinue,
  onMove,
  onArchive,
  onDelete,
}: {
  project: Project
  projects: Project[]
  // The project's, most recently active first.
  sessions: AgentInfo[]
  dream: AgentInfo | undefined
  activeId: string | null
  tab: ProjectTab
  onTab: (tab: ProjectTab) => void
  showSidebarButton: boolean
  onToggleSidebar: () => void
  onOpenSession: (id: string) => void
  onCreate: (backend: AgentBackend) => void
  onEdit: () => void
  onOpenDream: () => void
  renamingId: string | null
  onRenamed: (id: string, title: string | null) => Promise<void>
  onRename: (id: string) => void
  onPin: (id: string, pinned: boolean) => Promise<void>
  onContinue: (id: string, backend?: AgentBackend) => Promise<void>
  onMove: (id: string, projectId: string | null) => Promise<void>
  onArchive: (id: string, archived: boolean) => Promise<void>
  onDelete: (id: string) => void
}) {
  const [newMenu, setNewMenu] = useState<DOMRect | null>(null)
  // The workspace file open in the viewer, which covers the tabs' list.
  const [viewing, setViewing] = useState<string | null>(null)
  useEffect(() => setViewing(null), [project.id, tab])

  return (
    <div className="proj-page">
      <header className="proj-head">
        {showSidebarButton && (
          <button className="proj-round" onClick={onToggleSidebar} title={t("Show sidebar")}>
            <PanelLeft />
          </button>
        )}
        <h1 title={project.workspace}>{project.name}</h1>
        <span className="proj-actions">
          <MoonButton
            className="proj-round proj-moon"
            dream={dream}
            active={false}
            what={` — ${project.name}`}
            onOpen={onOpenDream}
          />
          <button
            className="proj-round proj-new"
            title={t("New session in {name}", { name: project.name })}
            onClick={(e) => {
              const anchor = e.currentTarget.getBoundingClientRect()
              setNewMenu((m) => (m ? null : anchor))
            }}
          >
            <Plus />
          </button>
          <button className="proj-round" title={t("Project settings")} onClick={onEdit}>
            <Settings />
          </button>
        </span>
      </header>

      <div className="proj-tabs" role="tablist">
        <Tab on={tab === "files"} onClick={() => onTab("files")} icon={<Folder />} label={t("Files")} />
        <Tab
          on={tab === "sessions"}
          onClick={() => onTab("sessions")}
          icon={<MessageSquare />}
          label={t("Sessions")}
          count={sessions.length}
          dot={sessions.some(unread)}
        />
      </div>

      {viewing && <FileView project={project} path={viewing} onClose={() => setViewing(null)} />}

      {/* Kept mounted under the viewer, so what was unfolded stays unfolded. */}
      <div className="proj-scroll" style={{ display: viewing ? "none" : undefined }}>
        <div className="proj-column">
          {tab === "files" ? (
            <Files project={project} onView={setViewing} />
          ) : (
            <Sessions
              sessions={sessions}
              projects={projects}
              activeId={activeId}
              onOpen={onOpenSession}
              renamingId={renamingId}
              onRenamed={onRenamed}
              onRename={onRename}
              onPin={onPin}
              onContinue={onContinue}
              onMove={onMove}
              onArchive={onArchive}
              onDelete={onDelete}
            />
          )}
        </div>
      </div>

      {newMenu && (
        <NewMenu
          owner=".proj-new"
          engines
          anchor={newMenu}
          onPick={(backend) => {
            setNewMenu(null)
            onCreate(backend)
          }}
          onClose={() => setNewMenu(null)}
        />
      )}
    </div>
  )
}

function Tab({
  on,
  onClick,
  icon,
  label,
  count,
  dot,
}: {
  on: boolean
  onClick: () => void
  icon: ReactNode
  label: string
  count?: number
  dot?: boolean
}) {
  return (
    <button role="tab" aria-selected={on} className={"proj-tab" + (on ? " on" : "")} onClick={onClick}>
      {icon}
      <span>{label}</span>
      {count !== undefined && count > 0 && <span className="proj-tab-count">{count}</span>}
      {dot && <span className="proj-tab-dot" />}
    </button>
  )
}

/**
 * One workspace file, shown by the canvas's own viewers from the project's
 * signed prefix (see `CanvasController.project_file`), with a way back to the
 * list and a download.
 */
function FileView({ project, path, onClose }: { project: Project; path: string; onClose: () => void }) {
  const [base, setBase] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    projectBase(project.id).then(
      (b) => live && setBase(b),
      (e: Error) => live && setError(e.message),
    )
    return () => {
      live = false
    }
  }, [project.id])

  const name = path.split("/").pop() ?? path
  const src = base && base + path.split("/").map(encodeURIComponent).join("/")
  return (
    <div className="proj-viewer">
      <div className="proj-viewer-head">
        <button className="proj-round" onClick={onClose} title={t("Back to the files")}>
          <ChevronLeft />
        </button>
        <span className="proj-viewer-title" title={path}>
          {path}
        </span>
        <button
          className="proj-round"
          onClick={() => downloadProjectFile(project.id, path).catch((e: Error) => setError(e.message))}
          title={t("Download {name}", { name })}
        >
          <Download />
        </button>
      </div>
      <div className="proj-viewer-body canvas-body">
        <div className="canvas-view">
          {error ? (
            <div className="canvas-note failed">{error}</div>
          ) : src ? (
            <View src={src} item={{ path, title: name }} />
          ) : (
            <div className="canvas-note">{t("loading…")}</div>
          )}
        </div>
      </div>
    </div>
  )
}

/**
 * The workspace as a tree, newest first at every level, like the canvas's
 * file browser. A file Loom can show opens in the viewer; anything else, or a
 * tap on a row's download mark, downloads. It is the agents' working
 * directory, not this page's to rename or delete in. Listed each time the tab
 * is shown.
 */
function Files({ project, onView }: { project: Project; onView: (path: string) => void }) {
  const [list, setList] = useState<{ files: TreeFile[]; truncated: boolean } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [unfolded, setUnfolded] = useState<Set<string>>(() => new Set())

  useEffect(() => {
    let live = true
    projectTree(project.id).then(
      (t) => live && setList(t),
      (e: Error) => live && setError(e.message),
    )
    return () => {
      live = false
    }
  }, [project.id])

  const tree = useMemo(() => (list ? build(list.files) : []), [list])

  const download = (path: string) => void downloadProjectFile(project.id, path).catch((e: Error) => setError(e.message))
  const open = (node: TreeNode) => {
    if (!node.children) return previewable(node.path) ? onView(node.path) : download(node.path)
    setUnfolded((s) => {
      const next = new Set(s)
      if (next.has(node.path)) next.delete(node.path)
      else next.add(node.path)
      return next
    })
  }

  const rows = (nodes: TreeNode[], depth: number): ReactNode[] =>
    nodes.flatMap((node) => {
      const isDir = !!node.children
      const here = isDir && unfolded.has(node.path)
      const Icon = isDir ? (here ? FolderOpen : Folder) : iconFor(node.name)
      const row = (
        <div
          key={node.path}
          className="tree-row proj-file"
          style={{ paddingLeft: `${0.5 + depth * 1.1}rem` }}
          onClick={() => open(node)}
          title={`${node.path}\n${formatBytes(node.size)} · ${formatTime(node.mtime)}`}
        >
          <span className="tree-fold">{isDir && (here ? <ChevronDown /> : <ChevronRight />)}</span>
          <Icon className="tree-icon" />
          <span className="tree-name">{node.name}</span>
          <span className="proj-file-when">{formatTime(node.mtime)}</span>
          <span
            className="proj-file-dl"
            title={isDir ? undefined : t("Download {name}", { name: node.name })}
            onClick={
              isDir
                ? undefined
                : (e) => {
                    e.stopPropagation()
                    download(node.path)
                  }
            }
          >
            {!isDir && <Download />}
          </span>
        </div>
      )
      return here ? [row, ...rows(node.children!, depth + 1)] : [row]
    })

  if (error) return <div className="proj-note failed">{error}</div>
  if (!list) return <div className="proj-note">{t("loading…")}</div>
  return (
    <div className="proj-files">
      {tree.length ? rows(tree, 0) : <div className="proj-note">{t("The workspace is empty.")}</div>}
      {list.truncated && <div className="proj-note">{t("Only the first {n} files are listed.", { n: list.files.length })}</div>}
    </div>
  )
}

function Sessions({
  sessions,
  projects,
  activeId,
  onOpen,
  renamingId,
  onRenamed,
  onRename,
  onPin,
  onContinue,
  onMove,
  onArchive,
  onDelete,
}: {
  sessions: AgentInfo[]
  projects: Project[]
  activeId: string | null
  onOpen: (id: string) => void
  renamingId: string | null
  onRenamed: (id: string, title: string | null) => Promise<void>
  onRename: (id: string) => void
  onPin: (id: string, pinned: boolean) => Promise<void>
  onContinue: (id: string, backend?: AgentBackend) => Promise<void>
  onMove: (id: string, projectId: string | null) => Promise<void>
  onArchive: (id: string, archived: boolean) => Promise<void>
  onDelete: (id: string) => void
}) {
  const [menu, setMenu] = useState<{ id: string; anchor: DOMRect } | null>(null)
  const menuFor = menu && sessions.find((s) => s.id === menu.id)

  if (!sessions.length) return <div className="proj-note">{t("No sessions yet. + starts one.")}</div>
  return (
    <div className="proj-sessions">
      {sessions.map((s) => (
        <div
          key={s.id}
          className={
            "proj-session" + (s.id === activeId ? " active" : "") + (menu?.id === s.id ? " menu-open" : "")
          }
          onClick={() => onOpen(s.id)}
        >
          <span className={"dot " + s.status} title={s.status} />
          {s.id === renamingId ? (
            <RenameInput value={s.title ?? s.id} stem={false} onDone={(title) => onRenamed(s.id, title)} />
          ) : (
            <span className="session-label">{s.title ?? s.id}</span>
          )}
          {s.pinned && <Pin className="session-pin" />}
          {unread(s) && <span className="session-unread" title={t("Unread: a reply not yet read on any device")} />}
          <span className="proj-session-when" title={t("last active {time}", { time: new Date(lastActive(s)).toLocaleString(locale) })}>
            {when(lastActive(s))}
          </span>
          <button
            className="proj-session-more session-more"
            title={t("Rename, pin, move to a project, delete")}
            onClick={(e) => {
              e.stopPropagation()
              const anchor = e.currentTarget.getBoundingClientRect()
              setMenu((m) => (m?.id === s.id ? null : { id: s.id, anchor }))
            }}
          >
            <MoreHorizontal />
          </button>
        </div>
      ))}
      {menu && menuFor && (
        <SessionMenu
          session={menuFor}
          projects={projects}
          anchor={menu.anchor}
          onRename={() => onRename(menuFor.id)}
          onPin={(on) => onPin(menuFor.id, on)}
          onContinue={isOwnChat(menuFor) ? (backend?: AgentBackend) => onContinue(menuFor.id, backend) : undefined}
          onMove={(projectId) => onMove(menuFor.id, projectId)}
          onArchive={(on) => onArchive(menuFor.id, on)}
          onDelete={() => onDelete(menuFor.id)}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  )
}
