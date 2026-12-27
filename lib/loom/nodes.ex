defmodule Loom.Nodes do
  @moduledoc """
  The user's own machines — a Mac, a WSL box — that agents can run commands on.

  Each one runs `loom-node daemon` (the Go program in `node/`), which dials
  loom over the same Cloudflare tunnel the browser uses and joins
  `LoomWeb.NodeChannel`. An agent reaches it through the `loom-node` CLI on this
  host, which talks to `LoomWeb.NodeController`; the controller finds the
  device's channel here and relays. See docs/architecture.md §4.4.

  One process owns the registry. `~/.loom/nodes.json` is the truth for what is
  registered; who is online is only in memory, from the channels that have
  checked in.

  ## Credentials

  - A device authenticates with a token, stored here only as a SHA-256 hash.
  - The token is minted when its install script is fetched: registering a device
    (or asking again) yields a one-time install code, good for
    `@install_ttl`, and redeeming it rotates the token. So reinstalling is how a
    lost token is replaced, and the old one stops working that moment.
  - The CLI authenticates with a key in `~/.loom/node-cli.json`, readable only
    by this user — the same reach a unix socket would have had, on the port
    loom already listens on. See `LoomWeb.Plugs.NodeCliAuth`.

  ## Removing a device

  A removed device uninstalls itself. Its token is kept aside, in `wipes`, and
  a device that connects with it is told to uninstall instead of being let in:
  straight away if it was online (it is disconnected and redials), or whenever
  it next comes back. The token goes when the device says it is done, or at
  once for a daemon too old to know how, which is then simply refused.

  ## Port forwarding

  The user can switch on forwarding to one loopback port of a device (5900,
  for VNC, unless they pick another), for `LoomWeb.ForwardSocket` to carry.
  The switch lives only in memory: off when loom starts, off again after
  `@forward_idle` without traffic, and off when the user says so. The device
  has the last word on which ports it allows (see `node/forward.go`).

  ## Broadcasts

  On the lobby topic (`Loom.Agent.lobby_topic/0`), for the sidebar:
  `{:node_summary, summary}` and `{:node_removed, id}`. On `"nodes"`,
  `{:node_online, id}`, for a request waiting on a device that is reconnecting.
  """
  use GenServer

  require Logger

  @name __MODULE__
  @persisted ~w(id name icon token_hash created_at os arch hostname version last_seen_at forward_port)a
  # The mark the Devices dialog draws before a device's name, picked when it is
  # added and fixed from then on. Unset, it follows the os the device reports.
  @icons ~w(windows mac android linux bot)
  @install_ttl :timer.minutes(2)
  # Six digits are guessable by brute force within @install_ttl, so this many
  # wrong codes inside one @install_ttl voids every live code: making a new
  # one in Devices is all it costs the user, and a guesser has to start over.
  @miss_max 20
  @name_format ~r/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/
  @forward_idle :timer.minutes(30)

  def start_link(opts) do
    GenServer.start_link(__MODULE__, opts, name: Keyword.get(opts, :name, @name))
  end

  @doc "Every device, oldest first, with `online`."
  def list(server \\ @name), do: GenServer.call(server, :list)

  @doc """
  The public addresses devices connected from, for `Loom.Whereabouts`:
  `[%{name:, os:, ip:, recent:}]`. `ip` is where a device online now is
  connected from (nil when offline); `recent` every address it was seen at in
  the last day, `ip` included. A home on both IPv4 and IPv6 shows up under
  either, depending on which a device happened to dial in over, so a device
  that stays put vouches for all of them. In memory only, like `online`.
  """
  def addresses(server \\ @name), do: GenServer.call(server, :addresses)

  @doc """
  Record that device `name` is also reachable from the public address `ip`,
  learnt some other way than its connection (`Loom.Whereabouts.Learner`).
  """
  def note_address(name, ip, server \\ @name),
    do: GenServer.cast(server, {:note_address, name, ip})

  @doc "Register a device. `{:ok, summary, install_code}` or `{:error, reason}`."
  def create(name, icon \\ nil, server \\ @name),
    do: GenServer.call(server, {:create, name, icon})

  @doc "Rename a device. Its token, and so the device itself, is unaffected."
  def rename(id, name, server \\ @name), do: GenServer.call(server, {:rename, id, name})

  @doc """
  Forget a device: it can no longer be reached, and it uninstalls itself as soon
  as it is connected (see "Removing a device").
  """
  def delete(id, server \\ @name), do: GenServer.call(server, {:delete, id})

  @doc "A fresh one-time install code for a registered device."
  def install_code(id, server \\ @name), do: GenServer.call(server, {:install_code, id})

  @doc """
  Trade an install code for the device's new token: `{:ok, summary, token}`.
  The previous token, if any, is dead from here on.
  """
  def redeem(code, server \\ @name), do: GenServer.call(server, {:redeem, code})

  @doc "Whether an install code is still live, without consuming it (the APK download checks this)."
  def valid_code?(code, server \\ @name), do: GenServer.call(server, {:valid_code?, code})

  @doc """
  The device a token belongs to: `{:ok, id}`, `{:wipe, name}` for a removed
  device that has yet to uninstall itself, or `:error`.
  """
  def authenticate(token, server \\ @name), do: GenServer.call(server, {:authenticate, token})

  @doc "A removed device has uninstalled itself, or cannot: its token is done."
  def wiped(token, server \\ @name), do: GenServer.call(server, {:wiped, token})

  @doc """
  Called by a device's channel once it has joined, with what the device says
  about itself. A previous connection for the same device is told to stop —
  the newer one is the one the device is actually on.
  """
  def connected(id, pid, info, server \\ @name),
    do: GenServer.call(server, {:connected, id, pid, info})

  @doc """
  Switch port forwarding on for a device, to `port` on its loopback, for
  `@forward_idle` from now: `{:ok, summary}`. Asked again, the port changes and
  the clock restarts.
  """
  def forward_on(id, port, server \\ @name), do: GenServer.call(server, {:forward_on, id, port})

  @doc """
  The port this device forwards to when switched on, kept with the device:
  5900 until the user picks another, then theirs. `{:ok, summary}`.
  """
  def set_forward_port(id, port, server \\ @name),
    do: GenServer.call(server, {:set_forward_port, id, port})

  @doc "Switch it off: `{:ok, summary}`. Open forwards notice and close."
  def forward_off(id, server \\ @name), do: GenServer.call(server, {:forward_off, id})

  @doc """
  The forward of a device by id, if switched on: `{:ok, port, channel}` where
  `channel` is its `LoomWeb.NodeChannel`, `{:error, :off}` or
  `{:error, :offline}`.
  """
  def forward(id, server \\ @name), do: GenServer.call(server, {:forward, id})

  @doc "Traffic through a forward: its idle clock starts over."
  def forward_touch(id, server \\ @name), do: GenServer.cast(server, {:forward_touch, id})

  @doc """
  The channel for a device, by name: `{:ok, pid}`, `{:offline, summary}` or
  `:unknown`.
  """
  def lookup(name, server \\ @name), do: GenServer.call(server, {:lookup, name})

  @doc """
  Like `lookup/2`, but an offline device gets `timeout` ms to come back — a Mac
  just woken from sleep is usually seconds from reconnecting.
  """
  def await(name, timeout, server \\ @name) do
    Phoenix.PubSub.subscribe(Loom.PubSub, "nodes")

    try do
      wait(name, server, System.monotonic_time(:millisecond) + timeout)
    after
      Phoenix.PubSub.unsubscribe(Loom.PubSub, "nodes")
    end
  end

  defp wait(name, server, deadline) do
    case lookup(name, server) do
      {:offline, _summary} = offline ->
        remaining = deadline - System.monotonic_time(:millisecond)

        receive do
          {:node_online, _id} -> wait(name, server, deadline)
        after
          max(remaining, 0) -> offline
        end

      other ->
        other
    end
  end

  @doc "What `Loom.Nodes.Screen` found on a device: `{:ok, summary}`."
  def put_screen(id, screen, server \\ @name),
    do: GenServer.call(server, {:put_screen, id, screen})

  @doc "The same, unless an install is under way: its progress is not to be written over."
  def put_idle_screen(id, screen, server \\ @name),
    do: GenServer.call(server, {:put_idle_screen, id, screen})

  @doc """
  Drop a device's connection, so that it connects again and reads its config.
  Returns once it is gone; anything it was running for loom is stopped.
  """
  def reconnect(id, server \\ @name), do: GenServer.call(server, {:reconnect, id})

  @doc "Where the registry is kept."
  def path, do: Path.join(dir(), "nodes.json")

  @doc "The file the CLI reads to find, and prove itself to, this node."
  def cli_path, do: Path.join(dir(), "node-cli.json")

  @doc "The key the CLI has to present."
  def cli_key do
    case :persistent_term.get({__MODULE__, :cli_key}, nil) do
      nil -> raise "Loom.Nodes is not running"
      key -> key
    end
  end

  defp dir, do: Application.get_env(:loom, __MODULE__, [])[:dir] || Loom.Agent.Store.home()

  # ── GenServer ───────────────────────────────────────────────────────────

  @impl true
  def init(opts) do
    path = Keyword.get(opts, :path, path())
    cli_path = Keyword.get(opts, :cli_path, cli_path())
    :persistent_term.put({__MODULE__, :cli_key}, write_cli_file(cli_path))

    {nodes, wipes} = load(path)
    nodes = Map.new(nodes, &{&1.id, &1})

    {:ok,
     %{
       path: path,
       nodes: nodes,
       wipes: wipes,
       online: %{},
       ips: %{},
       seen: %{},
       codes: %{},
       misses: [],
       forwards: %{},
       screens: %{}
     }}
  end

  @impl true
  def handle_call(:addresses, _from, state) do
    seen = prune_seen(state.seen)

    found =
      for id <- Enum.uniq(Map.keys(state.ips) ++ Map.keys(seen)), node = state.nodes[id], node do
        ip = if Map.has_key?(state.online, id), do: state.ips[id]
        recent = Enum.uniq(Enum.reject([ip], &is_nil/1) ++ Map.keys(Map.get(seen, id, %{})))
        %{name: node.name, os: node.os, ip: ip, recent: recent}
      end

    {:reply, found, %{state | seen: seen}}
  end

  def handle_call(:list, _from, state) do
    nodes =
      state.nodes
      |> Map.values()
      |> Enum.sort_by(& &1.created_at)
      |> Enum.map(&summary(&1, state))

    {:reply, nodes, state}
  end

  def handle_call({:create, name, icon}, _from, state) do
    with {:ok, name} <- check_name(name, nil, state),
         {:ok, icon} <- check_icon(icon) do
      node = %{
        id: "n_" <> random(6),
        name: name,
        icon: icon,
        token_hash: nil,
        created_at: now(),
        os: nil,
        arch: nil,
        hostname: nil,
        version: nil,
        last_seen_at: nil,
        forward_port: nil
      }

      state = save(put_in(state.nodes[node.id], node))
      {code, state} = new_code(node.id, state)
      announce(node, state)
      {:reply, {:ok, summary(node, state), code}, state}
    else
      error -> {:reply, error, state}
    end
  end

  def handle_call({:rename, id, name}, _from, state) do
    with {:ok, node} <- fetch(id, state),
         {:ok, name} <- check_name(name, id, state) do
      node = %{node | name: name}
      state = save(put_in(state.nodes[id], node))
      announce(node, state)
      {:reply, {:ok, summary(node, state)}, state}
    else
      error -> {:reply, error, state}
    end
  end

  def handle_call({:delete, id}, _from, state) do
    case fetch(id, state) do
      {:ok, node} ->
        state = drop_connection(id, state)
        state = forward_stop(id, "device removed", state)
        codes = for {_code, {owner, _}} = entry <- state.codes, owner != id, into: %{}, do: entry

        wipes =
          if node.token_hash,
            do: Map.put(state.wipes, node.token_hash, %{name: node.name, at: now()}),
            else: state.wipes

        state = save(%{state | nodes: Map.delete(state.nodes, id), codes: codes, wipes: wipes})
        Phoenix.PubSub.broadcast(Loom.PubSub, Loom.Agent.lobby_topic(), {:node_removed, id})
        {:reply, :ok, state}

      error ->
        {:reply, error, state}
    end
  end

  def handle_call({:install_code, id}, _from, state) do
    case fetch(id, state) do
      {:ok, _node} ->
        {code, state} = new_code(id, state)
        {:reply, {:ok, code}, state}

      error ->
        {:reply, error, state}
    end
  end

  def handle_call({:valid_code?, code}, _from, state) do
    now_ms = System.monotonic_time(:millisecond)

    valid =
      case Map.get(state.codes, code) do
        {_id, expires} -> expires > now_ms
        _ -> false
      end

    {:reply, valid, if(valid, do: state, else: miss(state, now_ms))}
  end

  def handle_call({:redeem, code}, _from, state) do
    now_ms = System.monotonic_time(:millisecond)

    with {id, expires} when expires > now_ms <- Map.get(state.codes, code),
         {:ok, node} <- fetch(id, state) do
      token = "ln_" <> random(32)
      node = %{node | token_hash: hash(token)}
      state = %{state | codes: Map.delete(state.codes, code)}
      # The old token is dead; so is a connection made with it.
      state = id |> drop_connection(state) |> then(&save(put_in(&1.nodes[id], node)))
      {:reply, {:ok, summary(node, state), token}, state}
    else
      _ ->
        state = %{state | codes: Map.delete(state.codes, code)}
        {:reply, {:error, :invalid_code}, miss(state, now_ms)}
    end
  end

  def handle_call({:authenticate, token}, _from, state) when is_binary(token) do
    hashed = hash(token)

    found =
      Enum.find(state.nodes, fn {_id, node} ->
        node.token_hash != nil and Plug.Crypto.secure_compare(node.token_hash, hashed)
      end)

    case {found, Map.fetch(state.wipes, hashed)} do
      {{id, _node}, _} -> {:reply, {:ok, id}, state}
      {nil, {:ok, wipe}} -> {:reply, {:wipe, wipe.name}, state}
      {nil, :error} -> {:reply, :error, state}
    end
  end

  def handle_call({:wiped, token}, _from, state) do
    hashed = hash(token)

    if Map.has_key?(state.wipes, hashed),
      do: {:reply, :ok, save(%{state | wipes: Map.delete(state.wipes, hashed)})},
      else: {:reply, :ok, state}
  end

  def handle_call({:authenticate, _token}, _from, state), do: {:reply, :error, state}

  def handle_call({:connected, id, pid, info}, _from, state) do
    case fetch(id, state) do
      {:ok, node} ->
        state = drop_connection(id, state)
        ref = Process.monitor(pid)

        merged =
          Map.merge(node, %{
            os: reported(info["os"], 64),
            arch: reported(info["arch"], 64),
            hostname: reported(info["hostname"], 255),
            version: reported(info["version"], 64),
            last_seen_at: now()
          })

        state = %{state | online: Map.put(state.online, id, {pid, ref})}

        state = %{
          state
          | ips: put_ip(state.ips, id, info["ip"]),
            seen: put_seen(state.seen, id, info["ip"])
        }

        state = put_in(state.nodes[id], merged)
        # Skip the full-registry re-encode and rewrite when nothing persisted
        # has actually changed, so a reconnect loop cannot drive one disk
        # rewrite per join.
        state = if persisted_changed?(node, merged), do: save(state), else: state
        announce(merged, state)
        Phoenix.PubSub.broadcast(Loom.PubSub, "nodes", {:node_online, id})
        {:reply, {:ok, summary(merged, state)}, state}

      error ->
        {:reply, error, state}
    end
  end

  def handle_call({:set_forward_port, id, port}, _from, state) do
    with {:ok, node} <- fetch(id, state),
         :ok <- check_port(port) do
      {node, state} = remember_port(node, port, state)
      announce(node, state)
      {:reply, {:ok, summary(node, state)}, state}
    else
      error -> {:reply, error, state}
    end
  end

  def handle_call({:forward_on, id, port}, _from, state) do
    with {:ok, node} <- fetch(id, state),
         :ok <- check_port(port) do
      {node, state} = remember_port(node, port, state)

      state = %{
        state
        | forwards: Map.put(state.forwards, id, %{port: port, until: forward_until()})
      }

      Process.send_after(self(), {:forward_expire, id}, @forward_idle)
      Logger.info("Nodes: port forwarding on for #{node.name}, port #{port}")
      announce(node, state)
      {:reply, {:ok, summary(node, state)}, state}
    else
      error -> {:reply, error, state}
    end
  end

  def handle_call({:forward_off, id}, _from, state) do
    case fetch(id, state) do
      {:ok, node} ->
        state = forward_stop(id, "switched off", state)
        {:reply, {:ok, summary(node, state)}, state}

      error ->
        {:reply, error, state}
    end
  end

  def handle_call({:forward, id}, _from, state) do
    reply =
      case {state.forwards[id], state.online[id]} do
        {nil, _} -> {:error, :off}
        {_, nil} -> {:error, :offline}
        {%{port: port}, {pid, _ref}} -> {:ok, port, pid}
      end

    {:reply, reply, state}
  end

  def handle_call({:put_screen, id, screen}, _from, state) do
    with {:ok, node} <- fetch(id, state) do
      state = put_in(state.screens[id], screen)
      announce(node, state)
      {:reply, {:ok, summary(node, state)}, state}
    else
      error -> {:reply, error, state}
    end
  end

  def handle_call({:put_idle_screen, id, screen}, from, state) do
    case state.screens[id] do
      %{step: step} when step != nil -> {:reply, {:error, "it is being installed already"}, state}
      _ -> handle_call({:put_screen, id, screen}, from, state)
    end
  end

  def handle_call({:reconnect, id}, _from, state) do
    with {:ok, node} <- fetch(id, state) do
      state = drop_connection(id, state)
      announce(node, state)
      {:reply, :ok, state}
    else
      error -> {:reply, error, state}
    end
  end

  def handle_call({:lookup, name}, _from, state) do
    reply =
      case Enum.find(Map.values(state.nodes), &same_name?(&1.name, name)) do
        nil ->
          :unknown

        node ->
          case Map.fetch(state.online, node.id) do
            {:ok, {pid, _ref}} -> {:ok, pid}
            :error -> {:offline, summary(node, state)}
          end
      end

    {:reply, reply, state}
  end

  @impl true
  def handle_cast({:note_address, name, ip}, state) do
    case Enum.find(state.nodes, fn {_id, n} -> n.name == name end) do
      {id, _} -> {:noreply, %{state | seen: put_seen(state.seen, id, ip)}}
      nil -> {:noreply, state}
    end
  end

  def handle_cast({:forward_touch, id}, state) do
    case state.forwards do
      %{^id => f} -> {:noreply, put_in(state.forwards[id], %{f | until: forward_until()})}
      _ -> {:noreply, state}
    end
  end

  @impl true
  def handle_info({:forward_expire, id}, state) do
    case state.forwards do
      %{^id => %{until: until}} ->
        left = until - System.monotonic_time(:millisecond)

        if left > 0 do
          Process.send_after(self(), {:forward_expire, id}, left)
          {:noreply, state}
        else
          {:noreply, forward_stop(id, "idle for #{div(@forward_idle, 60_000)} minutes", state)}
        end

      _ ->
        {:noreply, state}
    end
  end

  def handle_info({:DOWN, ref, :process, _pid, _reason}, state) do
    case Enum.find(state.online, fn {_id, {_pid, r}} -> r == ref end) do
      {id, _} ->
        state = %{state | online: Map.delete(state.online, id), ips: Map.delete(state.ips, id)}

        state =
          case state.nodes do
            %{^id => node} ->
              node = %{node | last_seen_at: now()}
              state = save(put_in(state.nodes[id], node))
              announce(node, state)
              state

            _ ->
              state
          end

        {:noreply, state}

      nil ->
        {:noreply, state}
    end
  end

  # ── Helpers ─────────────────────────────────────────────────────────────

  defp put_ip(ips, id, ip) when is_binary(ip), do: Map.put(ips, id, ip)
  defp put_ip(ips, id, _ip), do: Map.delete(ips, id)

  # Addresses are dynamic: a day is long enough to span a device's reconnects
  # and short enough that last week's address, now someone else's, is gone.
  @seen_ms :timer.hours(24)

  defp put_seen(seen, id, ip) when is_binary(ip),
    do:
      Map.update(
        seen,
        id,
        %{ip => System.system_time(:millisecond)},
        &Map.put(&1, ip, System.system_time(:millisecond))
      )

  defp put_seen(seen, _id, _ip), do: seen

  defp prune_seen(seen) do
    cutoff = System.system_time(:millisecond) - @seen_ms

    for {id, ips} <- seen,
        kept = for({ip, at} <- ips, at >= cutoff, into: %{}, do: {ip, at}),
        kept != %{},
        into: %{},
        do: {id, kept}
  end

  defp summary(node, state) do
    node
    |> Map.drop([:token_hash])
    |> Map.put(:online, Map.has_key?(state.online, node.id))
    |> Map.put(:forward, forward_summary(state.forwards[node.id]))
    |> Map.put(:forward_port, Map.get(node, :forward_port) || 5900)
    |> Map.put(:wake, Loom.Nodes.Wake.command(node.name) != nil)
    |> Map.put(:screen, state.screens[node.id])
  end

  defp remember_port(node, port, state) do
    if Map.get(node, :forward_port) == port do
      {node, state}
    else
      node = Map.put(node, :forward_port, port)
      {node, save(put_in(state.nodes[node.id], node))}
    end
  end

  defp forward_summary(nil), do: nil
  defp forward_summary(%{port: port}), do: %{port: port}

  # The idle clock: a timer per switch-on, which re-arms itself while traffic
  # keeps pushing `until` forward (see `{:forward_expire, id}`).
  defp forward_until, do: System.monotonic_time(:millisecond) + @forward_idle

  defp forward_stop(id, why, state) do
    case Map.pop(state.forwards, id) do
      {nil, _} ->
        state

      {_f, forwards} ->
        state = %{state | forwards: forwards}
        Phoenix.PubSub.broadcast(Loom.PubSub, "forwards", {:forward_off, id})

        case state.nodes do
          %{^id => node} ->
            Logger.info("Nodes: port forwarding off for #{node.name} (#{why})")
            announce(node, state)

          _ ->
            :ok
        end

        state
    end
  end

  defp check_port(port) when is_integer(port) and port in 1..65_535, do: :ok
  defp check_port(_), do: {:error, "a port is a number from 1 to 65535"}

  defp announce(node, state) do
    Phoenix.PubSub.broadcast(
      Loom.PubSub,
      Loom.Agent.lobby_topic(),
      {:node_summary, summary(node, state)}
    )
  end

  # Stops the device's channel. The device takes a channel that goes away as a
  # dropped connection and redials, and a dead token is refused at connect.
  defp drop_connection(id, state) do
    case Map.pop(state.online, id) do
      {{pid, ref}, online} ->
        Process.demonitor(ref, [:flush])
        send(pid, :node_replaced)
        %{state | online: online}

      {nil, _} ->
        state
    end
  end

  defp fetch(id, state) do
    case state.nodes do
      %{^id => node} -> {:ok, node}
      _ -> {:error, :not_found}
    end
  end

  defp check_name(name, self_id, state) when is_binary(name) do
    name = String.trim(name)

    cond do
      not Regex.match?(@name_format, name) ->
        {:error, "a name is 1–32 letters, digits, dots, dashes or underscores"}

      Enum.any?(state.nodes, fn {id, node} -> id != self_id and same_name?(node.name, name) end) ->
        {:error, "there is already a device called #{name}"}

      true ->
        {:ok, name}
    end
  end

  defp check_name(_name, _self_id, _state), do: {:error, "a name is required"}

  defp check_icon(icon) when icon in [nil, ""], do: {:ok, nil}
  defp check_icon(icon) when icon in @icons, do: {:ok, icon}
  defp check_icon(_icon), do: {:error, "no such icon"}

  # Device-reported metadata (`os`, `arch`, `hostname`, `version`) comes from a
  # less-trusted principal than owner-supplied fields. Accept only valid UTF-8
  # binaries, truncate to a small bound, and substitute `nil` otherwise, so a
  # crafted join payload cannot store a non-string (which breaks the typed Go
  # client that decodes `GET /api/node/list`) or an arbitrarily large value.
  defp reported(value, max) when is_binary(value) and is_integer(max) and max > 0 do
    if String.valid?(value), do: String.slice(value, 0, max), else: nil
  end

  defp reported(_value, _max), do: nil

  defp persisted_changed?(before, after_),
    do: Map.take(before, @persisted) != Map.take(after_, @persisted)

  defp same_name?(a, b) when is_binary(a) and is_binary(b),
    do: String.downcase(a) == String.downcase(b)

  defp same_name?(_a, _b), do: false

  # A wrong (or expired) install code. Too many within @install_ttl and every
  # live code is voided: they are what a guesser is after.
  defp miss(state, now_ms) do
    misses = [now_ms | Enum.filter(state.misses, &(&1 > now_ms - @install_ttl))]

    if length(misses) >= @miss_max do
      if map_size(state.codes) > 0,
        do:
          Logger.warning("loom-node: #{length(misses)} wrong install codes; voided the live ones")

      %{state | codes: %{}, misses: []}
    else
      %{state | misses: misses}
    end
  end

  defp new_code(id, state) do
    now_ms = System.monotonic_time(:millisecond)
    # Expired codes go whenever a new one is made; there are only ever a few.
    codes = for {c, {_, e} = v} <- state.codes, e > now_ms, into: %{}, do: {c, v}
    # Short enough to read off a screen and type on a phone (the install URL is
    # on a separate, unguessable host, and the code lives only @install_ttl), so
    # a few digits, picked clear of any live code.
    code = Stream.repeatedly(&short_code/0) |> Enum.find(&(not Map.has_key?(codes, &1)))
    {code, %{state | codes: Map.put(codes, code, {id, now_ms + @install_ttl})}}
  end

  defp short_code do
    :crypto.strong_rand_bytes(4)
    |> :binary.decode_unsigned()
    |> rem(1_000_000)
    |> Integer.to_string()
    |> String.pad_leading(6, "0")
  end

  defp hash(token), do: :crypto.hash(:sha256, token) |> Base.encode16(case: :lower)

  defp random(bytes), do: Base.url_encode64(:crypto.strong_rand_bytes(bytes), padding: false)

  defp now, do: DateTime.utc_now() |> DateTime.truncate(:second) |> DateTime.to_iso8601()

  # The key is kept across restarts, so a CLI call that straddles a deploy
  # still gets through; the URL is rewritten in case the port changed.
  defp write_cli_file(path) do
    key =
      with {:ok, body} <- File.read(path),
           {:ok, %{"key" => key}} when is_binary(key) <- Jason.decode(body) do
        key
      else
        _ -> random(32)
      end

    http = Application.get_env(:loom, LoomWeb.Endpoint, [])[:http] || []
    ip = http |> Keyword.get(:ip, {127, 0, 0, 1}) |> loopback()
    port = Keyword.get(http, :port, 4000)
    body = Jason.encode!(%{url: "http://#{ip}:#{port}", key: key}, pretty: true)

    File.mkdir_p!(Path.dirname(path))
    tmp = path <> ".tmp"
    File.write!(tmp, body)
    File.chmod!(tmp, 0o600)
    File.rename!(tmp, path)
    key
  end

  # Listening on every interface still answers on loopback, which is the one
  # address the CLI is sure to reach.
  defp loopback({0, 0, 0, 0}), do: "127.0.0.1"
  defp loopback({0, 0, 0, 0, 0, 0, 0, 0}), do: "[::1]"
  defp loopback({_, _, _, _} = ip), do: ip |> :inet.ntoa() |> to_string()
  defp loopback(ip), do: "[#{ip |> :inet.ntoa() |> to_string()}]"

  defp load(path) do
    case File.read(path) do
      {:ok, body} ->
        case Jason.decode(body) do
          {:ok, %{"nodes" => nodes} = file} when is_list(nodes) ->
            nodes =
              for node <- nodes do
                Map.new(@persisted, fn key -> {key, node[Atom.to_string(key)]} end)
              end

            wipes =
              for {hash, %{"name" => name, "at" => at}} <- file["wipes"] || %{},
                  into: %{},
                  do: {hash, %{name: name, at: at}}

            {nodes, wipes}

          _ ->
            aside = "#{path}.bad-#{System.os_time(:second)}"
            File.rename(path, aside)
            Logger.error("Loom.Nodes cannot read #{path}; moved it to #{aside}")
            {[], %{}}
        end

      {:error, :enoent} ->
        {[], %{}}
    end
  end

  defp save(state) do
    nodes =
      state.nodes
      |> Map.values()
      |> Enum.sort_by(& &1.created_at)
      |> Enum.map(&Map.take(&1, @persisted))

    File.mkdir_p!(Path.dirname(state.path))
    tmp = state.path <> ".tmp"
    File.write!(tmp, Jason.encode_to_iodata!(%{nodes: nodes, wipes: state.wipes}, pretty: true))
    File.chmod!(tmp, 0o600)
    File.rename!(tmp, state.path)
    state
  end
end
