"""Meeting mode's recogniser on the server: audio in, one JSON sentence per line out.

This is the reference implementation of the contract `Loom.Meeting.Engine`
speaks; any program that keeps to it can take its place. It runs
sherpa-onnx (https://github.com/k2-fsa/sherpa-onnx, Apache-2.0): Silero VAD
cuts each track into sentences, an offline model (Qwen3-ASR or SenseVoice)
turns each sentence into text, and on the track whose voices are told apart
a speaker embedding (3D-Speaker CAM++) says who spoke it. People answer each
other faster than VAD's pause, so there a "sentence" may hold two voices:
pyannote's segmentation model finds the turns in it first (--segmentation;
without it, one voice per sentence).

Standard library only, besides sherpa-onnx itself, which Loom unpacks from
its wheels into --py (no pip, venv or numpy needed).

stdin: packets, each a 4-byte big-endian length and then (hotwords first,
if any: the model loads with them, and "ready" follows the first packet):
  b"A" + track byte (0 = me, 1 = them) + 16 kHz mono s16le PCM
  b"H" + UTF-8 hotwords, one per line (a trailing " :score" is ignored)
  b"E"   end: finish what is buffered, print {"type": "done"}, exit
stdout: JSON lines:
  {"type": "ready"}
  {"type": "final", "track": "me"|"them", "text": str,
   "start": s, "end": s, "speaker": int|null}
     seconds on that track's own clock (samples received / 16000);
     speaker 0, 1, … stable for the meeting, -1 = a voice too short to tell,
     null = a track whose voices are not told apart
  {"type": "error", "message": str}
  {"type": "done"}
"""

import argparse
import array
import json
import os
import struct
import sys

RATE = 16000
TRACKS = ("me", "them")


