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
    * **reminders** — what an app tells the user, in the bell's Reminders
      tab, apart from the agents' notices: every app's there, none in
      Notifications. Sent now (`remind/2`, and `notify/2`, the older name), or
      booked ahead with the words the page already knows (`book/2`), which
      this server keeps and turns into a reminder on its minute tick — no
      model is asked. Each one also notifies the user's devices
      (`Loom.Push.notify_app/5`), and a tap opens Loom on the app. An app
      keeps one reminder per `tag`: a newer replaces the older.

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
  # Booked reminders: how many an app may hold, how far ahead, and how late
  # one is still worth sending (Loom was down at its time). Reminders shown
  # in the bell go after a week.
  @max_booked 60
  @book_ahead 62 * 24 * 3600 * 1000
  @book_late 2 * 3600 * 1000
  @reminder_ttl 7 * 24 * 3600 * 1000
  @reminders_per_app 20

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

  @doc """
  The directory an app's data is in: the folder of its project's workspace
  that the manifest's `data` names (one plain name, `词汇宝`), `data/` without
  one. The convention for what goes in it (`docs/apps.md`): at its top, what
  an AI reads — a README and a summary the page keeps up to date; the
  page's own files below, in `data/`.
  """
  def data_dir(app) do
    with {:ok, project} <- Loom.Projects.get(app.project_id) do
      {:ok, Path.join(Loom.Projects.workspace(project), data_folder(app))}
    else
      _ -> {:error, "the app's project is gone"}
    end
  end

  defp data_folder(app) do
    case manifest(app) do
      {:ok, %{"data" => name}} when is_binary(name) ->
        if plain_name?(name), do: name, else: "data"

      _ ->
        "data"
    end
  end

  # One folder name: no path, nothing hidden, no control characters.
  defp plain_name?(name) do
    byte_size(name) in 1..128 and String.valid?(name) and not String.starts_with?(name, ".") and
      not String.contains?(name, ["/", "\\"]) and not String.match?(name, ~r/[\x00-\x1f]/)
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

  @doc "Post to the user's bell in the app's name; `key` updates an open one."
  # The older call: an app's notice is a reminder like any other of the app's.
  def notify(app, attrs, server \\ @name)

  # With a priority it is a notice in the bell (`Loom.Notices`), as an agent's would
  # be: its band decides the notification, and a 0–1 rings Bark — the bell's own
  # rules (quiet nights, one urgent a day per source) hold for apps too.
  def notify(app, %{"priority" => p} = attrs, _server) when is_integer(p) do
    source = %{kind: "app", id: "app:" <> app.id, name: view(app).name}
    Loom.Notices.post(source, Map.take(attrs, ["summary", "priority", "key", "detail"]))
  end

  def notify(app, attrs, server) do
    remind(app, %{"body" => attrs["summary"], "tag" => attrs["key"] || "notice"}, server)
  end

  # ── Reminders ─────────────────────────────────────────────────────────────

  @doc """
  A reminder from the app now: `%{"body", "title", "tag"}` (title the app's
  name, tag `"now"` by default). In the bell's Reminders tab and on the
  user's devices. `{:ok, reminder}` or `{:error, reason}`.
  """
  def remind(app, attrs, server \\ @name) do
    with {:ok, [r]} <-
           valid_booked(app, [Map.merge(attrs, %{"key" => "now", "at" => now()})], now()) do
      GenServer.call(server, {:remind, app.id, r})
    end
  end

  @doc """
  Book the app's reminders ahead, replacing every one it booked before: a
  list of `%{"key", "at" (ms since the epoch), "body", "title", "tag"}`, at
  most #{@max_booked}, none more than 62 days on. Each becomes a reminder at
  its time; one missed by more than two hours is dropped. `{:ok, booked}`.
  """
  def book(app, list, server \\ @name) do
    with {:ok, list} <- valid_booked(app, list, now()) do
      GenServer.call(server, {:book, app.id, list})
    end
  end

  @doc "What the app has booked, soonest first."
  def booked(app, server \\ @name), do: GenServer.call(server, {:booked, app.id})

  @doc """
  The bell's Reminders tab: `%{open: [reminder], upcoming: [booked]}`, every
  app's, newest first and soonest first, each with the app's name and icon.
  """
  def reminders(server \\ @name), do: GenServer.call(server, :reminders)

  @doc "The user is done with a reminder."
  def done_reminder(id, server \\ @name), do: GenServer.call(server, {:done_reminder, id})

  defp valid_booked(app, list, now) when is_list(list) and length(list) <= @max_booked do
    name = view(app).name

    list
    |> Enum.reduce_while({:ok, []}, fn
      %{} = b, {:ok, acc} ->
        with key when is_binary(key) and byte_size(key) in 1..64 <- b["key"],
             at when is_integer(at) and at >= now - @book_late and at <= now + @book_ahead <-
               b["at"],
             body when is_binary(body) and byte_size(body) in 1..600 <- b["body"],
             title when is_binary(title) and byte_size(title) <= 200 <- b["title"] || name,
             tag when is_binary(tag) and byte_size(tag) in 1..64 <- b["tag"] || key do
          {:cont, {:ok, [%{key: key, at: at, title: title, body: body, tag: tag} | acc]}}
        else
          _ ->
            {:halt,
             {:error, "a reminder is {key, at (ms, now to 62 days on), body, title?, tag?}"}}
        end

      _other, _acc ->
        {:halt, {:error, "a reminder is an object"}}
    end)
    |> case do
      {:ok, list} -> {:ok, list |> Enum.uniq_by(& &1.key) |> Enum.sort_by(& &1.at)}
      error -> error
    end
  end

  defp valid_booked(_app, _list, _now), do: {:error, "a list of at most #{@max_booked} reminders"}

  @doc false
  # The booked reminders due by `now`: `{send, drop, keep}`; one more than
  # `@book_late` past its time is dropped unsent.
  def due_booked(list, now) do
    {due, keep} = Enum.split_with(list, &(&1.at <= now))
    {send, drop} = Enum.split_with(due, &(now - &1.at <= @book_late))
    {send, drop, keep}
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
    {booked, reminders} = load_reminders(path)

    {:ok,
     %{
       path: path,
       apps: load(path),
       booked: booked,
       reminders: reminders,
       checked_at: DateTime.utc_now(),
       notify: Keyword.get(opts, :notify, &Loom.Push.notify_app/4)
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

  def handle_call({:remind, id, r}, _from, state) do
    {r, state} = fire(state, id, r, now())
    {:reply, {:ok, r}, state |> save() |> broadcast()}
  end

  def handle_call({:book, id, list}, _from, state) do
    if Map.has_key?(state.apps, id) do
      {:reply, {:ok, list},
       %{state | booked: Map.put(state.booked, id, list)} |> save() |> broadcast()}
    else
      {:reply, {:error, :not_found}, state}
    end
  end

  def handle_call({:booked, id}, _from, state), do: {:reply, Map.get(state.booked, id, []), state}
  def handle_call(:reminders, _from, state), do: {:reply, reminders_view(state), state}

  def handle_call({:done_reminder, rid}, _from, state) do
    if Enum.any?(state.reminders, &(&1.id == rid)) do
      state = %{state | reminders: Enum.reject(state.reminders, &(&1.id == rid))}
      {:reply, :ok, state |> save() |> broadcast()}
    else
      {:reply, {:error, :not_found}, state}
    end
  end

  def handle_call({:delete, id}, _from, state) do
    if Map.has_key?(state.apps, id) do
      state =
        %{
          state
          | apps: Map.delete(state.apps, id),
            booked: Map.delete(state.booked, id),
            reminders: Enum.reject(state.reminders, &(&1.app == id))
        }

      {:reply, :ok, state |> save() |> broadcast()}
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
    {:noreply, tick_reminders(%{state | checked_at: now}, System.system_time(:millisecond))}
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

  # A reminder shown and sent: it replaces the app's open one with its tag.
  defp fire(state, id, b, at) do
    r = %{
      id: "r_" <> Base.url_encode64(:crypto.strong_rand_bytes(6), padding: false),
      app: id,
      title: b.title,
      body: b.body,
      tag: b.tag,
      at: at
    }

    mine =
      Enum.filter(state.reminders, &(&1.app == id and &1.tag != b.tag))
      |> Enum.take(@reminders_per_app - 1)

    others = Enum.reject(state.reminders, &(&1.app == id))
    state.notify.(b.title, b.body, id, b.tag)
    {r, %{state | reminders: [r | mine] ++ others}}
  end

  defp tick_reminders(state, now) do
    {state, changed} =
      Enum.reduce(state.booked, {state, false}, fn {id, list}, {state, changed} ->
        case due_booked(list, now) do
          {[], [], _} ->
            {state, changed}

          {send, _drop, keep} ->
            state = Enum.reduce(send, state, fn b, st -> st |> fire(id, b, now) |> elem(1) end)
            {%{state | booked: Map.put(state.booked, id, keep)}, true}
        end
      end)

    {kept, gone} = Enum.split_with(state.reminders, &(now - &1.at < @reminder_ttl))
    state = %{state | reminders: kept}
    if changed or gone != [], do: state |> save() |> broadcast(), else: state
  end

  defp reminders_view(state) do
    meta = fn id ->
      case state.apps[id] do
        nil ->
          nil

        app ->
          v = view(app)
          %{app_name: v.name, icon: v.icon && "/apps/#{id}/#{v.icon}"}
      end
    end

    open =
      for r <- Enum.sort_by(state.reminders, &(-&1.at)), m = meta.(r.app), do: Map.merge(r, m)

    upcoming =
      for {id, [b | _]} <- state.booked, m = meta.(id) do
        Map.merge(%{app: id, title: b.title, body: b.body, tag: b.tag, at: b.at}, m)
      end
      |> Enum.sort_by(& &1.at)

    %{open: open, upcoming: upcoming}
  end

  defp broadcast(state) do
    Phoenix.PubSub.broadcast(
      Loom.PubSub,
      Agent.lobby_topic(),
      {:reminders, reminders_view(state)}
    )

    state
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

        {id,
         %{id: id, dir: dir, project_id: project, installed_at: a["installed_at"], jobs: jobs}}
      end
    else
      {:error, :enoent} ->
        %{}

      other ->
        Loom.StateFile.set_aside(path, __MODULE__, other)
        %{}
    end
  end

  # From the same file, read just before load/1, which is the one that moves an
  # unreadable file aside.
  defp load_reminders(path) do
    with {:ok, body} <- File.read(path), {:ok, %{} = data} <- Jason.decode(body) do
      booked =
        for {id, list} <- data["booked"] || %{}, is_list(list), into: %{} do
          {id,
           for(
             %{"key" => k, "at" => at} = b <- list,
             is_integer(at),
             do: %{key: k, at: at, title: b["title"], body: b["body"], tag: b["tag"] || k}
           )}
        end

      reminders =
        for %{"id" => rid, "app" => app, "at" => at} = r <- data["reminders"] || [],
            is_integer(at) do
          %{id: rid, app: app, at: at, title: r["title"], body: r["body"], tag: r["tag"]}
        end

      {booked, reminders}
    else
      _ -> {%{}, []}
    end
  end

  defp save(state) do
    File.mkdir_p!(Path.dirname(state.path))
    tmp = state.path <> ".tmp"
    body = %{apps: Map.values(state.apps), booked: state.booked, reminders: state.reminders}
    File.write!(tmp, Jason.encode!(body, pretty: true))
    File.rename!(tmp, state.path)
    state
  end
end
