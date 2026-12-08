#!/usr/bin/env python3
"""parec / paplay for an agy voice call in Loom (`Loom.Voice.Call`).

agy's live voice mode records with `parec` and plays with `paplay` when
`PULSE_SERVER` is set (agy 1.5.26):

    parec --rate=16000 --channels=1 --format=s16le --latency-msec=40
    paplay --raw --rate=24000 --channels=1 --format=s16le --latency-msec=60

A call puts this script on agy's PATH under both names, and there is no sound
server: the audio goes to and from the call over the unix socket in
$LOOM_VOICE_SOCK, which carries it to the browser. The first line says which
way ("rec" or "play"), then raw PCM.

Playing is paced to real time, as a sound card would be: agy writes the
model's speech as fast as it comes, and keeps what has not been played yet, so
when the user talks over it agy can drop the rest. Taking it all at once
would leave seconds of speech queued in the browser that nobody can stop.
"""
import os
import socket
import sys
import time

LEAD = 0.25  # seconds of speech allowed ahead of real time


def opts(argv):
    rate, channels = 16000, 1
    path = None
    for a in argv:
        if a.startswith("--rate="):
            rate = int(a.split("=", 1)[1])
        elif a.startswith("--channels="):
            channels = int(a.split("=", 1)[1])
        elif not a.startswith("-"):
            path = a
    return rate, channels, path


def connect(way):
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.connect(os.environ["LOOM_VOICE_SOCK"])
    s.sendall(way.encode() + b"\n")
    return s


def rec():
    s = connect("rec")
    out = sys.stdout.buffer
    while True:
        b = s.recv(8192)
        if not b:
            return
        out.write(b)
        out.flush()


def play(rate, channels, path):
    s = connect("play")
    src = open(path, "rb") if path else sys.stdin.buffer
    per_sec = rate * 2 * channels
    chunk = per_sec // 50  # 20 ms
    start = time.monotonic()
    sent = 0  # seconds of audio sent
    while True:
        b = src.read(chunk)
        if not b:
            break
        s.sendall(b)
        sent += len(b) / per_sec
        ahead = sent - (time.monotonic() - start)
        if ahead < 0:
            # A gap in the speech: the clock starts again from now.
            start, sent = time.monotonic(), 0
        elif ahead > LEAD:
            time.sleep(ahead - LEAD)
    s.close()


def main():
    name = os.path.basename(sys.argv[0])
    rate, channels, path = opts(sys.argv[1:])
    try:
        if name == "parec":
            rec()
        elif name == "paplay":
            play(rate, channels, path)
    except (BrokenPipeError, ConnectionError, KeyboardInterrupt):
        pass


if __name__ == "__main__":
    main()
