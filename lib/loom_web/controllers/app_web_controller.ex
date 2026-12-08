defmodule LoomWeb.AppWebController do
  @moduledoc """
  An app's frontend (`Loom.Apps`), served under `/apps/<id>/` so it can be
  opened as a page of its own and added to a home screen.

  ## Who may load it

  A page is navigated to, and a navigation cannot carry the bearer token the
  API asks for. So the token travels in a cookie, `loom_app`, that only these
  routes read (`Path=/apps`, `HttpOnly`): `POST /api/apps/cookie`, which takes
  the token the usual way, sets it. Without a good cookie, a page request gets
  a small page of Loom's own that makes that call with the token Loom's
  frontend keeps in `localStorage` and reloads — or, with no token there,
  sends the browser to sign in at `/` and come back. Anything else gets a 401.

  The cookie is never accepted by the API itself, so another site cannot ride
  on it.

  ## Trust

  An app's script runs on Loom's origin and can do what Loom's frontend can.
  That is the user's choice — an app is their own code, installed by them —
  and why an app's agents cannot write where its frontend is (`Loom.Apps`).
  """
  use LoomWeb, :controller

  alias Loom.Apps

  @cookie "loom_app"
  @max_age 30 * 24 * 60 * 60

  # POST /api/apps/cookie — behind `RequireAuth`.
  def cookie(conn, _params) do
    ["Bearer " <> token] = get_req_header(conn, "authorization")

    conn
    |> put_resp_cookie(@cookie, token,
      path: "/apps",
      http_only: true,
      same_site: "Lax",
      secure: https?(conn),
      max_age: @max_age
    )
    |> json(%{ok: true})
  end

  # GET /apps/loom.js — what an app's page talks to Loom with. Nothing secret.
  def sdk(conn, _params) do
    conn
    |> put_resp_content_type("text/javascript")
    |> put_resp_header("cache-control", "no-cache")
    |> send_file(200, Path.join(:code.priv_dir(:loom), "app-sdk/loom.js"))
  end

  # GET /apps/:id — relative URLs in the page need the slash, which the
  # router does not tell apart.
  def root(conn, %{"id" => id} = params) do
    if String.ends_with?(conn.request_path, "/"),
      do: show(conn, params),
      else: redirect(conn, to: "/apps/#{id}/")
  end

  # GET /apps/:id/*path
  def show(conn, %{"id" => id} = params) do
    parts = Map.get(params, "path", [])
    rel = Path.join(["." | parts])
    page? = parts == [] or Path.extname(List.last(parts)) in ["", ".html"]

    cond do
      not signed_in?(conn) and page? ->
        gate(conn)

      not signed_in?(conn) ->
        conn |> put_resp_content_type("text/plain") |> send_resp(401, "unauthorized")

      true ->
        with {:ok, app} <- Apps.get(id),
             {:ok, path} <- file(app, rel, page?) do
          conn
          |> put_resp_content_type(MIME.from_path(path), nil)
          # An app is updated by `git pull`: always ask, answered 304 when unchanged.
          |> put_resp_header("cache-control", "no-cache")
          |> fresh_or_send(path)
        else
          _ -> conn |> put_resp_content_type("text/plain") |> send_resp(404, "not found")
        end
    end
  end

  # A page the app's own router names falls back to its shell.
  defp file(app, rel, page?) do
    case Apps.web_file(app, rel) do
      {:ok, path} -> {:ok, path}
      :error when page? -> Apps.web_file(app, ".")
      :error -> :error
    end
  end

  defp fresh_or_send(conn, path) do
    stat = File.stat!(path, time: :posix)
    etag = ~s("#{stat.size}-#{stat.mtime}")
    conn = put_resp_header(conn, "etag", etag)

    if etag in get_req_header(conn, "if-none-match"),
      do: send_resp(conn, 304, ""),
      else: send_file(conn, 200, path)
  end

  defp signed_in?(conn) do
    conn = fetch_cookies(conn)
    match?({:ok, _}, Loom.Auth.verify_token(conn.req_cookies[@cookie]))
  end

  defp https?(conn),
    do: conn.scheme == :https or get_req_header(conn, "x-forwarded-proto") == ["https"]

  @gate """
  <!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Loom</title>
  <body style="font:15px system-ui;color:#888;display:grid;place-items:center;height:100vh;margin:0">
  <p id="m">…</p>
  <script>
  (async () => {
    const here = location.pathname + location.search + location.hash
    const signIn = () => location.replace("/?next=" + encodeURIComponent(here))
    const token = localStorage.getItem("loom_token")
    if (!token) return signIn()
    // Once per tab: a cookie the browser will not keep must not loop.
    if (sessionStorage.getItem("loom_app_gate") === here) {
      document.getElementById("m").textContent = "Could not open the app: this browser is not keeping Loom's cookie."
      return
    }
    sessionStorage.setItem("loom_app_gate", here)
    const res = await fetch("/api/apps/cookie", { method: "POST", headers: { authorization: "Bearer " + token } }).catch(() => null)
    if (res && res.ok) return location.reload()
    if (res && res.status === 401) { localStorage.removeItem("loom_token"); return signIn() }
    document.getElementById("m").textContent = "Loom is not answering. Reload to try again."
    sessionStorage.removeItem("loom_app_gate")
  })()
  </script>
  """

  defp gate(conn) do
    conn
    |> put_resp_content_type("text/html")
    |> put_resp_header("cache-control", "no-store")
    |> send_resp(200, @gate)
  end
end
