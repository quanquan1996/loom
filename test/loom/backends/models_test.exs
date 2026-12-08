defmodule Loom.Backends.ModelsTest do
  use ExUnit.Case, async: true

  alias Loom.Backends.Models

  test "agy models: id and name per line, the banner left out" do
    out = """
    Fetching available models...
    gemini-4-neon-high\tGemini 4 Neon (High)
    gemini-pro-orchestrator-neon\tOrchestrator (Neon)
    claude-opus-5-5-high\tClaude Opus 5.5 (High)
    """

    assert Models.parse_agy(out) == [
             %{id: "gemini-4-neon-high", name: "Gemini 4 Neon (High)"},
             %{id: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)"},
             %{id: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)"}
           ]
  end

  test "kiro --list-models: the ids, the default (auto) left out" do
    out = """
    Available models (* = default):

    * auto                 1.00x credits      Models chosen by task
      claude-opus-5.5      2.00x credits      Claude Opus 5.5 model with 1M context window
      gpt-5.6-sol          4.40x credits      OpenAI GPT 5.6 Sol
    """

    assert Models.parse_kiro(out) == [
             %{id: "claude-opus-5.5", name: nil},
             %{id: "gpt-5.6-sol", name: nil}
           ]
  end

  test "an answer without models is nothing to list" do
    assert Models.parse_agy("Error: not signed in\n") == []
    assert Models.parse_kiro("error: not logged in") == []
  end

  test "other CLIs list none here" do
    assert Models.fetch(:grok) == {:ok, nil}
  end
end
