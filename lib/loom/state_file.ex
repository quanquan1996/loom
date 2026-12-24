defmodule Loom.StateFile do
  @moduledoc """
  What a module does with a JSON state file of its own that it cannot read:
  the file is moved aside, not left for the next save to overwrite, since what
  is in it is the user's and may be recovered by hand.
  """

  require Logger

  @doc "Move the unreadable file at `path` to `path.bad-<unix time>`; `who` names its owner in the log."
  @spec set_aside(Path.t(), module(), term()) :: :ok
  def set_aside(path, who, reason) do
    aside = "#{path}.bad-#{System.os_time(:second)}"

    case File.rename(path, aside) do
      :ok ->
        Logger.error("#{inspect(who)} cannot read #{path} (#{why(reason)}); moved it to #{aside}")

      {:error, error} ->
        Logger.error(
          "#{inspect(who)} cannot read #{path} (#{why(reason)}), nor move it aside: #{inspect(error)}"
        )
    end
  end

  # Not the whole term: a file that parses but has the wrong shape would put
  # the user's data in the log.
  defp why({:error, reason}) when is_atom(reason), do: inspect(reason)
  defp why({:error, %Jason.DecodeError{position: at}}), do: "not JSON at byte #{at}"
  defp why(_), do: "not the shape expected"
end
