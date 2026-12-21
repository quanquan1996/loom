defmodule LoomWeb.AppControllerTest do
  # Not async: the stub has a fixed name and the backend map is global config.
  use LoomWeb.ConnCase, async: false

  alias Loom.Agent
  alias Loom.Apps
  alias Loom.BackendStub
  alias Loom.Projects

  setup %{conn: conn} do
    root = Path.join(System.tmp_dir!(), "loom-apps-#{System.unique_integer([:positive])}")
    previous = Application.get_env(:loom, Loom.Agent, [])

    Application.put_env(
      :loom,
      Loom.Agent,
      previous
      |> Keyword.put(:data_dir, Path.join(root, "sessions"))
      |> Keyword.put(:backends, %{claude_code: BackendStub, codex: BackendStub})
    )

    start_supervised!({BackendStub, notify: self()})

    dir = Path.join(root, "src/vocab")
    File.mkdir_p!(Path.join(dir, "web/img"))
    File.mkdir_p!(Path.join(dir, "agent"))
    File.write!(Path.join(dir, "web/index.html"), "<h1>vocab</h1>")
    File.write!(Path.join(dir, "web/img/a.svg"), "<svg/>")
    File.write!(Path.join(dir, "agent/tutor.md"), "Be a patient tutor.")

    File.write!(
      Path.join(dir, "loom-app.json"),
      Jason.encode!(%{
        name: "Vocab",
        agents: %{
          tutor: %{
            backend: "claude",
            model: "m-1",
            tools: ["Read", "Write", "Bash(python3:*)"],
            prompt: "agent/tutor.md"
          },
          plain: %{prompt: "Answer in one word."}
        },
        jobs: %{daily: %{cron: "0 5 * * *", agent: "tutor", prompt: "Write today's set."}}
      })
    )

    {:ok, project} = Projects.create(%{"name" => "Vocab"})
    {:ok, app} = Apps.put("vocab", dir, project.id)

    on_exit(fn ->
      for %{id: id} <- Agent.list_sessions(), do: Agent.stop_session(id)
      Apps.delete("vocab")
      for p <- Projects.list(), do: Projects.delete(p.id)
      Process.sleep(50)
      Application.put_env(:loom, Loom.Agent, previous)
      File.rm_rf(root)
    end)

    token = Loom.Auth.mint_token()

    conn =
      conn
      |> put_req_header("authorization", "Bearer " <> token)
      |> put_req_header("content-type", "application/json")

    {:ok, conn: conn, app: app, project: project, token: token, dir: dir}
  end

  defp finish_turn(id, text) do
    [{pid, _}] = Registry.lookup(Loom.Agent.Registry, id)
    send(pid, {:stub, [{:event, :assistant_text, %{text: text}}, {:event, :turn_done, %{}}]})
  end

  describe "the registry" do
    test "lists what is installed, from its manifest", %{conn: conn, project: project} do
      assert %{"apps" => [app]} = conn |> get("/api/apps") |> json_response(200)
      assert %{"id" => "vocab", "name" => "Vocab", "agents" => ["plain", "tutor"]} = app
      assert app["project_id"] == project.id
      assert [%{"name" => "daily", "cron" => "0 5 * * *"}] = app["jobs"]
      assert %{"name" => "Vocab"} = conn |> get("/api/apps/vocab/me") |> json_response(200)
      assert conn |> get("/api/apps/nope/me") |> json_response(404)
    end

    test "refuses a bad id, a directory without a manifest, an unknown project", %{
      dir: dir,
      project: project
    } do
      assert {:error, _} = Apps.put("Bad Id", dir, project.id)
      assert {:error, _} = Apps.put("other", Path.dirname(dir), project.id)
      assert {:error, _} = Apps.put("other", dir, "p_nope")
    end

    test "needs the token", %{} do
      assert build_conn() |> get("/api/apps") |> response(401)
    end
  end

  describe "data files" do
    test "are written, read, listed and deleted in the project's workspace", %{
      conn: conn,
      project: project
    } do
      assert conn
             |> put("/api/apps/vocab/files/progress.json", %{words: %{a: 1}})
             |> json_response(200)

      path = Path.join(Projects.workspace(project), "data/progress.json")
      assert Jason.decode!(File.read!(path)) == %{"words" => %{"a" => 1}}

      assert conn |> get("/api/apps/vocab/files/progress.json") |> json_response(200) == %{
               "words" => %{"a" => 1}
             }

      raw =
        conn
        |> put_req_header("content-type", "text/plain")
        |> put("/api/apps/vocab/files/notes/a.txt", "hello")

      assert json_response(raw, 200)
      assert conn |> get("/api/apps/vocab/files/notes/a.txt") |> response(200) == "hello"

      assert %{"files" => files} = conn |> get("/api/apps/vocab/files") |> json_response(200)
      assert Enum.map(files, & &1["path"]) == ["notes/a.txt", "progress.json"]

      assert %{"files" => [%{"path" => "notes/a.txt"}]} =
               conn |> get("/api/apps/vocab/files?prefix=notes") |> json_response(200)

      assert conn |> delete("/api/apps/vocab/files/notes/a.txt") |> json_response(200)
      assert conn |> get("/api/apps/vocab/files/notes/a.txt") |> json_response(404)
    end

    test "stay inside the data directory", %{conn: conn, app: app, project: project} do
      assert {:error, _} = Apps.write_data(app, "../escaped.txt", "x")
      assert {:error, _} = Apps.write_data(app, ".hidden", "x")
      assert {:error, _} = Apps.write_data(app, "", "x")
      refute File.exists?(Path.join(Projects.workspace(project), "escaped.txt"))

      # A symlink the agent left does not lead out either.
      data = Path.join(Projects.workspace(project), "data")
      File.mkdir_p!(data)
      File.ln_s!("/etc", Path.join(data, "out"))
      assert conn |> get("/api/apps/vocab/files/out/hostname") |> json_response(404)
      assert {:error, _} = Apps.write_data(app, "out/x", "x")
    end
  end

  describe "the data folder" do
    test "is the one the manifest names, or data/ when the name is not a plain one", %{
      conn: conn,
      app: app,
      dir: dir,
      project: project
    } do
      manifest = Path.join(dir, "loom-app.json")
      base = manifest |> File.read!() |> Jason.decode!()
      workspace = Projects.workspace(project)

      File.write!(manifest, Jason.encode!(Map.put(base, "data", "词汇宝")))
      assert conn |> put("/api/apps/vocab/files/data/state.json", %{day: 1}) |> json_response(200)

      assert conn
             |> put_req_header("content-type", "text/markdown")
             |> put("/api/apps/vocab/files/进度.md", "# 进度")
             |> response(200)

      assert File.read!(Path.join(workspace, "词汇宝/data/state.json")) =~ "day"
      assert File.exists?(Path.join(workspace, "词汇宝/进度.md"))
      assert {:ok, Path.join(workspace, "词汇宝")} == Apps.data_dir(app)

      for bad <- ["../out", ".hidden", "a/b", "..", "", 7] do
        File.write!(manifest, Jason.encode!(Map.put(base, "data", bad)))
        assert {:ok, Path.join(workspace, "data")} == Apps.data_dir(app)
      end
    end
  end

  describe "the app's pages" do
    test "ask a browser without the cookie to fetch it, and anything else to go away" do
      page = build_conn() |> get("/apps/vocab/")
      assert html_response(page, 200) =~ "/api/apps/cookie"
      assert html_response(page, 200) =~ "_signin?next="
      refute html_response(page, 200) =~ "vocab</h1>"
      assert build_conn() |> get("/apps/vocab/img/a.svg") |> response(401)
      assert build_conn() |> get("/apps/vocab") |> redirected_to() == "/apps/vocab/"
      # Signing in is Loom's shell at the app's own address, not the gate again.
      refute (build_conn() |> get("/apps/vocab/_signin")).resp_body =~ "/api/apps/cookie"
    end

    test "give the manifest and the icons to a browser installing the app", %{dir: dir} do
      File.write!(Path.join(dir, "web/manifest.webmanifest"), ~s({"name":"Vocab"}))
      File.write!(Path.join(dir, "web/icon-192.png"), "png")
      File.write!(Path.join(dir, "web/secret.png"), "png")
      assert build_conn() |> get("/apps/vocab/manifest.webmanifest") |> response(200) =~ "Vocab"
      assert build_conn() |> get("/apps/vocab/icon-192.png") |> response(200) == "png"
      assert build_conn() |> get("/apps/vocab/secret.png") |> response(401)
      assert build_conn() |> get("/apps/vocab/icon-none.png") |> response(404)
    end

    test "are served to the cookie the token buys", %{conn: conn, token: token} do
      set = post(conn, "/api/apps/cookie")
      assert json_response(set, 200)
      assert %{value: ^token, http_only: true, path: "/apps"} = set.resp_cookies["loom_app"]

      with_cookie = fn -> build_conn() |> put_req_cookie("loom_app", token) end
      assert with_cookie.() |> get("/apps/vocab/") |> html_response(200) =~ "vocab</h1>"
      assert with_cookie.() |> get("/apps/vocab/img/a.svg") |> response(200) == "<svg/>"
      # A route of the app's own falls back to its shell; a missing file does not.
      assert with_cookie.() |> get("/apps/vocab/lesson/3") |> html_response(200) =~ "vocab</h1>"
      assert with_cookie.() |> get("/apps/vocab/img/none.png") |> response(404)
      # Nothing but the frontend: not the manifest, not the prompts.
      assert with_cookie.() |> get("/apps/vocab/%2e%2e/loom-app.json") |> response(404)
      assert with_cookie.() |> get("/apps/vocab/..%2Fagent%2Ftutor.md") |> response(404)
      assert with_cookie.() |> get("/apps/nope/") |> response(404)

      assert build_conn()
             |> put_req_cookie("loom_app", "forged")
             |> get("/apps/vocab/img/a.svg")
             |> response(401)
    end

    test "the cookie opens nothing of the API", %{token: token} do
      assert build_conn()
             |> put_req_cookie("loom_app", token)
             |> get("/api/apps")
             |> response(401)
    end
  end

  describe "sessions" do
    test "are the app's own: a kind, the project, the manifest's rules", %{
      conn: conn,
      app: app,
      project: project,
      dir: dir
    } do
      assert %{"id" => id} =
               conn |> post("/api/apps/vocab/sessions", %{agent: "tutor"}) |> json_response(201)

      info = Agent.info(id)
      assert info.kind == "app:vocab:tutor"
      assert info.project_id == project.id
      assert info.model == "m-1"
      refute Loom.Agent.Store.own_chat?(info)

      # What the backend was told: the app's prompt, not Loom's for a chat.
      meta = BackendStub.last_meta()
      assert meta.cc_cwd == Projects.workspace(project)
      assert meta.instructions =~ "Be a patient tutor."
      assert meta.instructions =~ ~s(app "Vocab")
      refute meta.instructions =~ "output directory"

      ws = Projects.workspace(project)
      rules = Loom.Agent.Guard.rules(id)
      assert rules["bare"] == true
      assert rules["permissions"]["tools"] == ["Read", "Write", "Bash"]
      assert "Read(/#{ws}/**)" in rules["permissions"]["allow"]
      assert "Edit(/#{ws}/**)" in rules["permissions"]["allow"]
      assert "Bash(python3:*)" in rules["permissions"]["allow"]
      assert rules["allow_own"] == ["Read(/#{dir}/**)"]
      assert Loom.Agent.Guard.claude_sources(id) == ["--setting-sources", ""]
      assert "dontAsk" in Loom.Agent.Guard.claude_args(id)

      assert %{"sessions" => [%{"id" => ^id, "agent" => "tutor"}]} =
               conn |> get("/api/apps/vocab/sessions") |> json_response(200)

      assert Apps.owns?(app, id)

      assert conn |> delete("/api/apps/vocab/sessions/#{id}") |> json_response(200)
      refute Loom.Agent.Guard.guarded?(id)
      assert conn |> get("/api/apps/vocab/sessions/#{id}") |> json_response(404)
    end

    test "refuse an agent the manifest does not have, and a session that is not the app's", %{
      conn: conn
    } do
      assert %{"error" => _} =
               conn |> post("/api/apps/vocab/sessions", %{agent: "root"}) |> json_response(422)

      {:ok, _} = Agent.start_session("a_mine", backend: :claude_code)
      assert conn |> get("/api/apps/vocab/sessions/a_mine") |> json_response(404)

      assert conn
             |> post("/api/apps/vocab/sessions/a_mine/messages", %{text: "hi"})
             |> json_response(404)

      assert conn |> delete("/api/apps/vocab/sessions/a_mine") |> json_response(404)
      assert Agent.exists?("a_mine")
    end

    test "a message waits for the reply", %{conn: conn} do
      %{"id" => id} =
        conn |> post("/api/apps/vocab/sessions", %{agent: "plain"}) |> json_response(201)

      request =
        Task.async(fn ->
          post(conn, "/api/apps/vocab/sessions/#{id}/messages", %{text: "hello"})
        end)

      assert BackendStub.await_turn() == "hello"
      finish_turn(id, "world")
      assert Task.await(request) |> json_response(200) == %{"text" => "world"}

      assert %{
               "busy" => false,
               "messages" => [
                 %{"role" => "user", "text" => "hello"},
                 %{"role" => "agent", "text" => "world"}
               ]
             } =
               conn |> get("/api/apps/vocab/sessions/#{id}") |> json_response(200)
    end

    test "a message streams the reply when asked to", %{conn: conn} do
      %{"id" => id} =
        conn |> post("/api/apps/vocab/sessions", %{agent: "plain"}) |> json_response(201)

      request =
        Task.async(fn ->
          post(conn, "/api/apps/vocab/sessions/#{id}/messages", %{text: "hello", stream: true})
        end)

      assert BackendStub.await_turn() == "hello"
      [{pid, _}] = Registry.lookup(Loom.Agent.Registry, id)
      send(pid, {:stub, [{:delta, %{type: :text, chunk: "wor", block_id: "b"}}]})
      finish_turn(id, "world")

      body = Task.await(request) |> response(200)
      assert body =~ ~s(event: text\ndata: {"text":"wor"})
      assert body =~ ~s(event: done\ndata: {"text":"world"})
    end
  end

  describe "jobs" do
    test "run in a fresh session of the job's agent and tell the app when done", %{conn: conn} do
      Phoenix.PubSub.subscribe(Loom.PubSub, Apps.topic("vocab"))

      assert %{"session" => id} =
               conn |> post("/api/apps/vocab/jobs/daily/run") |> json_response(200)

      assert BackendStub.await_turn() == "Write today's set."
      assert Agent.info(id).kind == "app:vocab:tutor"
      finish_turn(id, "done")

      assert_receive {:app_event, "vocab",
                      %{type: "turn", session: ^id, agent: "tutor", ok: true}},
                     1_000

      assert %{"jobs" => [%{"name" => "daily", "last_session" => ^id, "last_run_at" => at}]} =
               conn |> get("/api/apps/vocab/me") |> json_response(200)

      assert is_integer(at)
      assert conn |> post("/api/apps/vocab/jobs/nope/run") |> json_response(422)
    end

    test "are due by their expression, in their own time" do
      job = %{"cron" => "0 5 * * *"}
      at = fn h, m -> DateTime.new!(~D[2026-12-08], Time.new!(h, m, 0), "Etc/UTC") end
      assert Apps.due?(job, %{}, at.(4, 59), at.(5, 0))
      refute Apps.due?(job, %{}, at.(5, 0), at.(5, 1))
      # 05:00 in UTC+8 is 21:00 UTC the day before.
      refute Apps.due?(job, %{"utc_offset" => 480}, at.(4, 59), at.(5, 0))
      assert Apps.due?(job, %{"utc_offset" => 480}, at.(20, 59), at.(21, 0))

      assert Apps.due?(
               Map.put(job, "utc_offset", 0),
               %{"utc_offset" => 480},
               at.(4, 59),
               at.(5, 0)
             )

      refute Apps.due?(%{"cron" => "not cron"}, %{}, at.(4, 59), at.(5, 0))
    end
  end

  describe "reminders" do
    setup do
      test = self()
      name = :"apps_#{System.unique_integer([:positive])}"
      path = Path.join(System.tmp_dir!(), "#{name}.json")
      on_exit(fn -> File.rm(path) end)

      pid =
        start_supervised!(
          {Apps,
           name: name,
           path: path,
           schedule: false,
           notify: &send(test, {:notified, &1, &2, &3, &4})},
          id: name
        )

      {:ok, server: name, pid: pid, path: path}
    end

    test "booked ones turn into reminders when due, once; one long missed is dropped", %{
      app: app,
      server: server,
      pid: pid,
      path: path
    } do
      {:ok, _} = Apps.put("vocab", app.dir, app.project_id, server)
      now = System.system_time(:millisecond)

      {:ok, [_, _]} =
        Apps.book(
          app,
          [
            %{"key" => "d1", "at" => now - 1_000, "body" => "今天 32 个复习", "tag" => "daily"},
            %{"key" => "d2", "at" => now + 86_400_000, "body" => "明天", "tag" => "daily"}
          ],
          server
        )

      assert %{open: [], upcoming: [%{app: "vocab", app_name: "Vocab", body: "今天 32 个复习"}]} =
               Apps.reminders(server)

      Phoenix.PubSub.subscribe(Loom.PubSub, Loom.Agent.lobby_topic())
      send(pid, :tick)
      assert_receive {:notified, "Vocab", "今天 32 个复习", "vocab", "daily"}

      assert_receive {:reminders,
                      %{open: [%{id: rid, body: "今天 32 个复习"}], upcoming: [%{body: "明天"}]}}

      send(pid, :tick)
      refute_receive {:notified, _, _, _, _}, 100

      # Kept across a restart, as the bell shows it.
      name2 = :"apps_#{System.unique_integer([:positive])}"
      start_supervised!({Apps, name: name2, path: path, schedule: false}, id: name2)
      assert %{open: [%{id: ^rid}], upcoming: [_]} = Apps.reminders(name2)

      assert :ok = Apps.done_reminder(rid, server)
      assert %{open: []} = Apps.reminders(server)
      assert {:error, :not_found} = Apps.done_reminder(rid, server)

      assert {[], [%{key: "old"}], []} =
               Apps.due_booked([%{key: "old", at: now - 3 * 3_600_000}], now)
    end

    test "a newer one with the same tag replaces the older; others stay", %{
      app: app,
      server: server
    } do
      {:ok, _} = Apps.put("vocab", app.dir, app.project_id, server)
      {:ok, _} = Apps.remind(app, %{"body" => "一", "tag" => "daily"}, server)
      {:ok, _} = Apps.remind(app, %{"body" => "二", "tag" => "daily"}, server)
      {:ok, _} = Apps.notify(app, %{"summary" => "三"}, server)
      assert %{open: open} = Apps.reminders(server)
      assert open |> Enum.map(& &1.body) |> Enum.sort() == ["三", "二"]
      assert_receive {:notified, "Vocab", "三", "vocab", "notice"}
    end
  end

  describe "reminders through the API" do
    test "are booked, listed and refused when malformed", %{conn: conn} do
      now = System.system_time(:millisecond)

      ok = [
        %{key: "d2", at: now + 2 * 86_400_000, body: "明天"},
        %{key: "d1", at: now + 86_400_000, body: "今天"}
      ]

      assert %{
               "booked" => [%{"key" => "d1", "title" => "Vocab", "tag" => "d1"}, %{"key" => "d2"}]
             } =
               conn
               |> put("/api/apps/vocab/reminders/booked", %{reminders: ok})
               |> json_response(200)

      assert %{"booked" => [_, _]} =
               conn |> get("/api/apps/vocab/reminders/booked") |> json_response(200)

      for bad <- [
            [%{key: "x", at: now + 90 * 86_400_000, body: "too far"}],
            [%{key: "", at: now, body: "no key"}],
            [%{key: "x", at: now, body: ""}],
            "not a list"
          ] do
        assert conn
               |> put("/api/apps/vocab/reminders/booked", %{reminders: bad})
               |> json_response(422)
      end

      assert conn
             |> put("/api/apps/vocab/reminders/booked", %{reminders: []})
             |> json_response(200)
    end

    test "one sent now is in the bell's tab until done", %{conn: conn} do
      assert %{"id" => rid} =
               conn |> post("/api/apps/vocab/reminders", %{body: "该背单词了"}) |> json_response(200)

      assert Enum.any?(Apps.reminders().open, &(&1.id == rid and &1.app_name == "Vocab"))
      assert conn |> post("/api/reminders/#{rid}/done") |> json_response(200)
      refute Enum.any?(Apps.reminders().open, &(&1.id == rid))
      assert conn |> post("/api/reminders/#{rid}/done") |> json_response(404)
    end
  end

  describe "the CLI's routes" do
    test "install, list and remove with the host's key", %{dir: dir} do
      cli = fn ->
        build_conn()
        |> put_req_header("x-loom-key", Loom.Nodes.cli_key())
        |> put_req_header("content-type", "application/json")
      end

      assert %{"apps" => [%{"id" => "vocab", "dir" => ^dir}]} =
               cli.() |> get("/api/appctl/list") |> json_response(200)

      # A second app in the same directory, in a project made for it.
      assert %{"id" => "two", "project_id" => "p_" <> _} =
               cli.()
               |> post("/api/appctl/put", %{id: "two", dir: dir, new_project: "Two"})
               |> json_response(200)

      assert cli.() |> post("/api/appctl/put", %{id: "three", dir: dir}) |> json_response(422)
      assert cli.() |> post("/api/appctl/delete", %{id: "two"}) |> json_response(200)
      assert cli.() |> post("/api/appctl/delete", %{id: "two"}) |> json_response(404)
      assert build_conn() |> get("/api/appctl/list") |> response(403)
    end
  end

  describe "app keys" do
    setup do
      on_exit(fn ->
        for t <- Loom.Apps.Tokens.list(), do: Loom.Apps.Tokens.revoke(t["app"], t["name"])
      end)

      {:ok, key} = Loom.Apps.Tokens.create("vocab", "phone")

      keyed =
        build_conn()
        |> put_req_header("authorization", "Bearer " <> key)
        |> put_req_header("content-type", "application/json")

      {:ok, key: key, keyed: keyed}
    end

    test "read and write their app's files and remind", %{keyed: keyed, project: project} do
      assert keyed |> put("/api/apps/vocab/files/sms.json", %{n: 1}) |> json_response(200)

      assert Jason.decode!(File.read!(Path.join(Projects.workspace(project), "data/sms.json"))) ==
               %{"n" => 1}

      assert keyed |> get("/api/apps/vocab/files/sms.json") |> json_response(200) == %{"n" => 1}
      assert keyed |> get("/api/apps/vocab/files") |> json_response(200)
      assert keyed |> get("/api/apps/vocab/me") |> json_response(200)
      assert keyed |> post("/api/apps/vocab/reminders", %{body: "hi"}) |> json_response(200)
    end

    test "can't spend money, reach another app or the rest of Loom", %{keyed: keyed} do
      assert keyed
             |> post("/api/apps/vocab/ask", %{agent: "plain", prompt: "x"})
             |> json_response(403)

      assert keyed |> post("/api/apps/vocab/sessions", %{agent: "plain"}) |> json_response(403)
      assert keyed |> post("/api/apps/vocab/jobs/daily/run") |> json_response(403)
      assert keyed |> get("/api/apps/other/files") |> json_response(403)
      assert keyed |> get("/api/apps") |> json_response(403)
      assert keyed |> get("/api/agents") |> json_response(403)
    end

    test "post a bell notice when they give a priority", %{keyed: keyed} do
      assert %{"id" => id} =
               keyed
               |> post("/api/apps/vocab/notify", %{summary: "来电 老婆", priority: 1, key: "call-1"})
               |> json_response(200)

      assert %{"priority" => 1, "source" => %{"id" => "app:vocab", "name" => "Vocab"}} =
               Enum.find(Loom.Notices.list(), &(&1["id"] == id))

      on_exit(fn -> Loom.Notices.withdraw("app:vocab", "call-1") end)
    end

    test "stop working when revoked, and a made-up one never does", %{keyed: keyed} do
      assert :ok = Loom.Apps.Tokens.revoke("vocab", "phone")
      assert keyed |> get("/api/apps/vocab/me") |> json_response(401)

      assert build_conn()
             |> put_req_header("authorization", "Bearer lat_nothing")
             |> get("/api/apps/vocab/me")
             |> json_response(401)
    end

    test "are only kept hashed, and only for an installed app", %{key: key} do
      refute File.read!(Path.join(Loom.Agent.Store.home(), "app-tokens.json")) =~ key
      assert [%{"app" => "vocab", "name" => "phone"} = t] = Loom.Apps.Tokens.list()
      refute Map.has_key?(t, "hash")
      assert {:error, _} = Loom.Apps.Tokens.create("nope", "phone")
    end
  end
end
