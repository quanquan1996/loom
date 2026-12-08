defmodule Loom.Agent.Window do
  @moduledoc """
  Which session summaries a browser gets up front, and the rest on demand.

  With well over a thousand sessions (employees' work, tasks, notices, dreams…)
  the whole list was megabytes on every page load, almost all of it never on
  screen. The lobby's join now sends `initial/1`: everything a list or a badge
  shows without the user asking — pinned, busy, recently used, incognito, the
  bell, the employees' and projects' newest, each scope's latest dream — plus
  the 30 most recent conversations for Recents. The rest comes through
  `page/2` as the user scrolls Recents, opens a project or the archive, or opens
  one session by id.

  Pushes ("session" over the lobby) still go out for every session, so a
  browser also learns of any that changes while it is open.
  """

  @recents 30
  @hour 3_600_000

  def recents_size, do: @recents

  @doc "The summaries for a lobby join: `%{sessions:, more:, before:}`; see `page/2`."
  def initial(
        summaries,
        employees \\ Loom.Employees.list(),
        now \\ System.system_time(:millisecond)
      ) do
    by_employee = MapSet.new(Enum.flat_map(employees, &[&1["chat_session"], &1["work_session"]]))

    always =
      Enum.filter(summaries, fn s ->
        s.pinned or busy?(s) or s.kind in ["incognito", "bell", "employee_setup"] or
          MapSet.member?(by_employee, s.id) or now - last_active(s) < @hour
      end)

    recents = summaries |> Enum.filter(&recent_kind?/1) |> newest_first()
    {window, rest} = Enum.split(recents, @recents)

    newest_per = fn list, key ->
      list |> newest_first() |> Enum.uniq_by(key)
    end

    projects =
      summaries
      |> Enum.filter(&(&1.project_id && recent_kind?(&1)))
      |> newest_per.(& &1.project_id)

    dreams =
      summaries |> Enum.filter(&(&1.kind == "dream")) |> newest_per.(&(&1.project_id || "home"))

    sessions = Enum.uniq_by(always ++ window ++ projects ++ dreams, & &1.id)
    %{sessions: sessions, more: rest != [], before: cursor(window)}
  end

  @doc """
  One page on demand, by any of:
    - `"before"` (ms) — Recents older than that, `"limit"` of them (default 30)
    - `"project"` — all of that project's
    - `"archived"` — all archived
    - `"ids"` — those, comma-separated
  Returns `%{sessions:, more:, before:}`; `more` (there are older ones) and
  `before` (the cursor for the next page) only mean something for `before`.
  """
  def page(summaries, %{"ids" => ids}) when is_binary(ids) do
    wanted = MapSet.new(String.split(ids, ",", trim: true))
    %{sessions: Enum.filter(summaries, &MapSet.member?(wanted, &1.id)), more: false}
  end

  def page(summaries, %{"project" => id}) when is_binary(id) do
    %{sessions: Enum.filter(summaries, &(&1.project_id == id)), more: false}
  end

  def page(summaries, %{"archived" => _}) do
    %{sessions: Enum.filter(summaries, & &1.archived_at), more: false}
  end

  def page(summaries, %{"before" => before} = params) do
    before = to_int(before)
    limit = params |> Map.get("limit", @recents) |> to_int() |> min(200) |> max(1)

    older =
      summaries
      |> Enum.filter(&(recent_kind?(&1) and last_active(&1) < before))
      |> newest_first()

    {page, rest} = Enum.split(older, limit)
    %{sessions: page, more: rest != [], before: cursor(page) || before}
  end

  def page(_summaries, _params), do: %{sessions: [], more: false}

  # What the sidebar's Recents lists: the user's own conversations, and a
  # notice's session once the user has written in it.
  defp recent_kind?(s) do
    is_nil(s.archived_at) and (is_nil(s.kind) or (s.kind == "notice" and s.turns > 0))
  end

  defp busy?(s), do: s.status not in [:idle, "idle"] or Map.get(s, :queued, 0) > 0

  defp last_active(s), do: s.last_active_at || s.created_at

  # Where Recents has been read down to: the next page is older than this.
  # Rows older than it that came for another reason (a project's newest) wait
  # for their page before showing in Recents, or the list would skip.
  defp cursor([]), do: nil
  defp cursor(page), do: page |> List.last() |> last_active()

  defp newest_first(list), do: Enum.sort_by(list, &last_active/1, :desc)

  defp to_int(n) when is_integer(n), do: n
  defp to_int(s) when is_binary(s), do: String.to_integer(s)
end
