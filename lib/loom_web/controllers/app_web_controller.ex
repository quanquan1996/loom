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
  sends the browser to sign in and come back. Anything else gets a 401 —
  but the web manifest and the icons, which a browser installing the app asks
  for without cookies (`public?/1`), and the service worker for the app's own
  notifications (`_sw.js`, Loom's, the same for every app).

  Signing in happens at `/apps/<id>/_signin`, which is Loom's own shell under
  the app's address rather than at `/`: an app added to a Home Screen is an
  application whose scope is its own directory, and a phone opens anything
  outside that in a browser sheet with a storage of its own — the token would
  be kept there, and the app would ask again for ever.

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
      # Signing in, at an address of the app's own: Loom's shell, which asks
      # for the password and then goes on to `next`. See the moduledoc.
      parts == ["_signin"] ->
        LoomWeb.SpaController.index(conn, params)

      # The app's service worker, for its own notifications: Loom's, the
      # same for every app, scoped to the app's directory. Nothing secret.
      parts == ["_sw.js"] ->
        conn
        |> put_resp_content_type("text/javascript")
        |> put_resp_header("cache-control", "no-cache")
        |> send_file(200, Path.join(:code.priv_dir(:loom), "app-sdk/app-sw.js"))

      not signed_in?(conn) and page? ->
        gate(conn)

      public?(parts) ->
        serve(conn, id, rel, false)

      not signed_in?(conn) ->
        conn |> put_resp_content_type("text/plain") |> send_resp(401, "unauthorized")

      true ->
        serve(conn, id, rel, page?)
    end
  end

  defp serve(conn, id, rel, page?) do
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

  # What a browser fetches without the cookie when it installs the app: the
  # web manifest and the icons (`icon*`, `apple-touch-icon*`, `favicon*`).
  # A name and a picture, which the installed app shows on the screen anyway.
  defp public?([]), do: false

  defp public?(parts) do
    name = List.last(parts)
    ext = Path.extname(name)

    ext == ".webmanifest" or
      (ext in ~w(.png .svg .ico) and Regex.match?(~r/\A(icon|apple-touch-icon|favicon)/, name))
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
    const signIn = () => location.replace(location.pathname.split("/").slice(0, 3).join("/") + "/_signin?next=" + encodeURIComponent(here))
    const token = localStorage.getItem("loom_token")
    if (!token) return signIn()
    // A cookie the browser will not keep must not loop: twice within ten
    // seconds is that, and later is the cookie having run out.
    const last = Number(sessionStorage.getItem("loom_app_gate") || 0)
    if (Date.now() - last < 10000) {
      document.getElementById("m").textContent = "Could not open the app: this browser is not keeping Loom's cookie."
      return
    }
    sessionStorage.setItem("loom_app_gate", String(Date.now()))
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
