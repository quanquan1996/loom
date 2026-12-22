defmodule Loom.Nodes.Wake do
  @moduledoc """
  Waking a device that is asleep, for the Devices dialog's Wake button.

  How a machine is woken depends on the network it is on — a magic packet has
  to be sent from its own LAN, usually by another device there — so Loom only
  runs a command the user wrote for it. `~/.loom/wake.json` maps a device's
  name to a shell command, run on this host:

      {"HomePC": "loom-node exec Router -- etherwake -b -i br-lan AA:BB:CC:DD:EE:FF"}

  Read on every use, so an edit needs no restart. A device without an entry has
  no button. The command never comes from the browser. It only has to send the
  packet: that the device is awake shows when it connects.
  """
  require Logger

  @timeout_ms 30_000

  def path do
    dir = Application.get_env(:loom, Loom.Nodes, [])[:dir] || Loom.Agent.Store.home()
    Path.join(dir, "wake.json")
  end

  @doc "The command that wakes device `name`, or nil."
  def command(name) do
    with {:ok, body} <- File.read(path()),
         {:ok, %{} = commands} <- Jason.decode(body) do
      name = String.downcase(name)

      Enum.find_value(commands, fn {key, command} ->
        if is_binary(command) and String.downcase(key) == name, do: command
      end)
    else
      _ -> nil
    end
  end

  @doc "Run the device's wake command: `:ok` once it has exited with 0."
  def run(name, timeout \\ @timeout_ms) do
    case command(name) do
      nil -> {:error, "no wake command is set for #{name}"}
      command -> run_command(name, command, timeout)
    end
  end

  defp run_command(name, command, timeout) do
    task = Task.async(fn -> System.cmd("sh", ["-c", command], stderr_to_stdout: true) end)

    case Task.yield(task, timeout) || Task.shutdown(task, :brutal_kill) do
      {:ok, {_out, 0}} ->
        :ok

      {:ok, {out, code}} ->
        Logger.warning("Nodes: waking #{name} failed (exit #{code}): #{inspect(out)}")
        {:error, "the wake command failed (exit #{code})"}

      _ ->
        Logger.warning("Nodes: waking #{name} timed out")
        {:error, "the wake command did not finish"}
    end
  end
end
