import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { Channel } from "phoenix"
import { getSocket } from "./socket"
import type { AgentInfo, Device, Employee, Notice, PendingSignIn, Project, Reminders, Todo } from "./api"
import { moreAgents, stillCreating } from "./api"
import type { Snapshot } from "./agent"
import { seedTranscript } from "./useAgent"

export type Watching = { endpoint: string; session: string | null }

type Lobby = {
  sessions: AgentInfo[]
  // Password sign-ins from other devices waiting for this one's yes.
  authPending: PendingSignIn[]
  // The user's machines, in the order they were added. Online state is pushed
  // as they connect and drop.
  devices: Device[]
  upsertDevice: (device: Device) => void
  // Oldest first; pushed as they are made, edited and deleted.
  projects: Project[]
  upsertProject: (project: Project) => void
  dropProject: (id: string) => void
  // Virtual employees, oldest first; see `Employees.tsx`.
  employees: Employee[]
  upsertEmployee: (employee: Employee) => void
  dropEmployee: (id: string) => void
  // The bell, newest first, pushed whole whenever it changes; see `Notices.tsx`.
  notices: Notice[]
  upsertNotice: (notice: Notice) => void
  // The user's to-dos, open first, pushed whole likewise.
  todos: Todo[]
  // What the user's apps tell them, every app's; pushed whole likewise.
  reminders: Reminders
  loaded: boolean
  // Recents is read down to `before` (ms), and goes on if `more`; `loadOlder`
  // fetches the next page. The join sends only a window (`Loom.Agent.Window`).
  recents: { more: boolean; before: number | null }
  loadOlder: () => void
  // The rest on demand: a project's, the archived, or some by id. Resolves
  // once they are in `sessions`; `ensure` to whether that one exists.
  loadProject: (id: string) => Promise<void>
  loadArchived: () => Promise<void>
  ensure: (id: string) => Promise<boolean>
  // For the caller's own create/delete, so the sidebar does not wait for the
  // push. The push still arrives and is merged by `seq`.
  upsert: (session: AgentInfo) => void
  drop: (id: string) => void
}

/**
 * The session list, pushed over the `agents` channel instead of polled.
 *
 * The join reply is the whole list, and phoenix.js fires the join's "ok" again
 * on every rejoin — so a reconnect replaces the list wholesale and nothing
 * missed while offline needs replaying. Between joins, each session pushes its
 * summary whenever its header changes.
 *
 * A summary can arrive older than the copy we hold (the server subscribes
 * before it reads the list), so the higher `seq` wins.
 *
 * `watching` goes the other way: which session this device is showing, for a
 * device with notifications on, so the server holds back the ones for what is
 * already on screen. Sent on every join too, as the server forgets it with the
 * channel.
 */
