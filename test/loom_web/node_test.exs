defmodule LoomWeb.NodeTest do
  @moduledoc """
  A device end to end, with the test process standing in for `loom-node
  daemon`: registering and installing it, the CLI's routes relaying through its
  channel, and what the CLI sees when the device goes away mid-request.
  """
  # Not async: `Loom.Nodes` is the application's one registry.
  use LoomWeb.ChannelCase, async: false

  import Plug.Conn, only: [put_req_header: 3]
  import Phoenix.ConnTest, except: [connect: 2, connect: 3]

  alias Loom.Nodes
  alias LoomWeb.NodeSocket

  setup do
    on_exit(fn -> for %{id: id} <- Nodes.list(), do: Nodes.delete(id) end)
    :ok
  end

  defp register(name \\ "dev#{System.unique_integer([:positive])}") do
    {:ok, node, code} = Nodes.create(name)
    {:ok, _node, token} = Nodes.redeem(code)
    {node, token}
  end

  defp online do
    {node, token} = register()
    {:ok, socket} = connect(NodeSocket, %{"token" => token})
    {:ok, _reply, socket} = subscribe_and_join(socket, "node", %{"os" => "darwin"})
    {node, socket}
  end

  defp cli(conn \\ build_conn()), do: put_req_header(conn, "x-loom-key", Nodes.cli_key())

  defp events(conn) do
    conn.resp_body |> String.split("\n", trim: true) |> Enum.map(&Jason.decode!/1)
  end

  describe "registering" do
    test "an install code is good once, and mints the token" do
      {:ok, node, code} = Nodes.create("mac")
      refute node.online

      assert {:ok, _node, "ln_" <> _ = token} = Nodes.redeem(code)
      assert {:ok, id} = Nodes.authenticate(token)
      assert id == node.id
      assert {:error, :invalid_code} = Nodes.redeem(code)
    end

    test "too many wrong codes void the live ones" do
      # Its own registry: misses from the other tests would count otherwise.
      dir = Path.join(System.tmp_dir!(), "nodes-miss-#{System.unique_integer([:positive])}")
      File.mkdir_p!(dir)
      on_exit(fn -> File.rm_rf!(dir) end)

      s =
        start_supervised!(
          {Nodes,
           name: :nodes_miss,
           path: Path.join(dir, "nodes.json"),
           cli_path: Path.join(dir, "cli.json")}
        )

      {:ok, _node, code} = Nodes.create("guessed", nil, s)
      wrong = if code == "000000", do: "000001", else: "000000"
      for _ <- 1..19, do: assert({:error, :invalid_code} = Nodes.redeem(wrong, s))
      assert Nodes.valid_code?(code, s)
      # The 20th miss (here through the APK check, which counts too) voids it.
      refute Nodes.valid_code?(wrong, s)
      assert {:error, :invalid_code} = Nodes.redeem(code, s)
    end

    test "reinstalling replaces the token" do
      {node, old} = register()
      {:ok, code} = Nodes.install_code(node.id)
      {:ok, _node, new} = Nodes.redeem(code)

      assert :error = Nodes.authenticate(old)
      assert {:ok, _} = Nodes.authenticate(new)
    end

    test "names are checked and unique regardless of case" do
      {:ok, _node, _code} = Nodes.create("Mac")
      assert {:error, _} = Nodes.create("mac")
      assert {:error, _} = Nodes.create("has space")
      assert {:error, _} = Nodes.create("")

      {:ok, other, _} = Nodes.create("wsl")
      assert {:error, _} = Nodes.rename(other.id, "MAC")
      assert {:ok, %{name: "box"}} = Nodes.rename(other.id, "box")
    end

    test "an icon is one of the known marks, set at creation and kept" do
      {:ok, node, _code} = Nodes.create("dog", "bot")
      assert node.icon == "bot"
      assert {:error, _} = Nodes.create("toaster", "toaster")
      assert {:ok, %{icon: "bot"}} = Nodes.rename(node.id, "dog2")
    end

    test "a removed device too old to uninstall itself is refused, then for good" do
      {node, token} = register()
      :ok = Nodes.delete(node.id)
      {:ok, socket} = connect(NodeSocket, %{"token" => token})
      assert {:error, _} = subscribe_and_join(socket, "node", %{"os" => "darwin"})
      assert :error = connect(NodeSocket, %{"token" => token})
    end

    test "a removed device is told to uninstall, when online and when it comes back" do
      {node, token} = register()
      {:ok, socket} = connect(NodeSocket, %{"token" => token})
      {:ok, _, channel} = subscribe_and_join(socket, "node", %{"uninstall" => "1"})
      Process.unlink(channel.channel_pid)
      ref = Process.monitor(channel.channel_pid)

      :ok = Nodes.delete(node.id)
      assert_receive {:DOWN, ^ref, _, _, _}
      assert [] = for(%{id: id} <- Nodes.list(), id == node.id, do: id)

      # It redials with the same token, and is let in only to hear this.
      {:ok, socket} = connect(NodeSocket, %{"token" => token})
      {:ok, %{name: name}, channel} = subscribe_and_join(socket, "node", %{"uninstall" => "1"})
      assert name == node.name
      assert_push "uninstall", %{"id" => "uninstall"}
      assert :unknown = Nodes.lookup(node.name)

      Process.unlink(channel.channel_pid)
      ref = Process.monitor(channel.channel_pid)
      push(channel, "uninstalled", %{"id" => "uninstall"})
      assert_receive {:DOWN, ^ref, _, _, _}
      assert :error = connect(NodeSocket, %{"token" => token})
    end

    test "the install script carries a fresh token and works once" do
      {:ok, _node, code} = Nodes.create("box#{System.unique_integer([:positive])}")

      conn =
        build_conn()
        |> put_req_header("x-forwarded-proto", "https")
        |> Map.put(:host, "loom.example")
        |> get("/node/install/#{code}")

      assert conn.status == 200
      assert conn.resp_body =~ "URL='https://loom.example'"
      [_, token] = Regex.run(~r/TOKEN='([^']+)'/, conn.resp_body)
      assert {:ok, _} = Nodes.authenticate(token)

      assert get(build_conn(), "/node/install/#{code}").status == 404
    end

    test "the PowerShell install script redeems the same code, once" do
      {:ok, _node, code} = Nodes.create("pc#{System.unique_integer([:positive])}")

      conn =
        build_conn()
        |> put_req_header("x-forwarded-proto", "http")
        |> put_req_header("cloudfront-forwarded-proto", "https")
        |> Map.put(:host, "loom.example")
        |> get("/node/install/#{code}/ps1")

      assert conn.status == 200
      assert conn.resp_body =~ "$URL = 'https://loom.example'"
      assert conn.resp_body =~ "/node/download/windows-$arch"
      [_, token] = Regex.run(~r/\$TOKEN = '([^']+)'/, conn.resp_body)
      assert {:ok, _} = Nodes.authenticate(token)

      assert get(build_conn(), "/node/install/#{code}").status == 404
      assert get(build_conn(), "/node/install/#{code}/ps1").resp_body =~ "Write-Error"
    end

    test "with LOOM_NODE_PROFILE, both scripts install that profile's own binary" do
      Application.put_env(:loom, :node_profile, "wife")
      on_exit(fn -> Application.delete_env(:loom, :node_profile) end)

      {:ok, _node, code} = Nodes.create("pc#{System.unique_integer([:positive])}")
      sh = get(build_conn(), "/node/install/#{code}").resp_body
      assert sh =~ ~s(mv "$tmp" "$bin/loom-node-wife")
      assert sh =~ ~s(--shell "${SHELL:-/bin/sh}" --profile wife)

      {:ok, _node, code} = Nodes.create("pc#{System.unique_integer([:positive])}")
      ps = get(build_conn(), "/node/install/#{code}/ps1").resp_body
      assert ps =~ "Join-Path $dir 'loom-node-wife.exe'"
      assert ps =~ "--token-stdin --profile wife"

      Application.put_env(:loom, :node_profile, "Bad Name")
      {:ok, _node, code} = Nodes.create("pc#{System.unique_integer([:positive])}")
      refute get(build_conn(), "/node/install/#{code}").resp_body =~ "--profile"
    end

    test "without a profile the script is the default node's" do
      {:ok, _node, code} = Nodes.create("pc#{System.unique_integer([:positive])}")
      sh = get(build_conn(), "/node/install/#{code}").resp_body
      assert sh =~ ~s(mv "$tmp" "$bin/loom-node"\n)
      refute sh =~ "--profile"
    end
  end

  describe "presence" do
    test "joining and leaving are pushed to the lobby" do
      Phoenix.PubSub.subscribe(Loom.PubSub, Loom.Agent.lobby_topic())
      {node, socket} = online()
      id = node.id

      assert_receive {:node_summary, %{id: ^id, online: true, os: "darwin"}}
      Process.unlink(socket.channel_pid)
      Process.exit(socket.channel_pid, :kill)
      assert_receive {:node_summary, %{id: ^id, online: false}}
    end

    test "a newer connection from the same device replaces the old one" do
      {node, token} = register()
      {:ok, socket} = connect(NodeSocket, %{"token" => token})
      {:ok, _, first} = subscribe_and_join(socket, "node", %{})
      Process.unlink(first.channel_pid)
      ref = Process.monitor(first.channel_pid)

      {:ok, socket} = connect(NodeSocket, %{"token" => token})
      {:ok, _, _second} = subscribe_and_join(socket, "node", %{})

      assert_receive {:DOWN, ^ref, _, _, _}
      assert [%{online: true}] = Enum.filter(Nodes.list(), &(&1.id == node.id))
    end
  end

  describe "addresses" do
    test "a device's address outlasts its connection, its current one does not" do
      {node, token} = register()
      info = %{peer_data: %{address: {120, 85, 170, 87}, port: 1}}
      {:ok, socket} = connect(NodeSocket, %{"token" => token}, connect_info: info)
      {:ok, _, socket} = subscribe_and_join(socket, "node", %{"os" => "darwin"})

      assert [%{ip: "120.85.170.87", recent: ["120.85.170.87"]}] =
               Enum.filter(Nodes.addresses(), &(&1.name == node.name))

      Process.unlink(socket.channel_pid)
      ref = Process.monitor(socket.channel_pid)
      Process.exit(socket.channel_pid, :kill)
      assert_receive {:DOWN, ^ref, _, _, _}
      # Nodes hears of it by its own monitor, a moment later.
      offline = fn -> Enum.filter(Nodes.addresses(), &(&1.name == node.name)) end
      Enum.find_value(1..50, fn _ -> match?([%{ip: nil}], offline.()) || Process.sleep(10) end)

      assert [%{ip: nil, recent: ["120.85.170.87"]}] = offline.()
    end
  end

  describe "the CLI's routes" do
    test "are refused without the key, and through Cloudflare even with it" do
      assert get(build_conn(), "/api/node/list").status == 403

      assert get(put_req_header(build_conn(), "x-loom-key", "nope"), "/api/node/list").status ==
               403

      assert get(cli() |> put_req_header("cf-ray", "abc"), "/api/node/list").status == 403
      assert get(cli(), "/api/node/list").status == 200
    end

    test "exec streams the device's output and exit" do
      {node, socket} = online()

      task =
        Task.async(fn ->
          post(cli(), "/api/node/exec", %{"node" => node.name, "cmd" => "echo hi", "timeout" => 5})
        end)

      assert_push "exec", %{"id" => id, "cmd" => "echo hi", "timeout" => 5}
      push(socket, "out", %{"id" => id, "stream" => "stdout", "data" => Base.encode64("hi\n")})
      push(socket, "exit", %{"id" => id, "code" => 3, "timed_out" => false})

      conn = Task.await(task)
      assert [out, exit] = events(conn) |> Enum.reject(&(&1["t"] == "ping"))
      assert out == %{"t" => "out", "stream" => "stdout", "data" => Base.encode64("hi\n")}
      assert %{"t" => "exit", "code" => 3} = exit
    end

    test "a device lost mid-command ends the stream with lost" do
      {node, socket} = online()
      Process.unlink(socket.channel_pid)

      task =
        Task.async(fn ->
          post(cli(), "/api/node/exec", %{"node" => node.name, "cmd" => "sleep 9"})
        end)

      assert_push "exec", %{"id" => _}
      Process.exit(socket.channel_pid, :kill)

      assert [%{"t" => "error", "lost" => true}] =
               Task.await(task) |> events() |> Enum.reject(&(&1["t"] == "ping"))
    end

    test "an interrupted CLI cancels the command on the device" do
      {node, _socket} = online()

      {:ok, pid} =
        Task.start(fn ->
          post(cli(), "/api/node/exec", %{"node" => node.name, "cmd" => "sleep 9"})
        end)

      assert_push "exec", %{"id" => id}
      Process.exit(pid, :kill)
      assert_push "cancel", %{"id" => ^id}
    end

    test "an offline device is a 503 after the wait, an unknown one a 404" do
      {node, _token} = register()

      conn = post(cli(), "/api/node/exec", %{"node" => node.name, "cmd" => "true"})
      assert conn.status == 503
      assert json_response(conn, 503)["error"] =~ "offline"

      conn = post(cli(), "/api/node/exec", %{"node" => "nowhere", "cmd" => "true"})
      assert json_response(conn, 404)["error"] =~ node.name
    end

    test "read relays chunks until done" do
      {node, socket} = online()

      task =
        Task.async(fn ->
          get(cli(), "/api/node/read", %{"node" => node.name, "path" => "~/a"})
        end)

      assert_push "read", %{"id" => id, "path" => "~/a"}
      push(socket, "chunk", %{"id" => id, "data" => Base.encode64("abc")})
      push(socket, "done", %{"id" => id, "size" => 3})

      assert [%{"t" => "chunk"}, %{"t" => "done", "size" => 3}] =
               Task.await(task) |> events() |> Enum.reject(&(&1["t"] == "ping"))
    end

    test "write sends the body and answers with the device's confirmation" do
      {node, socket} = online()

      task =
        Task.async(fn ->
          cli()
          |> put_req_header("content-type", "application/octet-stream")
          |> post("/api/node/write?node=#{node.name}&path=/tmp/x", "payload")
        end)

      assert_push "write", %{"id" => id, "path" => "/tmp/x", "data" => data, "final" => true}
      assert Base.decode64!(data) == "payload"
      push(socket, "written", %{"id" => id, "size" => 7})

      assert %{"size" => 7} = Task.await(task) |> json_response(200)
    end
  end

  describe "waking" do
    setup do
      path = Nodes.Wake.path()
      File.mkdir_p!(Path.dirname(path))
      on_exit(fn -> File.rm(path) end)
      %{path: path}
    end

    test "only a device with a command can be woken", %{path: path} do
      {node, _token} = register("SleepyPC")
      assert %{wake: false} = Enum.find(Nodes.list(), &(&1.id == node.id))
      assert {:error, _} = Nodes.Wake.run("SleepyPC")

      File.write!(path, ~s({"sleepypc": "true"}))
      assert %{wake: true} = Enum.find(Nodes.list(), &(&1.id == node.id))
      assert :ok = Nodes.Wake.run("SleepyPC")

      File.write!(path, "not json")
      assert %{wake: false} = Enum.find(Nodes.list(), &(&1.id == node.id))
    end

    test "a command that fails or hangs is an error", %{path: path} do
      File.write!(path, ~s({"a": "exit 3", "b": "sleep 5"}))
      assert {:error, "the wake command failed (exit 3)"} = Nodes.Wake.run("a")
      assert {:error, "the wake command did not finish"} = Nodes.Wake.run("b", 50)
    end
  end

  describe "port forwarding" do
    test "is off until switched on, and the switch is in the summary" do
      {node, socket} = online()
      assert {:error, :off} = Nodes.forward(node.id)
      assert %{forward: nil} = Enum.find(Nodes.list(), &(&1.id == node.id))

      assert {:ok, %{forward: %{port: 5900}}} = Nodes.forward_on(node.id, 5900)
      assert {:ok, 5900, channel} = Nodes.forward(node.id)
      assert channel == socket.channel_pid

      assert {:ok, %{forward: nil}} = Nodes.forward_off(node.id)
      assert {:error, :off} = Nodes.forward(node.id)
      assert {:error, _} = Nodes.forward_on(node.id, 70_000)
    end

    test "the port is 5900 until the user picks another, then theirs" do
      {node, _socket} = online()
      assert %{forward_port: 5900} = Enum.find(Nodes.list(), &(&1.id == node.id))
      assert {:ok, %{forward_port: 5901}} = Nodes.set_forward_port(node.id, 5901)
      {:ok, _} = Nodes.forward_on(node.id, 5902)
      {:ok, _} = Nodes.forward_off(node.id)
      assert %{forward_port: 5902, forward: nil} = Enum.find(Nodes.list(), &(&1.id == node.id))
      assert {:error, _} = Nodes.set_forward_port(node.id, 0)
    end

    test "the socket opens the port on the device, relays, and ends when switched off" do
      {node, _socket} = online()
      {:ok, _} = Nodes.forward_on(node.id, 5900)
      init = %{node_id: node.id, node_name: node.name, port: 5900, channel: self(), ip: "1.2.3.4"}

      {:ok, s} = LoomWeb.ForwardSocket.init(init)
      assert_received {:node_send, _, id, "forward_open", %{"port" => 5900}}

      # Input before the device has opened waits, then goes in order.
      {:ok, s} = LoomWeb.ForwardSocket.handle_in({"RFB", opcode: :binary}, s)
      refute_received {:node_send, _, _, "forward_in", _}
      {:ok, s} = LoomWeb.ForwardSocket.handle_info({:node_reply, id, "forward_opened", %{}}, s)
      assert_received {:node_send, _, ^id, "forward_in", %{"data" => "UkZC"}}

      assert {:push, {:binary, "hi"}, s} =
               LoomWeb.ForwardSocket.handle_info(
                 {:node_reply, id, "forward_out", %{"data" => "aGk="}},
                 s
               )

      {:ok, _} = Nodes.forward_off(node.id)
      assert_receive {:forward_off, off_id}

      assert {:stop, :normal, {1000, _}, _} =
               LoomWeb.ForwardSocket.handle_info({:forward_off, off_id}, s)
    end

    test "the WebSocket route wants a login and a switched-on device" do
      {node, _socket} = online()
      assert build_conn() |> get("/devices/#{node.id}/forward") |> Map.get(:status) == 401

      token = Loom.Auth.mint_token()

      assert build_conn() |> get("/devices/#{node.id}/forward?token=#{token}") |> Map.get(:status) ==
               409
    end
  end

  describe "files onto a device's screen" do
    defp browser(conn \\ build_conn()) do
      conn
      |> put_req_header("authorization", "Bearer " <> Loom.Auth.mint_token())
      |> put_req_header("content-type", "application/octet-stream")
    end

    defp answer_exec(socket, stdout) do
      assert_push "exec", %{"id" => id, "cmd" => cmd}
      push(socket, "out", %{"id" => id, "stream" => "stdout", "data" => Base.encode64(stdout)})
      push(socket, "exit", %{"id" => id, "code" => 0})
      cmd
    end

    test "a dropped file comes in parts, then goes to a free name in Downloads" do
      {node, socket} = online()
      up = "0123456789abcdef0123456789abcdef"
      q = "upload=#{up}&size=6&name=" <> URI.encode_www_form("a/b:c's.txt")

      conn = browser() |> put("/api/devices/#{node.id}/files?#{q}&offset=0", "abc")
      assert json_response(conn, 200) == %{"received" => 3}

      # A part from the wrong place is told where the file ends.
      conn = browser() |> put("/api/devices/#{node.id}/files?#{q}&offset=1", "zz")
      assert json_response(conn, 409) == %{"received" => 3}

      task =
        Task.async(fn ->
          browser() |> put("/api/devices/#{node.id}/files?#{q}&offset=3", "def")
        end)

      cmd = answer_exec(socket, "/Users/x/Downloads/b_c's (1).txt")
      # The name reaches the command base64-encoded, cleaned of what Windows refuses.
      assert cmd =~ Base.encode64("b_c's")
      assert cmd =~ Base.encode64(".txt")

      assert_push "write", %{
        "id" => wid,
        "path" => "/Users/x/Downloads/b_c's (1).txt",
        "data" => data,
        "final" => true
      }

      assert Base.decode64!(data) == "abcdef"
      push(socket, "written", %{"id" => wid, "size" => 6})

      assert %{"name" => "b_c's (1).txt"} = Task.await(task) |> json_response(200)
    end

    test "a pasted picture is written, then put on the clipboard" do
      {node, socket} = online()
      task = Task.async(fn -> browser() |> put("/api/devices/#{node.id}/clipboard", "PNG") end)

      assert_push "write", %{
        "id" => wid,
        "path" => "~/.local/state/loom-node/clipboard.png",
        "final" => true
      }

      push(socket, "written", %{"id" => wid, "size" => 3})
      assert answer_exec(socket, "") =~ "osascript"

      assert %{"ok" => true} = Task.await(task) |> json_response(200)
    end

    test "a device's failure reaches the browser" do
      {node, socket} = online()
      task = Task.async(fn -> browser() |> put("/api/devices/#{node.id}/clipboard", "PNG") end)
      assert_push "write", %{"id" => wid}
      push(socket, "error", %{"id" => wid, "message" => "disk full"})
      assert %{"error" => "disk full"} = Task.await(task) |> json_response(502)
    end

    test "names stay names" do
      assert Loom.DeviceFiles.clean("../../etc/passwd") == "passwd"
      assert Loom.DeviceFiles.clean("C:\\x\\y<z>.png") == "y_z_.png"
      assert Loom.DeviceFiles.clean("  ...  ") == "file"
      long = String.duplicate("图", 100) <> ".jpeg"
      cut = Loom.DeviceFiles.clean(long)
      assert byte_size(cut) <= 200 and String.ends_with?(cut, ".jpeg") and String.valid?(cut)
    end
  end
end
