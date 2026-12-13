defmodule Loom.Application do
  # See https://elixir.hexdocs.pm/Application.html
  # for more information on OTP Applications
  @moduledoc false

  use Application

  @impl true
  def start(_type, _args) do
    children = [
      LoomWeb.Telemetry,
      {DNSCluster, query: Application.get_env(:loom, :dns_cluster_query) || :ignore},
      {Phoenix.PubSub, name: Loom.PubSub},
      # Brute-force brake for POST /api/login.
      Loom.Auth.Throttle,
      # Passkeys, one login per device, pending password sign-ins.
      Loom.Auth,
      {Registry, keys: :unique, name: Loom.Terminal.Registry},
      {DynamicSupervisor, strategy: :one_for_one, name: Loom.Terminal.SessionSupervisor},
      # Voice calls in agy sessions; see `Loom.Voice`.
      {Registry, keys: :unique, name: Loom.Voice.Registry},
      {DynamicSupervisor, strategy: :one_for_one, name: Loom.Voice.Supervisor},
      Loom.Terminal.Layout,
      # Agent sessions: one GenServer each, plus a shared pool for the tasks
      # they spawn (model requests and tool runs). The tasks live under their
      # own supervisor rather than linked to the session, so a tool that
      # crashes cannot take the conversation down with it.
      {Registry, keys: :unique, name: Loom.Agent.Registry},
      # Sessions are `restart: :transient`, so a crashed one is restarted and
      # resumes from disk. The default intensity (3 restarts / 5s) applies to
      # the supervisor as a whole, which means a few unrelated sessions
      # crashing close together would take this supervisor — and therefore
      # *every* live session — down with them. Raised so one bad session
      # cannot cascade; a session that crashes in a tight loop still
      # eventually trips it, which is the intended backstop.
      {DynamicSupervisor,
       strategy: :one_for_one,
       name: Loom.Agent.SessionSupervisor,
       max_restarts: 20,
       max_seconds: 5},
      {Task.Supervisor, name: Loom.Agent.TaskSupervisor},
      # Owns the one shared `codex app-server` for the whole node and keeps it
      # running. It respawns the OS process itself, with backoff, rather than
      # dying and being restarted here — a `codex` that fails immediately
      # (missing binary, expired login) would otherwise crash-loop and take the
      # application down with it. Disabled under test, where the protocol is
      # driven directly.
      {Loom.Agent.Codex.Server, spawn: Application.get_env(:loom, :codex_server, true)},
      # Before the bootstrap: a restored session asks for its project's
      # instructions.
      Loom.Projects,
      # Must come after the registry and the session supervisor it populates.
      # Disabled under test so suites start from a clean slate.
      {Loom.Agent.Bootstrap, enabled: Application.get_env(:loom, :restore_agents, true)},
      # Deletes incognito sessions a month after their last message.
      Loom.Agent.Incognito,
      # Scheduled prompts. After the bootstrap, so a job due at boot finds its
      # session already restored.
      Loom.Cron,
      # The user's own machines that agents can run commands on.
      Loom.Nodes,
      # Fills in the home's other address family. See its doc.
      Loom.Whereabouts.Learner,
      # The user's own web apps, served and lent agents. See its doc.
      Loom.Apps,
      # Saved P2P tunnels between two of those machines, switched from Settings.
      Loom.Tunnels,
      # Notifications on the user's devices when a turn ends.
      Loom.Push,
      # The bell: what the agents want the user to see, by priority. After the
      # push service it notifies through, before the employees that post to it.
      Loom.Notices,
      # Meeting mode: the speech-model download, and sentences batched to agents.
      Loom.Meeting.Models,
      Loom.Meeting.Recognizer,
      Loom.Meeting,
      # Sleep: each scope's memory gone over by night. See its doc.
      Loom.Dream,
      # Virtual employees: agents at work on a heartbeat, within a budget.
      # After the push service, which they report through.
      Loom.Employees,
      # Restarts the node once every session is idle, on request. See its doc.
      Loom.Restarter,
      # The shape of loom's browser's window, narrowed while a phone looks.
      Loom.Browser,
      # Start to serve requests, typically the last entry
      LoomWeb.Endpoint
    ]

    # See https://elixir.hexdocs.pm/Supervisor.html
    # for other strategies and supported options
    opts = [strategy: :one_for_one, name: Loom.Supervisor]
    Supervisor.start_link(children, opts)
  end

  # Tell Phoenix to update the endpoint configuration
  # whenever the application is updated.
  @impl true
  def config_change(changed, _new, removed) do
    LoomWeb.Endpoint.config_change(changed, removed)
    :ok
  end
end