def out(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--py", required=True, help="where sherpa-onnx's wheels are unpacked")
    p.add_argument("--kind", required=True, choices=["qwen3", "sensevoice"])
    p.add_argument("--model", required=True, help="the unpacked model directory")
    p.add_argument("--vad", required=True)
    p.add_argument("--speaker", required=True, help="speaker embedding model")
    p.add_argument("--segmentation", help="pyannote segmentation model")
    p.add_argument("--diarize", default="them", choices=["me", "them", "none"])
    p.add_argument("--threads", type=int, default=2)
    a = p.parse_args()

    sys.path.insert(0, a.py)
    import sherpa_onnx as so

    def recognizer(hotwords=""):
        m = a.model
        if a.kind == "qwen3":
            return so.OfflineRecognizer.from_qwen3_asr(
                conv_frontend=os.path.join(m, "conv_frontend.onnx"),
                encoder=os.path.join(m, "encoder.int8.onnx"),
                decoder=os.path.join(m, "decoder.int8.onnx"),
                tokenizer=os.path.join(m, "tokenizer"),
                num_threads=a.threads,
                max_new_tokens=160,  # 15 s of speech is well under this
                max_total_len=1024,
                hotwords=hotwords,
            )
        return so.OfflineRecognizer.from_sense_voice(
            model=os.path.join(m, "model.int8.onnx"),
            tokens=os.path.join(m, "tokens.txt"),
            num_threads=a.threads,
            use_itn=True,
        )

    def words_of(body):
        words = []
        for line in body.decode("utf-8", "replace").splitlines():
            w = line.strip()
            if " :" in w:
                w = w.rsplit(" :", 1)[0].strip()
            if w and not w.startswith("#"):
                words.append(w.replace(",", " "))
        # The prompt, the audio and the answer share a cap (1024 tokens):
        # keep the newest words — the file's own, after the defaults — to
        # about 300 tokens' worth.
        keep, size = [], 0
        for w in reversed(words):
            size += len(w) + 1
            if size > 1000:
                break
            keep.append(w)
        return ",".join(reversed(keep))

    rec = None  # built once the first packet says whether there are hotwords

    def vad():
        c = so.VadModelConfig()
        c.silero_vad.model = a.vad
        c.silero_vad.threshold = 0.5
        c.silero_vad.min_silence_duration = 0.6
        c.silero_vad.min_speech_duration = 0.25
        c.silero_vad.max_speech_duration = 15
        c.sample_rate = RATE
        c.num_threads = 1
        return so.VoiceActivityDetector(c, buffer_size_in_seconds=120)

    window = 512
    vads = {t: vad() for t in TRACKS}
    pending = {t: array.array("f") for t in TRACKS}  # samples short of a VAD window
    # The last HISTORY samples of each track, and the track sample index of its
    # first: a sentence is cut from here, from a little before VAD heard it
    # start (VAD hears a word a syllable late).
    history = {t: array.array("f") for t in TRACKS}
    hist_at = {t: 0 for t in TRACKS}
    HISTORY = 120 * RATE
    PAD = int(0.3 * RATE)

    ex = None
    speakers = None
    if a.diarize != "none":
        ex = so.SpeakerEmbeddingExtractor(so.SpeakerEmbeddingExtractorConfig(model=a.speaker, num_threads=1))
        speakers = so.SpeakerEmbeddingManager(ex.dim)
    turner = None
    if ex and a.segmentation:
        turner = so.OfflineSpeakerDiarization(so.OfflineSpeakerDiarizationConfig(
            segmentation=so.OfflineSpeakerSegmentationModelConfig(
                pyannote=so.OfflineSpeakerSegmentationPyannoteModelConfig(model=a.segmentation)),
            embedding=so.SpeakerEmbeddingExtractorConfig(model=a.speaker),
            clustering=so.FastClusteringConfig(num_clusters=-1, threshold=0.5),
            min_duration_on=0.3, min_duration_off=0.3))
    count = 0

    def who(samples):
        nonlocal count
        seconds = len(samples) / RATE
        if seconds < 0.6:
            return -1
        s = ex.create_stream()
        s.accept_waveform(RATE, samples)
        s.input_finished()
        emb = ex.compute(s)
        name = speakers.search(emb, threshold=0.5)
        if name:
            return int(name)
        if seconds < 1.5:  # too little to learn a new voice from
            return -1
        speakers.add(str(count), emb)
        count += 1
        return count - 1

    def turns(samples):
        """[(offset, samples, speaker)]: one per change of voice."""
        if turner is None or len(samples) < 1.5 * RATE:
            return [(0, samples, who(samples))]
        runs = []  # [label, start, end], neighbours of one voice joined
        for t in turner.process(samples).sort_by_start_time():
            b, e = int(t.start * RATE), int(t.end * RATE)
            if runs and e <= runs[-1][2]:  # a "嗯" inside another's sentence
                continue
            if runs and runs[-1][0] == t.speaker:
                runs[-1][2] = e
            else:
                runs.append([t.speaker, b, e])
        if len(runs) < 2:
            return [(0, samples, who(samples))]
        # A voice is told by all it said here: a short turn alone says little.
        said = {}
        for label, b, e in runs:
            said.setdefault(label, []).extend(samples[b:e])
        names = {label: who(x) for label, x in said.items()}
        # Cut halfway between one turn's end and the next one's start.
        cuts = [0] + [(p[2] + q[1]) // 2 for p, q in zip(runs, runs[1:])] + [len(samples)]
        out = []
        for (label, _, _), b, e in zip(runs, cuts, cuts[1:]):
            if out and out[-1][2] == names[label] >= 0:  # one voice after all
                out[-1] = (out[-1][0], samples[out[-1][0] : e], names[label])
            else:
                out.append((b, samples[b:e], names[label]))
        return out

    def pieces(samples):
        """Longer than the model takes (prompt + audio has a cap), or than a
        hint can wait for: split at the quietest 0.1 s between 10 and 15 s."""
        out = []
        at = 0
        while len(samples) - at > 15 * RATE:
            best, best_e = at + 15 * RATE, None
            for i in range(at + 10 * RATE, at + 15 * RATE, RATE // 10):
                e = sum(x * x for x in samples[i : i + RATE // 10 : 8])
                if best_e is None or e < best_e:
                    best, best_e = i, e
            out.append((at, samples[at:best]))
            at = best
        out.append((at, samples[at:]))
        return out

    def sentences(track):
        v = vads[track]
        while not v.empty():
            seg = v.front
            v.pop()
            begin = max(hist_at[track], seg.start - PAD)
            end = seg.start + len(seg.samples)
            h = history[track]
            if end <= hist_at[track] + len(h) and begin < end:
                whole = h[begin - hist_at[track] : end - hist_at[track]].tolist()
            else:
                whole, begin = seg.samples, seg.start
            for at, turn, speaker in turns(whole) if track == a.diarize else [(0, whole, None)]:
                for off, samples in pieces(turn):
                    recognise(track, (begin + at + off) / RATE, samples, speaker)

    def recognise(track, start, samples, speaker):
        s = rec.create_stream()
        s.accept_waveform(RATE, samples)
        rec.decode_stream(s)
        text = s.result.text.strip()
        if not text:
            print(f"no text from {len(samples) / RATE:.1f} s of {track}", file=sys.stderr, flush=True)
            return
        out({
            "type": "final", "track": track, "text": text,
            "start": round(start, 2), "end": round(start + len(samples) / RATE, 2),
            "speaker": speaker,
        })

    def feed(track, pcm):
        buf = pending[track]
        ints = array.array("h")
        ints.frombytes(pcm[: len(pcm) // 2 * 2])
        if sys.byteorder != "little":
            ints.byteswap()
        floats = array.array("f", (x / 32768.0 for x in ints))
        buf.extend(floats)
        h = history[track]
        h.extend(floats)
        if len(h) > HISTORY + 10 * RATE:
            drop = len(h) - HISTORY
            del h[:drop]
            hist_at[track] += drop
        n = len(buf) // window * window
        if n == 0:
            return
        v = vads[track]
        for i in range(0, n, window):
            v.accept_waveform(buf[i : i + window].tolist())
        del buf[:n]
        sentences(track)

    stdin = sys.stdin.buffer

    def read(n):
        data = b""
        while len(data) < n:
            chunk = stdin.read(n - len(data))
            if not chunk:
                return None
            data += chunk
        return data

    while True:
        head = read(4)
        if head is None:
            break
        body = read(struct.unpack(">I", head)[0])
        if not body:
            break
        kind = body[:1]
        if rec is None:
            # Loading a model takes seconds: with the hotwords the first
            # packet brings, it is loaded once, not twice.
            rec = recognizer(words_of(body[1:]) if kind == b"H" and a.kind == "qwen3" else "")
            out({"type": "ready"})
            if kind == b"H":
                continue
        try:
            if kind == b"A" and len(body) > 2 and body[1] < len(TRACKS):
                feed(TRACKS[body[1]], body[2:])
            elif kind == b"H":
                if a.kind == "qwen3":
                    rec = recognizer(words_of(body[1:]))
            elif kind == b"E":
                break
        except Exception as e:  # one bad packet must not end the meeting
            out({"type": "error", "message": str(e)})

    if rec is not None:
        for t in TRACKS:
            vads[t].flush()
            sentences(t)
    out({"type": "done"})


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        out({"type": "error", "message": str(e)})
        sys.exit(1)
