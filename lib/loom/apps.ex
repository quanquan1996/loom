defmodule Loom.Apps do
  @moduledoc """
  Apps: small web applications of the user's own that Loom serves and lends
  its agents to — a vocabulary trainer, a language course.

  An app is a directory, usually one of several in a private git repository:

      <dir>/loom-app.json   the manifest
      <dir>/web/…           the frontend, static files (`index.html`, …)
      <dir>/agent/…         prompts for its agents

  Loom keeps only where each one is and which project it belongs to, in
  `~/.loom/apps.json`; the manifest is read from the directory every time, so
  `git pull` there is the whole of an update.

  ## What an app is given

  Its frontend is served under `/apps/<id>/` (`LoomWeb.AppWebController`) and
  talks to `/api/apps/<id>/…` (`LoomWeb.AppController`):

    * **files** — the `data/` directory of the project's workspace: what the
      frontend stores and what the agents write for it to show.
    * **ask** — one answer from a model, with nothing kept
      (`Loom.OneShot`): grade a sentence, write a quiz.
    * **sessions** — conversations with one of the manifest's agents. Each is
      a Loom session of `kind: "app:<id>:<agent>"`, so it runs, streams and
      survives a restart as any other does, and is listed nowhere but in its
      app: Recents, search, tidying, titles and Dream all pass over a session
      with a kind of its own.
    * **jobs** — a manifest job's prompt, sent to a fresh session of its agent
      at each match of its cron expression.
    * **notify** — a notice on the user's bell.
    * **push** — notifications of the app's own, on the devices where the
      app was installed and turned them on (`Loom.Push.notify_app/3`): sent
      now, or at times the page booked ahead (`schedule_push/3`), which this
      server keeps and sends on its minute tick. No model is asked: a
      reminder's words are the page's, written when it knows them.

  ## The project

  An app belongs to one project. Its agents work in that project's workspace
  and, on Claude Code, with that project's memory — so a chat in the project
  reads the same files and remembers the same things as the app does.

  ## What an agent may do

  The manifest names each agent's backend, model and tools, and the frontend
  picks an agent by name only. On Claude Code the session is started with
  those tools and no others (`Loom.Agent.Guard`), reading and writing inside
  the workspace, and without the user's own settings, instructions and skills
  (`bare`): the project's memory and the app's prompt are all it is told. The
  other backends have no such switch and run as any session of theirs.

  The frontend itself is as trusted as Loom: it is served from Loom's origin.
  It comes from the app's directory, which no agent of the app can write to.
  """
  use GenServer

  alias Loom.Agent
  alias Loom.Agent.Store
  alias Loom.Cron.Expr

  @name __MODULE__
  @manifest "loom-app.json"
  @id ~r/\A[a-z0-9][a-z0-9-]{0,31}\z/
  @agent ~r/\A[A-Za-z0-9_-]{1,32}\z/
  @file_tools ~w(Read Write Edit)
  @max_file 20 * 1024 * 1024
  @max_listed 2000
  @ask_timeout :timer.minutes(3)
  # Booked notifications: how many an app may hold, how far ahead, and how
  # late one is still worth sending (Loom was down at its time).
  @max_pushes 60
  @push_ahead 62 * 24 * 3600 * 1000
  @push_late 2 * 3600 * 1000

  def start_link(opts),
    do: GenServer.start_link(__MODULE__, opts, name: Keyword.get(opts, :name, @name))

  # ── Registry ──────────────────────────────────────────────────────────────

  @doc "Every installed app, by name, as `view/1` shows them."
  def list(server \\ @name) do
    server |> GenServer.call(:list) |> Enum.map(&view/1) |> Enum.sort_by(& &1.name)
  end

  @doc "One app's entry: `{:ok, app}` or `:error`."
  def get(id, server \\ @name)
  def get(id, server) when is_binary(id), do: GenServer.call(server, {:get, id})
  def get(_id, _server), do: :error

  @doc """
  Install the app in `dir` as `id`, in project `project_id`, or point an
  installed one at another directory. `{:ok, app}` or `{:error, reason}`.
  """
  def put(id, dir, project_id, server \\ @name),
    do: GenServer.call(server, {:put, id, dir, project_id})

  @doc "Forget an app. Its directory, its data and its sessions stay."
  def delete(id, server \\ @name), do: GenServer.call(server, {:delete, id})

  @doc "Where the registry is kept."
  def path,
    do: Application.get_env(:loom, __MODULE__, [])[:path] || Path.join(Store.home(), "apps.json")

  @doc "The topic an app's events go out on: `{:app_event, id, map}`."
  def topic(id), do: "app:" <> id

  # ── The manifest ──────────────────────────────────────────────────────────

  @doc "An app's manifest as it is on disk now: `{:ok, map}` or `{:error, reason}`."
  def manifest(%{dir: dir}) do
    with {:ok, body} <- File.read(Path.join(dir, @manifest)),
         {:ok, %{} = manifest} <- Jason.decode(body) do
      {:ok, manifest}
    else
      {:error, :enoent} -> {:error, "no #{@manifest} in #{dir}"}
      _ -> {:error, "#{@manifest} in #{dir} is not a JSON object"}
    end
  end

  @doc "What the sidebar and the app itself are told about it."
  def view(app) do
    manifest =
      case manifest(app) do
        {:ok, m} -> m
        _ -> %{}
      end

    %{
      id: app.id,
      name: text(manifest["name"]) || app.id,
      description: text(manifest["description"]),
      icon: text(manifest["icon"]),
      project_id: app.project_id,
      agents: manifest |> agents() |> Map.keys() |> Enum.sort(),
      jobs:
        for {name, job} <- jobs(manifest) do
          %{name: name, cron: job["cron"], agent: job["agent"]}
          |> Map.merge(Map.get(app.jobs, name, %{}))
        end
    }
  end

  defp text(value) when is_binary(value) and value != "", do: value
  defp text(_value), do: nil

  defp agents(%{"agents" => %{} = agents}),
    do: for({name, %{} = a} <- agents, Regex.match?(@agent, name), into: %{}, do: {name, a})

  defp agents(_manifest), do: %{}

  defp jobs(%{"jobs" => %{} = jobs}),
    do: for({name, %{} = j} <- jobs, Regex.match?(@agent, name), into: %{}, do: {name, j})

  defp jobs(_manifest), do: %{}

  defp agent(app, name) do
    with {:ok, manifest} <- manifest(app),
         %{} = agent <- agents(manifest)[name] do
      {:ok, agent}
    else
      {:error, reason} -> {:error, reason}
      _ -> {:error, "no agent #{inspect(name)} in the app's manifest"}
    end
  end

  # ── The frontend's files ──────────────────────────────────────────────────

  @doc """
  The file of the app's frontend a URL names, `index.html` for a directory:
  `{:ok, path}` or `:error`. Nothing hidden, nothing through a symlink.
  """
  def web_file(app, rel) do
    web =
      case manifest(app) do
        {:ok, %{"web" => web}} when is_binary(web) -> web
        _ -> "web"
      end

    root = Path.expand(web, app.dir)

    with true <- inside?(root, Path.expand(app.dir)),
         {:ok, path} <- resolve(root, rel) do
      path = if File.dir?(path), do: Path.join(path, "index.html"), else: path
      if File.regular?(path), do: {:ok, path}, else: :error
    else
      _ -> :error
    end
  end

  # ── Data ──────────────────────────────────────────────────────────────────

  @doc "The directory an app's data is in: `data/` of its project's workspace."
  def data_dir(app) do
    with {:ok, project} <- Loom.Projects.get(app.project_id) do
      {:ok, Path.join(Loom.Projects.workspace(project), "data")}
    else
      _ -> {:error, "the app's project is gone"}
    end
  end

  @doc "Every data file under `prefix`: `%{path:, size:, mtime:}`, at most #{@max_listed}."
  def list_data(app, prefix \\ "") do
    with {:ok, root} <- data_dir(app),
         {:ok, dir} <- resolve(root, prefix) do
      files =
        dir
        |> walk()
        |> Stream.take(@max_listed)
        |> Enum.map(fn path ->
          stat = File.stat!(path, time: :posix)
          %{path: Path.relative_to(path, root), size: stat.size, mtime: stat.mtime * 1000}
        end)

      {:ok, files}
    end
  end

  defp walk(path) do
    case File.lstat(path) do
      {:ok, %File.Stat{type: :regular}} ->
        [path]

      {:ok, %File.Stat{type: :directory}} ->
        path
        |> File.ls!()
        |> Enum.reject(&hidden?/1)
        |> Enum.sort()
        |> Stream.flat_map(&walk(Path.join(path, &1)))

      _ ->
        []
    end
  end

  @doc "One data file's path, whether or not it exists yet: `{:ok, path}` or `{:error, reason}`."
  def data_path(app, rel) do
    with {:ok, root} <- data_dir(app),
         {:ok, path} when path != root <- resolve(root, rel) do
      {:ok, path}
    else
      {:error, reason} -> {:error, reason}
      _ -> {:error, "bad path"}
    end
  end

  @doc "Write a data file whole; the app's frontend is told (`topic/1`)."
  def write_data(_app, _rel, body) when byte_size(body) > @max_file,
    do: {:error, "a data file is at most #{div(@max_file, 1024 * 1024)} MB"}

  def write_data(app, rel, body) do
    with {:ok, path} <- data_path(app, rel) do
      File.mkdir_p!(Path.dirname(path))
      tmp = path <> ".tmp-" <> Integer.to_string(System.unique_integer([:positive]))
      File.write!(tmp, body)
      File.rename!(tmp, path)
      event(app.id, %{type: "files", path: rel})
      :ok
    end
  end

  def delete_data(app, rel) do
    with {:ok, path} <- data_path(app, rel) do
      File.rm(path)
      event(app.id, %{type: "files", path: rel})
      :ok
    end
  end

  # `rel` comes from a URL: expanded and checked, never trusted.
  defp resolve(root, rel) do
    root = Path.expand(root)
    path = Path.expand(to_string(rel), root)
    parts = if path == root, do: [], else: path |> Path.relative_to(root) |> Path.split()

    cond do
      not inside?(path, root) -> :error
      Enum.any?(parts, &hidden?/1) -> :error
      not no_symlinks?(root, parts) -> :error
      true -> {:ok, path}
    end
  end

  defp inside?(path, root), do: path == root or String.starts_with?(path, root <> "/")
  defp hidden?(name), do: String.starts_with?(name, ".") or String.starts_with?(name, "~$")

  # What exists of the path is no symlink; what does not exist yet cannot be one.
  defp no_symlinks?(root, parts) do
    parts
    |> Enum.scan(root, &Path.join(&2, &1))
    |> Enum.all?(&(not match?({:ok, %File.Stat{type: :symlink}}, File.lstat(&1))))
  end

  # ── Agents ────────────────────────────────────────────────────────────────

  @doc """
  What an app's agent is told, from the session's kind (`<app>:<agent>`): what
  it is and the manifest's prompt for it. In place of Loom's own instructions
  for a chat — nobody reads this session in Loom.
  """
  def instructions(rest) do
    with [id, name] <- String.split(rest, ":", parts: 2),
         {:ok, app} <- get(id),
         {:ok, agent} <- agent(app, name) do
      system(app, name, agent)
    else
      _ -> ""
    end
  catch
    :exit, _ -> ""
  end

  defp system(app, name, agent) do
    data =
      case data_dir(app) do
        {:ok, dir} -> dir
        _ -> "data"
      end

    """
    You are "#{name}", an agent of the Loom app "#{view(app).name}". What you \
    are sent comes from the app's own code, and your reply goes back to that \
    code rather than to a chat window: answer in exactly the form the message \
    asks for, with nothing around it. The app keeps its data in #{data}; \
    files you write there are what its pages show. The app's own code is in \
    #{app.dir}, which you may read and must not change.

    #{prompt(app, agent)}
    """
  end

  # `prompt` is the text itself, or the path of a file in the app's directory.
  defp prompt(app, %{"prompt" => prompt}) when is_binary(prompt) do
    path = Path.expand(prompt, app.dir)

    if not String.contains?(prompt, "\n") and inside?(path, Path.expand(app.dir)) and
         File.regular?(path),
       do: File.read!(path),
       else: prompt
  end

  defp prompt(_app, _agent), do: ""

  @doc """
  One answer from the app's agent `name` to `prompt`, with nothing kept: no
  session, no tools. Claude Code only. `{:ok, text}` or `{:error, reason}`.
  """
  def ask(app, name, prompt) when is_binary(prompt) do
    with {:ok, agent} <- agent(app, name),
         {:ok, cwd} <- workspace(app) do
      task =
        Task.Supervisor.async_nolink(Loom.Agent.TaskSupervisor, fn ->
          Loom.OneShot.run(system(app, name, agent), prompt,
            model: text(agent["ask_model"]) || text(agent["model"]) || "haiku",
            cwd: cwd
          )
        end)

      case Task.yield(task, @ask_timeout) || Task.shutdown(task) do
        {:ok, {:ok, %{"result" => reply} = out}} when is_binary(reply) ->
          log(app.id, %{what: "ask", agent: name, cost_usd: out["total_cost_usd"]})
          {:ok, reply}

        {:ok, {:error, reason}} ->
          {:error, "the model did not answer: #{inspect(reason)}"}

        _ ->
          {:error, "the model did not answer in time"}
      end
    end
  end

  def ask(_app, _name, _prompt), do: {:error, "prompt is a string"}

  @doc "Start a session of the app's agent `name`: `{:ok, session_id}`."
  def start_session(app, name, opts \\ []) do
    with {:ok, agent} <- agent(app, name),
         {:ok, backend} <- backend(agent),
         {:ok, cwd} <- workspace(app) do
      id = Agent.new_id()
      if backend == :claude_code, do: Loom.Agent.Guard.put(id, guard(app, agent, cwd))

      case Agent.start_session(id,
             backend: backend,
             kind: kind(app.id, name),
             project: app.project_id,
             model: text(agent["model"]),
             title: text(opts[:title]) || "#{view(app).name} · #{name}",
             title_by: "user"
           ) do
        {:ok, _pid} ->
          {:ok, id}

        {:error, reason} ->
          Loom.Agent.Guard.put(id, nil)
          {:error, "could not start a session: #{inspect(reason)}"}
      end
    end
  end

  defp kind(app_id, name), do: "app:#{app_id}:#{name}"

  defp workspace(app) do
    case Loom.Projects.get(app.project_id) do
      {:ok, project} -> {:ok, Loom.Projects.workspace(project)}
      :error -> {:error, "the app's project is gone"}
    end
  end

  defp backend(agent) do
    name =
      case agent["backend"] do
        nil -> "claude_code"
        "claude" -> "claude_code"
        other -> other
      end

    with {:ok, backend} <- Agent.Backend.parse(name),
         true <- Loom.Backends.enabled?(backend) do
      {:ok, backend}
    else
      _ -> {:error, "backend #{inspect(agent["backend"])} is not one Loom has switched on"}
    end
  end

  # The session's rules (`Loom.Agent.Guard`): the manifest's tools and no
  # others, the file tools held to the workspace, and none of the user's own
  # Claude Code configuration. A tool may be given as a rule of Claude Code's,
  # `Bash(python3:*)`.
  defp guard(app, agent, cwd) do
    memory = Path.expand("~/.claude/projects/" <> String.replace(cwd, ~r/[^a-zA-Z0-9]/, "-"))
    listed = for t <- List.wrap(agent["tools"]), is_binary(t), do: t

    %{
      bare: true,
      workspace: cwd,
      log: Path.join(logs_dir(), app.id <> ".blocked.jsonl"),
      permissions: %{
        tools: listed |> Enum.map(&(&1 |> String.split("(") |> hd())) |> Enum.uniq(),
        allow:
          listed
          |> Enum.flat_map(fn
            "Read" ->
              for(d <- [cwd, memory], do: "Read(/#{d}/**)")

            # Claude Code checks every write against its `Edit` rules.
            t when t in @file_tools ->
              for(d <- [cwd, memory], r <- [t, "Edit"], do: "#{r}(/#{d}/**)")

            t ->
              [t]
          end)
          |> Enum.uniq(),
        deny: []
      },
      allow_own: if("Read" in listed, do: ["Read(/#{Path.expand(app.dir)}/**)"], else: [])
    }
  end

  @doc "The app's sessions, newest first: `%{id:, agent:, title:, status:, …}`."
  def sessions(app) do
    prefix = "app:#{app.id}:"

    Agent.list_persisted()
    |> Enum.filter(&(is_binary(&1[:kind]) and String.starts_with?(&1[:kind], prefix)))
    |> Enum.sort_by(&(-(&1[:last_active_at] || &1[:created_at] || 0)))
    |> Enum.map(fn meta ->
      %{
        id: meta[:id],
        agent: String.replace_prefix(meta[:kind], prefix, ""),
        title: meta[:title],
        status: meta[:status],
        turns: meta[:turns] || 0,
        created_at: meta[:created_at],
        last_active_at: meta[:last_active_at]
      }
    end)
  end

  @doc "Whether `session_id` is one of the app's."
  def owns?(app, session_id) do
    with true <- Store.valid_id?(session_id),
         {:ok, %{kind: "app:" <> rest}} <- Store.read_meta(session_id) do
      String.starts_with?(rest, app.id <> ":")
    else
      _ -> false
    end
  end

  @doc "Send `text` to one of the app's sessions, running it first if it is not."
  def submit(app, session_id, text) when is_binary(text) and text != "" do
    with true <- owns?(app, session_id),
         :ok <- ensure_running(session_id),
         {:ok, how} <- Agent.submit(session_id, text, origin: "app") do
      {:ok, how}
    else
      false -> {:error, :not_found}
      {:error, reason} -> {:error, reason}
      other -> {:error, inspect(other)}
    end
  catch
    :exit, reason -> {:error, inspect(reason)}
  end

  def submit(_app, _session_id, _text), do: {:error, "text is a non-empty string"}

  defp ensure_running(id) do
    if Agent.exists?(id) do
      :ok
    else
      case Agent.restore_session(id) do
        {:ok, _pid} -> :ok
        {:error, reason} -> {:error, inspect(reason)}
      end
    end
  end

  @doc "Delete one of the app's sessions, with its rules."
  def delete_session(app, session_id) do
    if owns?(app, session_id) do
      Agent.delete_session(session_id)
      Loom.Agent.Guard.put(session_id, nil)
      :ok
    else
      {:error, :not_found}
    end
  end

  # ── Jobs and notices ──────────────────────────────────────────────────────

  @doc "Run a manifest job now: `{:ok, session_id}`."
  def run_job(app, name, server \\ @name) do
    with {:ok, manifest} <- manifest(app),
         %{"agent" => agent, "prompt" => prompt} when is_binary(prompt) <- jobs(manifest)[name],
         {:ok, session} <- start_session(app, agent, title: "#{view(app).name} · #{name}"),
         {:ok, _} <- submit(app, session, prompt) do
      GenServer.cast(
        server,
        {:ran, app.id, name, %{last_run_at: now(), last_session: session, last_error: nil}}
      )

      {:ok, session}
    else
      {:error, reason} ->
        GenServer.cast(
          server,
          {:ran, app.id, name, %{last_run_at: now(), last_error: to_string(reason)}}
        )

        {:error, reason}

      _ ->
        {:error, "no job #{inspect(name)} with an agent and a prompt in the app's manifest"}
    end
  end

  @doc """
  Book the app's notifications, replacing every one booked before: a list of
  `%{"key", "at" (ms since the epoch), "title", "body", "path"}`. Each is sent
  at its time to the devices the app has (`Loom.Push.notify_app/3`), with its
  `key` as the tag. `{:ok, booked}` or `{:error, reason}`.
  """
  def schedule_push(app, pushes, server \\ @name) do
    with {:ok, pushes} <- valid_pushes(app, pushes, now()) do
      GenServer.call(server, {:pushes, app.id, pushes})
    end
  end

  @doc "The app's booked notifications, soonest first."
  def scheduled_pushes(app, server \\ @name) do
    case get(app.id, server) do
      {:ok, a} -> Map.get(a, :pushes, [])
      :error -> []
    end
  end

  @doc ~s(A notification of the app's own, now: `%{"title", "body", "path", "tag"}`.)
  def push(app, n) do
    with {:ok, [n]} <-
           valid_pushes(
             app,
             [
               %{
                 "key" => n["tag"] || "now",
                 "at" => now(),
                 "title" => n["title"],
                 "body" => n["body"] || "",
                 "path" => n["path"]
               }
             ],
             now()
           ) do
      Loom.Push.notify_app(app.id, %{
        "title" => n.title,
        "body" => n.body,
        "path" => n.path,
        "tag" => n.key
      })

      :ok
    end
  end

  defp valid_pushes(app, pushes, now) when is_list(pushes) and length(pushes) <= @max_pushes do
    name = view(app).name

    Enum.reduce_while(pushes, {:ok, []}, fn
      %{} = p, {:ok, acc} ->
        with key when is_binary(key) and byte_size(key) in 1..64 <- p["key"] || p[:key],
             at when is_integer(at) and at >= now - @push_late and at <= now + @push_ahead <-
               p["at"] || p[:at],
             body when is_binary(body) and byte_size(body) <= 600 <- p["body"] || p[:body],
             title when is_binary(title) and byte_size(title) <= 200 <-
               p["title"] || p[:title] || name,
             path when is_binary(path) and byte_size(path) <= 300 <- p["path"] || p[:path] || "" do
          {:cont, {:ok, [%{key: key, at: at, title: title, body: body, path: path} | acc]}}
        else
          _ ->
            {:halt,
             {:error,
              "a push is {key (1-64 bytes), at (ms, now to 62 days on), body, title?, path?}"}}
        end

      _other, _acc ->
        {:halt, {:error, "a push is an object"}}
    end)
    |> case do
      {:ok, list} -> {:ok, list |> Enum.uniq_by(& &1.key) |> Enum.sort_by(& &1.at)}
      error -> error
    end
  end

  defp valid_pushes(_app, _pushes, _now),
    do: {:error, "pushes is a list of at most #{@max_pushes}"}

  @doc false
  # The booked notifications due by `now`: `{send, drop, keep}`; one more than
  # `@push_late` past its time is dropped unsent.
  def due_pushes(pushes, now) do
    {due, keep} = Enum.split_with(pushes, &(&1.at <= now))
    {send, drop} = Enum.split_with(due, &(now - &1.at <= @push_late))
    {send, drop, keep}
  end

  @doc "Post to the user's bell in the app's name; `key` updates an open one."
  def notify(app, attrs) do
    Loom.Notices.post(
      %{kind: "app", id: "app:" <> app.id, name: view(app).name},
      Map.take(attrs, ["summary", "priority", "key", "needs", "detail"])
    )
  end

  defp event(id, event),
    do: Phoenix.PubSub.broadcast(Loom.PubSub, topic(id), {:app_event, id, event})

  defp logs_dir do
    dir = Path.join(Store.home(), "apps-log")
    File.mkdir_p!(dir)
    dir
  end

  # A line a call, for what an app has cost.
  defp log(id, entry) do
    File.write(
      Path.join(logs_dir(), id <> ".usage.jsonl"),
      Jason.encode!(Map.put(entry, :at, now())) <> "\n",
      [:append]
    )
  end

  defp now, do: System.system_time(:millisecond)

  # ── Server ────────────────────────────────────────────────────────────────

  @impl true
  def init(opts) do
    path = Keyword.get(opts, :path, path())
    Phoenix.PubSub.subscribe(Loom.PubSub, Agent.turns_topic())
    if Keyword.get(opts, :schedule, true), do: Process.send_after(self(), :tick, 60_000)

    {:ok,
     %{
       path: path,
       apps: load(path),
       checked_at: DateTime.utc_now(),
       push: Keyword.get(opts, :push, &Loom.Push.notify_app/2)
     }}
  end

  @impl true
  def handle_call(:list, _from, state), do: {:reply, Map.values(state.apps), state}
  def handle_call({:get, id}, _from, state), do: {:reply, Map.fetch(state.apps, id), state}

  def handle_call({:put, id, dir, project_id}, _from, state) do
    with true <-
           (is_binary(id) and Regex.match?(@id, id)) ||
             {:error, "an app id is lowercase letters, digits and dashes"},
         true <- is_binary(dir) || {:error, "dir is a path"},
         dir = Path.expand(dir),
         {:ok, _manifest} <- manifest(%{dir: dir}),
         {:ok, _project} <- project(project_id) do
      old = Map.get(state.apps, id, %{installed_at: now(), jobs: %{}})
      app = Map.merge(old, %{id: id, dir: dir, project_id: project_id})
      state = save(put_in(state.apps[id], app))
      {:reply, {:ok, app}, state}
    else
      {:error, reason} -> {:reply, {:error, reason}, state}
    end
  end

  def handle_call({:pushes, id, pushes}, _from, state) do
    case state.apps[id] do
      nil -> {:reply, {:error, :not_found}, state}
      app -> {:reply, {:ok, pushes}, save(put_in(state.apps[id], Map.put(app, :pushes, pushes)))}
    end
  end

  def handle_call({:delete, id}, _from, state) do
    if Map.has_key?(state.apps, id) do
      state = save(%{state | apps: Map.delete(state.apps, id)})
      {:reply, :ok, state}
    else
      {:reply, {:error, :not_found}, state}
    end
  end

  @impl true
  def handle_cast({:ran, id, name, result}, state) do
    case state.apps[id] do
      nil ->
        {:noreply, state}

      app ->
        jobs = Map.update(app.jobs, name, result, &Map.merge(&1, result))
        {:noreply, save(put_in(state.apps[id], %{app | jobs: jobs}))}
    end
  end

  # Each minute: every job whose expression matched since the last look. One
  # missed while Loom was down is skipped, as `Loom.Cron`'s are.
  @impl true
  def handle_info(:tick, state) do
    now = DateTime.utc_now()

    for app <- Map.values(state.apps),
        {:ok, manifest} <- [manifest(app)],
        {name, job} <- jobs(manifest),
        due?(job, manifest, state.checked_at, now) do
      Task.Supervisor.start_child(Loom.Agent.TaskSupervisor, fn -> run_job(app, name) end)
    end

    Process.send_after(self(), :tick, 60_000)
    {:noreply, send_pushes(%{state | checked_at: now}, System.system_time(:millisecond))}
  end

  # A turn of an app's session is over: its frontend is told.
  def handle_info({:turn_ended, session, %{kind: "app:" <> rest} = summary}, state) do
    with [id, agent] <- String.split(rest, ":", parts: 2) do
      event(id, %{
        type: "turn",
        session: session,
        agent: agent,
        ok: match?({:ok, _}, summary[:outcome])
      })
    end

    {:noreply, state}
  end

  def handle_info(_other, state), do: {:noreply, state}

  defp send_pushes(state, now) do
    {apps, changed} =
      Enum.map_reduce(state.apps, false, fn {id, app}, changed ->
        case due_pushes(Map.get(app, :pushes, []), now) do
          {[], [], _keep} ->
            {{id, app}, changed}

          {send, _drop, keep} ->
            for p <- send,
                do:
                  state.push.(id, %{
                    "title" => p.title,
                    "body" => p.body,
                    "path" => p.path,
                    "tag" => p.key
                  })

            {{id, Map.put(app, :pushes, keep)}, true}
        end
      end)

    if changed, do: save(%{state | apps: Map.new(apps)}), else: state
  end

  @doc false
  # Whether a job's expression, read `utc_offset` minutes east of UTC (the
  # job's, else the manifest's, else UTC), matched in (`from`, `to`].
  def due?(job, manifest, from, to) do
    offset =
      case job["utc_offset"] || manifest["utc_offset"] do
        n when is_integer(n) and n >= -720 and n <= 840 -> n
        _ -> 0
      end

    with cron when is_binary(cron) <- job["cron"],
         {:ok, expr} <- Expr.parse(cron),
         {:ok, at} <- Expr.next(expr, DateTime.add(from, offset * 60, :second)) do
      DateTime.compare(DateTime.add(at, -offset * 60, :second), to) != :gt
    else
      _ -> false
    end
  end

  defp project(id) do
    case Loom.Projects.get(id) do
      {:ok, project} -> {:ok, project}
      :error -> {:error, "no such project"}
    end
  end

  defp load(path) do
    with {:ok, body} <- File.read(path),
         {:ok, %{"apps" => apps}} when is_list(apps) <- Jason.decode(body) do
      for %{"id" => id, "dir" => dir, "project_id" => project} = a <- apps, into: %{} do
        jobs =
          for {name, %{} = j} <- a["jobs"] || %{}, into: %{} do
            {name,
             %{
               last_run_at: j["last_run_at"],
               last_session: j["last_session"],
               last_error: j["last_error"]
             }}
          end

        pushes =
          for %{"key" => k, "at" => at} = p <- a["pushes"] || [], is_binary(k), is_integer(at) do
            %{
              key: k,
              at: at,
              title: p["title"] || "",
              body: p["body"] || "",
              path: p["path"] || ""
            }
          end

        {id,
         %{
           id: id,
           dir: dir,
           project_id: project,
           installed_at: a["installed_at"],
           jobs: jobs,
           pushes: pushes
         }}
      end
    else
      _ -> %{}
    end
  end

  defp save(state) do
    File.mkdir_p!(Path.dirname(state.path))
    tmp = state.path <> ".tmp"
    File.write!(tmp, Jason.encode!(%{apps: Map.values(state.apps)}, pretty: true))
    File.rename!(tmp, state.path)
    state
  end
end