export function useLobby(enabled: boolean, watching: Watching | null = null, open: string | null = null): Lobby {
  // The chat asked for by the address, if any; else the newest is opened.
  const openRef = useRef(open)
  const [byId, setById] = useState<Map<string, AgentInfo>>(new Map())
  const [loaded, setLoaded] = useState(false)
  const [devices, setDevices] = useState<Map<string, Device>>(new Map())
  const [projects, setProjects] = useState<Map<string, Project>>(new Map())
  const [employees, setEmployees] = useState<Map<string, Employee>>(new Map())
  const [notices, setNotices] = useState<Notice[]>([])
  const [todos, setTodos] = useState<Todo[]>([])
  const [reminders, setReminders] = useState<Reminders>({ open: [], upcoming: [] })
  // Password sign-ins from other devices waiting for a yes (`Loom.Auth`).
  const [authPending, setAuthPending] = useState<PendingSignIn[]>([])
  // The caller's own answer, before the push: the list comes again anyway.
  const upsertNotice = useCallback(
    (n: Notice) => setNotices((list) => list.map((x) => (x.id === n.id ? n : x))),
    [],
  )
  const [recents, setRecents] = useState<{ more: boolean; before: number | null }>({ more: false, before: null })
  const recentsRef = useRef(recents)
  recentsRef.current = recents
  const loadingOlder = useRef(false)
  const joinedChannel = useRef<Channel | null>(null)
  const watchingRef = useRef(watching)
  watchingRef.current = watching

  // No `seq` to compare: a device's summary is only ever sent from the one
  // process that owns the registry, in order.
  const upsertDevice = useCallback((device: Device) => {
    setDevices((current) => new Map(current).set(device.id, device))
  }, [])

  const dropDevice = useCallback((id: string) => {
    setDevices((current) => {
      if (!current.has(id)) return current
      const next = new Map(current)
      next.delete(id)
      return next
    })
  }, [])

  // Like a device: one process owns them and sends them in order.
  const upsertProject = useCallback((project: Project) => {
    setProjects((current) => new Map(current).set(project.id, project))
  }, [])

  const dropProject = useCallback((id: string) => {
    setProjects((current) => {
      if (!current.has(id)) return current
      const next = new Map(current)
      next.delete(id)
      return next
    })
  }, [])

  // Like a project: one process owns them and sends them in order.
  const upsertEmployee = useCallback((employee: Employee) => {
    setEmployees((current) => new Map(current).set(employee.id, employee))
  }, [])

  const dropEmployee = useCallback((id: string) => {
    setEmployees((current) => {
      if (!current.has(id)) return current
      const next = new Map(current)
      next.delete(id)
      return next
    })
  }, [])

  const upsert = useCallback((session: AgentInfo) => {
    setById((current) => {
      const known = current.get(session.id)
      if (known && known.seq > session.seq) return current
      const next = new Map(current)
      next.set(session.id, session)
      return next
    })
  }, [])

  const drop = useCallback((id: string) => {
    setById((current) => {
      if (!current.has(id)) return current
      const next = new Map(current)
      next.delete(id)
      return next
    })
  }, [])

  // Fetched pages go in beside what is held, each by its `seq` like a push.
  const merge = useCallback(
    (list: AgentInfo[]) => {
      for (const s of list) upsert(s)
    },
    [upsert],
  )

  const loadOlder = useCallback(() => {
    const { more, before } = recentsRef.current
    if (!more || before === null || loadingOlder.current) return
    loadingOlder.current = true
    moreAgents({ before })
      .then((page) => {
        merge(page.sessions)
        setRecents({ more: page.more, before: page.before })
      })
      .catch(() => {})
      .finally(() => {
        loadingOlder.current = false
      })
  }, [merge])

  const loadProject = useCallback(
    (id: string) => moreAgents({ project: id }).then((p) => merge(p.sessions), () => {}),
    [merge],
  )
  const loadArchived = useCallback(
    () => moreAgents({ archived: true }).then((p) => merge(p.sessions), () => {}),
    [merge],
  )
  const ensure = useCallback(
    (id: string) =>
      moreAgents({ ids: [id] }).then(
        (p) => {
          merge(p.sessions)
          return p.sessions.length > 0
        },
        () => false,
      ),
    [merge],
  )

  useEffect(() => {
    if (!enabled) return

    let joined = false
    // Torn down before the join resolved. phoenix.js skips the leave push for a
    // channel still joining, which would leave the server side subscribed; see
    // the same dance in `useAgent`.
    let leaveWhenJoined = false

    // The first join brings the chat the app opens on along with the list,
    // rather than that being asked for once the list is here: a round trip.
    let opening = true
    const open = openRef.current ?? true
    const channel = getSocket().channel("agents", () => (opening ? { open } : {}))
    channel.on("session", upsert)
    channel.on("removed", ({ id }: { id: string }) => drop(id))
    channel.on("node", upsertDevice)
    channel.on("node_removed", ({ id }: { id: string }) => dropDevice(id))
    channel.on("project", upsertProject)
    channel.on("project_removed", ({ id }: { id: string }) => dropProject(id))
    channel.on("employee", upsertEmployee)
    channel.on("employee_removed", ({ id }: { id: string }) => dropEmployee(id))
    channel.on("notices", ({ notices }: { notices: Notice[] }) => setNotices(notices))
    channel.on("todos", ({ todos }: { todos: Todo[] }) => setTodos(todos))
    channel.on("reminders", (r: Reminders) => setReminders(r))
    channel.on("auth_pending", ({ pending }: { pending: PendingSignIn[] }) => setAuthPending(pending))

    channel
      .join()
      .receive(
        "ok",
        ({
          sessions,
          nodes,
          projects,
          employees,
          notices,
          todos,
          reminders,
          auth_pending,
          more,
          before,
          opened,
        }: {
          opened?: Snapshot
          sessions: AgentInfo[]
          more?: boolean
          before?: number | null
          nodes: Device[]
          projects?: Project[]
          employees?: Employee[]
          notices?: Notice[]
          todos?: Todo[]
          reminders?: Reminders
          auth_pending?: PendingSignIn[]
        }) => {
        joined = true
        if (leaveWhenJoined) {
          channel.leave()
          return
        }
        joinedChannel.current = channel
        opening = false
        if (opened) seedTranscript(opened)
        if (watchingRef.current) channel.push("watching", watchingRef.current)
        // A chat only just opened here and not yet on the server stays.
        const fresh = new Map(sessions.map((s) => [s.id, s]))
        for (const s of stillCreating()) if (!fresh.has(s.id)) fresh.set(s.id, s)
        // On a rejoin, what was paged in beyond the window stays — after asking
        // which of it still exists, as some may have gone while offline.
        setById((held) => {
          const extra = [...held.values()].filter((s) => !fresh.has(s.id))
          if (extra.length) {
            moreAgents({ ids: extra.map((s) => s.id) }).then(
              (p) => {
                const alive = new Set(p.sessions.map((s) => s.id))
                for (const s of extra) if (!alive.has(s.id)) drop(s.id)
                merge(p.sessions)
              },
              () => {},
            )
          }
          const next = new Map(fresh)
          for (const s of extra) next.set(s.id, s)
          return next
        })
        // A first join starts Recents at its window; a rejoin keeps how far it
        // was read.
        setRecents((r) =>
          r.before === null || !(more ?? false)
            ? { more: more ?? false, before: before ?? null }
            : r,
        )
        setDevices(new Map((nodes ?? []).map((d) => [d.id, d])))
        setProjects(new Map((projects ?? []).map((p) => [p.id, p])))
        setEmployees(new Map((employees ?? []).map((e) => [e.id, e])))
        setNotices(notices ?? [])
        setTodos(todos ?? [])
        setReminders(reminders ?? { open: [], upcoming: [] })
        setAuthPending(auth_pending ?? [])
        setLoaded(true)
        },
      )
      // Nothing to show either way; an empty list beats "connecting…" forever.
      .receive("error", () => setLoaded(true))

    return () => {
      joinedChannel.current = null
      if (joined) channel.leave()
      else leaveWhenJoined = true
    }
  }, [enabled, upsert, drop, merge, upsertDevice, dropDevice, upsertProject, dropProject, upsertEmployee, dropEmployee])

  const endpoint = watching?.endpoint
  const session = watching?.session
  useEffect(() => {
    if (endpoint) joinedChannel.current?.push("watching", { endpoint, session })
  }, [endpoint, session])

  // Most recently active first, so the conversation you are in stays on top.
  const sessions = useMemo(
    () => [...byId.values()].sort((a, b) => lastActive(b) - lastActive(a)),
    [byId],
  )
  const deviceList = useMemo(
    () => [...devices.values()].sort((a, b) => a.created_at.localeCompare(b.created_at)),
    [devices],
  )
  const projectList = useMemo(
    () => [...projects.values()].sort((a, b) => a.created_at - b.created_at),
    [projects],
  )
  const employeeList = useMemo(
    () => [...employees.values()].sort((a, b) => a.created_at - b.created_at),
    [employees],
  )
  return {
    sessions,
    employees: employeeList,
    upsertEmployee,
    dropEmployee,
    notices,
    upsertNotice,
    todos,
    reminders,
    authPending,
    devices: deviceList,
    upsertDevice,
    projects: projectList,
    upsertProject,
    dropProject,
    loaded,
    recents,
    loadOlder,
    loadProject,
    loadArchived,
    ensure,
    upsert,
    drop,
  }
}

export const lastActive = (s: AgentInfo) => s.last_active_at ?? s.created_at
