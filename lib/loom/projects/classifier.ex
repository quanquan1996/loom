defmodule Loom.Projects.Classifier do
  @moduledoc """
  Which of the user's projects a new session belongs to, if any.

  A `Loom.OneShot`, told the projects and asked for one id or `NONE`. It runs
  once the first turn is over, on what the user asked and what the agent
  answered: a first message alone often names a customer or a tool only the
  agent, with its memory, knows the place of. What a project's instructions say
  it holds matters as much. Measured on 35 real sessions, picked for being hard:
  16 right on the message alone with haiku, 34 on both, with the projects
  described, with sonnet — which also answered faster. See `Loom.Agent.Session`.

  Anything that goes wrong — no `claude`, a timeout, an answer that is not one
  of the ids — is "no project": a session left where the user made it.
  """

  require Logger

  # Enough of each project to tell them apart.
  @instructions_shown 300
  @message_shown 2000
  @model "sonnet"

  @doc """
  A project id from `projects`, or nil. `messages` is the conversation so far,
  oldest first, as `{"user" | "agent", text}`.
  """
  def classify(_messages, []), do: nil

  def classify(messages, projects) do
    case Loom.OneShot.ask(prompt(projects), excerpt(messages), model: @model) do
      {:ok, answer} ->
        pick(answer, projects)

      {:error, reason} ->
        Logger.warning(
          "Loom.Projects.Classifier: no answer (#{inspect(reason) |> String.slice(0, 200)})"
        )

        nil
    end
  end

  @doc false
  # The first thing asked and the last thing answered: what came between is the
  # agent saying what it is about to look at.
  def excerpt(messages) do
    asked = Enum.find_value(messages, "", fn {who, text} -> who == "user" && text end)

    answered =
      messages |> Enum.reverse() |> Enum.find_value("", fn {who, text} -> who == "agent" && text end)

    """
    <user>
    #{String.slice(asked, 0, @message_shown)}
    </user>
    <assistant>
    #{String.slice(answered, 0, @message_shown)}
    </assistant>
    """
  end

  @doc false
  # Public for the tests: the answer is the model's, so only an id it was given
  # counts, whatever else it wrote around it.
  def pick(answer, projects) when is_binary(answer) do
    ids = Enum.map(projects, & &1.id)

    case Regex.scan(~r/p_[A-Za-z0-9_-]+/, answer)
         |> List.flatten()
         |> Enum.filter(&(&1 in ids))
         |> Enum.uniq() do
      [id] -> id
      _ -> nil
    end
  end

  def pick(_answer, _projects), do: nil

  defp prompt(projects) do
    listed =
      Enum.map_join(projects, "\n", fn p ->
        about =
          p.instructions
          |> to_string()
          |> String.replace(~r/\s+/, " ")
          |> String.slice(0, @instructions_shown)

        "#{p.id}: #{p.name}" <> if(about == "", do: "", else: " — #{about}")
      end)

    """
    You file a new conversation into one of the user's projects. The user's \
    first message and the assistant's reply to it follow. Reply with only the id \
    of the one project it clearly belongs to, or NONE if it does not clearly \
    belong to any. Do not answer the message itself.

    Projects:
    #{listed}
    """
  end
end
