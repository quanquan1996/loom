import {
  AppWindow,
  AudioLines,
  Bell,
  BellOff,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Folder,
  FolderPlus,
  Globe,
  HatGlasses,
  Keyboard,
  KeyboardOff,
  LayoutGrid,
  MonitorSmartphone,
  MoreHorizontal,
  PanelLeft,
  PinOff,
  Search,
  Settings,
  SquarePen,
  UserPlus,
  Users,
  X,
} from "lucide-react"
import { useEffect, useRef, useState, type MouseEvent } from "react"
import { ReloadDialog, usePullReload } from "./PullReload"
import type { AgentBackend, AgentInfo, Device, Employee, LoomApp, Notice, Project } from "./api"
import { isOwnChat } from "./api"
import { Avatar, BudgetRing, short, STATUS, StatusIcon } from "./Employees"
import { BellButton } from "./Notices"
import { RenameInput } from "./Confirm"
import { DevicesDialog } from "./Devices"
import { SessionMenu } from "./SessionMenu"
import { MoonButton, scopeOf } from "./Sleep"
import { NewMenu } from "./NewMenu"
import type { Push } from "./push"
import { lastActive } from "./useLobby"
import { useNarrow } from "./useNarrow"
import { locale, t } from "./i18n"

/**
 * Which parts of the sidebar are not as they start, by key: `toggled` in App.
 * Sessions and Pinned start open, Projects starts folded, so
 * a key in the set means the opposite of that.
 */
export const PROJECTS_SECTION = "section:projects"
export const SESSIONS_SECTION = "section:sessions"
export const WORKING_SECTION = "section:working"
export const PINNED_SECTION = "section:pinned"
export const EMPLOYEES_SECTION = "section:employees"
export const APPS_SECTION = "section:apps"
// The foot's switches: a list, or folded to a row of their icons.
export const FOOT_SECTION = "section:foot"

const OPEN_AT_FIRST = [WORKING_SECTION, SESSIONS_SECTION, PINNED_SECTION, EMPLOYEES_SECTION, APPS_SECTION, FOOT_SECTION]
export const isOpen = (toggled: Set<string>, key: string) =>
  OPEN_AT_FIRST.includes(key) ? !toggled.has(key) : toggled.has(key)

/**
 * The sidebar as a phone opens it, to keep to the conversations: Working and
 * Recents open, Projects, Employees and the foot folded. Pinned is left as it was —
 * pinning is already a choice to keep it in view.
 */
export function focused(toggled: Set<string>): Set<string> {
  const next = new Set(toggled)
  const want = (key: string, open: boolean) => {
    if (isOpen(next, key) === open) return
    if (next.has(key)) next.delete(key)
    else next.add(key)
  }
  want(WORKING_SECTION, true)
  want(SESSIONS_SECTION, true)
  for (const key of [PROJECTS_SECTION, EMPLOYEES_SECTION, FOOT_SECTION]) want(key, false)
  return next
}

/**
 * The sidebar's lists, which overlap on purpose: each project (most recently
 * used first) with all its sessions; then the pinned sessions; then the rest,
 * most recently active first. A session put in a project stays in the list it
 * was found in. The rest is split: Working, those in use (see `isWorking`),
 * above Recents.
 */
export function sidebarGroups(sessions: AgentInfo[], projects: Project[], now = Date.now()) {
  const inside = new Map<string, AgentInfo[]>(projects.map((p) => [p.id, []]))
  for (const s of sessions) if (s.project_id) inside.get(s.project_id)?.push(s)
  const used = (p: Project) => {
    const first = inside.get(p.id)![0]
    return first ? lastActive(first) : p.created_at
  }
  const groups = [...projects]
    .sort((a, b) => used(b) - used(a))
    .map((project) => ({ project, sessions: inside.get(project.id)! }))
  const rest = sessions.filter((s) => !s.pinned)
  return {
    groups,
    pinned: sessions.filter((s) => s.pinned),
    working: rest.filter((s) => isWorking(s, now)),
    recent: rest.filter((s) => !isWorking(s, now)),
  }
}

