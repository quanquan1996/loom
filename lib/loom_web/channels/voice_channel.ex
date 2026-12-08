defmodule LoomWeb.VoiceChannel do
  @moduledoc """
  A browser on a voice call, `voice:<session id>`; see `Loom.Voice`.

  Client → server:
    - "start"         : place the call (agy session only)
    - "mic", binary   : 16 kHz mono s16le, while live
    - "mute"          : %{"muted" => bool}
    - "hang_up"

  Server → client:
    - "state"         : %{phase: "starting" | "live" | "ending" | "ended" | "none",
                          muted, error, started_at, captions, live}
    - "audio", binary : 24 kHz mono s16le, agy speaking
    - "flush"         : drop what is queued to play
    - "caption"       : %{who: "user" | "agent", text}, as agy writes the call down
    - "live"          : %{lines: [caption]}, the call so far as agy shows it
  """
  use Phoenix.Channel

  alias Loom.Voice

  @impl true
  def join("voice:" <> id, _params, socket) do
    if Loom.Agent.Store.valid_id?(id) and Loom.Agent.exists?(id) do
      socket = assign(socket, :session_id, id)
      {:ok, state(Voice.subscribe(id, self())), socket}
    else
      {:error, %{reason: "unknown_session"}}
    end
  end

  @impl true
  def handle_in("start", _params, socket) do
    id = socket.assigns.session_id

    case Voice.start(id) do
      {:ok, _pid} ->
        {:reply, {:ok, state(Voice.subscribe(id, self()))}, socket}

      {:error, reason} ->
        {:reply, {:error, %{reason: message(reason)}}, socket}
    end
  end

  def handle_in("mic", {:binary, pcm}, socket) do
    Voice.mic(socket.assigns.session_id, pcm)
    {:noreply, socket}
  end

  def handle_in("mute", %{"muted" => muted}, socket) do
    Voice.mute(socket.assigns.session_id, muted == true)
    {:noreply, socket}
  end

  def handle_in("hang_up", _params, socket) do
    Voice.hang_up(socket.assigns.session_id)
    {:noreply, socket}
  end

  @impl true
  def handle_info({:voice, :audio, pcm}, socket) do
    push(socket, "audio", {:binary, pcm})
    {:noreply, socket}
  end

  def handle_info({:voice, :flush}, socket) do
    push(socket, "flush", %{})
    {:noreply, socket}
  end

  def handle_info({:voice, :live, lines}, socket) do
    push(socket, "live", %{lines: lines})
    {:noreply, socket}
  end

  def handle_info({:voice, :caption, line}, socket) do
    push(socket, "caption", line)
    {:noreply, socket}
  end

  def handle_info({:voice, :state, view}, socket) do
    push(socket, "state", view)
    {:noreply, socket}
  end

  defp state(:none), do: %{phase: "none"}
  defp state(view), do: view

  defp message(reason) when is_binary(reason), do: reason
  defp message(reason), do: inspect(reason)
end
