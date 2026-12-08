defmodule Loom.Voice do
  @moduledoc """
  Voice calls: talking with an agy session out loud, from the browser.

  agy (1.5.26) has a live voice mode, `/voice live`: Gemini Live hears the
  user and speaks, and hands anything that needs work to the agent of the
  same conversation, which can use its tools as in any turn. It only runs in
  agy's terminal UI and uses the sound card of the machine agy runs on. Loom
  runs that UI here in a PTY (`Loom.Voice.Call`) and gives it a sound card
  that is the browser: agy plays and records with `paplay` / `parec` when
  `PULSE_SERVER` is set, and on its PATH those are `priv/voice/shim.py`, which
  carries the PCM over a unix socket to the call and on to the browser's
  channel (`LoomWeb.VoiceChannel`).

  The call is on the session's own agy conversation (`agy --conversation`),
  so typing in the chat afterwards carries on from what was said, and what was
  said is added to the chat when the call ends: agy writes it down in
  `~/.gemini/antigravity-cli/voice_chats/<conversation>.json`.

  One call per session; one live voice stream per Google account (agy says so
  when a second starts).
  """

  alias Loom.Voice.Call

  @doc "Start a call in session `id`, or find the one already going."
  def start(id) do
    case DynamicSupervisor.start_child(Loom.Voice.Supervisor, {Call, id: id}) do
      {:ok, pid} -> {:ok, pid}
      {:error, {:already_started, pid}} -> {:ok, pid}
      {:error, {reason, _}} -> {:error, reason}
      {:error, reason} -> {:error, reason}
    end
  end

  @doc "Whether session `id` is in a call."
  def active?(id), do: Registry.lookup(Loom.Voice.Registry, id) != []

  @doc """
  Receive the call's messages in `pid`: `{:voice, :state, map}`,
  `{:voice, :audio, pcm}` (24 kHz mono s16le), `{:voice, :flush}` (drop what
  is queued: agy stopped speaking), `{:voice, :caption, line}`. Returns the
  state now, or `:none` when there is no call.
  """
  def subscribe(id, pid) do
    if active?(id), do: call(id, {:subscribe, pid}), else: :none
  end

  @doc "The user's microphone, 16 kHz mono s16le."
  def mic(id, pcm), do: GenServer.cast(Call.via(id), {:mic, pcm})

  def mute(id, muted?), do: GenServer.cast(Call.via(id), {:mute, muted?})

  def hang_up(id), do: GenServer.cast(Call.via(id), :hang_up)

  defp call(id, msg) do
    GenServer.call(Call.via(id), msg)
  catch
    :exit, _ -> :none
  end
end