/**
 * In the Working group: used within the hour and not marked done. The user's
 * next message in a done one clears the mark (server side), so it comes back.
 */
export const isWorking = (s: AgentInfo, now: number) => s.done_at == null && now - lastActive(s) < 3_600_000

/** What j/k walks: every session row that is showing, each once, top to bottom. Projects list theirs on their own pages. */
export function sidebarOrder(sessions: AgentInfo[], projects: Project[], toggled: Set<string>): AgentInfo[] {
  const { pinned, working, recent } = sidebarGroups(sessions, projects)
  const rows = [
    ...(isOpen(toggled, PINNED_SECTION) ? pinned : []),
    ...(isOpen(toggled, WORKING_SECTION) ? working : []),
    ...(isOpen(toggled, SESSIONS_SECTION) ? recent : []),
  ]
  return rows.filter((s, i) => rows.findIndex((r) => r.id === s.id) === i)
}

type Props = {
  sessions: AgentInfo[]
  // How far Recents has been read (`useLobby`); its foot fetches more.
  recents: { more: boolean; before: number | null }
  onLoadOlder: () => void
  projects: Project[]
  // What is folded or unfolded against its default; see `isOpen`.
  toggled: Set<string>
  onToggle: (key: string) => void
  // A project to edit, or null to make one.
  onEditProject: (project: Project | null) => void
  // A project's page, and the one showing, if any.
  onOpenProject: (id: string) => void
  openProjectId: string | null
  // The Tasks page, and whether it is the one showing.
  tasksOpen: boolean
  onOpenTasks: () => void
  // The user's own apps, each a page, and the one showing.
  apps: LoomApp[]
  openAppId: string | null
  onOpenApp: (id: string) => void
  devices: Device[]
  onUpsertDevice: (device: Device) => void
  onOpenDesktop: (device: Device) => void
  push: Push
  // Desktop only, so null on a phone; see keys.tsx.
  vim: { on: boolean; toggle: () => void } | null
  activeId: string | null
  // The session under the keyboard's cursor while the list is walked; see App.
  cursorId: string | null
  // The session whose name is being edited in its row, and where it goes.
  renamingId: string | null
  onRenamed: (id: string, title: string | null) => Promise<void>
  onSelect: (id: string) => void
  onCreate: (
    backend: AgentBackend,
    projectId?: string,
    incognito?: boolean,
    model?: string | null,
    voice?: boolean,
  ) => void
  onDelete: (id: string) => void
  // From a row's menu: put its name up for editing, pin it, move it.
  onRename: (id: string) => void
  onPin: (id: string, pinned: boolean) => Promise<void>
  onContinue: (id: string, backend?: AgentBackend) => Promise<void>
  onMove: (id: string, projectId: string | null) => Promise<void>
  onArchive: (id: string, archived: boolean) => Promise<void>
  // Out of Working, or back into it.
  onDone: (id: string) => Promise<void>
  onCollapse: () => void
  browserOpen: boolean
  onToggleBrowser: () => void
  // What "+" starts, with no menu to choose from; see Settings.
  defaultBackend: AgentBackend
  onOpenSettings: () => void
  // The sleep sessions, which the lists leave out: one moon each. See Sleep.tsx.
  dreams: AgentInfo[]
  onOpenDream: (scope: string) => void
  // Virtual employees; see Employees.tsx. The one whose page is showing, if any.
  employees: Employee[]
  activeEmployeeId: string | null
  onOpenEmployee: (id: string) => void
  onHire: () => void
  // The bell, whose button sits beside Search; see Notices.tsx.
  notices: Notice[]
  // Open app reminders: a dot on the bell.
  reminderCount?: number
  onOpenBell: () => void
  onOpenSearch: () => void
}

