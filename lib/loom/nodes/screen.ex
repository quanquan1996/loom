defmodule Loom.Nodes.Screen do
  @moduledoc """
  The program that shows a device's screen in the Screen pane: whether a device
  has it, and putting it there, for the Devices dialog's Install button.

  Each system has its own program, all listening on the device's
  `127.0.0.1:5960` and speaking the same protocol: loom-mac-screen (Apple
  silicon, macOS 14), loom-win-screen (64-bit, with loom-node running as
  administrator) and loom-android-screen (rooted only). They are built from
  sources of their own, not here: rel/deploy.sh takes what is in
  `~/.loom/screen/` into `priv/screen/`, next to the scripts that set them up.
  A loom without them just has no button.

      loom-mac-screen.tgz          LoomMacScreen.app, signed; the signature is
                                   what macOS ties its permissions to
      loom-win-screen.exe
      virtual-display-driver.zip   for a phone's desktop on Windows
      loom-android-screen
      scrcpy-server.jar

  Everything goes through the requests any device answers, write and exec, so
  loom-node itself need not know. Installing also adds 5960 to the ports the
  device lets loom forward to (`forward_ports` in its config), which it reads
  when it connects: it is made to connect again.

  What is found, and how far an install has come, is the device's `screen` in
  `Loom.Nodes`, in memory: `%{state:, step:, error:, missing:}`.

    - `state`   : "unsupported" (nothing to install there), "blocked" (`why`:
      "admin", "macos"), "missing", "outdated" or "ready"
    - `step`    : "sending", "installing", "connecting" while at it, else nil
    - `missing` : what the user still has to allow on the Mac itself: "screen",
      "control"
  """
  require Logger

  alias Loom.Nodes
  alias Loom.Tunnels.Device

  @port 5960
  @dir "~/.local/state/loom-node/screen"
  @blank %{state: nil, why: nil, step: nil, error: nil, missing: []}

  @kits %{
    {"darwin", "arm64"} => %{
      script: "mac.sh",
      program: "loom-mac-screen.tgz",
      files: ["loom-mac-screen.tgz"]
    },
    {"windows", "amd64"} => %{
      script: "windows.ps1",
      program: "loom-win-screen.exe",
      files: ["loom-win-screen.exe", "virtual-display-driver.zip"]
    },
    {"android", "arm64"} => %{
      script: "android.sh",
      program: "loom-android-screen",
      files: ["loom-android-screen", "scrcpy-server.jar"]
    }
  }

  @doc "Look at the device now: `{:ok, summary}` with its `screen`, or `{:error, reason}`."
  def check(id) do
    with {:ok, node} <- online(id) do
      cond do
        busy?(node) ->
          {:ok, node}

        kit = kit(node) ->
          with {:ok, screen} <- look(node, kit),
               {:error, _installing} <- Nodes.put_idle_screen(id, screen),
               do: online(id)

        true ->
          Nodes.put_screen(id, %{@blank | state: "unsupported"})
      end
    end
  end

  @doc """
  Install it, or a newer one over it, in a task of its own; what happens
  arrives as the device's `screen`.
  """
  def install(id) do
    with {:ok, node} <- online(id),
         %{} = kit <- kit(node) || {:error, "there is no remote screen for this system"},
         {:ok, node} <-
           Nodes.put_idle_screen(id, %{(node.screen || @blank) | step: "sending", error: nil}) do
      {:ok, _} =
        Task.Supervisor.start_child(Loom.Agent.TaskSupervisor, fn -> run(node, kit) end)

      {:ok, node}
    end
  end

  defp run(node, kit) do
    result =
      try do
        put(node, kit)
      rescue
        e -> {:error, Exception.message(e)}
      catch
        kind, reason -> {:error, "#{kind}: #{inspect(reason)}"}
      end

    case result do
      {:ok, screen} ->
        Logger.info("Nodes: the remote screen is on #{node.name}")
        Nodes.put_screen(node.id, screen)

      {:error, reason} ->
        Logger.warning("Nodes: no remote screen on #{node.name}: #{reason}")
        state = (node.screen || @blank).state || "missing"
        Nodes.put_screen(node.id, %{@blank | state: state, error: reason})
    end
  end

  defp put(node, kit) do
    with {:ok, before} <- look(node, kit),
         :ok <-
           if(before.state == "blocked",
             do: {:error, "this device cannot have it yet"},
             else: :ok
           ),
         :ok <- send_files(node, kit.files),
         :ok <- step(node, "installing"),
         {:ok, said} <- script(node, kit, "install", 180),
         :ok <- reconnect(node, said),
         {:ok, _} <- Nodes.set_forward_port(node.id, @port),
         {:ok, screen} <- look(node, kit),
         :ok <-
           if(screen.state == "ready",
             do: :ok,
             else: {:error, "it was installed, but is not there"}
           ),
         {:ok, screen} <- ask(node, kit, screen) do
      {:ok,
       %{
         screen
         | error: said["driver"] && "the phone's desktop has no display: #{said["driver"]}"
       }}
    end
  end

  defp send_files(node, files) do
    Enum.reduce_while(files, :ok, fn file, :ok ->
      case Device.write(node, "#{@dir}/#{file}", File.read!(path(file))) do
        :ok -> {:cont, :ok}
        error -> {:halt, error}
      end
    end)
  end

  # It reads its ports when it connects.
  defp reconnect(node, %{"changed" => "yes"}) do
    step(node, "connecting")
    :ok = Nodes.reconnect(node.id)

    case Nodes.await(node.name, 60_000) do
      {:ok, _pid} -> :ok
      _ -> {:error, "the device did not come back within a minute"}
    end
  end

  defp reconnect(_node, _said), do: :ok

  # macOS puts its questions up on the Mac itself.
  defp ask(node, kit, %{missing: [_ | _]} = screen) do
    with {:ok, said} <- script(node, kit, "ask", 30),
         do: {:ok, %{screen | missing: words(said["missing"])}}
  end

  defp ask(_node, _kit, screen), do: {:ok, screen}

  defp look(node, kit) do
    want = hash(kit.program)

    with :ok <- Device.write(node, "#{@dir}/#{kit.script}", File.read!(path(kit.script))),
         {:ok, said} <- script(node, kit, "check #{want}", 40) do
      state =
        cond do
          said["unsupported"] -> "unsupported"
          said["blocked"] -> "blocked"
          said["hash"] == nil or said["port"] == nil -> "missing"
          said["hash"] != want -> "outdated"
          true -> "ready"
        end

      {:ok, %{@blank | state: state, why: said["blocked"], missing: words(said["missing"])}}
    end
  end

  # What the script says, as a map; `{:error, message}` if it fails.
  defp script(node, kit, args, timeout) do
    case Device.exec(node, command(kit.script, args), timeout) do
      {:ok, 0, out, _err} ->
        {:ok,
         for line <- String.split(out, ["\r\n", "\n"]),
             [key, value] <- [String.split(line, "=", parts: 2)],
             into: %{} do
           {key, value}
         end}

      {:ok, code, out, err} ->
        said = String.trim(err <> "\n" <> out)

        {:error,
         if(said == "",
           do: "the device's script failed (exit #{code})",
           else: String.slice(said, 0, 400)
         )}

      error ->
        error
    end
  end

  # Quoted for whatever shell the device's commands run in.
  defp command("windows.ps1", args) do
    [verb | _] = String.split(args)

    ~s(powershell -NoProfile -ExecutionPolicy Bypass -File "$HOME\\.local\\state\\loom-node\\screen\\windows.ps1" #{verb})
  end

  defp command(script, args), do: ~s(sh "$HOME/.local/state/loom-node/screen/#{script}" #{args})

  defp words(nil), do: []
  defp words(s), do: String.split(s)

  defp step(node, step) do
    {:ok, _} = Nodes.put_screen(node.id, %{(node.screen || @blank) | step: step, error: nil})
    :ok
  end

  defp busy?(node), do: node.screen != nil and node.screen.step != nil

  defp online(id) do
    case Enum.find(Nodes.list(), &(&1.id == id)) do
      nil -> {:error, :not_found}
      %{online: false} = node -> {:error, "#{node.name} is offline"}
      node -> {:ok, node}
    end
  end

  # What this device takes, if this loom has all of it.
  defp kit(node) do
    kit = @kits[{node.os, node.arch}]
    if kit && Enum.all?(kit.files, &File.regular?(path(&1))), do: kit
  end

  defp path(file), do: Path.join(dir(), file)

  defp dir,
    do:
      Application.get_env(:loom, __MODULE__, [])[:dir] ||
        Application.app_dir(:loom, "priv/screen")

  # The program's own, as the device's script takes it: out of its archive.
  defp hash(file) do
    data = File.read!(path(file))

    data =
      if String.ends_with?(file, ".tgz") do
        {:ok, files} = :erl_tar.extract({:binary, data}, [:compressed, :memory])

        Enum.find_value(files, fn {name, body} ->
          List.to_string(name) =~ ~r{/MacOS/[^/]+$} && body
        end)
      else
        data
      end

    :crypto.hash(:sha256, data) |> Base.encode16(case: :lower)
  end
end
