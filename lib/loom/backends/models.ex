defmodule Loom.Backends.Models do
  @moduledoc """
  The models an agent CLI offers, asked of the CLI itself so the model menu
  follows its updates (`GET /api/backends/:kind/models`):

  - Antigravity: `agy models`, a line per model, `id<TAB>name`; the thinking
    level is part of the id.
  - Kiro: `kiro-cli chat --list-models`, a table whose `*` marks the default
    (`auto`, left out: the menu's "Default" is it).

  Any other CLI lists none here (`nil`), and the menu keeps its own list.
  Nothing is cached: the page keeps the last answer and asks again.
  """

  alias Loom.Backends.Usage

  @type model :: %{id: String.t(), name: String.t() | nil}

  @spec fetch(Loom.Agent.Backend.kind()) :: {:ok, [model] | nil} | {:error, String.t()}
  def fetch(:agy) do
    with {:ok, out} <- Usage.run(Loom.Agent.Backend.Agy.executables(), ["models"]),
         do: nonempty(parse_agy(out), out)
  end

  def fetch(:kiro) do
    with {:ok, out} <- Usage.run(["kiro-cli"], ["chat", "--list-models"]),
         do: nonempty(parse_kiro(out), out)
  end

  def fetch(_kind), do: {:ok, nil}

  @doc false
  def parse_agy(out) do
    for line <- String.split(out, "\n"),
        [id, name] <- [String.split(String.trim(line), "\t", parts: 2)],
        Regex.match?(~r/^[a-z0-9][a-z0-9.\-]*$/, id),
        do: %{id: id, name: String.trim(name)}
  end

  @doc false
  def parse_kiro(out) do
    text = String.replace(out, ~r/\e\[[0-9;?]*[A-Za-z]/, "")

    for [_, default, id] <- Regex.scan(~r/^\s*(\*?)\s*([a-z0-9][a-z0-9.\-]*)\s+[\d.]+x credits/m, text),
        default != "*",
        do: %{id: id, name: nil}
  end

  # An answer with no models in it is the CLI saying something else.
  defp nonempty([], out),
    do: {:error, out |> String.split("\n", trim: true) |> List.first("no models") |> String.slice(0, 200)}

  defp nonempty(models, _out), do: {:ok, models}
end