export function Sidebar({
  sessions,
  recents,
  onLoadOlder,
  projects,
  toggled,
  onToggle,
  onEditProject,
  onOpenProject,
  openProjectId,
  tasksOpen,
  onOpenTasks,
  apps,
  openAppId,
  onOpenApp,
  devices,
  onUpsertDevice,
  onOpenDesktop,
  push,
  vim,
  activeId,
  cursorId,
  renamingId,
  onRenamed,
  onSelect,
  onCreate,
  onDelete,
  onRename,
  onPin,
  onContinue,
  onMove,
  onArchive,
  onDone,
  onCollapse,
  browserOpen,
  onToggleBrowser,
  defaultBackend,
  onOpenSettings,
  dreams,
  onOpenDream,
  employees,
  activeEmployeeId,
  onOpenEmployee,
  onHire,
  notices,
  reminderCount = 0,
  onOpenBell,
  onOpenSearch,
}: Props) {
  // Ages are relative, so they go stale without any new data. A local clock,
  // not a poll: nothing is fetched.
  const [, setNow] = useState(0)
  // On a phone the foot is not a list but a button that unfolds it upwards,
  // beside a "New chat" one: ChatGPT's two at the bottom of its drawer.
  const narrow = useNarrow()
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  const [devicesOpen, setDevicesOpen] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const [askReload, closeReload] = usePullReload(listRef, "top")
  // A chat or an incognito one, on which engine: behind the arrow beside
  // New chat, whose own click just makes one.
  const [newMenu, setNewMenu] = useState<DOMRect | null>(null)
  const toggleNewMenu = (e: MouseEvent) => {
    e.stopPropagation()
    const anchor = (e.currentTarget as HTMLElement).getBoundingClientRect()
    setNewMenu((m) => (m ? null : anchor))
  }
  const online = devices.filter((d) => d.online).length
  const { groups, pinned, working, recent: held } = sidebarGroups(sessions, projects)
  // Not yet read down to: an older row held for another reason (a project's
  // newest) waits for its page, or Recents would skip months.
  const recent =
    recents.more && recents.before !== null ? held.filter((s) => lastActive(s) >= recents.before!) : held
  const open = (key: string) => isOpen(toggled, key)
  // The row whose menu is open, and where its button is.
  const [menu, setMenu] = useState<{ id: string; anchor: DOMRect } | null>(null)
  const menuFor = menu && sessions.find((s) => s.id === menu.id)
  const projectName = (s: AgentInfo) => projects.find((p) => p.id === s.project_id)?.name
  const dreamOf = (scope: string) => dreams.find((d) => scopeOf(d) === scope)
  const homeDream = dreamOf("home")

  // A Working row. On a desktop it has a second line, where it got to, and a
  // ✓ beside the … on hover; a phone keeps to one line, with Done in the …
  // menu, out of a thumb's way, and the cards of the switcher (Switcher.tsx).
  const row = (s: AgentInfo, working?: boolean) => (
    <div
      key={s.id}
      ref={s.id === cursorId ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
      className={
        "session" +
        (menu?.id === s.id ? " menu-open" : "") +
        (s.id === activeId ? " active" : "") +
        (s.id === cursorId ? " cursor" : "") +
        (unread(s) ? " unread" : "") +
        (working && !narrow ? " working" : "")
      }
      onClick={() => onSelect(s.id)}
      // Outside its project, which one it is in: on hover here, and in its menu.
      title={projectName(s) ? t("in {name}", { name: projectName(s)! }) : undefined}
    >
      {/* In front, as on every row. A two-line Working row puts both lines
          after it, so the title and the line under it start together. */}
      <span className={"dot " + s.status} title={s.status} />
      {s.kind === "incognito" && <HatGlasses className="session-incognito" aria-label={t("Incognito")} />}
      {s.voice && <AudioLines className="session-incognito" aria-label={t("Voice chat")} />}
      {s.id === renamingId ? (
        <RenameInput value={s.title ?? s.id} stem={false} onDone={(title) => onRenamed(s.id, title)} />
      ) : working && !narrow ? (
        <span className="session-text">
          <span className="session-label">{s.title ?? s.id}</span>
          <span className="session-gist">{gist(s)}</span>
        </span>
      ) : (
        <span className="session-label">{s.title ?? s.id}</span>
      )}
      {s.queued > 0 && (
        <span className="session-queued" title={t("queued messages")}>
          {s.queued}
        </span>
      )}
      {unread(s) && <span className="session-unread" title={t("Unread: a reply not yet read on any device")} />}
      <span className="session-when" title={t("last active {time}", { time: new Date(lastActive(s)).toLocaleString(locale) })}>
        {when(lastActive(s))}
      </span>
      {working && !narrow && (
        <button
          className="session-del session-more"
          title={t("Done: move it down to Recents")}
          onClick={(e) => {
            e.stopPropagation()
            void onDone(s.id)
          }}
        >
          <Check />
        </button>
      )}
      {/* A pinned incognito chat is in the sidebar only while pinned: one tap
          puts it back in Settings → Incognito. */}
      {s.kind === "incognito" && s.pinned && (
        <button
          className="session-del session-more session-unpin"
          title={t("Unpin: back to Settings → Incognito only")}
          onClick={(e) => {
            e.stopPropagation()
            void onPin(s.id, false)
          }}
        >
          <PinOff />
        </button>
      )}
      <button
        className="session-del session-more"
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
  )

  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <span className="brand">loom</span>
        <span className="sidebar-actions">
          <button className="icon-btn search-btn" onClick={onOpenSearch} title={t("Search chats")}>
            <Search />
          </button>
          <BellButton notices={notices} reminders={reminderCount} onClick={onOpenBell} />
          {/* A phone's drawer is put away by a swipe or a tap beside it. */}
          {!narrow && (
            <button className="icon-btn" onClick={onCollapse} title={t("Hide sidebar")}>
              <PanelLeft />
            </button>
          )}
        </span>
      </div>

      {askReload && <ReloadDialog onClose={closeReload} />}
      <div className="session-list" ref={listRef}>
        {/* ChatGPT's first row on a desktop. A phone has its floating pill. */}
        {!narrow && (
          <div className="nav-item nav-new" role="button" onClick={() => onCreate(defaultBackend)}>
            <SquarePen className="nav-icon" />
            <span className="nav-label">{t("New chat")}</span>
            <button
              className={"nav-new-more" + (newMenu ? " open" : "")}
              onClick={toggleNewMenu}
              title={t("Incognito, or another engine")}
            >
              <ChevronRight className="nav-chevron" />
            </button>
          </div>
        )}
        {/* A top-level entry, like the sidebar's others: folded until asked. */}
        <div
          className={"nav-item" + (open(PROJECTS_SECTION) ? " open" : "")}
          role="button"
          aria-expanded={open(PROJECTS_SECTION)}
          onClick={() => onToggle(PROJECTS_SECTION)}
        >
          <Folder className="nav-icon" />
          <span className="nav-label">{t("Projects")}</span>
          <ChevronRight className="nav-chevron" />
        </div>
        {open(PROJECTS_SECTION) && (
          <div className="nav-children">
            {/* Each opens the project's page, its files and sessions: the
                row itself does not unfold. */}
            {groups.map(({ project, sessions: inside }) => (
              <div
                key={project.id}
                className={
                  "project-row" +
                  (project.id === openProjectId ? " current" : "") +
                  (inside.some((s) => s.id === activeId) ? " holds-active" : "")
                }
                onClick={() => onOpenProject(project.id)}
                title={project.workspace}
              >
                <Folder className="project-icon" />
                <span className="session-label">{project.name}</span>
                {/* Nothing to sleep on until something has happened here. */}
                {(inside.length > 0 || dreamOf(project.id)) && (
                  <MoonButton
                    dream={dreamOf(project.id)}
                    active={dreamOf(project.id)?.id === activeId}
                    what={` — ${project.name}`}
                    onOpen={() => onOpenDream(project.id)}
                  />
                )}
                {inside.some(unread) && <span className="session-unread" title={t("Unread replies")} />}
                {inside.length > 0 && <span className="nav-count">{inside.length}</span>}
              </div>
            ))}
            {/* New goes last, inside: the heading carries nothing but its name. */}
            <button className="project-row project-new-row" onClick={() => onEditProject(null)}>
              <FolderPlus className="project-icon" />
              <span className="session-label">{t("New project")}</span>
            </button>
          </div>
        )}

        {/* Virtual employees: a row each, with where it stands. Open until folded. */}
        <div
          className={"nav-item" + (open(EMPLOYEES_SECTION) ? " open" : "")}
          role="button"
          aria-expanded={open(EMPLOYEES_SECTION)}
          onClick={() => onToggle(EMPLOYEES_SECTION)}
        >
          <Users className="nav-icon" />
          <span className="nav-label">{t("Employees")}</span>
          <ChevronRight className="nav-chevron" />
        </div>
        {open(EMPLOYEES_SECTION) && (
          <div className="nav-children">
            {employees.map((e) => {
              const status = STATUS[e.status]
              return (
                <div
                  key={e.id}
                  className={"emp-row" + (e.id === activeEmployeeId ? " active" : "")}
                  onClick={() => onOpenEmployee(e.id)}
                  title={`${e.role ? `${e.name} — ${e.role}` : e.name}\n${status.label} · ${e.budget_unit === "turns" ? t("{spent} of {cap} turns", { spent: short(e, e.spent_today), cap: short(e, e.cap_today) }) : t("{spent} of {cap}", { spent: short(e, e.spent_today), cap: short(e, e.cap_today) })}`}
                >
                  <Avatar employee={e} size="sm" />
                  <span className="emp-row-name">
                    {e.name}
                    {e.workstation && <span className="emp-row-station"> · {e.workstation_name}</span>}
                    {e.permissions && <span className="emp-row-station"> · {t("Restricted")}</span>}
                  </span>
                  <StatusIcon status={e.status} />
                  <BudgetRing employee={e} />
                </div>
              )
            })}
            <button className="project-row project-new-row" onClick={onHire}>
              <UserPlus className="project-icon" />
              <span className="session-label">{t("Hire an employee")}</span>
            </button>
          </div>
        )}

        {/* The user's own apps: there once one is installed (`loom-app add`). */}
        {apps.length > 0 && (
          <>
            <div
              className={"nav-item" + (open(APPS_SECTION) ? " open" : "")}
              role="button"
              aria-expanded={open(APPS_SECTION)}
              onClick={() => onToggle(APPS_SECTION)}
            >
              <LayoutGrid className="nav-icon" />
              <span className="nav-label">{t("Apps")}</span>
              <ChevronRight className="nav-chevron" />
            </div>
            {open(APPS_SECTION) && (
              <div className="nav-children">
                {apps.map((app) => (
                  <div
                    key={app.id}
                    className={"project-row" + (app.id === openAppId ? " current" : "")}
                    onClick={() => onOpenApp(app.id)}
                    title={app.description ?? app.name}
                  >
                    <AppWindow className="project-icon" />
                    <span className="session-label">{app.name}</span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {/* Another top-level entry: a page of its own, not a list. */}
        <div className={"nav-item" + (tasksOpen ? " current" : "")} role="button" onClick={onOpenTasks}>
          <Clock className="nav-icon" />
          <span className="nav-label">{t("Tasks")}</span>
        </div>

        {pinned.length > 0 && (
          <>
            <Heading label={t("Pinned")} open={open(PINNED_SECTION)} onToggle={() => onToggle(PINNED_SECTION)} />
            {open(PINNED_SECTION) && pinned.map((s) => row(s))}
          </>
        )}

        {working.length > 0 && (
          <>
            <Heading label={t("Working")} open={open(WORKING_SECTION)} onToggle={() => onToggle(WORKING_SECTION)} />
            {open(WORKING_SECTION) && working.map((s) => row(s, true))}
          </>
        )}

        <Heading label={t("Recents")} open={open(SESSIONS_SECTION)} onToggle={() => onToggle(SESSIONS_SECTION)} />
        {open(SESSIONS_SECTION) &&
          (recent.length ? (
            recent.map((s) => row(s))
          ) : (
            <div className="session-empty">{pinned.length ? t("Nothing else yet.") : t("No sessions yet.")}</div>
          ))}
        {open(SESSIONS_SECTION) && recents.more && <LoadOlder key={recents.before} onVisible={onLoadOlder} />}
      </div>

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
          onDone={working.some((w) => w.id === menuFor.id) ? () => onDone(menuFor.id) : undefined}
          onDelete={() => onDelete(menuFor.id)}
          onClose={() => setMenu(null)}
        />
      )}

      {/* Folded, a row of the same buttons as icons: still one tap each. On a
          phone, unfolded is a column over the dimmed list; picking one folds it. */}
      {narrow && open(FOOT_SECTION) && <div className="dial-scrim" onClick={() => onToggle(FOOT_SECTION)} />}
      <div
        className={"sidebar-foot" + (narrow ? " dial" : "") + (open(FOOT_SECTION) ? "" : " folded")}
        onClick={narrow ? (e) => (e.target as Element).closest("button") && onToggle(FOOT_SECTION) : undefined}
      >
        {vim && (
          <button
            className={"devices-btn push-btn" + (vim.on ? " on" : "")}
            onClick={vim.toggle}
            title={vim.on ? t("Vim mode is on; ? lists the keys. Click to turn it off.") : t("Turn on Vim mode: keys for the panes, ? lists them")}
          >
            {vim.on ? <Keyboard /> : <KeyboardOff />}
            <span>{t("Vim mode")}</span>
            <span className="devices-count">{vim.on ? t("on") : t("off")}</span>
          </button>
        )}

        <PushButton push={push} />

        {/* Loom's own browser, the one agents drive: taking it over is how a
            site gets logged in to once and stays logged in. */}
        <button
          className={"devices-btn push-btn" + (browserOpen ? " on" : "")}
          onClick={onToggleBrowser}
          title={t("Loom's browser: log in to a site, or get past a check for the agents")}
        >
          <Globe />
          <span>{t("Browser")}</span>
          <span className="devices-count">{browserOpen ? t("open") : ""}</span>
        </button>

        {/* The user's own machines, reachable by agents through loom-node. */}
        <button
          className={"devices-btn push-btn" + (online > 0 ? " on" : "")}
          onClick={() => setDevicesOpen(true)}
          title={t("Devices")}
        >
          {/* An icon like the two above, so the labels line up; lit while any is online. */}
          <MonitorSmartphone />
          <span>{t("Devices")}</span>
          <span className="devices-count">
            {online}/{devices.length}
          </span>
        </button>
        {/* Sleep for the sessions outside any project, which share one memory;
            each project's is the moon on its row. Always here, like its
            neighbours, even before there is anything to dream on. */}
        <MoonButton
          className="devices-btn push-btn foot"
          label={t("Dream")}
          dream={homeDream}
          active={homeDream?.id === activeId}
          what={t(" — sessions outside any project")}
          onOpen={() => onOpenDream("home")}
        />
        {/* This device's preferences: appearance, and the agent "+" starts.
            The fold at the end of its row, where the row is empty. */}
        <div className="foot-last">
          <button className="devices-btn push-btn" onClick={onOpenSettings} title={t("Settings")}>
            <Settings />
            <span>{t("Settings")}</span>
          </button>
          <button
            className="devices-btn foot-fold"
            onClick={() => onToggle(FOOT_SECTION)}
            aria-expanded={open(FOOT_SECTION)}
            title={open(FOOT_SECTION) ? t("Fold to icons") : t("Unfold")}
          >
            {open(FOOT_SECTION) ? <ChevronDown /> : <ChevronUp />}
          </button>
        </div>
      </div>
      {narrow && (
        <div className="sidebar-float">
          <div className="new-chat-split">
            <button className="new-chat" onClick={() => onCreate(defaultBackend)}>
              <SquarePen />
              {t("New chat")}
            </button>
            <button className="new-chat-more" onClick={toggleNewMenu} title={t("Incognito, or another engine")}>
              <ChevronDown />
            </button>
          </div>
          <button
            className="dial-btn"
            onClick={() => onToggle(FOOT_SECTION)}
            aria-expanded={open(FOOT_SECTION)}
            title={open(FOOT_SECTION) ? t("Close") : t("Notifications, Browser, Devices, Dream, Settings")}
          >
            {open(FOOT_SECTION) ? <X /> : <ChevronUp />}
          </button>
        </div>
      )}
      {newMenu && (
        <NewMenu
          owner=".nav-new-more, .new-chat-more"
          anchor={newMenu}
          defaultBackend={defaultBackend}
          onPick={(backend, model, incognito, voice) => {
            setNewMenu(null)
            onCreate(backend, undefined, incognito, model, voice)
          }}
          onClose={() => setNewMenu(null)}
        />
      )}
      {devicesOpen && (
        <DevicesDialog
          devices={devices}
          onUpsert={onUpsertDevice}
          onOpenDesktop={(d) => {
            setDevicesOpen(false)
            onOpenDesktop(d)
          }}
          onClose={() => setDevicesOpen(false)}
        />
      )}
    </aside>
  )
}

/** What a Working session got to: its recap, or else the start of its last reply. */
export const gist = (s: AgentInfo) => s.recap ?? s.preview ?? ""

/** A list's heading, ChatGPT's "Pinned" and "Recent": bold, and it folds. */
function Heading({ label, open, onToggle }: { label: string; open: boolean; onToggle: () => void }) {
  return (
    <button className={"list-heading" + (open ? " open" : "")} onClick={onToggle} aria-expanded={open}>
      {label}
      <ChevronRight />
    </button>
  )
}

const PUSH_HINT: Record<Push["state"], string> = {
  on: t("This device is notified when a turn ends. Click to stop."),
  off: t("Get a notification on this device when a turn ends"),
  denied: t("Notifications are blocked for this site in the browser's settings"),
  unsupported: t("On an iPhone, add Loom to the Home Screen and open it from there to get notifications"),
}

/** Notifications for this device, on or off; see `usePush`. */
function PushButton({ push }: { push: Push }) {
  const on = push.state === "on"
  const Icon = on ? Bell : BellOff
  return (
    <button
      className={"devices-btn push-btn" + (on ? " on" : "")}
      onClick={push.toggle}
      disabled={push.busy || push.state === "denied" || push.state === "unsupported"}
      title={push.error ?? PUSH_HINT[push.state]}
    >
      <Icon />
      <span>{t("Notifications")}</span>
      <span className="devices-count">
        {push.error ? t("failed") : push.busy ? "…" : on ? t("on") : push.state === "off" ? t("off") : t("n/a")}
      </span>
    </button>
  )
}

/**
 * A reply that no device has read yet: `Chat` marks it read once it is on a
 * screen, scrolled to. Not while the turn is still going; the dot says that.
 */
export function unread(s: AgentInfo): boolean {
  return s.status === "idle" && (s.reply_seq ?? 0) > (s.seen_seq ?? 0)
}

export function when(ms: number): string {
  const mins = Math.floor((Date.now() - ms) / 60000)
  if (mins < 1) return t("now")
  if (mins < 60) return t("{n}m", { n: mins })
  const hours = Math.floor(mins / 60)
  if (hours < 24) return t("{n}h", { n: hours })
  return t("{n}d", { n: Math.floor(hours / 24) })
}

/**
 * Recents' foot while there is more: coming into view fetches the next page.
 * Keyed by the cursor, so a page that leaves it still in view fetches again.
 */
function LoadOlder({ onVisible }: { onVisible: () => void }) {
  const [el, setEl] = useState<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!el) return
    const seen = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && onVisible())
    seen.observe(el)
    return () => seen.disconnect()
  }, [el, onVisible])
  return (
    <div ref={setEl} className="session-empty session-older">
      {t("Loading…")}
    </div>
  )
}
