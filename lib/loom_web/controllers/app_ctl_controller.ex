defmodule LoomWeb.AppCtlController do
  @moduledoc """
  `loom-app` (`rel/loom-app`): installing, listing and removing apps
  (`Loom.Apps`) from a shell on this host. Behind `NodeCliAuth`.
  """
  use LoomWeb, :controller

  alias Loom.Apps

  def list(conn, _params) do
    apps =
      for view <- Apps.list() do
        {:ok, app} = Apps.get(view.id)
        Map.put(view, :dir, app.dir)
      end

    json(conn, %{apps: apps})
  end

  # `project` is a project's id; without one, `new_project` names one to make.
  def put(conn, %{"id" => id, "dir" => dir} = params) do
    with {:ok, project} <- project(params),
         {:ok, app} <- Apps.put(id, dir, project) do
      json(conn, app |> Apps.view() |> Map.put(:dir, app.dir))
    else
      {:error, reason} ->
        conn
        |> put_status(:unprocessable_entity)
        |> json(%{error: if(is_binary(reason), do: reason, else: inspect(reason))})
    end
  end

  def put(conn, _params),
    do: conn |> put_status(:unprocessable_entity) |> json(%{error: "id and dir are needed"})

  def delete(conn, %{"id" => id}) do
    case Apps.delete(id) do
      :ok -> json(conn, %{ok: true})
      _ -> conn |> put_status(:not_found) |> json(%{error: "no such app"})
    end
  end

  defp project(%{"project" => id}) when is_binary(id), do: {:ok, id}

  defp project(%{"new_project" => name}) when is_binary(name) do
    with {:ok, project} <- Loom.Projects.create(%{"name" => name}), do: {:ok, project.id}
  end

  # An app already installed keeps its project.
  defp project(%{"id" => id}) do
    case Apps.get(id) do
      {:ok, app} -> {:ok, app.project_id}
      :error -> {:error, "a new app needs a project: --project ID or --new-project NAME"}
    end
  end
end
