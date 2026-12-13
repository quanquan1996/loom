defmodule Loom.Whereabouts.Learner do
  @moduledoc """
  Learns a home's other public address.

  A home has an IPv4 network and an IPv6 one, and each device dials in to Loom
  over just one — often every home device over IPv6 — while a phone on the
  same Wi-Fi may come over IPv4. So now and then this asks one home device
  (`places.json`) for its address in the family it did not connect over, with
  `curl` and an address echo, and hands it to `Loom.Nodes` as one more address
  of that device (`Loom.Nodes.note_address/2`).

  The echoes are set with `config :loom, :address_echo, v4: url, v6: url`
  (`false` turns this off). Only home devices are asked, only while online,
  and only for a family none of them has yet; one answer per family is enough.
  """
  use GenServer
  require Logger

  @first :timer.seconds(20)
  @every :timer.minutes(15)
  # Answers over either family, and from mainland China too (ipify does not).
  @defaults [v4: "https://ifconfig.me/ip", v6: "https://ifconfig.me/ip"]

  def start_link(opts), do: GenServer.start_link(__MODULE__, opts, name: __MODULE__)

  @impl true
  def init(_opts) do
    if echoes() != [], do: Process.send_after(self(), :learn, @first)
    {:ok, nil}
  end

  @impl true
  def handle_info(:learn, state) do
    # Off the GenServer: an exec waits on the device.
    Task.start(&learn/0)
    Process.send_after(self(), :learn, @every)
    {:noreply, state}
  end

  def handle_info(_, state), do: {:noreply, state}

  defp learn do
    home = Loom.Whereabouts.home_names()
    devices = for d <- safe_addresses(), d.name in home, d.ip != nil, do: d

    for {family, url} <- echoes(),
        not Enum.any?(devices, fn d -> Enum.any?(d.recent, &(family_of(&1) == family)) end) do
      Enum.find_value(devices, fn d -> ask(d, family, url) end)
    end
  end

  defp ask(device, family, url) do
    curl = if device.os == "windows", do: "curl.exe", else: "curl"
    flag = if family == :v4, do: "-4", else: "-6"
    cmd = "#{curl} #{flag} -fsS --max-time 5 #{url}"

    with {:ok, 0, out, _} <- Loom.Tunnels.Device.exec(%{name: device.name}, cmd, 10),
         ip = String.trim(out),
         ^family <- family_of(ip) do
      Loom.Nodes.note_address(device.name, ip)
      true
    else
      _ -> nil
    end
  catch
    kind, reason ->
      Logger.debug("whereabouts: #{device.name}: #{inspect({kind, reason})}")
      nil
  end

  defp family_of(ip) do
    case :inet.parse_address(String.to_charlist(ip)) do
      {:ok, {_, _, _, _}} -> :v4
      {:ok, {_, _, _, _, _, _, _, _}} -> :v6
      _ -> nil
    end
  end

  defp echoes do
    case Application.get_env(:loom, :address_echo, @defaults) do
      list when is_list(list) ->
        Enum.filter(list, fn {f, u} -> f in [:v4, :v6] and is_binary(u) end)

      _ ->
        []
    end
  end

  defp safe_addresses do
    Loom.Nodes.addresses()
  catch
    :exit, _ -> []
  end
end
