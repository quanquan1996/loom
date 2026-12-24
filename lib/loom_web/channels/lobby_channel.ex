defmodule LoomWeb.LobbyChannel do
  @moduledoc """
  The session list, pushed instead of polled. The topic is `agents`.

  Server → client:
    - join reply : `%{sessions: [summary], more: bool, before: ms, nodes: [device], projects: [project],
                     employees: [employee], notices: [notice],
                     todos: [todo], reminders: %{open:, upcoming:},
                     auth_pending: [sign-in]}`,
                   all whole lists but `sessions`, which is the window of
                   `Loom.Agent.Window.initial/1`
    - "session"  : one summary, whenever that session's header changes
    - "removed"  : `%{id: _}`, when a session is stopped or deleted
    - "node"     : one device (`Loom.Nodes`), when it is added, renamed, or
                   comes online or goes offline
    - "node_removed" : `%{id: _}`, when a device is removed
    - "project"  : one project (`Loom.Projects.view/1`), when it is made or changed
    - "project_removed" : `%{id: _}`, when a project is deleted
    - "employee" : one virtual employee (`Loom.Employees.view/1`), when it changes
    - "employee_removed" : `%{id: _}`, when one is let go
    - "notices"  : `%{notices: [notice]}`, the whole bell (`Loom.Notices`),
                   whenever it changes
    - "todos"    : `%{todos: [todo]}`, the user's to-dos, likewise
    - "reminders": `%{open: [reminder], upcoming: [booked]}`, every app's (`Loom.Apps`)
    - "auth_pending" : `%{pending: [sign-in]}`, password sign-ins waiting for
                   a signed-in device to allow them (`Loom.Auth`)

  Client → server:
    - "watching" : `%{endpoint:, session:}`, which session this device is
                   showing (`nil` when none, or the app is hidden), so its
                   notifications for that session are held back; see
                   `Loom.Push`

  A summary is what `GET /api/agents` returns for one session, plus `seq`. The
  client keeps whichever copy of a session has the higher `seq`: the channel is
  subscribed before the list is read, so a summary broadcast in between arrives
  *after* the join reply despite being older than it.

  A reconnect rejoins and gets the whole list again, so nothing missed while
  offline needs replaying.
  """
  use Phoenix.Channel

  alias Loom.Agent

  # Under the 10 s phoenix.js gives a join; it tries again by itself.
  @restore_wait 9_000

  @impl true
  def join("agents", params, socket) do
    # Pages reconnect within a second of a restart, well before the sessions
    # are all back. A window made from part of them says Recents ends there, and
    # the page then lists every session as its restore is announced.
    case Agent.Bootstrap.await(@restore_wait) do
      :ok ->
        # Announced while this waited, so in the list about to be read.
        drop_summaries()
        joined(params, socket)

      :timeout ->
        {:error, %{reason: "restoring sessions"}}
    end
  end

  defp drop_summaries do
    receive do
      {:agent_summary, _} -> drop_summaries()
    after
      0 -> :ok
    end
  end

  # `"open"` on a page's first join: the id of the chat it opens on, or `true`
  # for the newest. Its transcript goes along, so showing it takes no second
  # round trip; the page still joins `agent:<id>`, for what came since.
  defp opened(%{"open" => id}, _sessions) when is_binary(id), do: snapshot(id)

  defp opened(%{"open" => true}, sessions) do
    # As App.tsx picks it.
    sessions
    |> Enum.filter(fn s ->
      is_nil(s.archived_at) and
        (is_nil(s.kind) or (s.kind == "notice" and s.turns > 0) or
           (s.kind == "incognito" and s.pinned))
    end)
    |> Enum.max_by(&(&1.last_active_at || &1.created_at), fn -> nil end)
    |> case do
      nil -> nil
      s -> snapshot(s.id)
    end
  end

  defp opened(_params, _sessions), do: nil

  defp snapshot(id) do
    if Agent.exists?(id) do
      {:ok, snapshot} = Agent.attach(id, 0)
      snapshot
    end
  catch
    # Stopped in between: the page asks for it itself.
    :exit, _ -> nil
  end

  defp joined(params, socket) do
    window = Agent.list_sessions() |> Enum.reject(&app_session?/1) |> Agent.Window.initial()

    # Already subscribed to "agents" by `Phoenix.Channel.Server` — the session
    # broadcasts on exactly this topic, so no extra subscribe (it would deliver
    # everything twice; see `LoomWeb.AgentChannel`).
    {:ok,
     %{
       # Not all of them: see `Loom.Agent.Window`. `more` says Recents goes
       # on, through `GET /api/agents/more`.
       sessions: window.sessions,
       more: window.more,
       before: window.before,
       opened: opened(params, window.sessions),
       nodes: Loom.Nodes.list(),
       projects: Enum.map(Loom.Projects.list(), &Loom.Projects.view/1),
       employees: Loom.Employees.list(),
       notices: Loom.Notices.list(),
       todos: Loom.Notices.todos(),
       reminders: Loom.Apps.reminders(),
       auth_pending: Loom.Auth.pending()
     }, socket}
  end

  @impl true
  def handle_in("watching", %{"endpoint" => endpoint} = params, socket)
      when is_binary(endpoint) do
    Loom.Push.watching(endpoint, params["session"], self())
    {:noreply, socket}
  end

  @impl true
  def handle_info({:agent_summary, summary}, socket) do
    unless app_session?(summary), do: push(socket, "session", summary)
    {:noreply, socket}
  end

  def handle_info({:agent_removed, id}, socket) do
    push(socket, "removed", %{id: id})
    {:noreply, socket}
  end

  def handle_info({:node_summary, node}, socket) do
    push(socket, "node", node)
    {:noreply, socket}
  end

  def handle_info({:node_removed, id}, socket) do
    push(socket, "node_removed", %{id: id})
    {:noreply, socket}
  end

  def handle_info({:project_summary, project}, socket) do
    push(socket, "project", project)
    {:noreply, socket}
  end

  def handle_info({:employee_summary, employee}, socket) do
    push(socket, "employee", employee)
    {:noreply, socket}
  end

  def handle_info({:employee_removed, id}, socket) do
    push(socket, "employee_removed", %{id: id})
    {:noreply, socket}
  end

  def handle_info({:notices, list}, socket) do
    push(socket, "notices", %{notices: list})
    {:noreply, socket}
  end

  def handle_info({:reminders, view}, socket) do
    push(socket, "reminders", view)
    {:noreply, socket}
  end

  def handle_info({:todos, list}, socket) do
    push(socket, "todos", %{todos: list})
    {:noreply, socket}
  end

  def handle_info({:auth_pending, list}, socket) do
    push(socket, "auth_pending", %{pending: list})
    {:noreply, socket}
  end

  def handle_info({:project_removed, id}, socket) do
    push(socket, "project_removed", %{id: id})
    {:noreply, socket}
  end

  # An app's sessions (`Loom.Apps`) are its own to list: hundreds of them, and
  # none the sidebar shows.
  defp app_session?(%{kind: "app:" <> _}), do: true
  defp app_session?(_summary), do: false
end
