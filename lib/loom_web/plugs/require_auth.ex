defmodule LoomWeb.Plugs.RequireAuth do
  @moduledoc """
  Rejects API requests lacking a valid bearer token, and puts the login it
  names (`Loom.Auth`) in `conn.assigns.login`.
  """
  import Plug.Conn

  def init(opts), do: opts

  def call(conn, _opts) do
    case get_req_header(conn, "authorization") do
      ["Bearer " <> "lat_" <> _ = header] ->
        app_key(conn, String.replace_prefix(header, "Bearer ", ""))

      ["Bearer " <> token] ->
        login(conn, Loom.Auth.verify_token(token))

      _ ->
        deny(conn, 401, "unauthorized")
    end
  end

  defp login(conn, {:ok, login}), do: assign(conn, :login, login)
  defp login(conn, _), do: deny(conn, 401, "unauthorized")

  # An app key (`Loom.Apps.Tokens`) acts for one app: only that app's files,
  # reminders and `me`, nothing else in Loom.
  defp app_key(conn, token) do
    case Loom.Apps.Tokens.verify(token) do
      {:ok, app} ->
        case conn.path_info do
          ["api", "apps", ^app | rest] ->
            if Loom.Apps.Tokens.allowed?(conn.method, rest),
              do: conn |> assign(:login, "app:" <> app) |> assign(:app_key, app),
              else: deny(conn, 403, "an app key can't do this")

          _ ->
            deny(conn, 403, "an app key can't do this")
        end

      :error ->
        deny(conn, 401, "unauthorized")
    end
  end

  defp deny(conn, status, msg) do
    conn
    |> put_resp_content_type("application/json")
    |> send_resp(status, Jason.encode!(%{error: msg}))
    |> halt()
  end
end
