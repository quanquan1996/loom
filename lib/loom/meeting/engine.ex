defmodule Loom.Meeting.Engine do
  @moduledoc """
  One meeting's recogniser on the server: a program that takes the meeting's
  audio and gives back sentences, run while the meeting listens.

  The program is `priv/meeting/recognizer.py` (sherpa-onnx; see
  `Loom.Meeting.Recognizer` for what it needs), but anything that keeps to
  the same contract can stand in for it:

  - stdin, packets of a 4-byte big-endian length and then
    `"A"` + track byte (0 = me, 1 = them) + 16 kHz mono s16le PCM,
    `"H"` + hotwords (UTF-8, one per line; the first packet, and again when
    they change), or `"E"` (end: finish and exit);
  - stdout, JSON lines: `{"type":"ready"}`, then
    `{"type":"final","track","text","start","end","speaker"}` (seconds on the
    track's clock; speaker 0, 1, … for the voices told apart, -1 too short to
    tell, null for a track that isn't), and `{"type":"done"}` at the end.

  Sentences go to `Loom.Meeting` as the page's would, labelled the way the page
  labels them (我, 对方N, 说话人N) and stamped with the page's local time.
  """
  use GenServer
  require Logger

  @script "meeting/recognizer.py"
  @rate 16_000
  @hot_check 10_000

  @doc """
  Start the program for meeting `id`. `opts`: `Recognizer.server_opts/0`
  plus `:diarize` ("me" | "them" | "none") and `:tz` (the page's offset from
  UTC, in minutes).
  """
  def start(id, opts), do: GenServer.start(__MODULE__, {id, opts})

  @doc "Wait until the models are loaded (a few seconds)."
  def await_ready(pid, timeout \\ 120_000) do
    GenServer.call(pid, :await_ready, timeout)
  catch
    :exit, _ -> {:error, "the recogniser did not start"}
  end

  def audio(pid, track, pcm), do: GenServer.cast(pid, {:audio, track, pcm})

  @doc "Finish what was heard and stop: the last sentences, returned rather than sent."
  def drain(pid) do
    GenServer.call(pid, :drain, 60_000)
  catch
    :exit, _ -> []
  end

  @impl true
  def init({id, opts}) do
    {prog, args} =
      case opts do
        # Another program that keeps to the contract (`Recognizer`'s "command").
        %{command: [prog | args]} ->
          {System.find_executable(prog) || prog, args ++ ["--diarize", opts.diarize]}

        _ ->
          {opts.python,
           [
             "-I",
             Application.app_dir(:loom, Path.join("priv", @script)),
             "--py",
             opts.py,
             "--kind",
             opts.kind,
             "--model",
             opts.model,
             "--vad",
             opts.vad,
             "--speaker",
             opts.speaker,
             "--segmentation",
             opts.segmentation,
             "--diarize",
             opts.diarize,
             "--threads",
             "2"
           ]}
      end

    port =
      Port.open({:spawn_executable, prog}, [
        :binary,
        :exit_status,
        :stderr_to_stdout,
        {:line, 1_048_576},
        args: args
      ])

    # First, so the model loads with them (and the program says ready).
    rev = Loom.Meeting.hotwords_rev()
    packet(port, "H" <> Loom.Meeting.hotwords())
    Process.send_after(self(), :hotwords, @hot_check)

    {:ok,
     %{
       id: id,
       port: port,
       ready: false,
       waiting: [],
       diarize: opts.diarize,
       tz: opts.tz,
       wall: %{},
       draining: nil,
       drained: [],
       hot_rev: rev
     }}
  end

  @impl true
  def handle_call(:await_ready, _from, %{ready: true} = s), do: {:reply, :ok, s}
  def handle_call(:await_ready, from, s), do: {:noreply, %{s | waiting: [from | s.waiting]}}

  def handle_call(:drain, from, s) do
    packet(s.port, "E")
    {:noreply, %{s | draining: from}}
  end

  @impl true
  def handle_cast({:audio, track, pcm}, s) when track in ["me", "them"] and byte_size(pcm) > 0 do
    byte = if track == "me", do: 0, else: 1
    # The track's clock starts where its first audio was captured.
    wall =
      Map.put_new_lazy(s.wall, track, fn ->
        System.system_time(:millisecond) - div(byte_size(pcm), 2 * div(@rate, 1000))
      end)

    packet(s.port, <<"A", byte>> <> pcm)
    {:noreply, %{s | wall: wall}}
  end

  def handle_cast(_, s), do: {:noreply, s}

  @impl true
  def handle_info({port, {:data, {:eol, line}}}, %{port: port} = s),
    do: {:noreply, on_line(line, s)}

  def handle_info({port, {:data, {:noeol, _}}}, %{port: port} = s), do: {:noreply, s}

  def handle_info({port, {:exit_status, code}}, %{port: port} = s) do
    if code != 0, do: Logger.warning("meeting recogniser for #{s.id} exited with #{code}")
    for w <- s.waiting, do: GenServer.reply(w, {:error, "the recogniser exited (#{code})"})
    if s.draining, do: GenServer.reply(s.draining, Enum.reverse(s.drained))
    {:stop, :normal, s}
  end

  # The agent learns hotwords during the meeting (the loom-meeting skill).
  def handle_info(:hotwords, s) do
    Process.send_after(self(), :hotwords, @hot_check)
    {:noreply, if(s.ready, do: hotwords(s), else: s)}
  end

  def handle_info(_, s), do: {:noreply, s}

  defp hotwords(s) do
    rev = Loom.Meeting.hotwords_rev()

    if rev != s.hot_rev do
      packet(s.port, "H" <> Loom.Meeting.hotwords())
      %{s | hot_rev: rev}
    else
      s
    end
  end

  defp on_line(line, s) do
    case Jason.decode(line) do
      {:ok, %{"type" => "ready"}} ->
        for w <- s.waiting, do: GenServer.reply(w, :ok)
        hotwords(%{s | ready: true, waiting: []})

      {:ok, %{"type" => "final", "text" => text} = f} when is_binary(text) ->
        l = %{
          "at" => at(s, f["track"], f["start"]),
          "speaker" => label(s, f["track"], f["speaker"]),
          "text" => text
        }

        if s.draining do
          %{s | drained: [l | s.drained]}
        else
          GenServer.cast(Loom.Meeting, {:engine_lines, s.id, [l]})
          s
        end

      {:ok, %{"type" => "done"}} ->
        if s.draining, do: GenServer.reply(s.draining, Enum.reverse(s.drained))
        %{s | draining: nil, drained: []}

      {:ok, %{"type" => "error", "message" => m}} ->
        Logger.warning("meeting recogniser for #{s.id}: #{m}")
        s

      _ ->
        # Not JSON: the program's own stderr.
        Logger.debug("meeting recogniser: #{line}")
        s
    end
  end

  # As the page labels them (meeting.ts): the microphone is 我 unless it is
  # the only track, whose voices are then 说话人N; system audio is 对方N.
  defp label(s, track, speaker) do
    base = if s.diarize == "me", do: "说话人", else: "对方"

    cond do
      is_integer(speaker) and speaker >= 0 -> "#{base}#{speaker + 1}"
      is_integer(speaker) -> base
      track == "me" -> "我"
      true -> "对方"
    end
  end

  defp at(s, track, start) do
    ms =
      Map.get(s.wall, track, System.system_time(:millisecond)) + round((start || 0) * 1000) +
        s.tz * 60_000

    ms |> DateTime.from_unix!(:millisecond) |> Calendar.strftime("%H:%M:%S")
  end

  defp packet(port, body), do: Port.command(port, <<byte_size(body)::32>> <> body)
end
