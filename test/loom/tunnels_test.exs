defmodule Loom.TunnelsTest do
  @moduledoc """
  Saved P2P tunnels, with the test process standing in for both devices'
  `loom-node daemon`: what loom runs on each, in which order, and how a
  tunnel ends.
  """
  # Not async: `Loom.Nodes` and `Loom.Tunnels` are the application's own.
  use LoomWeb.ChannelCase, async: false

  alias Loom.{Nodes, Tunnels}
  alias LoomWeb.NodeSocket

  setup do
    on_exit(fn ->
      for %{id: id} <- Tunnels.list(), do: Tunnels.delete(id)
      for %{id: id} <- Nodes.list(), do: Nodes.delete(id)
    end)

    Phoenix.PubSub.subscribe(Loom.PubSub, "tunnels")
    :ok
  end

  defp online(os \\ "darwin") do
    {:ok, node, code} = Nodes.create("dev#{System.unique_integer([:positive])}")
    {:ok, _node, token} = Nodes.redeem(code)
    {:ok, socket} = connect(NodeSocket, %{"token" => token})
    {:ok, _reply, socket} = subscribe_and_join(socket, "node", %{"os" => os, "arch" => "arm64"})
    {node, socket}
  end

  defp tunnel(from, to) do
    {:ok, t} =
      Tunnels.create(%{
        "name" => "",
        "from" => from.id,
        "from_port" => 5901,
        "to" => to.id,
        "to_port" => 5900
      })

    t
  end

  # The next exec pushed to this device: its command, answered with `out`.
  defp exec(socket, out, code \\ 0) do
    assert_push "exec", %{"id" => id, "cmd" => cmd}, 2_000

    if out != "",
      do: push(socket, "out", %{"id" => id, "stream" => "stdout", "data" => Base.encode64(out)})

    push(socket, "exit", %{"id" => id, "code" => code})
    cmd
  end

  defp written(socket) do
    assert_push "write", %{"id" => id, "path" => path, "data" => data, "final" => true}, 2_000
    push(socket, "written", %{"id" => id, "size" => 0})
    {path, Base.decode64!(data)}
  end

  test "a tunnel is saved with a default name, and checked" do
    {a, _} = online()
    {b, _} = online()
    t = tunnel(a, b)
    assert t.name == "#{a.name} → #{b.name}"
    assert [%{id: id, on: false, from_name: _, to_port: 5900}] = Tunnels.list()
    assert id == t.id
    assert File.read!(Tunnels.path()) =~ t.id

    assert {:error, _} =
             Tunnels.create(%{"from" => a.id, "to" => a.id, "from_port" => 1, "to_port" => 1})

    assert {:error, _} =
             Tunnels.create(%{"from" => a.id, "to" => b.id, "from_port" => 0, "to_port" => 1})

    {c, _} = online("android")

    assert {:error, _} =
             Tunnels.create(%{"from" => a.id, "to" => c.id, "from_port" => 1, "to_port" => 1})
  end

  test "switched on: offer on one device, answer on the other, then watched; off stops both" do
    {a, sa} = online()
    {b, sb} = online()
    t = tunnel(a, b)
    :ok = Tunnels.switch(t.id, true)
    assert [%{on: true, state: "starting", until: until}] = Tunnels.list()
    assert (until - System.os_time(:second)) in 3590..3600

    assert exec(sa, "dev\n") =~ "loom-p2p\" version"
    assert exec(sb, "dev\n") =~ "loom-p2p\" version"
    cmd = exec(sa, ~s({"type":"offer","sdp":"o"}))
    assert cmd =~ "offer -id #{t.id} -port 5901 -until #{until}"

    {path, data} = written(sb)
    assert path == "~/.local/state/loom-node/p2p/#{t.id}/offer.sdp"
    assert data == ~s({"type":"offer","sdp":"o"})
    assert exec(sb, ~s({"type":"answer","sdp":"a"})) =~ "answer -id #{t.id} -port 5900"
    assert {_, ~s({"type":"answer","sdp":"a"})} = written(sa)

    assert exec(
             sa,
             ~s({"state":"connected","local":"1.2.3.4:5 srflx","remote":"5.6.7.8:9 srflx","conns":1})
           ) =~
             "status -id #{t.id}"

    assert_receive {:tunnels, [%{state: "connected", remote: "5.6.7.8:9 srflx"}]}, 2_000

    :ok = Tunnels.switch(t.id, false)
    assert [%{on: false}] = Tunnels.list()
    assert exec(sa, "stopped") =~ "stop -id #{t.id}"
    assert exec(sb, "stopped") =~ "stop -id #{t.id}"
  end

  test "a device that refuses switches it off, saying why" do
    {a, sa} = online()
    {b, sb} = online()
    t = tunnel(a, b)
    :ok = Tunnels.switch(t.id, true)
    exec(sa, "dev")
    exec(sb, "dev")
    exec(sa, ~s({"type":"offer","sdp":"o"}))
    written(sb)
    assert_push "exec", %{"id" => id}, 2_000
    msg = "loom-p2p: port 5900 is not forwarded on this device"
    push(sb, "out", %{"id" => id, "stream" => "stderr", "data" => Base.encode64(msg)})
    push(sb, "exit", %{"id" => id, "code" => 1})

    assert_receive {:tunnels, [%{on: false, state: "failed", error: error}]}, 2_000
    assert error == "#{b.name}: port 5900 is not forwarded on this device"
  end

  test "an offline device fails at once" do
    {a, _} = online()
    {b, sb} = online()
    t = tunnel(a, b)
    Process.unlink(sb.channel_pid)
    ref = Process.monitor(sb.channel_pid)
    close(sb)
    assert_receive {:DOWN, ^ref, _, _, _}
    Process.sleep(50)
    :ok = Tunnels.switch(t.id, true)
    assert_receive {:tunnels, [%{on: false, state: "failed", error: error}]}, 2_000
    assert error =~ "offline"
  end
end
