defmodule Loom.Voice.Call do
  @moduledoc """
  One voice call: agy's terminal UI in a PTY, in `/voice live`, its sound
  going to and from the browsers subscribed. See `Loom.Voice`.

  ## Phases

  `:starting` — agy is coming up; a folder it has not seen asks whether to
  trust it, and is answered yes, as `--dangerously-skip-permissions` would
  for the rest. Once its prompt is drawn, `/voice live` is typed.
  `:live` — agy said "Started voice chat". `:ending` — hung up (here, or in
  agy: Esc, or its own end), waiting for agy to write the call down.
  Then the transcript goes to the session and the call is over.

  What agy shows is read only for those few words, with escapes and spaces
  taken out, since its UI moves the cursor between them.

  ## Sound

  agy opens `parec` once a call and `paplay` once or more (`priv/voice/shim.py`);
  each connects to the call's socket and says which it is. The browser's
  microphone goes to the newest `parec`; what `paplay` sends goes to every
  browser. A `paplay` that ends means agy stopped speaking (interrupted, or
  the call ended): the browsers drop what they have queued.

  ## Ending

  No browser for a while (the page closed, the phone locked for long), or an
  hour gone: the call is hung up. Its process ending for any reason kills
  agy; the session hears of it (it monitors the call) and takes typing again.
  """
  use GenServer, restart: :temporary

  require Logger

  alias Loom.Agent.Session

  @start_timeout 45_000
  @alone_ms 30_000
  @max_ms 60 * 60_000
  @poll_ms 600
  # After "Stopped voice chat", for agy to write the call down.
  @settle_ms 4_000

  def start_link(opts) do
    id = Keyword.fetch!(opts, :id)
    GenServer.start_link(__MODULE__, id, name: via(id))
  end

  def via(id), do: {:via, Registry, {Loom.Voice.Registry, id}}

  # ── Start ────────────────────────────────────────────────────────────────

  @impl true
  def init(id) do
    Process.flag(:trap_exit, true)

    with {:ok, call} <- Session.voice_begin(id, self()),
         {:ok, agy} <- agy() do
      dir = Path.join(System.tmp_dir!(), "loom-voice-#{id}")
      File.rm_rf!(dir)
      bin = Path.join(dir, "bin")
      File.mkdir_p!(bin)
      shim = Application.app_dir(:loom, "priv/voice/shim.py")
      for name <- ~w(parec paplay), do: File.ln_s!(shim, Path.join(bin, name))
      sock_path = Path.join(dir, "audio.sock")

      {:ok, listen} =
        :gen_tcp.listen(0, [:binary, ifaddr: {:local, sock_path}, active: false, packet: :line])

      me = self()
      acceptor = spawn_link(fn -> accept(listen, me) end)

      state = %{
        id: id,
        dir: dir,
        listen: listen,
        acceptor: acceptor,
        conversation: call.conversation,
        started_at: DateTime.utc_now(),
        phase: :starting,
        muted: false,
        error: nil,
        pty: nil,
        os_pid: nil,
        # What agy has drawn, escapes and whitespace taken out; the tail only.
        seen: "",
        # The same with spaces kept, for an error message.
        screen: "",
        rec: nil,
        plays: [],
        clients: %{},
        captions: [],
        # What agy shows of the call so far, read off its screen; see `live/1`.
        live: [],
        tmux: Path.join(dir, "tmux.sock"),
        voice_mtime: nil,
        alone_timer: nil,
        settle_timer: nil
      }

      state = spawn_agy(state, agy, call, bin, sock_path)
      Process.send_after(self(), :start_timeout, @start_timeout)
      Process.send_after(self(), :too_long, @max_ms)
      {:ok, alone(state)}
    else
      {:error, reason} -> {:stop, reason}
    end
  end

  defp agy do
    case Loom.Agent.Backend.Acp.find_executable(Loom.Agent.Backend.Agy) do
      nil -> {:error, "agy is not installed"}
      path -> {:ok, path}
    end
  end

  defp spawn_agy(state, agy, call, bin, sock_path) do
    args =
      ["--dangerously-skip-permissions"] ++
        if(call.conversation, do: ["--conversation", call.conversation], else: []) ++
        if(call.model, do: ["--model", call.model], else: [])

    env =
      Loom.ChildEnv.map()
      |> Map.put("TERM", "xterm-256color")
      |> Map.put("PATH", bin <> ":" <> (System.get_env("PATH") || "/usr/bin:/bin"))
      # agy plays and records through `paplay`/`parec` when this is set; there
      # is no server behind it, the shims never look.
      |> Map.put("PULSE_SERVER", "unix:" <> Path.join(state.dir, "no-pulse"))
      |> Map.put("LOOM_VOICE_SOCK", sock_path)

    parent = self()
    File.mkdir_p!(call.cwd)

    # Inside tmux, whose screen can be read as text (`capture-pane`): agy
    # shows each line of the call as it is said, and writes them down only at
    # the end. The PTY is tmux's client.
    conf = Path.join(state.dir, "tmux.conf")
    File.write!(conf, "set -g status off\nset -g history-limit 20000\n")

    {:ok, pty} =
      ExPTY.spawn(
        System.find_executable("tmux") || "tmux",
        ["-S", state.tmux, "-f", conf, "new-session", "-x", "160", "-y", "50", agy | args],
        cols: 160,
        rows: 50,
        name: "xterm-256color",
        encoding: "utf-8",
        cwd: call.cwd,
        env: env,
        closeFDs: true,
        on_data: fn _pty, _pid, data -> send(parent, {:pty_data, data}) end,
        on_exit: fn _pty, _pid, code, _signal -> send(parent, {:pty_exit, code}) end
      )

    os_pid =
      try do
        :sys.get_state(pty).pid
      catch
        _, _ -> nil
      end

    %{state | pty: pty, os_pid: os_pid}
  end

  defp accept(listen, call) do
    case :gen_tcp.accept(listen) do
      {:ok, sock} ->
        with {:ok, line} <- :gen_tcp.recv(sock, 0, 5_000),
             :ok <- :gen_tcp.controlling_process(sock, call) do
          send(call, {:audio_conn, String.trim(line), sock})
        else
          _ -> :gen_tcp.close(sock)
        end

        accept(listen, call)

      {:error, _} ->
        :ok
    end
  end

  # ── Calls from the channel ───────────────────────────────────────────────

  @impl true
  def handle_call({:subscribe, pid}, _from, state) do
    state =
      if Map.has_key?(state.clients, pid),
        do: state,
        else: %{state | clients: Map.put(state.clients, pid, Process.monitor(pid))}

    {:reply, view(state), alone(state)}
  end

  @impl true
  def handle_cast({:mic, pcm}, %{rec: sock, phase: :live} = state) when sock != nil do
    # Muted, the stream goes on as silence: agy reads it at its own pace and
    # must not stall, and nothing depends on agy's own mute (f6) agreeing.
    :gen_tcp.send(sock, if(state.muted, do: :binary.copy(<<0>>, byte_size(pcm)), else: pcm))
    {:noreply, state}
  end

  def handle_cast({:mic, _pcm}, state), do: {:noreply, state}

  def handle_cast({:mute, muted?}, state) do
    {:noreply, tell(%{state | muted: muted? == true})}
  end

  def handle_cast(:hang_up, state), do: {:noreply, hang_up(state)}

  # ── agy's screen ─────────────────────────────────────────────────────────

  @impl true
  def handle_info({:pty_data, data}, state) do
    plain = plain(data)
    # Bytes, not text: a chunk can end inside a character.
    seen = tail(state.seen <> String.replace(plain, ~r/[ \t\r\n]+/, ""), 4_000)
    screen = tail(state.screen <> plain, 4_000)
    {:noreply, react(%{state | seen: seen, screen: screen})}
  end

  def handle_info({:pty_exit, code}, state) do
    Logger.info("Voice #{state.id}: agy exited (#{inspect(code)})")
    state = %{state | pty: nil}

    case state.phase do
      :starting -> {:stop, :normal, fail(state, "agy quit before the call started")}
      _ -> {:noreply, settle(state)}
    end
  end

  def handle_info({:audio_conn, "rec", sock}, state) do
    if state.rec, do: :gen_tcp.close(state.rec)
    :inet.setopts(sock, packet: :raw, active: true)
    {:noreply, %{state | rec: sock}}
  end

  def handle_info({:audio_conn, "play", sock}, state) do
    :inet.setopts(sock, packet: :raw, active: true)
    {:noreply, %{state | plays: [sock | state.plays]}}
  end

  def handle_info({:audio_conn, _, sock}, state) do
    :gen_tcp.close(sock)
    {:noreply, state}
  end

  def handle_info({:tcp, _sock, pcm}, state) do
    broadcast(state, {:voice, :audio, pcm})
    {:noreply, state}
  end

  def handle_info({:tcp_closed, sock}, state) do
    cond do
      sock == state.rec ->
        {:noreply, %{state | rec: nil}}

      sock in state.plays ->
        broadcast(state, {:voice, :flush})
        {:noreply, %{state | plays: List.delete(state.plays, sock)}}

      true ->
        {:noreply, state}
    end
  end

  def handle_info({:type, text}, state) do
    type(state, text)
    {:noreply, state}
  end

  def handle_info(:poll, %{phase: phase} = state) when phase in [:live, :ending] do
    Process.send_after(self(), :poll, @poll_ms)
    {:noreply, state |> captions() |> live()}
  end

  def handle_info(:poll, state), do: {:noreply, state}

  def handle_info(:start_timeout, %{phase: :starting} = state) do
    {:stop, :normal, fail(state, "agy did not start the call")}
  end

  def handle_info(:start_timeout, state), do: {:noreply, state}

  def handle_info(:too_long, state), do: {:noreply, hang_up(state)}

  def handle_info(:alone, state) do
    Logger.info("Voice #{state.id}: nobody listening, hanging up")
    {:noreply, hang_up(%{state | alone_timer: nil})}
  end

  def handle_info(:settled, state), do: {:stop, :normal, finish(state)}

  def handle_info({:DOWN, _ref, :process, pid, _}, state) do
    {:noreply, alone(%{state | clients: Map.delete(state.clients, pid)})}
  end

  def handle_info({:EXIT, _pid, _reason}, state), do: {:noreply, state}

  def handle_info(_msg, state), do: {:noreply, state}

  # What agy just drew moves the call on.
  defp react(%{phase: :starting} = state) do
    cond do
      String.contains?(state.seen, "Startedvoicechat") ->
        Process.send_after(self(), :poll, @poll_ms)
        state = %{state | phase: :live, seen: ""}
        tell(%{state | conversation: state.conversation || found_conversation(state)})

      String.contains?(state.seen, "Doyoutrustthecontents") ->
        type(state, "\r")
        %{state | seen: ""}

      String.contains?(state.seen, "?forshortcuts") ->
        type(state, "/voice live")
        Process.send_after(self(), {:type, "\r"}, 400)
        %{state | seen: ""}

      true ->
        state
    end
  end

  defp react(%{phase: phase} = state) when phase in [:live, :ending] do
    if String.contains?(state.seen, "Stoppedvoicechat"),
      do: settle(%{state | seen: ""}),
      else: state
  end

  defp react(state), do: state

  # ── Ending ───────────────────────────────────────────────────────────────

  defp hang_up(%{phase: :live} = state) do
    # f7: agy's hang-up key. It answers "Stopped voice chat".
    type(state, "\e[18~")
    Process.send_after(self(), :settled, @settle_ms * 2)
    tell(%{state | phase: :ending})
  end

  defp hang_up(%{phase: :starting} = state) do
    send(self(), :settled)
    %{state | phase: :ending}
  end

  defp hang_up(state), do: state

  defp settle(%{settle_timer: nil} = state) do
    timer = Process.send_after(self(), :settled, @settle_ms)
    tell(%{state | phase: :ending, settle_timer: timer})
  end

  defp settle(state), do: state

  defp finish(state) do
    state = captions(state)
    lines = Enum.reverse(state.captions)

    Session.voice_end(state.id, state.conversation, lines)
    tell(%{state | phase: :ended})
  end

  defp fail(state, reason) do
    detail =
      state.screen
      |> String.replace_invalid("")
      |> String.split(~r/\R/u)
      |> Enum.map(&String.trim/1)
      |> Enum.reject(&(&1 == "" or String.match?(&1, ~r/^[─━\-]+$/u)))
      |> Enum.take(-4)
      |> Enum.join(" · ")

    Logger.warning("Voice #{state.id}: #{reason}: #{detail}")
    Session.voice_end(state.id, state.conversation, [])

    tell(%{
      state
      | phase: :ended,
        error: reason <> if(detail != "", do: ": " <> detail, else: "")
    })
  end

  @impl true
  def terminate(_reason, state) do
    tmux(state, ["kill-server"])

    if state.pty && Process.alive?(state.pty) do
      if state.os_pid && state.os_pid > 1 do
        System.cmd("kill", ["-KILL", "--", "-#{state.os_pid}"], stderr_to_stdout: true)
      end

      ExPTY.kill(state.pty, 9)
    end

    :gen_tcp.close(state.listen)
    File.rm_rf(state.dir)
    :ok
  catch
    _, _ -> :ok
  end

  # ── What was said ────────────────────────────────────────────────────────

  # agy keeps each call's lines in the conversation's voice_chats file; the
  # ones of calls since this one began are this call's.
  defp captions(%{conversation: nil} = state), do: state

  defp captions(state) do
    path = voice_chats(state.conversation)

    case File.stat(path, time: :posix) do
      {:ok, %{mtime: mtime}} when mtime != state.voice_mtime ->
        lines = read_lines(path, state.started_at)
        new = Enum.drop(lines, length(state.captions))
        for line <- new, do: broadcast(state, {:voice, :caption, line})
        %{state | voice_mtime: mtime, captions: Enum.reverse(lines)}

      _ ->
        state
    end
  end

  @doc false
  def read_lines(path, since) do
    since = DateTime.add(since, -5, :second)

    with {:ok, body} <- File.read(path),
         {:ok, %{"chats" => chats}} when is_list(chats) <- Jason.decode(body) do
      for %{"startedAt" => at, "lines" => lines} <- chats,
          after?(at, since),
          %{"role" => role, "text" => text} <- lines,
          is_binary(text) and String.trim(text) != "",
          who = who(role),
          who != nil,
          do: %{who: who, text: String.trim(text)}
    else
      _ -> []
    end
  end

  defp who("ROLE_USER"), do: "user"
  defp who("ROLE_VOICE"), do: "agent"
  defp who(_), do: nil

  defp after?(at, since) do
    case DateTime.from_iso8601(at) do
      {:ok, t, _} -> DateTime.compare(t, since) != :lt
      _ -> false
    end
  end

  defp voice_chats(conversation),
    do: Path.expand("~/.gemini/antigravity-cli/voice_chats/#{conversation}.json")

  # A session's first call starts a conversation: the one agy has open. The
  # session is told at once, so a call that dies still leaves it on it.
  defp found_conversation(state) do
    pid =
      case tmux(state, ["display-message", "-p", "\#{pane_pid}"]) do
        {:ok, out} -> out |> String.trim() |> Integer.parse() |> elem(0)
        _ -> nil
      end

    found_conversation(state, pid)
  end

  defp found_conversation(state, pid) when is_integer(pid) do
    conv =
      case File.ls("/proc/#{pid}/fd") do
        {:ok, fds} -> Enum.find_value(fds, &conversation_fd(pid, &1))
        _ -> nil
      end

    if conv, do: Session.voice_conversation(state.id, conv)
    conv
  end

  defp found_conversation(_state, _pid), do: nil

  defp tmux(state, args) do
    case System.cmd("tmux", ["-S", state.tmux | args], stderr_to_stdout: true) do
      {out, 0} -> {:ok, out}
      {out, _} -> {:error, out}
    end
  rescue
    _ -> {:error, :no_tmux}
  end

  # The call as agy shows it: after its "Started voice chat", lines of the
  # user's ("> …") and the agent's (indented), up to the prompt's box.
  # Thinking, tool calls and notices are left out. Wrapped lines are joined
  # (`-J`). Sent to the browsers whenever it changes.
  defp live(%{phase: :live} = state) do
    case tmux(state, ["capture-pane", "-p", "-J", "-S", "-3000"]) do
      {:ok, screen} ->
        lines = live_lines(screen)
        if lines != state.live, do: broadcast(state, {:voice, :live, lines})
        %{state | live: lines}

      _ ->
        state
    end
  end

  defp live(state), do: state

  @doc false
  def live_lines(screen) do
    rows = String.split(screen, "\n")

    start =
      rows
      |> Enum.with_index()
      |> Enum.filter(fn {row, _} -> String.contains?(row, "Started voice chat") end)
      |> List.last()

    case start do
      nil ->
        []

      {_, i} ->
        rows = Enum.drop(rows, i + 1)
        # The prompt's box at the bottom: the last ">" row, and the rule above.
        prompt =
          rows
          |> Enum.with_index()
          |> Enum.filter(fn {row, _} -> String.starts_with?(row, ">") end)
          |> List.last()

        rows = if prompt, do: Enum.take(rows, elem(prompt, 1)), else: rows

        rows
        |> Enum.reject(&String.starts_with?(&1, "───"))
        |> Enum.flat_map(&live_line/1)
        |> Enum.chunk_by(& &1.who)
        |> Enum.flat_map(fn
          [%{who: "user"} | _] = run -> [%{who: "user", text: Enum.map_join(run, " ", & &1.text)}]
          run -> run
        end)
        |> Enum.reduce([], &same_said/2)
        |> Enum.reverse()
    end
  end

  # agy shows the agent's written reply, then the voice reading it out
  # (streaming, so a prefix of it at first): one line, the longer.
  defp same_said(%{who: "agent", text: t} = line, [%{who: "agent", text: p} = prev | rest]) do
    cond do
      String.starts_with?(p, t) -> [prev | rest]
      String.starts_with?(t, p) -> [line | rest]
      true -> [line, prev | rest]
    end
  end

  defp same_said(line, acc), do: [line | acc]

  defp live_line(row) do
    text = String.trim(row)

    cond do
      text == "" ->
        []

      String.starts_with?(row, "> ") ->
        [%{who: "user", text: String.trim_leading(row, "> ") |> String.trim()}]

      String.match?(text, ~r/^(▸|●|⎿|┃|Talk to the agent|f6 |✓|✗|…)/u) ->
        []

      String.starts_with?(row, "  ") ->
        [%{who: "agent", text: text}]

      true ->
        []
    end
  end

  defp conversation_fd(pid, fd) do
    with {:ok, target} <- File.read_link("/proc/#{pid}/fd/#{fd}"),
         [_, conv] <- Regex.run(~r"/conversations/([0-9a-f-]{36})\.db$", target) do
      conv
    else
      _ -> nil
    end
  end

  # ── Helpers ──────────────────────────────────────────────────────────────

  defp type(%{pty: pty}, text) when pty != nil, do: ExPTY.write(pty, text)
  defp type(_, _), do: :ok

  defp view(state) do
    %{
      phase: Atom.to_string(state.phase),
      muted: state.muted,
      error: state.error,
      started_at: DateTime.to_unix(state.started_at, :millisecond),
      captions: Enum.reverse(state.captions),
      live: state.live
    }
  end

  defp tell(state) do
    broadcast(state, {:voice, :state, view(state)})
    state
  end

  defp broadcast(state, msg), do: for(pid <- Map.keys(state.clients), do: send(pid, msg))

  defp alone(state) do
    if state.alone_timer, do: Process.cancel_timer(state.alone_timer)

    timer =
      if map_size(state.clients) == 0, do: Process.send_after(self(), :alone, @alone_ms)

    %{state | alone_timer: timer}
  end

  defp plain(data) do
    data
    |> String.replace(~r/\e\[[0-9;?<>=]*[ -\/]*[@-~]/, " ")
    |> String.replace(~r/\e\][^\a\e]*(\a|\e\\)/, "")
    |> String.replace(~r/\e[()][0-9A-Za-z]|\e[=>78DEHM]/, "")
  end

  defp tail(text, n) do
    size = byte_size(text)
    if size <= n, do: text, else: text |> :binary.part(size - n, n) |> drop_partial()
  end

  # A cut can land inside a character: its continuation bytes go.
  defp drop_partial(<<b, rest::binary>>) when b in 0x80..0xBF, do: drop_partial(rest)
  defp drop_partial(bin), do: bin
end
