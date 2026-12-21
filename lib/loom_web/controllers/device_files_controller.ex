defmodule LoomWeb.DeviceFilesController do
  @moduledoc """
  A device's screen in the browser takes files: dropped ones go to the
  device's Downloads folder, a pasted picture onto its clipboard. See
  `Loom.DeviceFiles` for the device's side.

  `PUT /api/devices/:id/files?upload=&offset=&size=&name=` — a dropped file in
  parts, appended here (a proxy in front may cap a request's body). Each part
  is answered with `{received}`, the last with `{path}` once the device has
  it; a part that does not start where the file ends is a 409 with
  `{received}`, so a lost reply costs one part.

  `PUT /api/devices/:id/clipboard` — a PNG, in one request.
  """
  use LoomWeb, :controller

  alias Loom.DeviceFiles

  @max 100 * 1024 * 1024
  @part_max 9 * 1024 * 1024
  @clip_max 25 * 1024 * 1024
  @stale_s 24 * 3600

  def upload(conn, %{
        "id" => id,
        "upload" => upload,
        "offset" => offset,
        "size" => size,
        "name" => name
      }) do
    with {:ok, upload} <- upload_id(upload),
         {offset, ""} <- Integer.parse(offset),
         {size, ""} <- Integer.parse(size),
         true <- (size >= 0 && size <= @max) || {:too_big, size} do
      path = Path.join(dir(), upload)
      if offset == 0, do: sweep()
      have = if offset == 0, do: 0, else: file_size(path)

      cond do
        offset != have ->
          conn |> put_status(409) |> json(%{received: have})

        true ->
          case append(conn, path, offset, size) do
            {:ok, conn, received} when received < size ->
              json(conn, %{received: received})

            {:ok, conn, _whole} ->
              result = DeviceFiles.save(id, name, path)
              File.rm(path)
              answer(conn, result, fn saved -> %{path: saved, name: saved |> String.split(["/", "\\"]) |> List.last()} end)

            {:error, conn, status, message} ->
              File.rm(path)
              conn |> put_status(status) |> json(%{error: message})
          end
      end
    else
      {:too_big, _} ->
        conn |> put_status(413) |> json(%{error: "a file sent to a device is capped at 100 MB"})

      _ ->
        conn |> put_status(400) |> json(%{error: "upload, offset, size and name are required"})
    end
  end

  def upload(conn, _params),
    do: conn |> put_status(400) |> json(%{error: "upload, offset, size and name are required"})

  def clipboard(conn, %{"id" => id}) do
    File.mkdir_p!(dir())

    path =
      Path.join(dir(), "clip-" <> Base.url_encode64(:crypto.strong_rand_bytes(9), padding: false))

    case append(conn, path, 0, @clip_max) do
      {:ok, conn, 0} ->
        File.rm(path)
        conn |> put_status(400) |> json(%{error: "no picture"})

      {:ok, conn, _size} ->
        result = DeviceFiles.clipboard(id, path)
        File.rm(path)
        answer(conn, result, fn -> %{ok: true} end)

      {:error, conn, _status, _message} ->
        File.rm(path)

        conn
        |> put_status(413)
        |> json(%{error: "a picture for the clipboard is capped at 25 MB"})
    end
  end

  defp answer(conn, :ok, body), do: json(conn, body.())
  defp answer(conn, {:ok, value}, body), do: json(conn, body.(value))

  defp answer(conn, {:error, :unknown}, _),
    do: conn |> put_status(404) |> json(%{error: "no such device"})

  defp answer(conn, {:error, message}, _) when is_binary(message),
    do: conn |> put_status(502) |> json(%{error: message})

  # This request's body onto the file, up to `limit` bytes in all.
  defp append(conn, path, offset, limit) do
    File.mkdir_p!(Path.dirname(path))
    {:ok, io} = File.open(path, if(offset == 0, do: [:write, :binary], else: [:append, :binary]))

    try do
      body(conn, io, offset, min(limit, offset + @part_max), limit)
    after
      File.close(io)
    end
  end

  defp body(conn, io, written, part_end, limit) do
    case read_body(conn, length: 1_000_000, read_length: 1_000_000) do
      {state, data, conn} when state in [:ok, :more] ->
        written = written + byte_size(data)

        cond do
          written > limit or written > part_end -> {:error, conn, 413, "too large"}
          IO.binwrite(io, data) != :ok -> {:error, conn, 500, "could not keep the file"}
          state == :more -> body(conn, io, written, part_end, limit)
          true -> {:ok, conn, written}
        end

      {:error, _reason} ->
        {:error, conn, 400, "the upload was interrupted"}
    end
  end

  defp upload_id(id) do
    if Regex.match?(~r/\A[0-9a-f]{16,64}\z/, id), do: {:ok, id}, else: :error
  end

  defp file_size(path) do
    case File.stat(path) do
      {:ok, %{size: size}} -> size
      _ -> 0
    end
  end

  # Parts of uploads that never finished.
  defp sweep do
    now = System.os_time(:second)

    for name <- File.ls!(dir()),
        path = Path.join(dir(), name),
        {:ok, %{mtime: mtime}} <- [File.stat(path, time: :posix)],
        now - mtime > @stale_s,
        do: File.rm(path)
  rescue
    _ -> :ok
  end

  defp dir, do: Path.join([Loom.Agent.Store.home(), "tmp", "device-files"])
end
