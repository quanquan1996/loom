defmodule LoomWeb.BackendsController do
  @moduledoc "The agent CLIs this Loom offers (`Loom.Backends`), for Settings and the menus."
  use LoomWeb, :controller

  # GET /api/backends
  def show(conn, _params), do: json(conn, Loom.Backends.get())

  # PUT /api/backends — `enabled` (a list) and `default`.
  def update(conn, params) do
    case Loom.Backends.put(params) do
      {:ok, backends} -> json(conn, backends)
      {:error, :invalid} -> conn |> put_status(422) |> json(%{error: "invalid"})
    end
  end

  # GET /api/backends/:kind/usage — asks the CLI now (a few seconds).
  def usage(conn, %{"kind" => name}) do
    with {:ok, kind} <- Loom.Agent.Backend.parse(name),
         {:ok, usage} <- Loom.Backends.Usage.fetch(kind) do
      json(conn, Map.put(usage, :at, System.system_time(:millisecond)))
    else
      :error -> conn |> put_status(404) |> json(%{error: "unknown agent"})
      {:error, reason} -> conn |> put_status(502) |> json(%{error: reason})
    end
  end

  # GET /api/backends/:kind/models — asks the CLI now (a second or two);
  # `models` is null where the CLI lists none and the menu keeps its own.
  def models(conn, %{"kind" => name}) do
    with {:ok, kind} <- Loom.Agent.Backend.parse(name),
         {:ok, models} <- Loom.Backends.Models.fetch(kind) do
      json(conn, %{models: models})
    else
      :error -> conn |> put_status(404) |> json(%{error: "unknown agent"})
      {:error, reason} -> conn |> put_status(502) |> json(%{error: reason})
    end
  end
end
