defmodule Loom.Agent.Status do
  @moduledoc """
  The statuses a session can be in, and which of them count as busy.

    * `:idle` — nothing running, nothing parked.
    * `:classifying` — a new session's first message waits while
      `Loom.Projects.Classifier` picks its project. No turn exists yet, so
      there is nothing to steer into or stop: messages wait in the queue and
      go out with the first, and an interrupt simply parks them.
    * `:starting` — the backend was asked to begin and has not said anything.
    * `:running` — a turn is in flight.
    * `:interrupted` — stopped; the queue is parked until the user types.

  Busy is everything that will start or finish a turn on its own. Every check
  of the kind "is this session in the middle of something" goes through
  `busy/1` or `busy?/1`, so that a new status cannot be forgotten in one of
  them — that is how the classification wait, once a flag beside `:starting`,
  kept breaking one transition at a time.
  """

  @busy [:classifying, :starting, :running]

  @doc "Guard form of `busy?/1`."
  defguard busy(status) when status in @busy

  @doc "Whether a session in `status` will start or finish a turn on its own."
  def busy?(status), do: status in @busy
end
