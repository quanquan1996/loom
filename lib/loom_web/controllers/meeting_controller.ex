defmodule LoomWeb.MeetingController do
  @moduledoc "Meeting mode: speech models for the page, and sentences in; see `Loom.Meeting`."
  use LoomWeb, :controller

  alias Loom.Agent
  alias Loom.Meeting
  alias Loom.Meeting.Models
  alias Loom.Meeting.Recognizer

  # GET /api/meeting/recognizer — where meetings are recognised, and the server's side.
  def recognizer(conn, _params), do: json(conn, Recognizer.status())

  # PUT /api/meeting/recognizer — `place` ("browser" | "server"), `model`.
  def put_recognizer(conn, params), do: json(conn, Recognizer.put_config(params))

  # POST /api/meeting/recognizer/install — `model`: fetch what it needs.
  def install(conn, params),
    do: json(conn, Recognizer.install(params["model"] || Recognizer.config().model))

  # POST /api/agents/:id/meeting/audio?track=me|them — a second or so of the
  # meeting, as 8-bit mu-law at 16 kHz (G.711: half the bytes of PCM, still
  # good for speech), for the recogniser on the server.
  def audio(conn, %{"id" => id, "track" => track}) when track in ["me", "them"] do
    case read_body(conn, length: 1_000_000) do
      {:ok, body, conn} ->
        case Meeting.audio(id, track, ulaw_to_pcm(body)) do
          {:ok, view} -> json(conn, %{ok: true, meeting: view})
          {:error, why} -> conn |> put_status(:conflict) |> json(%{error: to_string(why)})
        end

      _ ->
        conn |> put_status(:request_entity_too_large) |> json(%{error: "too much audio at once"})
    end
  end

  def audio(conn, _params),
    do: conn |> put_status(:bad_request) |> json(%{error: "track: me or them"})

  # ITU-T G.711 mu-law to 16-bit little-endian PCM.
  @ulaw (for b <- 0..255 do
           u = Bitwise.bxor(b, 0xFF)
           t = Bitwise.bsl(Bitwise.band(u, 0x0F), 3) + 0x84
           t = Bitwise.bsl(t, Bitwise.bsr(Bitwise.band(u, 0x70), 4))
           v = if Bitwise.band(u, 0x80) != 0, do: 0x84 - t, else: t - 0x84
           <<v::little-signed-16>>
         end)
        |> List.to_tuple()

  defp ulaw_to_pcm(body), do: for(<<b <- body>>, into: <<>>, do: elem(@ulaw, b))

  # GET /api/meeting/models — ready (with the file list), downloading, or missing.
  def models(conn, _params), do: json(conn, Models.status())

  # POST /api/meeting/models — fetch them onto the server, if missing.
  def fetch(conn, _params), do: json(conn, Models.fetch())

  # GET /api/meeting/models/:bundle/:name — one file, for the page's workers.
  def file(conn, %{"bundle" => bundle, "name" => name}) do
    case Models.file(bundle, name) do
      nil ->
        conn |> put_status(:not_found) |> json(%{error: "no such file"})

      path ->
        type =
          cond do
            String.ends_with?(name, ".wasm") -> "application/wasm"
            String.ends_with?(name, ".js") -> "text/javascript"
            true -> "application/octet-stream"
          end

        conn
        |> put_resp_content_type(type, nil)
        |> put_resp_header("cache-control", "private, max-age=31536000, immutable")
        |> send_file(200, path)
    end
  end

  # POST /api/agents/:id/meeting — `action`: start | stop | cancel | ask | lines (+ `lines`).
  def update(conn, %{"id" => id, "action" => action} = params) do
    if Agent.exists?(id) do
      lines = params["lines"]

      result =
        case action do
          "start" -> Meeting.start(id, params["title"])
          "stop" -> Meeting.stop(id)
          "cancel" -> Meeting.cancel(id)
          "ask" -> Meeting.ask(id)
          "listen" -> Meeting.listen(id, params["diarize"], params["tz"])
          "lines" when is_list(lines) -> Meeting.lines(id, lines)
          _ -> {:error, :bad_action}
        end

      case result do
        :ok -> json(conn, %{ok: true, meeting: Meeting.info(id)})
        {:ok, view} -> json(conn, %{ok: true, meeting: view})
        {:error, why} -> conn |> put_status(:unprocessable_entity) |> json(%{error: to_string(why)})
      end
    else
      conn |> put_status(:not_found) |> json(%{error: "unknown session"})
    end
  end

  # GET /api/meeting/hotwords — the current list, for a page whose rev is stale.
  def hotwords(conn, _params),
    do: json(conn, %{hotwords: Meeting.hotwords(), rev: Meeting.hotwords_rev()})

  # GET /api/agents/:id/meeting — the running meeting, or null.
  def show(conn, %{"id" => id}), do: json(conn, %{meeting: Meeting.info(id)})
end
