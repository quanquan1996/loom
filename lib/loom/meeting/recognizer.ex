defmodule Loom.Meeting.Recognizer do
  @moduledoc """
  Where meeting mode turns speech into text, and the server's side of it.

  Two places, picked in Settings for the whole instance:

  - `"browser"` (the default): the page runs sherpa-onnx's WebAssembly build
    (`Loom.Meeting.Models`). Works anywhere, costs the device's battery.
  - `"server"`: the page only captures and uploads audio; `Loom.Meeting.Engine`
    runs `priv/meeting/recognizer.py` here, with a better model and the
    device's CPU left alone.

  The server needs nothing but `python3` (3.10 or newer). Installing a model
  fetches, all checked by SHA-256 and unpacked under
  `~/.loom/models/sherpa-server/`:

  - sherpa-onnx's own wheels from PyPI, unzipped (no pip, venv or numpy) —
    `py/`; their digests come from PyPI's JSON for the pinned version,
  - Silero VAD, a 3D-Speaker speaker-embedding model and pyannote's
    segmentation model (who speaks when) — `common/`,
  - the model itself from sherpa-onnx's releases — `<model>/`.

  A page whose instance says "server" but has no model installed (or no
  python3) transcribes in the browser as before.

  Another recogniser — FunASR, whisper.cpp, a cloud API — needs no change
  here: put `"command": ["/path/to/program", "arg", …]` in
  `~/.loom/meeting/recognizer.json` and it runs instead of the script, with
  `--diarize me|them|none` appended, as long as it keeps to the contract in
  `Loom.Meeting.Engine`.
  """
  use GenServer

  @sherpa "2.0.3"
  @gh "https://github.com/k2-fsa/sherpa-onnx/releases/download"

  @models %{
    "qwen3" => %{
      label: "Qwen3-ASR",
      url: "#{@gh}/asr-models/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25.tar.bz2",
      sha256: "393f8a14e2f5fb96746aaab342997a40641001fbd5bf9592a080a8329178ee96",
      size: 878_702_423
    },
    "sensevoice" => %{
      label: "SenseVoice",
      url: "#{@gh}/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2",
      sha256: "7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e",
      size: 163_002_883
    }
  }

  @common [
    {"silero_vad.onnx", "#{@gh}/asr-models/silero_vad.onnx",
     "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6", 643_854},
    {"speaker.onnx",
     "#{@gh}/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx",
     "53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b", 28_281_165},
    {"segmentation.onnx",
     "https://huggingface.co/csukuangfj/sherpa-onnx-pyannote-segmentation-3-0/resolve/main/model.onnx",
     "220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079", 5_992_913}
  ]

  # Roughly, for the size shown before the real one is known.
  @wheels_size 25_000_000

  def start_link(_), do: GenServer.start_link(__MODULE__, nil, name: __MODULE__)

  def dir, do: Path.join([Loom.Agent.Store.home(), "models", "sherpa-server"])
  defp config_path, do: Path.join([Loom.Agent.Store.home(), "meeting", "recognizer.json"])

  @doc "The instance's choice: `%{place: \"browser\" | \"server\", model: name}`."
  def config do
    with {:ok, body} <- File.read(config_path()),
         {:ok, %{} = c} <- Jason.decode(body) do
      %{
        place: if(c["place"] == "server", do: "server", else: "browser"),
        model: if(Map.has_key?(@models, c["model"]), do: c["model"], else: "qwen3"),
        command: command(c["command"])
      }
    else
      _ -> %{place: "browser", model: "qwen3", command: nil}
    end
  end

  defp command([prog | _] = argv) when is_binary(prog),
    do: if(Enum.all?(argv, &is_binary/1), do: argv)

  defp command(_), do: nil

  def put_config(attrs) do
    c = config()
    place = if attrs["place"] in ["browser", "server"], do: attrs["place"], else: c.place
    model = if Map.has_key?(@models, attrs["model"]), do: attrs["model"], else: c.model
    File.mkdir_p!(Path.dirname(config_path()))
    tmp = config_path() <> ".tmp"
    keep = if c.command, do: %{command: c.command}, else: %{}
    File.write!(tmp, Jason.encode!(Map.merge(keep, %{place: place, model: model})))
    File.rename!(tmp, config_path())
    status()
  end

  @doc "Whether meetings should be transcribed here, and with what: `{:ok, opts}` or `:browser`."
  def server_opts do
    c = config()

    with "server" <- c.place,
         nil <- c.command,
         true <- installed?(c.model),
         {:ok, py} <- python() do
      {:ok,
       %{
         python: py.path,
         kind: c.model,
         model: model_dir(c.model),
         py: Path.join(dir(), "py"),
         vad: Path.join([dir(), "common", "silero_vad.onnx"]),
         speaker: Path.join([dir(), "common", "speaker.onnx"]),
         segmentation: Path.join([dir(), "common", "segmentation.onnx"])
       }}
    else
      [_ | _] = argv when c.place == "server" -> {:ok, %{command: argv}}
      _ -> :browser
    end
  end

  @doc "For Settings and the page: the choice, python3, each model, a running install."
  def status, do: GenServer.call(__MODULE__, :status)

  @doc "Fetch and unpack what `model` needs. Returns the status."
  def install(model), do: GenServer.call(__MODULE__, {:install, model})

  defp model_dir(model), do: Path.join(dir(), model)
  defp runtime_ok?, do: File.exists?(Path.join([dir(), "py", ".ok"]))
  # Every file, not just the mark: an install from before one was added lacks it.
  defp common_ok? do
    Enum.all?([".ok" | Enum.map(@common, &elem(&1, 0))], fn name ->
      File.exists?(Path.join([dir(), "common", name]))
    end)
  end

  defp model_ok?(m), do: File.exists?(Path.join(model_dir(m), ".ok"))

  defp installed?(m),
    do: Map.has_key?(@models, m) and runtime_ok?() and common_ok?() and model_ok?(m)

  # --- python3 ---------------------------------------------------------------

  @probe "import sys,platform;print(sys.version_info[0],sys.version_info[1],platform.system(),platform.machine())"

  @doc "The server's python3: `{:ok, %{path, version, tags}}` or `{:error, why}`."
  def python do
    case :persistent_term.get({__MODULE__, :python}, nil) do
      nil ->
        r = find_python()
        # A python3 installed later is found after a restart; an error is
        # asked again each time, as it is cheap.
        if match?({:ok, _}, r), do: :persistent_term.put({__MODULE__, :python}, r)
        r

      r ->
        r
    end
  end

  defp find_python do
    with path when is_binary(path) <-
           System.find_executable("python3") || {:error, "python3 is not installed on the server"},
         {out, 0} <- System.cmd(path, ["-I", "-c", @probe], stderr_to_stdout: true),
         [maj, min, sys, mach] <- String.split(out),
         {maj, ""} <- Integer.parse(maj),
         {min, ""} <- Integer.parse(min) do
      cond do
        maj != 3 or min < 10 ->
          {:error, "python3 is #{maj}.#{min}; 3.10 or newer is needed"}

        plat = platform(sys, mach) ->
          {:ok, %{path: path, version: "#{maj}.#{min}", cp: "cp#{maj}#{min}", platform: plat}}

        true ->
          {:error, "no sherpa-onnx build for #{sys} #{mach}"}
      end
    else
      {:error, _} = e -> e
      _ -> {:error, "python3 did not run"}
    end
  end

  # The substring that names the platform in a wheel's file name.
  defp platform("Linux", "x86_64"), do: "manylinux2014_x86_64"
  defp platform("Linux", "aarch64"), do: "manylinux2014_aarch64"
  defp platform("Darwin", "arm64"), do: "macosx_11_0_arm64"
  defp platform("Darwin", "x86_64"), do: "macosx_10_15_x86_64"
  defp platform(_, _), do: nil

  # --- the server ------------------------------------------------------------

  @impl true
  def init(_), do: {:ok, %{job: nil, failed: nil}}

  @impl true
  def handle_call(:status, _from, state), do: {:reply, view(state), state}

  def handle_call({:install, model}, _from, %{job: nil} = state) do
    cond do
      not Map.has_key?(@models, model) ->
        {:reply, view(state), state}

      installed?(model) ->
        {:reply, view(state), state}

      true ->
        case python() do
          {:ok, py} ->
            me = self()
            Task.start(fn -> send(me, {:done, run_install(me, model, py)}) end)
            job = %{model: model, got: 0, total: need(model), step: "starting", error: nil}
            state = %{state | job: job, failed: nil}
            {:reply, view(state), state}

          {:error, _} ->
            {:reply, view(state), state}
        end
    end
  end

  def handle_call({:install, _}, _from, state), do: {:reply, view(state), state}

  @impl true
  def handle_info({:progress, got, step}, %{job: %{} = j} = state),
    do: {:noreply, %{state | job: %{j | got: got, step: step}}}

  def handle_info({:done, :ok}, state), do: {:noreply, %{state | job: nil}}

  # Failed: shown with its reason until the next try.
  def handle_info({:done, {:error, why}}, %{job: %{} = j} = state),
    do: {:noreply, %{state | job: nil, failed: %{j | step: "failed", error: why}}}

  def handle_info(_, state), do: {:noreply, state}

  defp view(state) do
    c = config()

    py =
      case python() do
        {:ok, p} -> %{ok: true, version: p.version}
        {:error, why} -> %{ok: false, error: why}
      end

    job = state.job || state.failed

    %{
      place: c.place,
      model: c.model,
      custom: c.command != nil,
      python: py,
      models:
        for {name, m} <- @models, into: %{} do
          {name, %{label: m.label, installed: installed?(name), size: need(name)}}
        end,
      job: job && Map.take(job, [:model, :got, :total, :step, :error]),
      server: server_opts() != :browser
    }
  end

  # Bytes still to fetch for `model`.
  defp need(model) do
    if(runtime_ok?(), do: 0, else: @wheels_size) +
      if(common_ok?(), do: 0, else: @common |> Enum.map(&elem(&1, 3)) |> Enum.sum()) +
      if(model_ok?(model), do: 0, else: @models[model].size)
  end

  # --- installing ------------------------------------------------------------

  defp run_install(me, model, py) do
    File.mkdir_p!(dir())
    counter = :counters.new(1, [])

    with :ok <- if(runtime_ok?(), do: :ok, else: install_wheels(me, counter, py)),
         :ok <- if(common_ok?(), do: :ok, else: install_common(me, counter)),
         :ok <- if(model_ok?(model), do: :ok, else: install_model(me, counter, model)) do
      :ok
    end
  rescue
    e -> {:error, Exception.message(e)}
  end

  defp install_wheels(me, counter, py) do
    tmp = Path.join(dir(), "py.tmp")
    File.rm_rf!(tmp)
    File.mkdir_p!(tmp)

    result =
      Enum.reduce_while(
        [{"sherpa-onnx", py.cp <> "-" <> py.cp}, {"sherpa-onnx-core", "py3-none"}],
        :ok,
        fn {pkg, tag}, :ok ->
          with {:ok, w} <- wheel(pkg, tag, py.platform),
               file = Path.join(dir(), w.filename),
               :ok <- fetch(me, counter, w.url, file, w.sha256, "runtime"),
               {:ok, _} <- :zip.unzip(String.to_charlist(file), cwd: String.to_charlist(tmp)) do
            File.rm(file)
            {:cont, :ok}
          else
            {:error, why} -> {:halt, {:error, "#{pkg}: #{inspect_why(why)}"}}
          end
        end
      )

    with :ok <- result do
      File.write!(Path.join(tmp, ".ok"), @sherpa <> " " <> py.cp)
      File.rm_rf!(Path.join(dir(), "py"))
      File.rename!(tmp, Path.join(dir(), "py"))
      :ok
    end
  end

  defp inspect_why(why) when is_binary(why), do: why
  defp inspect_why(why), do: inspect(why)

  # The file for this python and platform, from PyPI's JSON for the pinned version.
  defp wheel(pkg, tag, plat) do
    url = "https://pypi.org/pypi/#{pkg}/#{@sherpa}/json"

    with {body, 0} <- System.cmd("curl", ["-sfL", "--retry", "3", url], stderr_to_stdout: true),
         {:ok, %{"urls" => files}} <- Jason.decode(body),
         %{} = f <-
           Enum.find(files, fn f ->
             String.contains?(f["filename"], "-#{tag}-") and String.contains?(f["filename"], plat)
           end) do
      {:ok, %{filename: f["filename"], url: f["url"], sha256: f["digests"]["sha256"]}}
    else
      nil -> {:error, "no wheel for #{tag} #{plat}"}
      _ -> {:error, "PyPI did not answer"}
    end
  end

  defp install_common(me, counter) do
    tmp = Path.join(dir(), "common.tmp")
    File.rm_rf!(tmp)
    File.mkdir_p!(tmp)

    result =
      Enum.reduce_while(@common, :ok, fn {name, url, sha, _}, :ok ->
        case fetch(me, counter, url, Path.join(tmp, name), sha, "models") do
          :ok -> {:cont, :ok}
          e -> {:halt, e}
        end
      end)

    with :ok <- result do
      File.write!(Path.join(tmp, ".ok"), "")
      File.rm_rf!(Path.join(dir(), "common"))
      File.rename!(tmp, Path.join(dir(), "common"))
      :ok
    end
  end

  defp install_model(me, counter, model) do
    m = @models[model]
    tar = Path.join(dir(), model <> ".tar.bz2")
    tmp = model_dir(model) <> ".tmp"
    File.rm_rf!(tmp)

    with :ok <- fetch(me, counter, m.url, tar, m.sha256, "model"),
         send(me, {:progress, :counters.get(counter, 1), "unpacking"}),
         :ok <- File.mkdir_p(tmp),
         {_, 0} <-
           System.cmd("tar", ["xjf", tar, "-C", tmp, "--strip-components=1", "--no-same-owner"],
             stderr_to_stdout: true
           ) do
      File.rm(tar)
      File.write!(Path.join(tmp, ".ok"), m.sha256)
      File.rm_rf!(model_dir(model))
      File.rename!(tmp, model_dir(model))
      :ok
    else
      {:error, _} = e ->
        File.rm(tar)
        e

      {out, _} ->
        File.rm(tar)
        {:error, "unpack failed: " <> String.slice(out, 0, 200)}
    end
  end

  # curl to `file`, progress every half second, then the SHA-256 check; a
  # file that does not match is deleted, never used.
  defp fetch(me, counter, url, file, sha, step) do
    File.rm(file)
    base = :counters.get(counter, 1)

    port =
      Port.open({:spawn_executable, System.find_executable("curl")}, [
        :binary,
        :exit_status,
        args: ["-sfL", "--retry", "3", "-o", file, url]
      ])

    with :ok <- watch(me, port, file, base, step) do
      size = File.stat!(file).size
      :counters.put(counter, 1, base + size)
      send(me, {:progress, base + size, step})

      case sha256(file) do
        ^sha ->
          :ok

        got ->
          File.rm(file)
          {:error, "integrity check failed for #{Path.basename(file)}: got sha256 #{got}"}
      end
    end
  end

  defp sha256(path) do
    path
    |> File.stream!(1_048_576)
    |> Enum.reduce(:crypto.hash_init(:sha256), &:crypto.hash_update(&2, &1))
    |> :crypto.hash_final()
    |> Base.encode16(case: :lower)
  end

  defp watch(me, port, file, base, step) do
    receive do
      {^port, {:exit_status, 0}} ->
        :ok

      {^port, {:exit_status, s}} ->
        {:error, "download failed (curl #{s}): #{Path.basename(file)}"}

      {^port, _} ->
        watch(me, port, file, base, step)
    after
      500 ->
        got =
          case File.stat(file) do
            {:ok, %{size: s}} -> s
            _ -> 0
          end

        send(me, {:progress, base + got, step})
        watch(me, port, file, base, step)
    end
  end
end
