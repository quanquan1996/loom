defmodule Loom.Apps.Tokens do
  @moduledoc """
  App keys: a bearer token that acts for one app and nothing else, for a
  device or script that feeds an app's data — a phone pushing its texts and
  calls into the app that shows them.

  Such a key reaches only `/api/apps/<its app>/…`, and there only the app's
  files (read, list, write, delete), its reminders (`notify`, `reminders`)
  and `me`; never `ask`, sessions or jobs, which spend money, and never any
  other app or the rest of Loom. A lost device costs that one app's data:
  revoke its key (`loom-app revoke-token`) and it stops working at once.

  Keys are made from a shell on this host (`loom-app token <id> <name>`) and
  shown once. Only their SHA-256 is kept, in `~/.loom/app-tokens.json`:
  `[%{"app", "name", "hash", "created_at"}]`.
  """

  @prefix "lat_"

  def prefix, do: @prefix

  defp path, do: Path.join(Loom.Agent.Store.home(), "app-tokens.json")

  defp hash(token), do: :crypto.hash(:sha256, token) |> Base.encode16(case: :lower)

  defp read do
    with {:ok, body} <- File.read(path()),
         {:ok, list} when is_list(list) <- Jason.decode(body) do
      list
    else
      {:error, :enoent} ->
        []

      # Read on every request, so a read that failed for the moment (no file
      # descriptors left) must not cost good keys: it fails this call only.
      {:error, reason} when is_atom(reason) ->
        raise File.Error, reason: reason, action: "read file", path: path()

      other ->
        Loom.StateFile.set_aside(path(), __MODULE__, other)
        []
    end
  end

  defp write(list) do
    tmp = path() <> ".tmp"
    File.mkdir_p!(Path.dirname(path()))
    File.write!(tmp, Jason.encode!(list, pretty: true))
    File.chmod!(tmp, 0o600)
    File.rename!(tmp, path())
  end

  @doc "A new key for `app` (an installed app's id), named `name` (unique per app). The token is returned once."
  def create(app, name) when is_binary(app) and is_binary(name) and name != "" do
    case Loom.Apps.get(app) do
      {:ok, _} ->
        token = @prefix <> Base.url_encode64(:crypto.strong_rand_bytes(32), padding: false)

        entry = %{
          "app" => app,
          "name" => name,
          "hash" => hash(token),
          "created_at" =>
            DateTime.utc_now() |> DateTime.truncate(:second) |> DateTime.to_iso8601()
        }

        list = Enum.reject(read(), &(&1["app"] == app and &1["name"] == name))
        write(list ++ [entry])
        {:ok, token}

      _ ->
        {:error, "no such app"}
    end
  end

  def create(_app, _name), do: {:error, "an app id and a name are needed"}

  @doc "The app a key acts for."
  def verify(@prefix <> _ = token) do
    h = hash(token)

    case Enum.find(read(), &Plug.Crypto.secure_compare(&1["hash"] || "", h)) do
      %{"app" => app} -> {:ok, app}
      _ -> :error
    end
  end

  def verify(_), do: :error

  @doc "Every key, without its hash."
  def list, do: Enum.map(read(), &Map.delete(&1, "hash"))

  def revoke(app, name) do
    list = read()
    kept = Enum.reject(list, &(&1["app"] == app and &1["name"] == name))
    if length(kept) == length(list), do: :error, else: write(kept)
  end

  @doc """
  Whether a request is one an app key may make: `segments` is the path after
  `/api/apps/<app>/`.
  """
  def allowed?(method, segments)
  def allowed?("GET", ["me"]), do: true
  def allowed?(m, ["files" | _]) when m in ~w(GET PUT DELETE), do: true
  def allowed?("POST", ["notify"]), do: true
  def allowed?("POST", ["reminders"]), do: true
  def allowed?(_, _), do: false
end
