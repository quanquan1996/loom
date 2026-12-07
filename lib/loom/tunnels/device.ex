defmodule Loom.Tunnels.Device do
  @moduledoc """
  What `Loom.Tunnels` does on a device, through the same channel requests the
  `loom-node` CLI makes (`LoomWeb.NodeController`): run a command, write a
  file. Called from a task, which receives the device's answers.

  The tunnel's program, `loom-p2p` (`node/cmd/loom-p2p`), is copied to
  `~/.local/state/loom-node/p2p/` on first use and again whenever loom carries
  a newer build — so loom-node itself never has to change.
  """

  alias Loom.Nodes

  @dir "~/.local/state/loom-node/p2p"
  @chunk 256 * 1024

  @doc "The helper's command line on this device, for `args` (simple tokens only)."
  def helper_cmd(%{os: "windows"}, args),
    do: ~s(& "$HOME\\.local\\state\\loom-node\\p2p\\loom-p2p.exe" #{args})

  def helper_cmd(_node, args), do: ~s("$HOME/.local/state/loom-node/p2p/loom-p2p" #{args})

  @doc "Where a tunnel keeps its files, as loom-node write takes a path."
  def tunnel_path(id, file), do: "#{@dir}/#{id}/#{file}"

  @doc "Copy the helper over unless the device already runs this build. `:ok` or `{:error, msg}`."
  def ensure_helper(node) do
    want = expected_version()

    case exec(node, helper_cmd(node, "version"), 20) do
      # No version file: a build without the helpers (dev, tests); a copy
      # that runs will do.
      {:ok, 0, out, _} ->
        if want == nil or String.trim(out) == want, do: :ok, else: install(node)

      _ ->
        install(node)
    end
  end

  defp install(node) do
    target = "#{node.os}-#{node.arch}"
    bin = Application.app_dir(:loom, "priv/node/loom-p2p-#{target}")
    exe = if node.os == "windows", do: "loom-p2p.exe", else: "loom-p2p"

    with {:ok, data} <- File.read(bin) |> or_error("loom has no loom-p2p build for #{target}"),
         :ok <- write(node, "#{@dir}/#{exe}", data),
         :ok <- prepare(node) do
      case exec(node, helper_cmd(node, "version"), 20) do
        {:ok, 0, _, _} ->
          :ok

        {:ok, _, out, err} ->
          {:error, "loom-p2p does not run on #{node.name}: " <> String.trim(err <> out)}

        error ->
          error
      end
    end
  end

  # Executable, and out of macOS quarantine.
  defp prepare(%{os: "windows"}), do: :ok

  defp prepare(node) do
    cmd =
      ~s(chmod +x "$HOME/.local/state/loom-node/p2p/loom-p2p"; xattr -c "$HOME/.local/state/loom-node/p2p/loom-p2p" 2>/dev/null; true)

    case exec(node, cmd, 20) do
      {:ok, _, _, _} -> :ok
      error -> error
    end
  end

  defp expected_version do
    case File.read(Application.app_dir(:loom, "priv/node/loom-p2p.version")) do
      {:ok, v} -> String.trim(v)
      _ -> nil
    end
  end

  defp or_error({:ok, _} = ok, _), do: ok
  defp or_error(_, msg), do: {:error, msg}

  @doc "Run `cmd` on the device: `{:ok, code, stdout, stderr}` or `{:error, msg}`."
  def exec(node, cmd, timeout_s) do
    with {:ok, pid} <- channel(node) do
      id = request_id()
      ref = Process.monitor(pid)

      send(
        pid,
        {:node_send, self(), id, "exec",
         %{"cmd" => cmd, "cwd" => nil, "timeout" => timeout_s, "session" => nil}}
      )

      collect(pid, ref, id, [], [], timeout_s * 1000 + 15_000)
    end
  end

  defp collect(pid, ref, id, out, err, wait) do
    receive do
      {:node_reply, ^id, "out", %{"stream" => s, "data" => d}} ->
        data = Base.decode64!(d)

        if s == "stderr",
          do: collect(pid, ref, id, out, [err | data], wait),
          else: collect(pid, ref, id, [out | data], err, wait)

      {:node_reply, ^id, "exit", %{"code" => code}} ->
        Process.demonitor(ref, [:flush])
        {:ok, code, IO.iodata_to_binary(out), IO.iodata_to_binary(err)}

      {:node_reply, ^id, "error", %{"message" => m}} ->
        Process.demonitor(ref, [:flush])
        {:error, m}

      {:DOWN, ^ref, :process, _, _} ->
        {:error, "#{node_lost()}"}
    after
      wait ->
        Process.demonitor(ref, [:flush])
        send(pid, {:node_cancel, id})
        {:error, "the device stopped answering"}
    end
  end

  @doc "Write `data` to `path` on the device. `:ok` or `{:error, msg}`."
  def write(node, path, data) do
    with {:ok, pid} <- channel(node) do
      id = request_id()
      ref = Process.monitor(pid)
      chunks = chunks(data)
      last = length(chunks) - 1

      chunks
      |> Enum.with_index()
      |> Enum.each(fn {c, i} ->
        send(
          pid,
          {:node_send, self(), id, "write",
           %{"path" => path, "data" => Base.encode64(c), "final" => i == last}}
        )
      end)

      receive do
        {:node_reply, ^id, "written", _} ->
          Process.demonitor(ref, [:flush])
          :ok

        {:node_reply, ^id, "error", %{"message" => m}} ->
          Process.demonitor(ref, [:flush])
          {:error, m}

        {:DOWN, ^ref, :process, _, _} ->
          {:error, node_lost()}
      after
        :timer.minutes(10) ->
          Process.demonitor(ref, [:flush])
          send(pid, {:node_cancel, id})
          {:error, "the device did not confirm the write"}
      end
    end
  end

  defp chunks(<<>>), do: [<<>>]
  defp chunks(data) when byte_size(data) <= @chunk, do: [data]

  defp chunks(data) do
    <<c::binary-size(@chunk), rest::binary>> = data
    [c | chunks(rest)]
  end

  defp channel(node) do
    case Nodes.lookup(node.name) do
      {:ok, pid} -> {:ok, pid}
      {:offline, _} -> {:error, "#{node.name} is offline"}
      :unknown -> {:error, "#{node.name} is no longer a device"}
    end
  end

  defp node_lost, do: "the device disconnected"

  defp request_id, do: "tn_" <> Base.url_encode64(:crypto.strong_rand_bytes(9), padding: false)
end
