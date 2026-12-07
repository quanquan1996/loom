defmodule LoomWeb.TunnelController do
  @moduledoc "Settings → P2P tunnels (`Loom.Tunnels`)."
  use LoomWeb, :controller

  # GET /api/tunnels
  def index(conn, _params), do: json(conn, %{tunnels: Loom.Tunnels.list()})

  # POST /api/tunnels — name, from, from_port, to, to_port.
  def create(conn, params) do
    case Loom.Tunnels.create(params) do
      {:ok, _} -> json(conn, %{tunnels: Loom.Tunnels.list()})
      {:error, msg} -> conn |> put_status(422) |> json(%{error: msg})
    end
  end

  # DELETE /api/tunnels/:id
  def delete(conn, %{"id" => id}) do
    :ok = Loom.Tunnels.delete(id)
    json(conn, %{tunnels: Loom.Tunnels.list()})
  end

  # PUT /api/tunnels/:id/switch — `on`.
  def switch(conn, %{"id" => id, "on" => on}) when is_boolean(on) do
    case Loom.Tunnels.switch(id, on) do
      :ok -> json(conn, %{tunnels: Loom.Tunnels.list()})
      {:error, msg} -> conn |> put_status(404) |> json(%{error: msg})
    end
  end

  def switch(conn, _params), do: conn |> put_status(422) |> json(%{error: "invalid"})
end
