defmodule LoomWeb.LobbyChannelTest do
  @moduledoc """
  The sidebar's contract: the join reply is the whole list, and from then on
  every change to a session's header arrives as a push — no polling.
  """
  use LoomWeb.ChannelCase, async: false

  alias Loom.Agent
  alias Loom.BackendStub
  alias LoomWeb.LobbyChannel
  alias LoomWeb.UserSocket

  setup do
    data_dir = Path.join(System.tmp_dir!(), "loom-lobby-#{System.unique_integer([:positive])}")
    previous = Application.get_env(:loom, Loom.Agent, [])

    Application.put_env(
      :loom,
      Loom.Agent,
      previous
      |> Keyword.put(:data_dir, data_dir)
      |> Keyword.put(:backends, %{claude_code: BackendStub, codex: BackendStub})
    )

    start_supervised!({BackendStub, notify: self()})

    id = "a_lobby_#{System.unique_integer([:positive])}"
    {:ok, _pid} = Agent.start_session(id, backend: :claude_code)

    on_exit(fn ->
      for %{id: live} <- Agent.list_sessions(), do: Agent.stop_session(live)
      Process.sleep(50)
      Application.put_env(:loom, Loom.Agent, previous)
      File.rm_rf(data_dir)
    end)

    {:ok, id: id}
  end

  defp join_lobby do
    socket(UserSocket, nil, %{}) |> subscribe_and_join(LobbyChannel, "agents", %{})
  end

  test "the join reply is the whole session list", %{id: id} do
    assert {:ok, %{sessions: sessions}, _socket} = join_lobby()
    assert [%{id: ^id, status: :idle, seq: seq}] = sessions
    assert is_integer(seq)
  end

  test "a join during the boot's restore waits for all of it", %{id: id} do
    more = for n <- 1..60, do: "a_lobby_boot_#{n}_#{System.unique_integer([:positive])}"
    for m <- more, do: {:ok, _} = Agent.start_session(m, backend: :claude_code)
    for m <- [id | more], do: :ok = Agent.stop_session(m)

    start_supervised!({Loom.Agent.Bootstrap, enabled: true})
    assert {:ok, %{sessions: sessions, more: more?}, _socket} = join_lobby()

    # Used within the hour, so all of them are in the window, not just 30.
    assert length(sessions) == 61
    assert more?
    # What each restore announced is in that list, and not pushed again.
    refute_push "session", _, 200
  end

  test "a first join brings the transcript of the chat the page opens on", %{id: id} do
    join = fn params ->
      {:ok, reply, _} =
        socket(UserSocket, nil, %{}) |> subscribe_and_join(LobbyChannel, "agents", params)

      reply.opened
    end

    other = "a_lobby_other_#{System.unique_integer([:positive])}"
    Process.sleep(5)
    {:ok, _} = Agent.start_session(other, backend: :claude_code)

    # The newest, the one asked for, one that is gone, and a rejoin.
    assert %{meta: %{id: ^other}, events: _, last_seq: _} = join.(%{"open" => true})
    assert %{meta: %{id: ^id}} = join.(%{"open" => id})
    assert join.(%{"open" => "a_gone"}) == nil
    assert join.(%{}) == nil
  end

  test "an app's sessions are neither in the list nor pushed", %{id: id} do
    {:ok, _pid} = Agent.start_session("a_app_one", backend: :claude_code, kind: "app:vocab:tutor")
    {:ok, reply, _socket} = join_lobby()
    assert Enum.map(reply.sessions, & &1.id) == [id]

    {:ok, _pid} = Agent.start_session("a_app_two", backend: :claude_code, kind: "app:vocab:tutor")
    {:ok, _pid} = Agent.start_session("a_plain", backend: :claude_code)
    assert_push "session", %{id: "a_plain"}
    refute_push "session", %{id: "a_app_two"}
  end

  test "a device says which session it is showing, for notifications" do
    {:ok, _reply, socket} = join_lobby()
    push(socket, "watching", %{"endpoint" => "https://push.example/lobby", "session" => "a_1"})

    assert_eventually(fn ->
      match?({"a_1", _, _}, :sys.get_state(Loom.Push).watching["https://push.example/lobby"])
    end)

    push(socket, "watching", %{"endpoint" => "https://push.example/lobby", "session" => nil})

    assert_eventually(fn ->
      !Map.has_key?(:sys.get_state(Loom.Push).watching, "https://push.example/lobby")
    end)
  end

  defp assert_eventually(fun, tries \\ 50) do
    cond do
      fun.() -> :ok
      tries == 0 -> flunk("condition never became true")
      true -> Process.sleep(20) && assert_eventually(fun, tries - 1)
    end
  end

  test "a rename is pushed with a newer seq", %{id: id} do
    {:ok, %{sessions: [%{seq: before}]}, _socket} = join_lobby()

    :ok = Agent.rename(id, "Loom")

    assert_push "session", %{id: ^id, title: "Loom", seq: seq}
    assert seq > before
  end

  test "status changes through a turn are pushed", %{id: id} do
    {:ok, _reply, _socket} = join_lobby()

    {:ok, :started} = Agent.submit(id, "hello")
    BackendStub.await_turn()
    assert_push "session", %{id: ^id, status: :starting, title: "hello"}

    [{pid, _}] = Registry.lookup(Loom.Agent.Registry, id)
    send(pid, {:stub, [{:event, :turn_done, %{}}]})
    assert_push "session", %{id: ^id, status: :idle, turns: 1}
  end

  test "a new session is pushed, and a deleted one is removed" do
    {:ok, _reply, _socket} = join_lobby()

    other = "a_lobby_new_#{System.unique_integer([:positive])}"
    {:ok, _pid} = Agent.start_session(other, backend: :claude_code)
    assert_push "session", %{id: ^other}

    Agent.delete_session(other)
    assert_push "removed", %{id: ^other}
  end
end
