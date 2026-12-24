defmodule Loom.StateFileTest do
  @moduledoc """
  A state file that cannot be read is moved aside with its content intact,
  so that starting empty and saving does not destroy what was in it.
  """
  # Not async: `:home` is the application's own.
  use ExUnit.Case, async: false

  import ExUnit.CaptureLog

  setup do
    dir = Path.join(System.tmp_dir!(), "loom-state-#{System.unique_integer([:positive])}")
    File.mkdir_p!(dir)
    previous = Application.get_env(:loom, :home)

    on_exit(fn ->
      Application.put_env(:loom, :home, previous)
      File.rm_rf!(dir)
    end)

    %{dir: dir}
  end

  # Cut off half way, and whole but of another shape.
  @broken [~s({"notices": [{"id": "secret), ~s(["secret"])]

  defp kept(path) do
    assert [aside] = Path.wildcard(path <> ".bad-*")
    refute File.exists?(path)
    File.read!(aside)
  end

  for {module, opts} <- [
        {Loom.Notices, [tick: 86_400_000]},
        {Loom.Employees, [tick: 86_400_000, run: false]},
        {Loom.Dream, [tick: 86_400_000]},
        {Loom.Apps, [schedule: false]}
      ],
      {body, n} <- Enum.with_index(@broken) do
    test "#{inspect(module)} keeps an unreadable file (#{n})", %{dir: dir} do
      path = Path.join(dir, "state.json")
      File.write!(path, unquote(body))
      name = :"state_file_#{System.unique_integer([:positive])}"

      log =
        capture_log(fn ->
          start_supervised!({unquote(module), [name: name, path: path] ++ unquote(opts)})
        end)

      assert kept(path) == unquote(body)
      assert log =~ "moved it to"
      refute log =~ "secret"
    end
  end

  test "the bell's next save leaves the kept file alone", %{dir: dir} do
    path = Path.join(dir, "notices.json")
    File.write!(path, hd(@broken))
    name = :"state_file_#{System.unique_integer([:positive])}"

    capture_log(fn ->
      start_supervised!({Loom.Notices, name: name, path: path, tick: 86_400_000})
    end)

    assert {:ok, _} = Loom.Notices.add_todo(%{"text" => "new"}, "user", name)
    assert File.read!(path) =~ "new"
    assert [aside] = Path.wildcard(path <> ".bad-*")
    assert File.read!(aside) == hd(@broken)
  end

  test "tunnels and app keys keep an unreadable file", %{dir: dir} do
    Application.put_env(:loom, :home, dir)

    for {file, read} <- [
          {"tunnels.json", fn -> Loom.Tunnels.init([]) end},
          {"app-tokens.json", fn -> Loom.Apps.Tokens.list() end}
        ],
        body <- ["[{\"id\": \"secret", ~s({"a": "secret"})] do
      path = Path.join(dir, file)
      File.write!(path, body)
      assert capture_log(read) =~ "moved it to"
      assert kept(path) == body
      File.rm_rf!(hd(Path.wildcard(path <> ".bad-*")))
    end
  end

  test "app keys stay put when the read itself fails", %{dir: dir} do
    Application.put_env(:loom, :home, dir)
    # A directory in its place: a read error that is not a bad file.
    path = Path.join(dir, "app-tokens.json")
    File.mkdir!(path)
    assert_raise File.Error, fn -> Loom.Apps.Tokens.list() end
    assert File.dir?(path)
  end
end
