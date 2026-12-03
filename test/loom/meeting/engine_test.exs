defmodule Loom.Meeting.EngineTest do
  # The contract with a recogniser program, through a stand-in that keeps to
  # it: packets in, JSON lines out, labels and times as the page makes them.
  use ExUnit.Case, async: true

  alias Loom.Meeting.Engine

  @fake ~S"""
  import json, struct, sys
  print(json.dumps({"type": "ready"}), flush=True)
  got = {0: 0, 1: 0}
  args = sys.argv[1:]
  while True:
      head = sys.stdin.buffer.read(4)
      if len(head) < 4:
          break
      body = sys.stdin.buffer.read(struct.unpack(">I", head)[0])
      if body[:1] == b"A":
          got[body[1]] += len(body) - 2
      elif body[:1] == b"E":
          break
  me = {"type": "final", "track": "me", "text": "me %d" % got[0], "start": 1.0, "end": 2.0, "speaker": None}
  them = {"type": "final", "track": "them", "text": "them %s" % " ".join(args), "start": 0.5, "end": 1.0, "speaker": 1}
  short = {"type": "final", "track": "them", "text": "short", "start": 3.0, "end": 3.2, "speaker": -1}
  for line in (me, them, short, {"type": "done"}):
      print(json.dumps(line), flush=True)
  """

  @tag :tmp_dir
  test "audio in, labelled sentences out", %{tmp_dir: dir} do
    fake = Path.join(dir, "fake.py")
    File.write!(fake, @fake)

    {:ok, pid} = Engine.start("a_engine_test1", %{command: ["python3", fake], diarize: "them", tz: 480})
    assert :ok = Engine.await_ready(pid, 10_000)

    Engine.audio(pid, "me", :binary.copy(<<0, 0>>, 16_000))
    Engine.audio(pid, "them", :binary.copy(<<0, 0>>, 8_000))
    lines = Engine.drain(pid)

    assert [%{"speaker" => "我", "text" => "me 32000"}, them, short] = lines
    # The command gets --diarize appended.
    assert them == Map.put(them, "text", "them --diarize them")
    assert them["speaker"] == "对方2"
    assert short["speaker"] == "对方"
    # HH:MM:SS in the page's zone.
    assert Regex.match?(~r/\A\d\d:\d\d:\d\d\z/, them["at"])
  end
end
