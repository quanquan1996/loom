defmodule Loom.Tunnels do
  @moduledoc """
  Saved P2P tunnels between two of the user's devices (Settings → P2P
  tunnels): a port on one device's 127.0.0.1 that reaches a port on
  another's, carried straight between the two over WebRTC — e.g. macOS Screen
  Sharing on the work Mac to `vnc://127.0.0.1:5901`, landing on the home
  Mac's 5900. Direct only: no relay, so a pair of networks that cannot be hole
  punched shows as failed rather than quietly going through loom.

  A tunnel is saved once (name, from device + port, to device + port, in
  `tunnels.json`) and then only switched. Switched on, it runs for at most
  `@limit` from that moment, then switches itself off; the devices' own
  helper also ends at that time, so a tunnel cannot outlive its hour even if
  loom goes away. Off when loom starts.

  The work on the devices is `node/cmd/loom-p2p`, copied there and driven
  through loom-node exec/write (`Loom.Tunnels.Device`):

    1. `offer` on the from device: listens on its port, prints its offer
    2. the offer written to the to device, `answer` there: prints its answer
       (refused unless the port is in that device's forward_ports)
    3. the answer written to the from device; the two connect
    4. `status` on the from device, until connected or failed, then every
       `@watch` — a tunnel that dies (a network change) is switched off
    5. off: `stop` on both

  Broadcasts `{:tunnels, list}` on `"tunnels"` whenever anything changes.
  """
  use GenServer

  require Logger

  alias Loom.Nodes
  alias Loom.Tunnels.Device

  @name __MODULE__
  @limit :timer.minutes(60)
  @watch :timer.seconds(20)
  @connect_wait 45
  @oses ~w(darwin linux windows)

  def start_link(opts \\ []), do: GenServer.start_link(__MODULE__, opts, name: @name)

  @doc "Every saved tunnel with its device names and, when on, how it is doing."
  def list, do: GenServer.call(@name, :list)

  @doc "Save a new tunnel: `{:ok, tunnel}` or `{:error, message}`."
  def create(attrs), do: GenServer.call(@name, {:create, attrs})

  @doc "Forget a tunnel, switching it off first."
  def delete(id), do: GenServer.call(@name, {:delete, id})

  @doc "Switch a tunnel on (for `@limit`) or off."
  def switch(id, on) when is_boolean(on), do: GenServer.call(@name, {:switch, id, on})

  @doc "Where the saved tunnels are kept."
  def path, do: Path.join(Loom.Agent.Store.home(), "tunnels.json")

  # ── Server ──────────────────────────────────────────────────────────────

  @impl true
  def init(_opts) do
    Process.flag(:trap_exit, true)
    {:ok, %{tunnels: load(), runs: %{}}}
  end

  @impl true
  def handle_call(:list, _from, state), do: {:reply, view(state), state}

  def handle_call({:create, attrs}, _from, state) do
    case validate(attrs) do
      {:ok, t} ->
        t = Map.merge(t, %{id: new_id(), created_at: DateTime.utc_now() |> DateTime.to_iso8601()})
        state = save(put_in(state.tunnels[t.id], t))
        {:reply, {:ok, t}, changed(state)}

      error ->
        {:reply, error, state}
    end
  end

  def handle_call({:delete, id}, _from, state) do
    state = stop_run(state, id, nil)
    state = save(%{state | tunnels: Map.delete(state.tunnels, id)})
    {:reply, :ok, changed(state)}
  end

  def handle_call({:switch, id, on}, _from, state) do
    cond do
      not Map.has_key?(state.tunnels, id) ->
        {:reply, {:error, "no such tunnel"}, state}

      on and Map.has_key?(state.runs, id) ->
        {:reply, :ok, state}

      on ->
        {:reply, :ok, changed(start_run(state, id))}

      true ->
        {:reply, :ok, changed(stop_run(state, id, nil))}
    end
  end

  @impl true
  def handle_info({:run, id, gen, changes}, state) do
    case state.runs[id] do
      %{gen: ^gen} = run ->
        run = Map.merge(run, changes)

        if run.state in ["failed", "closed"] do
          # It ended on its own: switch off, keeping why for the list.
          {:noreply, changed(stop_run(state, id, run))}
        else
          {:noreply, changed(put_in(state.runs[id], run))}
        end

      _ ->
        {:noreply, state}
    end
  end

  def handle_info({:expire, id, gen}, state) do
    case state.runs[id] do
      %{gen: ^gen} = run ->
        {:noreply,
         changed(stop_run(state, id, %{run | state: "closed", error: "60 minutes are up"}))}

      _ ->
        {:noreply, state}
    end
  end

  # A run's task ending (normally, or crashing): nothing to do; it reported.
  def handle_info({:EXIT, _pid, _reason}, state), do: {:noreply, state}

  def handle_info(_msg, state), do: {:noreply, state}

  # ── Runs ────────────────────────────────────────────────────────────────

  defp start_run(state, id) do
    t = state.tunnels[id]
    gen = System.unique_integer([:positive])
    until = System.os_time(:second) + div(@limit, 1000)
    timer = Process.send_after(self(), {:expire, id, gen}, @limit)
    me = self()
    {:ok, pid} = Task.start_link(fn -> orchestrate(me, t, gen, until) end)

    run = %{
      gen: gen,
      pid: pid,
      timer: timer,
      until: until,
      state: "starting",
      local: nil,
      remote: nil,
      error: nil,
      conns: 0
    }

    put_in(state.runs[id], run)
  end

  # Switch off: stop the task, and the helpers on both devices. `last`, when
  # given, is kept so the list can say how it ended.
  defp stop_run(state, id, last) do
    {run, runs} = Map.pop(state.runs, id)

    if run do
      Process.cancel_timer(run.timer)
      Process.unlink(run.pid)
      Process.exit(run.pid, :kill)
      if t = state.tunnels[id], do: Task.start(fn -> teardown(t) end)
    end

    ended = if last, do: Map.take(last, [:state, :error]), else: nil

    tunnels =
      if t = state.tunnels[id],
        do: Map.put(state.tunnels, id, Map.put(t, :last, ended)),
        else: state.tunnels

    %{state | runs: runs, tunnels: tunnels}
  end

  defp orchestrate(server, t, gen, until) do
    report = fn changes -> send(server, {:run, t.id, gen, changes}) end
    failed = fn msg -> report.(%{state: "failed", error: msg}) end

    with {:ok, from} <- device(t.from),
         {:ok, to} <- device(t.to),
         :ok <- step(Device.ensure_helper(from), "#{from.name}: "),
         :ok <- step(Device.ensure_helper(to), "#{to.name}: "),
         {:ok, offer} <- helper(from, "offer -id #{t.id} -port #{t.from_port} -until #{until}"),
         :ok <-
           step(Device.write(to, Device.tunnel_path(t.id, "offer.sdp"), offer), "#{to.name}: "),
         {:ok, answer} <- helper(to, "answer -id #{t.id} -port #{t.to_port} -until #{until}"),
         :ok <-
           step(
             Device.write(from, Device.tunnel_path(t.id, "answer.sdp"), answer),
             "#{from.name}: "
           ) do
      report.(%{state: "checking"})
      watch(from, t, report, System.monotonic_time(:second) + @connect_wait, false)
    else
      {:error, msg} -> failed.(msg)
    end
  end

  # Poll the from device's helper: fast until connected, then every @watch.
  defp watch(from, t, report, deadline, connected?) do
    case helper(from, "status -id #{t.id}") do
      {:ok, out} ->
        st = Jason.decode!(out)

        changes = %{
          state: st["state"],
          local: st["local"],
          remote: st["remote"],
          error: st["error"],
          conns: st["conns"] || 0
        }

        cond do
          st["state"] in ["failed", "closed", "off"] ->
            report.(%{changes | state: if(st["state"] == "off", do: "closed", else: st["state"])})

          st["state"] == "connected" ->
            report.(changes)
            Process.sleep(@watch)
            watch(from, t, report, deadline, true)

          not connected? and System.monotonic_time(:second) > deadline ->
            report.(%{state: "failed", error: "no direct path between the two devices"})

          true ->
            report.(changes)
            Process.sleep(if connected?, do: @watch, else: 1_000)
            watch(from, t, report, deadline, connected?)
        end

      {:error, msg} ->
        # A device briefly unreachable is not the tunnel failing; try again.
        Logger.info("tunnel #{t.id}: status: #{msg}")
        Process.sleep(@watch)
        watch(from, t, report, deadline, connected?)
    end
  end

  defp teardown(t) do
    for id <- [t.from, t.to] do
      with {:ok, node} <- device(id), do: helper(node, "stop -id #{t.id}")
    end
  end

  defp helper(node, args) do
    case Device.exec(node, Device.helper_cmd(node, args), 60) do
      {:ok, 0, out, _} ->
        {:ok, String.trim(out)}

      {:ok, _, out, err} ->
        {:error, "#{node.name}: " <> String.trim(String.replace(err <> out, "loom-p2p: ", ""))}

      {:error, msg} ->
        {:error, "#{node.name}: #{msg}"}
    end
  end

  defp step(:ok, _), do: :ok
  defp step({:error, msg}, prefix), do: {:error, prefix <> msg}

  defp device(id) do
    case Enum.find(Nodes.list(), &(&1.id == id)) do
      nil -> {:error, "a device of this tunnel was removed"}
      %{online: false, name: n} -> {:error, "#{n} is offline"}
      n -> {:ok, n}
    end
  end

  # ── Saved tunnels ───────────────────────────────────────────────────────

  defp validate(attrs) do
    nodes = Map.new(Nodes.list(), &{&1.id, &1})
    from = nodes[attrs["from"]]
    to = nodes[attrs["to"]]
    name = String.trim(to_string(attrs["name"] || ""))

    cond do
      from == nil or to == nil ->
        {:error, "pick two devices"}

      from.id == to.id ->
        {:error, "pick two different devices"}

      from[:os] not in @oses ->
        {:error, "#{from.name} can't run a tunnel (Mac, Linux or Windows only)"}

      to[:os] not in @oses ->
        {:error, "#{to.name} can't run a tunnel (Mac, Linux or Windows only)"}

      not port?(attrs["from_port"]) or not port?(attrs["to_port"]) ->
        {:error, "ports are 1–65535"}

      true ->
        {:ok,
         %{
           name: if(name == "", do: "#{from.name} → #{to.name}", else: String.slice(name, 0, 60)),
           from: from.id,
           from_port: attrs["from_port"],
           to: to.id,
           to_port: attrs["to_port"]
         }}
    end
  end

  defp port?(p), do: is_integer(p) and p in 1..65535

  defp view(state) do
    names = Map.new(Nodes.list(), &{&1.id, &1.name})

    state.tunnels
    |> Map.values()
    |> Enum.sort_by(& &1.created_at)
    |> Enum.map(fn t ->
      run = state.runs[t.id]

      t
      |> Map.take([:id, :name, :from, :from_port, :to, :to_port])
      |> Map.merge(%{
        from_name: names[t.from],
        to_name: names[t.to],
        on: run != nil,
        until: run && run.until,
        state: if(run, do: run.state, else: get_in(t, [:last, :state])),
        error: if(run, do: run.error, else: get_in(t, [:last, :error])),
        local: run && run.local,
        remote: run && run.remote,
        conns: (run && run.conns) || 0
      })
    end)
  end

  defp changed(state) do
    Phoenix.PubSub.broadcast(Loom.PubSub, "tunnels", {:tunnels, view(state)})
    state
  end

  defp load do
    with {:ok, body} <- File.read(path()),
         {:ok, list} when is_list(list) <- Jason.decode(body) do
      for t <- list, into: %{} do
        t = %{
          id: t["id"],
          name: t["name"],
          from: t["from"],
          from_port: t["from_port"],
          to: t["to"],
          to_port: t["to_port"],
          created_at: t["created_at"]
        }

        {t.id, t}
      end
    else
      {:error, :enoent} ->
        %{}

      other ->
        Loom.StateFile.set_aside(path(), __MODULE__, other)
        %{}
    end
  end

  defp save(state) do
    list =
      state.tunnels
      |> Map.values()
      |> Enum.sort_by(& &1.created_at)
      |> Enum.map(&Map.take(&1, [:id, :name, :from, :from_port, :to, :to_port, :created_at]))

    tmp = path() <> ".tmp"
    File.mkdir_p!(Path.dirname(path()))
    File.write!(tmp, Jason.encode!(list, pretty: true))
    File.rename!(tmp, path())
    state
  end

  defp new_id, do: "t" <> Base.url_encode64(:crypto.strong_rand_bytes(6), padding: false)
end
