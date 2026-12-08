defmodule Loom.Agent.WindowTest do
  use ExUnit.Case, async: true

  alias Loom.Agent.Window

  @now 10_000_000_000

  defp s(id, ago, extra \\ %{}) do
    Map.merge(
      %{
        id: id,
        kind: nil,
        pinned: false,
        status: :idle,
        queued: 0,
        archived_at: nil,
        project_id: nil,
        turns: 1,
        created_at: 0,
        last_active_at: @now - ago
      },
      extra
    )
  end

  test "the join sends the newest 30 conversations and what lists always show" do
    day = 86_400_000
    chats = for i <- 1..100, do: s("c#{i}", i * day)

    others = [
      s("pinned", 900 * day, %{pinned: true}),
      s("busy", 900 * day, %{status: :running}),
      s("work", 900 * day, %{kind: "employee_work"}),
      s("oldwork", 900 * day, %{kind: "employee_work"}),
      s("task", 900 * day, %{kind: "task"}),
      s("proj", 800 * day, %{project_id: "p1"}),
      s("dream1", 700 * day, %{kind: "dream"}),
      s("dream2", 600 * day, %{kind: "dream"}),
      s("archived", 900 * day, %{archived_at: 1})
    ]

    employees = [%{"chat_session" => "nope", "work_session" => "work"}]
    w = Window.initial(chats ++ others, employees, @now)
    ids = MapSet.new(w.sessions, & &1.id)

    for i <- 1..30, do: assert("c#{i}" in ids)
    refute "c31" in ids
    for id <- ~w(pinned busy work proj dream2), do: assert(id in ids)
    for id <- ~w(oldwork task dream1 archived), do: refute(id in ids)
    assert w.more
    assert w.before == @now - 30 * day

    # Paging on from the cursor reaches every conversation, once.
    pages =
      Stream.unfold({w.before, true}, fn
        {_, false} ->
          nil

        {before, true} ->
          p = Window.page(chats ++ others, %{"before" => to_string(before)})
          {p.sessions, {p.before, p.more}}
      end)
      |> Enum.concat()
      |> Enum.map(& &1.id)

    # c31..c100, and the old pinned, busy and project rows in their place
    assert length(pages) == 73
    assert "proj" in pages
    assert Enum.uniq(pages) == pages
  end

  test "pages by project, archive and ids" do
    all = [s("a", 1, %{project_id: "p"}), s("b", 2, %{archived_at: 5}), s("c", 3)]
    assert [%{id: "a"}] = Window.page(all, %{"project" => "p"}).sessions
    assert [%{id: "b"}] = Window.page(all, %{"archived" => "1"}).sessions
    assert ["a", "c"] = Window.page(all, %{"ids" => "c,a"}).sessions |> Enum.map(& &1.id)
  end
end
