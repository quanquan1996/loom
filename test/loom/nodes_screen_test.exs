defmodule Loom.NodesScreenTest do
  @moduledoc """
  Putting the remote screen on a device, with the test process standing in for
  its `loom-node daemon`.
  """
  # Not async: `Loom.Nodes` is the application's own.
  use LoomWeb.ChannelCase, async: false

  alias Loom.Nodes
  alias Loom.Nodes.Screen
  alias LoomWeb.NodeSocket

  @moduletag :tmp_dir

  setup %{tmp_dir: dir} do
    for f <- ~w(mac.sh windows.ps1 loom-win-screen.exe virtual-display-driver.zip),
        do: File.write!(Path.join(dir, f), f)

    app = ~c"LoomMacScreen.app/Contents/MacOS/loom-mac-screen"

    :ok =
      :erl_tar.create(Path.join(dir, "loom-mac-screen.tgz"), [{app, "program"}], [:compressed])

    Application.put_env(:loom, Screen, dir: dir)

    on_exit(fn ->
      Application.delete_env(:loom, Screen)
      for %{id: id} <- Nodes.list(), do: Nodes.delete(id)
    end)

    Phoenix.PubSub.subscribe(Loom.PubSub, Loom.Agent.lobby_topic())
    :ok
  end

  defp online(os, arch) do
    {:ok, node, code} = Nodes.create("dev#{System.unique_integer([:positive])}")
    {:ok, _node, token} = Nodes.redeem(code)
    {node, token, dial(token, os, arch)}
  end

  defp dial(token, os, arch) do
    {:ok, socket} = connect(NodeSocket, %{"token" => token})
    {:ok, _, socket} = subscribe_and_join(socket, "node", %{"os" => os, "arch" => arch})
    Process.unlink(socket.channel_pid)
    socket
  end

  defp exec(socket, out, code \\ 0) do
    assert_push "exec", %{"id" => id, "cmd" => cmd}, 2_000
    push(socket, "out", %{"id" => id, "stream" => "stdout", "data" => Base.encode64(out)})
    push(socket, "exit", %{"id" => id, "code" => code})
    cmd
  end

  defp written(socket) do
    assert_push "write", %{"id" => id, "path" => path, "final" => true}, 2_000
    push(socket, "written", %{"id" => id, "size" => 0})
    Path.basename(path)
  end

  defp check(id, socket, out) do
    task = Task.async(fn -> Screen.check(id) end)
    written(socket)
    cmd = exec(socket, out)
    {cmd, Task.await(task)}
  end

  defp screen(id), do: Enum.find(Nodes.list(), &(&1.id == id)).screen

  defp until(id, fun) do
    assert_receive {:node_summary, %{id: ^id, screen: %{} = s}}, 2_000
    if fun.(s), do: s, else: until(id, fun)
  end

  defp sha(s), do: :crypto.hash(:sha256, s) |> Base.encode16(case: :lower)

  test "a device without a program for it is not asked anything" do
    {node, _, _} = online("linux", "arm64")
    assert {:ok, %{screen: %{state: "unsupported"}}} = Screen.check(node.id)
    {android, _, _} = online("android", "arm64")
    assert {:ok, %{screen: %{state: "unsupported"}}} = Screen.check(android.id)
    assert {:error, _} = Screen.install(node.id)
    refute_push "exec", _
  end

  test "what is there" do
    {node, _, s} = online("darwin", "arm64")
    hash = sha("program")

    {cmd, {:ok, %{screen: found}}} =
      check(node.id, s, "hash=#{hash}\nmissing=screen control \nport=yes\n")

    assert cmd =~ "mac.sh\" check #{hash}"
    assert %{state: "ready", missing: ["screen", "control"]} = found
    assert {_, {:ok, %{screen: %{state: "outdated"}}}} = check(node.id, s, "hash=old\nport=yes\n")
    assert {_, {:ok, %{screen: %{state: "missing"}}}} = check(node.id, s, "hash=#{hash}\n")

    assert {_, {:ok, %{screen: %{state: "blocked", why: "macos"}}}} =
             check(node.id, s, "blocked=macos\n")
  end

  test "installed: sent, set up, connected again, the port set" do
    {node, token, s} = online("windows", "amd64")
    hash = sha("loom-win-screen.exe")
    assert {:ok, %{screen: %{step: "sending"}}} = Screen.install(node.id)
    assert {:error, _} = Screen.install(node.id)

    assert written(s) == "windows.ps1"
    assert exec(s, "") =~ "windows.ps1\" check"
    assert written(s) == "loom-win-screen.exe"
    assert written(s) == "virtual-display-driver.zip"
    ref = Process.monitor(s.channel_pid)
    assert exec(s, "changed=yes\r\n") =~ "windows.ps1\" install"
    assert_receive {:DOWN, ^ref, _, _, _}, 2_000
    assert screen(node.id).step == "connecting"

    s = dial(token, "windows", "amd64")
    assert written(s) == "windows.ps1"
    exec(s, "hash=#{hash}\r\nport=yes\r\n")
    assert %{state: "ready", error: nil} = until(node.id, &(&1.step == nil))
    assert %{forward_port: 5960} = Enum.find(Nodes.list(), &(&1.id == node.id))
  end

  test "a look still under way when an install begins does not hide its progress" do
    {node, _, s} = online("windows", "amd64")
    look = Task.async(fn -> Screen.check(node.id) end)
    assert_push "write", %{"id" => write}, 2_000
    {:ok, _} = Screen.install(node.id)
    push(s, "written", %{"id" => write, "size" => 0})
    # The install's own look is asked for by now, or soon.
    written(s)
    exec(s, "")
    exec(s, "")
    assert {:ok, %{screen: %{step: "sending"}}} = Task.await(look)
  end

  test "a failure says why, and can be tried again" do
    {node, _, s} = online("windows", "amd64")
    {:ok, _} = Screen.install(node.id)
    written(s)
    exec(s, "")
    written(s)
    written(s)
    exec(s, "no such luck", 1)
    assert %{state: "missing", error: "no such luck"} = until(node.id, &(&1.step == nil))
    assert {:ok, %{screen: %{step: "sending", error: nil}}} = Screen.install(node.id)
  end
end
