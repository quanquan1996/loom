defmodule Loom.DeviceFiles do
  @moduledoc """
  What the user drops or pastes onto a device's screen in the browser, put on
  that device: a dropped file in its Downloads folder, under a name not taken
  there; a pasted picture on its clipboard, ready for the paste key.

  The browser sends the file here in parts (`LoomWeb.DeviceFilesController`),
  and once it is whole it goes on over the device's own line, the one the
  `loom-node` CLI uses (`LoomWeb.NodeChannel`): a short command to find the
  place, the file written there, and for a picture one more command that puts
  it on the clipboard. So the device needs nothing new — any `loom-node`
  already does all three.

  A device runs `/bin/sh` (macOS, Linux) or PowerShell (Windows); the
  commands are written for each. A file name reaches them base64-encoded, so
  no quote or character in it can break out of the command.
  """

  alias Loom.Nodes

  @chunk 256 * 1024
  @await_ms 10_000
  @exec_ms 30_000
  @write_ms 120_000

  # Where a pasted picture waits for the clipboard: loom-node's own corner.
  @clip "~/.local/state/loom-node/clipboard.png"

  @doc """
  Put the file at `source` (here) in the device's Downloads folder as `name`,
  or `name (1)` and so on when that is taken. `{:ok, path}` is where it went.
  """
  def save(id, name, source) do
    with {:ok, pid, os} <- reach(id),
         {:ok, path} <- exec(pid, free_path(os, clean(name))),
         path = String.trim(path),
         true <- path != "" || {:error, "the device found no Downloads folder"},
         :ok <- write(pid, path, source) do
      {:ok, path}
    end
  end

  @doc "Put the picture at `source` (a PNG, here) on the device's clipboard."
  def clipboard(id, source) do
    with {:ok, pid, os} <- reach(id),
         :ok <- write(pid, @clip, source),
         {:ok, _} <- exec(pid, set_clipboard(os)) do
      :ok
    end
  end

  # ── The device ──────────────────────────────────────────────────────────

  defp reach(id) do
    case Enum.find(Nodes.list(), &(&1.id == id)) do
      nil ->
        {:error, :unknown}

      node ->
        case Nodes.await(node.name, @await_ms) do
          {:ok, pid} -> {:ok, pid, os(node.os)}
          {:offline, _} -> {:error, "#{node.name} is offline"}
          :unknown -> {:error, :unknown}
        end
    end
  end

  defp os("windows" <> _), do: :windows
  defp os("darwin" <> _), do: :mac
  defp os(_), do: :unix

  defp exec(pid, cmd) do
    id = request_id()
    ref = Process.monitor(pid)
    send(pid, {:node_send, self(), id, "exec", %{"cmd" => cmd, "timeout" => div(@exec_ms, 1000)}})
    collect(pid, ref, id, [], [])
  end

  defp collect(pid, ref, id, out, err) do
    receive do
      {:node_reply, ^id, "out", %{"stream" => "stdout", "data" => data}} ->
        collect(pid, ref, id, [out | Base.decode64!(data)], err)

      {:node_reply, ^id, "out", %{"data" => data}} ->
        collect(pid, ref, id, out, [err | Base.decode64!(data)])

      {:node_reply, ^id, "exit", %{"code" => 0}} ->
        Process.demonitor(ref, [:flush])
        {:ok, IO.iodata_to_binary(out)}

      {:node_reply, ^id, "exit", %{"code" => code}} ->
        Process.demonitor(ref, [:flush])
        said = err |> IO.iodata_to_binary() |> String.trim() |> String.slice(0, 300)
        {:error, if(said == "", do: "the device's command failed (#{code})", else: said)}

      {:node_reply, ^id, "error", payload} ->
        Process.demonitor(ref, [:flush])
        {:error, payload["message"] || "the device refused"}

      {:DOWN, ^ref, :process, _, _} ->
        {:error, "the device disconnected"}
    after
      @exec_ms + 5_000 ->
        Process.demonitor(ref, [:flush])
        send(pid, {:node_cancel, id})
        {:error, "the device did not answer"}
    end
  end

  defp write(pid, path, source) do
    id = request_id()
    ref = Process.monitor(pid)
    {:ok, io} = File.open(source, [:read, :binary])

    try do
      parts(pid, id, path, io, IO.binread(io, @chunk))
    after
      File.close(io)
    end

    receive do
      {:node_reply, ^id, "written", _} ->
        Process.demonitor(ref, [:flush])
        :ok

      {:node_reply, ^id, "error", payload} ->
        Process.demonitor(ref, [:flush])
        {:error, payload["message"] || "the device could not write the file"}

      {:DOWN, ^ref, :process, _, _} ->
        {:error, "the device disconnected"}
    after
      @write_ms ->
        Process.demonitor(ref, [:flush])
        send(pid, {:node_cancel, id})
        {:error, "the device did not confirm the file"}
    end
  end

  # The device takes a write as parts in order, the last one marked final.
  defp parts(pid, id, path, io, data) do
    data = if is_binary(data), do: data, else: ""
    next = IO.binread(io, @chunk)
    final = not is_binary(next)
    payload = %{"path" => path, "data" => Base.encode64(data), "final" => final}
    send(pid, {:node_send, self(), id, "write", payload})
    unless final, do: parts(pid, id, path, io, next)
  end

  defp request_id, do: Base.url_encode64(:crypto.strong_rand_bytes(9), padding: false)

  # ── Names ───────────────────────────────────────────────────────────────

  @doc """
  A file name safe on every system: no folders, nothing Windows refuses, not
  too long. What it was called stays recognisable.
  """
  def clean(name) do
    base = name |> to_string() |> String.split(["/", "\\"]) |> List.last()

    cleaned =
      base
      |> String.replace(~r/[\x00-\x1f\x7f<>:"|?*]/u, "_")
      |> String.trim()
      |> String.trim_trailing(".")
      |> cap(200)

    if cleaned in ["", ".", ".."], do: "file", else: cleaned
  end

  # By bytes, keeping the extension and whole characters.
  defp cap(name, max) when byte_size(name) <= max, do: name

  defp cap(name, max) do
    ext = Path.extname(name)
    ext = if byte_size(ext) > 20, do: "", else: ext
    stem = String.slice(name, 0, String.length(name) - String.length(ext))
    keep(stem, max - byte_size(ext)) <> ext
  end

  defp keep(stem, room) do
    stem
    |> String.graphemes()
    |> Enum.reduce_while("", fn g, acc ->
      if byte_size(acc) + byte_size(g) > room, do: {:halt, acc}, else: {:cont, acc <> g}
    end)
  end

  defp split(name) do
    ext = Path.extname(name)
    if ext == name or ext == "", do: {name, ""}, else: {String.trim_trailing(name, ext), ext}
  end

  # ── Commands ────────────────────────────────────────────────────────────

  @doc false
  def free_path(:windows, name) do
    {stem, ext} = split(name)

    """
    [Console]::OutputEncoding = [Text.Encoding]::UTF8
    function b($s) { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($s)) }
    $d = $null
    try { $d = (New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path } catch {}
    if (-not $d) { $d = Join-Path $env:USERPROFILE 'Downloads' }
    [void](New-Item -ItemType Directory -Force -Path $d)
    $stem = b '#{Base.encode64(stem)}'; $ext = b '#{Base.encode64(ext)}'
    $p = Join-Path $d ($stem + $ext); $i = 1
    while (Test-Path -LiteralPath $p) { $p = Join-Path $d ("$stem ($i)$ext"); $i++ }
    [Console]::Out.Write($p)
    """
  end

  def free_path(_unix, name) do
    {stem, ext} = split(name)

    """
    d="$HOME/Downloads"
    if command -v xdg-user-dir >/dev/null 2>&1; then x=$(xdg-user-dir DOWNLOAD 2>/dev/null); [ -n "$x" ] && [ "$x" != "$HOME" ] && d="$x"; fi
    mkdir -p "$d" || exit 1
    stem=$(printf %s '#{Base.encode64(stem)}' | base64 --decode); ext=$(printf %s '#{Base.encode64(ext)}' | base64 --decode)
    p="$d/$stem$ext"; i=1
    while [ -e "$p" ]; do p="$d/$stem ($i)$ext"; i=$((i+1)); done
    printf %s "$p"
    """
  end

  @doc false
  def set_clipboard(:windows) do
    # As a bitmap for most programs, and as PNG too for those that read it
    # (it keeps transparency). Copied, so it stays after this exits.
    """
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $f = Join-Path $env:USERPROFILE '.local\\state\\loom-node\\clipboard.png'
    $bytes = [IO.File]::ReadAllBytes($f)
    $img = [Drawing.Image]::FromStream((New-Object IO.MemoryStream(, $bytes)))
    $o = New-Object Windows.Forms.DataObject
    $o.SetImage($img)
    $o.SetData('PNG', (New-Object IO.MemoryStream(, $bytes)))
    [Windows.Forms.Clipboard]::SetDataObject($o, $true)
    """
  end

  def set_clipboard(:mac) do
    ~S|osascript -e "set the clipboard to (read (POSIX file \"$HOME/.local/state/loom-node/clipboard.png\") as «class PNGf»)"|
  end

  def set_clipboard(:unix) do
    """
    f="$HOME/.local/state/loom-node/clipboard.png"
    if command -v wl-copy >/dev/null 2>&1 && [ -n "$WAYLAND_DISPLAY" ]; then wl-copy --type image/png < "$f"
    elif command -v xclip >/dev/null 2>&1; then xclip -selection clipboard -t image/png -i "$f"
    else echo "no clipboard tool here (wl-copy or xclip)" >&2; exit 1; fi
    """
  end
end
