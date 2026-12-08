defmodule Loom.Backends.Usage do
  @moduledoc """
  How much of its plan an agent CLI has left, asked of the CLI itself on
  demand (Settings → Backend agents → a row). Nothing is cached here: the
  page keeps the last answer and asks again when told to refresh.

  - Antigravity: `agy usage --json`, the Gemini and the Claude/GPT groups,
    each with a weekly and a 5-hour bucket (remaining fraction + reset time).
  - Kiro: the `/usage` slash command in a one-off `kiro-cli chat
    --no-interactive` (no model call): credits used of the plan, reset date.
  - Claude Code and Codex on Amazon Bedrock have no plan to run out of: a
    note says so.
  - Anything else: a note that the CLI reports no usage.

  A meter is `%{group, label, remaining, resets_at}` plus, where the CLI
  gives counts, `used` and `limit`. `remaining` is 0..1.
  """

  @timeout_s 40

  @type meter :: %{
          required(:group) => String.t() | nil,
          required(:label) => String.t(),
          required(:remaining) => float(),
          required(:resets_at) => String.t() | nil,
          optional(:used) => number(),
          optional(:limit) => number()
        }

  @spec fetch(Loom.Agent.Backend.kind()) ::
          {:ok, %{meters: [meter], plan: String.t() | nil, note: String.t() | nil}}
          | {:error, String.t()}
  def fetch(:agy) do
    with {:ok, out} <- run(Loom.Agent.Backend.Agy.executables(), ["usage", "--json"]) do
      parse_agy(out)
    end
  end

  def fetch(:kiro) do
    with {:ok, out} <- run(["kiro-cli"], ["chat", "--no-interactive", "/usage"]) do
      parse_kiro(out)
    end
  end

  def fetch(:claude_code) do
    if bedrock_claude?(),
      do: {:ok, note("Amazon Bedrock: billed per token, no plan quota.")},
      else: {:ok, note("Claude Code reports no usage outside its own /usage screen.")}
  end

  def fetch(:codex) do
    if bedrock_codex?(),
      do: {:ok, note("Amazon Bedrock: billed per token, no plan quota.")},
      else: {:ok, note("Codex reports no usage here yet.")}
  end

  def fetch(_kind), do: {:ok, note("This CLI reports no usage.")}

  defp note(text), do: %{meters: [], plan: nil, note: text}

  # ── Antigravity ─────────────────────────────────────────────────────────

  @doc false
  def parse_agy(out) do
    with {:ok, %{"command" => %{"data" => %{"groups" => groups}}}} <- Jason.decode(out) do
      meters =
        for group <- groups, bucket <- group["buckets"] || [] do
          %{
            group: group["name"],
            label: agy_label(bucket),
            remaining: bucket["remaining_fraction"] || 0.0,
            resets_at: real_time(bucket["reset_time"])
          }
        end

      {:ok, %{meters: meters, plan: nil, note: nil}}
    else
      {:ok, %{"status" => status} = reply} when status != "SUCCESS" ->
        {:error, reply["response"] || reply["error"] || status}

      _ ->
        {:error, first_line(out)}
    end
  end

  defp agy_label(%{"window" => "weekly"}), do: "Weekly"
  defp agy_label(%{"window" => "5h"}), do: "5 hours"

  defp agy_label(%{"id" => id} = bucket) when is_binary(id),
    do: if(String.ends_with?(id, "-5h"), do: "5 hours", else: bucket["name"] || id)

  defp agy_label(bucket), do: bucket["name"] || "Limit"

  # A bucket that has not been used yet says 1970: no reset is pending.
  defp real_time("1970" <> _), do: nil
  defp real_time(time) when is_binary(time), do: time
  defp real_time(_), do: nil

  # ── Kiro ────────────────────────────────────────────────────────────────

  @doc false
  def parse_kiro(out) do
    text = String.replace(out, ~r/\e\[[0-9;?]*[A-Za-z]/, "")

    case Regex.run(~r/Credits \(([\d.,]+) of ([\d.,]+) covered in plan\)/, text) do
      [_, used, limit] ->
        used = number(used)
        limit = number(limit)

        resets = with [_, date] <- Regex.run(~r/resets on (\d{4}-\d{2}-\d{2})/, text), do: date

        plan =
          with [_, plan] <- Regex.run(~r/\|\s*([A-Z][A-Z0-9 ]+?)\s*$/m, text),
               do: String.trim(plan)

        overage =
          with [_, state] <- Regex.run(~r/Overages:\s*(\w+)/, text),
               do: "Overages #{String.downcase(state)}."

        {:ok,
         %{
           meters: [
             %{
               group: nil,
               label: "Credits",
               used: used,
               limit: limit,
               remaining: if(limit > 0, do: max(0.0, 1 - used / limit), else: 0.0),
               resets_at: resets
             }
           ],
           plan: plan,
           note: overage
         }}

      _ ->
        {:error, first_line(text)}
    end
  end

  defp number(text) do
    {value, _} = text |> String.replace(",", "") |> Float.parse()
    value
  end

  # ── Running a CLI ───────────────────────────────────────────────────────

  # In a scratch directory, so neither CLI files it under a real project, and
  # under `timeout` so a hung CLI cannot hold the request. Also
  # `Loom.Backends.Models`'.
  @doc false
  def run(names, args) do
    case Enum.find_value(names, &find/1) do
      nil ->
        {:error, "not installed"}

      exe ->
        dir = Path.join(System.tmp_dir!(), "loom-usage")
        File.mkdir_p!(dir)

        case System.cmd("timeout", ["#{@timeout_s}", exe | args],
               cd: dir,
               env: Loom.ChildEnv.cmd_env(),
               stderr_to_stdout: true
             ) do
          {out, 0} -> {:ok, out}
          {_, 124} -> {:error, "timed out"}
          {out, _} -> {:error, first_line(out)}
        end
    end
  end

  defp find(name),
    do: System.find_executable(name) || existing(Path.expand("~/.local/bin/" <> name))

  defp existing(path), do: if(File.exists?(path), do: path)

  defp first_line(out) do
    out
    |> String.split("\n", trim: true)
    |> Enum.find("no answer", &(String.trim(&1) != ""))
    |> String.slice(0, 200)
  end

  # ── Bedrock or a plan ───────────────────────────────────────────────────

  defp bedrock_claude? do
    System.get_env("CLAUDE_CODE_USE_BEDROCK") in ["1", "true"] or
      with {:ok, body} <- File.read(Path.expand("~/.claude/settings.json")),
           {:ok, %{"env" => %{"CLAUDE_CODE_USE_BEDROCK" => on}}} <- Jason.decode(body) do
        on in ["1", "true", 1, true]
      else
        _ -> false
      end
  end

  defp bedrock_codex? do
    case File.read(Path.expand("~/.codex/config.toml")) do
      {:ok, body} -> Regex.match?(~r/^\s*model_provider\s*=\s*"amazon-bedrock"/m, body)
      _ -> false
    end
  end
end
