defmodule LoomWeb.AppController do
  @moduledoc """
  What an app's frontend asks of Loom (`Loom.Apps`), under `/api/apps`, with
  the same bearer token as Loom's own frontend. `priv/app-sdk/loom.js` wraps
  these for a page.

      GET    /api/apps                           the installed apps
      GET    /api/apps/:id/me                    this app
      GET    /api/apps/:id/files?prefix=         its data files
      GET    /api/apps/:id/files/*path           one of them
      PUT    /api/apps/:id/files/*path           written whole, from the body
      DELETE /api/apps/:id/files/*path
      POST   /api/apps/:id/ask                   `agent`, `prompt` → `text`; nothing kept
      GET    /api/apps/:id/sessions
      POST   /api/apps/:id/sessions              `agent`, `title` → a session
      GET    /api/apps/:id/sessions/:sid         its messages
      POST   /api/apps/:id/sessions/:sid/messages  `text` → the reply, streamed
      POST   /api/apps/:id/sessions/:sid/stop
      DELETE /api/apps/:id/sessions/:sid
      POST   /api/apps/:id/jobs/:name/run        a manifest job, now
      POST   /api/apps/:id/notify                `summary`, `priority`, … → the bell
      GET    /api/apps/:id/push                  the key to subscribe with, and what is booked
      POST   /api/apps/:id/push                  `title`, `body`, `path`, `tag` → the app's devices, now
      PUT    /api/apps/:id/push/scheduled        `pushes`: every booked notification, replaced
      POST   /api/apps/:id/push/subscriptions    `subscription`, `origin`, `test` → this device, for the app
      DELETE /api/apps/:id/push/subscriptions    `endpoint`
      GET    /api/apps/:id/events                files written, turns ended (SSE)

  ## Streams

  `messages` answers as server-sent events when asked to (`stream: true` in
  the body; not by `Accept`, which the API's pipeline holds to JSON): `text` for each piece of the reply as it is written,
  `tool` when the agent uses one, then `done` with the whole reply or `error`.
  Otherwise it waits and answers once, with `text`. Either way the turn goes
  on if the page goes away; `GET …/sessions/:sid` has what it said.
  """
  use LoomWeb, :controller

  alias Loom.Agent
  alias Loom.Apps

  # How long a waiting request is held before it is told the turn goes on.
  @turn_timeout :timer.minutes(30)
  @keepalive 20_000

  def index(conn, _params), do: json(conn, %{apps: Apps.list()})

  def me(conn, %{"id" => id}) do
    with_app(conn, id, fn app -> json(conn, Apps.view(app)) end)
  end

  # ── Files ─────────────────────────────────────────────────────────────────

  def files(conn, %{"id" => id} = params) do
    with_app(conn, id, fn app ->
      case Apps.list_data(app, params["prefix"] || "") do
        {:ok, files} -> json(conn, %{files: files})
        _ -> json(conn, %{files: []})
      end
    end)
  end

  def file(conn, %{"id" => id, "path" => parts}) do
    with_app(conn, id, fn app ->
      with {:ok, path} <- Apps.data_path(app, Path.join(parts)),
           true <- File.regular?(path) do
        conn
        |> put_resp_content_type(MIME.from_path(path), nil)
        |> put_resp_header("cache-control", "no-store")
        |> send_file(200, path)
      else
        _ -> error(conn, 404, "no such file")
      end
    end)
  end

  def put_file(conn, %{"id" => id, "path" => parts}) do
    with_app(conn, id, fn app ->
      with {:ok, body, conn} <- body(conn),
           :ok <- Apps.write_data(app, Path.join(parts), body) do
        json(conn, %{ok: true})
      else
        {:error, reason} -> error(conn, 422, reason)
      end
    end)
  end

  def delete_file(conn, %{"id" => id, "path" => parts}) do
    with_app(conn, id, fn app ->
      case Apps.delete_data(app, Path.join(parts)) do
        :ok -> json(conn, %{ok: true})
        {:error, reason} -> error(conn, 422, reason)
      end
    end)
  end

  # JSON arrives parsed (`Plug.Parsers`), and is written as it would be read
  # back; anything else arrives as it was sent.
  defp body(%{body_params: %Plug.Conn.Unfetched{}} = conn), do: read_all(conn, [])

  defp body(%{body_params: %{"_json" => value}} = conn), do: {:ok, Jason.encode!(value), conn}

  defp body(%{body_params: params} = conn) do
    if json?(conn),
      do: {:ok, Jason.encode!(params), conn},
      else: read_all(conn, [])
  end

  defp json?(conn) do
    case get_req_header(conn, "content-type") do
      [type | _] -> String.starts_with?(type, "application/json")
      _ -> false
    end
  end

  defp read_all(conn, acc) do
    case read_body(conn, length: 25_000_000) do
      {:ok, chunk, conn} -> {:ok, IO.iodata_to_binary([acc, chunk]), conn}
      {:more, _chunk, _conn} -> {:error, "the file is too large"}
      {:error, _} -> {:error, "the upload was cut short"}
    end
  end

  # ── Agents ────────────────────────────────────────────────────────────────

  def ask(conn, %{"id" => id} = params) do
    with_app(conn, id, fn app ->
      case Apps.ask(app, params["agent"], params["prompt"]) do
        {:ok, text} -> json(conn, %{text: text})
        {:error, reason} -> error(conn, 422, reason)
      end
    end)
  end

  def sessions(conn, %{"id" => id}) do
    with_app(conn, id, fn app -> json(conn, %{sessions: Apps.sessions(app)}) end)
  end

  def create_session(conn, %{"id" => id} = params) do
    with_app(conn, id, fn app ->
      case Apps.start_session(app, params["agent"], title: params["title"]) do
        {:ok, session} ->
          conn |> put_status(:created) |> json(%{id: session, agent: params["agent"]})

        {:error, reason} ->
          error(conn, 422, reason)
      end
    end)
  end

  def session(conn, %{"id" => id, "sid" => sid}) do
    with_session(conn, id, sid, fn _app ->
      messages =
        sid
        |> Loom.Agent.Store.read_events(2000)
        |> Enum.reverse()
        |> Enum.flat_map(fn
          %{kind: :user, payload: %{text: text}, at: at} ->
            [%{role: "user", text: text, at: at}]

          %{kind: :assistant_text, payload: %{text: text}, at: at} ->
            [%{role: "agent", text: text, at: at}]

          %{kind: :error, payload: %{message: text}, at: at} ->
            [%{role: "error", text: text, at: at}]

          _ ->
            []
        end)

      json(conn, %{id: sid, busy: Agent.busy?(sid), messages: messages})
    end)
  end

  def message(conn, %{"id" => id, "sid" => sid} = params) do
    with_session(conn, id, sid, fn app ->
      Phoenix.PubSub.subscribe(Loom.PubSub, Agent.topic(sid))
      Phoenix.PubSub.subscribe(Loom.PubSub, Agent.turns_topic())

      case Apps.submit(app, sid, params["text"]) do
        {:ok, _how} ->
          # A session that dies mid-turn announces nothing: watch it.
          with [{pid, _}] <- Registry.lookup(Loom.Agent.Registry, sid), do: Process.monitor(pid)

          if params["stream"] == true,
            do: conn |> sse() |> stream_turn(sid, deadline()),
            else: await_turn(conn, sid, deadline())

        {:error, :not_found} ->
          error(conn, 404, "no such session")

        {:error, reason} ->
          error(conn, 422, reason)
      end
    end)
  end

  def stop(conn, %{"id" => id, "sid" => sid}) do
    with_session(conn, id, sid, fn _app ->
      if Agent.exists?(sid), do: Agent.interrupt(sid)
      json(conn, %{ok: true})
    end)
  end

  def delete_session(conn, %{"id" => id, "sid" => sid}) do
    with_session(conn, id, sid, fn app ->
      Apps.delete_session(app, sid)
      json(conn, %{ok: true})
    end)
  end

  defp deadline, do: System.monotonic_time(:millisecond) + @turn_timeout

  defp await_turn(conn, sid, deadline) do
    receive do
      {:turn_ended, ^sid, %{outcome: {:ok, text}}} -> json(conn, %{text: text || ""})
      {:turn_ended, ^sid, %{outcome: {:error, message}}} -> error(conn, 502, message)
      {:DOWN, _ref, :process, _pid, _reason} -> error(conn, 502, "the session stopped")
    after
      max(deadline - System.monotonic_time(:millisecond), 0) ->
        conn |> put_status(:accepted) |> json(%{running: true})
    end
  end

  defp stream_turn(conn, sid, deadline) do
    receive do
      {:agent_delta, ^sid, %{type: :text, chunk: chunk}} ->
        conn |> emit("text", %{text: chunk}) |> continue(sid, deadline)

      {:agent_event, ^sid, %{kind: :tool_use, payload: payload}} ->
        conn |> emit("tool", %{name: payload[:name]}) |> continue(sid, deadline)

      {:turn_ended, ^sid, %{outcome: {:ok, text}}} ->
        conn |> emit("done", %{text: text || ""}) |> closed()

      {:turn_ended, ^sid, %{outcome: {:error, message}}} ->
        conn |> emit("error", %{error: message}) |> closed()

      {:DOWN, _ref, :process, _pid, _reason} ->
        conn |> emit("error", %{error: "the session stopped"}) |> closed()

      _other ->
        stream_turn(conn, sid, deadline)
    after
      @keepalive ->
        if System.monotonic_time(:millisecond) > deadline,
          do: conn |> emit("running", %{}) |> closed(),
          else: conn |> comment() |> continue(sid, deadline)
    end
  end

  # The page went away: the turn goes on without it.
  defp continue({:error, _}, _sid, _deadline), do: :closed
  defp continue(conn, sid, deadline), do: stream_turn(conn, sid, deadline)

  defp closed({:error, conn}), do: conn
  defp closed(conn), do: conn

  # ── Jobs, notices, events ─────────────────────────────────────────────────

  def run_job(conn, %{"id" => id, "name" => name}) do
    with_app(conn, id, fn app ->
      case Apps.run_job(app, name) do
        {:ok, session} -> json(conn, %{session: session})
        {:error, reason} -> error(conn, 422, reason)
      end
    end)
  end

  def notify(conn, %{"id" => id} = params) do
    with_app(conn, id, fn app ->
      case Apps.notify(app, params) do
        {:ok, notice} -> json(conn, %{id: notice["id"] || notice[:id]})
        {:error, reason} -> error(conn, 422, reason)
      end
    end)
  end

  # ── The app's own notifications (`Loom.Push.notify_app/3`) ───────────────

  def push_info(conn, %{"id" => id}) do
    with_app(conn, id, fn app ->
      json(conn, %{key: Loom.Push.public_key(), scheduled: Apps.scheduled_pushes(app)})
    end)
  end

  def push(conn, %{"id" => id} = params) do
    with_app(conn, id, fn app ->
      case Apps.push(app, Map.take(params, ~w(title body path tag))) do
        :ok -> json(conn, %{ok: true})
        {:error, reason} -> error(conn, 422, reason)
      end
    end)
  end

  def schedule_push(conn, %{"id" => id} = params) do
    with_app(conn, id, fn app ->
      case Apps.schedule_push(app, params["pushes"]) do
        {:ok, booked} -> json(conn, %{scheduled: booked})
        {:error, reason} -> error(conn, 422, reason)
      end
    end)
  end

  def push_subscribe(conn, %{"id" => id, "subscription" => sub, "origin" => origin} = params) do
    with_app(conn, id, fn app ->
      opts = [app: app.id, name: Apps.view(app).name, test: params["test"] == true]

      case Loom.Push.subscribe(sub, origin, opts) do
        :ok -> json(conn, %{ok: true})
        {:error, :invalid} -> error(conn, 422, "invalid subscription")
      end
    end)
  end

  def push_subscribe(conn, _params), do: error(conn, 422, "invalid subscription")

  def push_unsubscribe(conn, %{"id" => id, "endpoint" => endpoint}) when is_binary(endpoint) do
    with_app(conn, id, fn _app ->
      Loom.Push.unsubscribe(endpoint)
      json(conn, %{ok: true})
    end)
  end

  def push_unsubscribe(conn, _params), do: error(conn, 422, "endpoint required")

  def events(conn, %{"id" => id}) do
    with_app(conn, id, fn _app ->
      Phoenix.PubSub.subscribe(Loom.PubSub, Apps.topic(id))
      conn |> sse() |> emit("ready", %{}) |> stream_events(id)
    end)
  end

  defp stream_events({:error, conn}, _id), do: conn

  defp stream_events(conn, id) do
    receive do
      {:app_event, ^id, %{type: type} = event} ->
        conn |> emit(type, Map.delete(event, :type)) |> stream_events(id)

      _other ->
        stream_events(conn, id)
    after
      @keepalive -> conn |> comment() |> stream_events(id)
    end
  end

  # ── Plumbing ──────────────────────────────────────────────────────────────

  defp sse(conn) do
    conn
    |> put_resp_content_type("text/event-stream")
    |> put_resp_header("cache-control", "no-cache, no-transform")
    # Asks a proxy in front not to hold the stream back.
    |> put_resp_header("x-accel-buffering", "no")
    |> send_chunked(200)
  end

  # `{:error, conn}` once the other end is gone, which every caller passes on.
  defp emit({:error, _} = gone, _event, _data), do: gone

  defp emit(conn, event, data) do
    case chunk(conn, "event: #{event}\ndata: #{Jason.encode!(data)}\n\n") do
      {:ok, conn} -> conn
      {:error, _} -> {:error, conn}
    end
  end

  defp comment({:error, _} = gone), do: gone

  defp comment(conn) do
    case chunk(conn, ": keep-alive\n\n") do
      {:ok, conn} -> conn
      {:error, _} -> {:error, conn}
    end
  end

  defp with_app(conn, id, fun) do
    case Apps.get(id) do
      {:ok, app} -> finish(conn, fun.(app))
      :error -> error(conn, 404, "no such app")
    end
  end

  defp with_session(conn, id, sid, fun) do
    with_app(conn, id, fn app ->
      if Apps.owns?(app, sid), do: fun.(app), else: error(conn, 404, "no such session")
    end)
  end

  # A stream that ended because the page left hands back no conn of its own.
  defp finish(_conn, %Plug.Conn{} = conn), do: conn
  defp finish(conn, _other), do: conn

  defp error(conn, status, reason) do
    message = if is_binary(reason), do: reason, else: inspect(reason)
    conn |> put_status(status) |> json(%{error: message})
  end
end
