defmodule Loom.Meeting do
  @moduledoc """
  Meeting mode: the page transcribes a meeting in the browser (see
  `Loom.Meeting.Models`) and posts finished sentences here; this hands them to
  the session's agent in batches, so the agent can give live hints.

  The agent cannot take audio or a stream, only messages, and each turn takes
  10–20 s. So sentences are batched: a batch goes out once there is new text,
  at least `@every` has passed since the last one, and the session is idle —
  while the agent is thinking, sentences pile up instead of steering into its
  turn. "Ask now" from the page sends at once, whatever the clock says.

  Opening meeting mode — the menu item, before the user has picked what to
  share — sends the meeting prompt (`prompt/0`, which the user can replace
  with `~/.loom/meeting/prompt.md`), so the agent loads its skills and looks
  the meeting up while the page gets the models ready; backing out cancels
  it. Ending it sends what is left and asks for the minutes; so does ten
  minutes of silence, which also covers a page that was closed. Every
  sentence also goes to a transcript file in the session's directory, so the
  minutes come from the whole meeting, not from what is left of the
  conversation after compaction.

  Sentences come from the page, or — when Settings put recognition on the
  server (`Loom.Meeting.Recognizer`) — from the meeting's `Loom.Meeting.Engine`,
  which the page feeds with audio instead.

  Works for any backend: it only uses `Loom.Agent.Session.submit/3`.
  """
  use GenServer

  alias Loom.Agent.Session
  alias Loom.Meeting.{Engine, Recognizer}

  @every 30_000
  # Nothing heard for this long — the meeting is over, or the page that was
  # listening is gone: end it as End does, minutes and all.
  @quiet 10 * 60_000
  @tick 3_000
  @origin "meeting"

  def start_link(_), do: GenServer.start_link(__MODULE__, nil, name: __MODULE__)

  @doc "`title`: what to call the chat if it has no title yet (the page's local time)."
  def start(id, title \\ nil), do: GenServer.call(__MODULE__, {:start, id, title})

  def stop(id) do
    drain(id)
    GenServer.call(__MODULE__, {:stop, id})
  end

  @doc "Backed out before anything was heard: no minutes."
  def cancel(id) do
    drain(id)
    GenServer.call(__MODULE__, {:cancel, id})
  end

  @doc """
  Recognition on the server: start this meeting's recogniser (or keep the one
  running) and wait until it is ready. `diarize`: the track whose voices are
  told apart; `tz`: the page's offset from UTC in minutes, for the times.
  """
  def listen(id, diarize, tz) do
    with {:ok, opts} <-
           (case Recognizer.server_opts() do
              {:ok, o} -> {:ok, o}
              :browser -> {:error, :not_on_server}
            end),
         {:ok, nil} <- GenServer.call(__MODULE__, {:engine, id}) do
      diarize = if diarize in ["me", "them", "none"], do: diarize, else: "them"
      tz = if is_integer(tz) and abs(tz) <= 14 * 60, do: tz, else: 0
      {:ok, pid} = Engine.start(id, Map.merge(opts, %{diarize: diarize, tz: tz}))

      with :ok <- Engine.await_ready(pid),
           :ok <- GenServer.call(__MODULE__, {:engine, id, pid}) do
        :ok
      else
        e ->
          Process.exit(pid, :kill)
          e
      end
    else
      {:ok, pid} when is_pid(pid) -> Engine.await_ready(pid)
      e -> e
    end
  end

  @doc "The page's audio for a meeting recognised on the server: 16 kHz mono s16le."
  def audio(id, track, pcm) do
    case GenServer.call(__MODULE__, {:engine, id}) do
      {:ok, pid} when is_pid(pid) ->
        Engine.audio(pid, track, pcm)
        {:ok, GenServer.call(__MODULE__, {:info, id})}

      {:ok, nil} ->
        {:error, :not_listening}

      e ->
        e
    end
  end

  # The last sentences of a recogniser on the server, before the meeting ends.
  defp drain(id) do
    with {:ok, pid} when is_pid(pid) <- GenServer.call(__MODULE__, {:engine, id}) do
      case Engine.drain(pid) do
        [] -> :ok
        lines -> GenServer.call(__MODULE__, {:engine_lines_sync, id, lines})
      end
    end
  end

  def ask(id), do: GenServer.call(__MODULE__, {:ask, id})
  def lines(id, lines), do: GenServer.call(__MODULE__, {:lines, id, lines})
  def info(id), do: GenServer.call(__MODULE__, {:info, id})

  @default_prompt """
  【会议模式开始】我正在开会。接下来我会每隔约 30 秒把会议的实时转写发给你，格式是 `[时间] 说话人: 内容`。
  - 「我」是我本人（麦克风）；「对方1」「对方2」… 是按音色分出的其他人（系统声音），标签可能串，你根据参会人、称呼和上下文判断真实身份，并在提示里用名字称呼。我说「对方2 是张总」时，以后都这样对应。
  - 每次收到转写，只在值得时给我 1–3 条很短的提示（每条一行，≤30 字）：该追问的点、对方说法里要核对的数字或事实、我答应过的事、可以补充的背景或数据、风险。需要时可以用工具查（邮件、日历、SFDC、wiki、网页），但别拖慢。
  - 没有值得说的，只回一个「·」，什么都不加。
  - 不要复述转写，不要寒暄。
  - 转写是语音识别的结果，会听错（尤其英文产品名、人名、客户名）。按上下文理解真实意思，提示和纪要里写对的词；按 loom-meeting skill 把该认准的词加进热词，识别会跟着变准。
  - 收到【会议结束】时，读完整转写文件，出会议纪要：参会人、要点、决定、待办（谁/什么/何时）、未决问题。
  如果你能从我的日历或上下文判断这是哪个会、和谁开，先用一两句话告诉我；判断不了就回「·」。
  """

  @default_hotwords ~w(
    亚马逊云科技 宁夏区域 北京区域 西云数据 光环新网
  ) ++ [
    "AWS", "Amazon Bedrock", "Bedrock", "AgentCore", "Strands", "SageMaker", "Amazon Q", "Q Developer",
    "Amazon Quick", "Quick Suite", "Kiro", "Nova", "Claude", "Anthropic", "EC2", "S3", "Lambda",
    "DynamoDB", "Aurora", "RDS", "EKS", "ECS", "Fargate", "CloudFront", "Route 53", "Redshift",
    "Glue", "Athena", "Kinesis", "OpenSearch", "QuickSight", "EMR", "MSK", "ElastiCache",
    "MemoryDB", "DocumentDB", "Neptune", "VPC", "IAM", "CloudWatch", "CloudTrail", "GuardDuty",
    "WAF", "Shield", "Graviton", "Inferentia", "Trainium", "Outposts", "Lightsail", "Amplify",
    "API Gateway", "Step Functions", "EventBridge", "SQS", "SNS", "Amazon Connect", "Transcribe",
    "Textract", "Rekognition", "Polly", "Savings Plans", "Reserved Instances", "Marketplace",
    "Well-Architected", "Activate", "MAP", "Landing Zone", "Control Tower", "Direct Connect"
  ]

  @doc "Where the hotwords are learnt: added to the defaults, `-word` takes one away."
  def hotwords_path, do: Path.join([Loom.Agent.Store.home(), "meeting", "hotwords.txt"])

  @doc """
  Words the recogniser should favour — product names, people, customers: the
  defaults plus the lines of `hotwords_path/0`, less its `-word` lines. A line
  may end in ` :score` (default 2.0; higher = favoured more). The agent adds
  to the file as it hears names misrecognised (see the loom-meeting skill), and
  the page picks the change up mid-meeting.
  """
  def hotwords do
    lines =
      case File.read(hotwords_path()) do
        {:ok, text} -> text |> String.split("\n") |> Enum.map(&String.trim/1)
        _ -> []
      end
      |> Enum.reject(&(&1 == "" or String.starts_with?(&1, "#")))

    {drop, add} = Enum.split_with(lines, &String.starts_with?(&1, "-"))
    drop = MapSet.new(drop, &(&1 |> String.trim_leading("-") |> word() |> String.upcase()))

    (@default_hotwords ++ add)
    |> Enum.reject(&MapSet.member?(drop, String.upcase(word(&1))))
    |> Enum.uniq_by(&String.upcase(word(&1)))
    |> Enum.join("\n")
  end

  # The word of a line, without its " :score".
  defp word(line), do: line |> String.replace(~r/\s+:[\d.]+$/, "") |> String.trim()

  @doc "Changes when the hotwords file does: the page compares it to know when to reload."
  def hotwords_rev do
    case File.stat(hotwords_path(), time: :posix) do
      {:ok, %{mtime: t, size: n}} -> "#{t}-#{n}"
      _ -> "0"
    end
  end

  @doc "The prompt that opens meeting mode: `~/.loom/meeting/prompt.md`, or the default."
  def prompt do
    path = Path.join([Loom.Agent.Store.home(), "meeting", "prompt.md"])

    case File.read(path) do
      {:ok, text} -> if String.trim(text) == "", do: @default_prompt, else: text
      _ -> @default_prompt
    end
  end

  @impl true
  def init(_) do
    :timer.send_interval(@tick, :tick)
    {:ok, %{}}
  end

  @impl true
  def handle_call({:start, id, title}, _from, state) do
    case state[id] do
      %{} = m ->
        {:reply, {:ok, view(m)}, state}

      nil ->
        file = transcript_path(id)
        File.mkdir_p!(Path.dirname(file))
        File.write!(file, "# Meeting #{stamp(:full)}\n\n", [:append])
        text = prompt() <> "\n完整转写文件：`#{file}`；热词文件：`#{hotwords_path()}`"
        _ = Session.submit(id, text, origin: @origin)
        name_it(id, title)
        m = %{file: file, pending: [], last: now(), heard: now(), count: 0, started: now()}
        {:reply, {:ok, view(m)}, Map.put(state, id, m)}
    end
  end

  def handle_call({:engine, id}, _from, state) do
    case state[id] do
      nil -> {:reply, {:error, :not_running}, state}
      m -> {:reply, {:ok, m[:engine]}, state}
    end
  end

  def handle_call({:engine, id, pid}, _from, state) do
    case state[id] do
      nil ->
        {:reply, {:error, :not_running}, state}

      m ->
        if old = m[:engine], do: Process.exit(old, :kill)
        Process.monitor(pid)
        {:reply, :ok, Map.put(state, id, Map.put(m, :engine, pid))}
    end
  end

  def handle_call({:engine_lines_sync, id, lines}, _from, state) do
    {:noreply, state} = handle_cast({:engine_lines, id, lines}, state)
    {:reply, :ok, state}
  end

  def handle_call({:stop, id}, _from, state) do
    case Map.pop(state, id) do
      {nil, state} ->
        {:reply, :ok, state}

      {m, state} ->
        finish(id, m)
        {:reply, :ok, state}
    end
  end

  def handle_call({:cancel, id}, _from, state) do
    case Map.pop(state, id) do
      {nil, state} ->
        {:reply, :ok, state}

      {%{count: 0} = m, state} ->
        quiet_engine(m)
        _ = Session.submit(id, "【会议取消】还没开始听就取消了，不用出纪要。", origin: @origin)
        {:reply, :ok, state}

      # Something was heard after all: as End.
      {m, state} ->
        finish(id, m)
        {:reply, :ok, state}
    end
  end

  def handle_call({:ask, id}, _from, state) do
    case state[id] do
      nil -> {:reply, {:error, :not_running}, state}
      m -> {:reply, :ok, Map.put(state, id, flush(id, m, true))}
    end
  end

  def handle_call({:lines, id, lines}, _from, state) do
    case state[id] do
      nil ->
        {:reply, {:error, :not_running}, state}

      m ->
        m = add_lines(m, lines)
        {:reply, {:ok, view(m)}, Map.put(state, id, m)}
    end
  end

  def handle_call({:info, id}, _from, state) do
    {:reply, if(m = state[id], do: view(m), else: nil), state}
  end

  @impl true
  def handle_cast({:engine_lines, id, lines}, state) do
    case state[id] do
      nil -> {:noreply, state}
      m -> {:noreply, Map.put(state, id, add_lines(m, lines))}
    end
  end

  defp add_lines(m, lines) do
    text =
      for %{"text" => t} = l <- lines, is_binary(t), String.trim(t) != "" do
        "[#{l["at"] || stamp(:time)}] #{l["speaker"] || "?"}: #{String.trim(t)}"
      end

    if text != [], do: File.write!(m.file, Enum.join(text, "\n") <> "\n", [:append])
    heard = if text == [], do: m.heard, else: now()
    last_line = List.last(text) || m[:last_line]

    %{m | pending: Enum.reverse(text) ++ m.pending, count: m.count + length(text), heard: heard}
    |> Map.put(:last_line, last_line)
  end

  @impl true
  def handle_info({:DOWN, _, :process, pid, _}, state) do
    {:noreply,
     Map.new(state, fn {id, m} ->
       {id, if(m[:engine] == pid, do: Map.put(m, :engine, nil), else: m)}
     end)}
  end

  def handle_info(:tick, state) do
    {quiet, live} = Enum.split_with(state, fn {_id, m} -> now() - m.heard >= @quiet end)

    for {id, m} <- quiet do
      # Opened and never started (the prompt goes out on opening): nothing to sum up.
      quiet_engine(m)

      if m.count == 0,
        do: Session.submit(id, "【会议取消】打开后一直没有开始，不用出纪要。", origin: @origin),
        else: finish(id, m, "（#{div(@quiet, 60_000)} 分钟没有声音，自动结束）")
    end

    {:noreply, Map.new(live, fn {id, m} -> {id, flush(id, m, false)} end)}
  end

  defp finish(id, m, why \\ "") do
    quiet_engine(m)

    tail = if m.pending == [], do: "", else: (m.pending |> Enum.reverse() |> Enum.sort() |> Enum.join("\n")) <> "\n\n"

    _ = Session.submit(id, tail <> "【会议结束】#{why}完整转写在 `#{m.file}`。", origin: @origin)
  end

  # Send the pending sentences if it is time and the agent is free. `now?`
  # skips the clock, not the wait for the agent: a batch typed into a running
  # turn would steer it.
  defp flush(_id, %{pending: []} = m, _now?), do: m

  defp flush(id, m, now?) do
    due = now() - m.last >= @every

    if (now? or due) and idle?(id) do
      # In time order: a sentence that waited for its speaker label arrives
      # after later ones from the microphone. "[HH:MM:SS]" sorts as text.
      batch = m.pending |> Enum.reverse() |> Enum.sort() |> Enum.join("\n")
      _ = Session.submit(id, batch, origin: @origin)
      %{m | pending: [], last: now()}
    else
      m
    end
  end

  defp idle?(id) do
    try do
      Session.info(id).status in [:idle, :interrupted]
    catch
      :exit, _ -> false
    end
  end

  # A new chat would be titled with the meeting prompt, its first message.
  # Named as tidying names, so a title the user gave is never replaced.
  defp name_it(id, title) do
    title = if is_binary(title) and title != "", do: String.slice(title, 0, 80), else: "Meeting " <> stamp(:full)

    try do
      # "auto" is the first message — here, the prompt just sent.
      if Session.info(id).title_by in [nil, "auto"], do: Session.retitle(id, title)
    catch
      :exit, _ -> :ok
    end
  end

  defp quiet_engine(m), do: if(pid = m[:engine], do: Process.exit(pid, :kill))

  defp view(m),
    do: %{
      file: m.file,
      lines: m.count,
      pending: length(m.pending),
      started: m.started,
      hotwords_rev: hotwords_rev(),
      last: m[:last_line],
      server: is_pid(m[:engine])
    }

  defp transcript_path(id),
    do: Path.join([Loom.Agent.Store.session_dir(id), "meeting", "#{stamp(:file)}.md"])

  defp now, do: System.system_time(:millisecond)

  defp stamp(kind) do
    # UTC: the server's clock says nothing about where the user is. Sentences
    # carry the browser's own local time.
    t = DateTime.utc_now()

    case kind do
      :full -> Calendar.strftime(t, "%Y-%m-%d %H:%M UTC")
      :file -> Calendar.strftime(t, "%Y%m%d-%H%M%S")
      :time -> Calendar.strftime(t, "%H:%M:%S")
    end
  end
end
