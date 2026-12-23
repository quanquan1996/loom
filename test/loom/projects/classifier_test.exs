defmodule Loom.Projects.ClassifierTest do
  use ExUnit.Case, async: true

  alias Loom.Projects.Classifier

  @projects [%{id: "p_blog", name: "Blog"}, %{id: "p_app-1", name: "App"}]

  test "only an id it was given counts" do
    assert Classifier.pick("p_blog", @projects) == "p_blog"
    assert Classifier.pick("  p_app-1\n", @projects) == "p_app-1"
    assert Classifier.pick("It belongs to p_blog (p_blog).", @projects) == "p_blog"
    assert Classifier.pick("NONE", @projects) == nil
    assert Classifier.pick("p_other", @projects) == nil
    # Two answers are no answer.
    assert Classifier.pick("p_blog or p_app-1", @projects) == nil
    assert Classifier.pick(nil, @projects) == nil
  end

  test "it reads the first question and the last answer" do
    text =
      Classifier.excerpt([
        {"user", "about Mondo"},
        {"agent", "Looking that up."},
        {"agent", "Mondo is a customer." <> String.duplicate("x", 5000)}
      ])

    assert text =~ "about Mondo"
    assert text =~ "Mondo is a customer."
    refute text =~ "Looking that up."
    assert String.length(text) < 2200
    # An attachment alone, or a turn that failed before a word.
    assert Classifier.excerpt([]) =~ "<user>"
  end

  test "no projects, no call" do
    assert Classifier.classify([{"user", "anything"}], []) == nil
  end
end
