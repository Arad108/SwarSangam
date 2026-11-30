"""Child process that aligns known lyrics to a vocals track.

Uses torchaudio's MMS forced-alignment model (a multilingual wav2vec2 CTC model)
and uroman to write any script in Latin letters, which the model expects.
Writes one JSON object per line to stdout; everything else goes to stderr.

    python -m app.adapters.alignment.mms_worker probe --device auto
    python -m app.adapters.alignment.mms_worker align --audio vocals.wav \
        --words words.json --output timings.json --device auto

words.json:   [{"id": "...", "text": "...", "line": 0}, ...]  in sung order
timings.json: [{"id": "...", "start": 1.23, "end": 1.6, "score": 0.81}, ...]
              start/end are null for words that could not be placed.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import traceback
import unicodedata
import wave
from pathlib import Path

PROTOCOL = sys.stdout
sys.stdout = sys.stderr

MODEL_RATE = 16000
#: Audio is analysed in windows this long, with this much context on each side,
#: because attention over a whole song does not fit in 2 GB of GPU memory.
WINDOW_SECONDS = 15.0
CONTEXT_SECONDS = 2.0
#: Words this close to the next word in the same line are joined to it, since
#: CTC marks only the onset of held vowels.
JOIN_GAP = 0.6
#: How far a word is extended past its last detected letter when it is not joined.
END_PAD = 0.25
MIN_WORD = 0.05
IO_CHUNK_FRAMES = 1_000_000


class WorkerError(Exception):
    pass


def emit(event: str, **data: object) -> None:
    PROTOCOL.write(json.dumps({"event": event, **data}) + "\n")
    PROTOCOL.flush()


def import_libraries():
    try:
        import numpy
        import torch
        import torchaudio
        import uroman
    except ImportError as error:
        raise WorkerError(
            f"Automatic timing is not installed ({error}). Install "
            "backend/requirements-separation.txt into the separation environment."
        ) from error
    return numpy, torch, torchaudio, uroman


def probe(requested: str) -> None:
    _, torch, _, _ = import_libraries()
    cuda = torch.cuda.is_available()
    if requested == "cuda" and not cuda:
        raise WorkerError("GPU processing was requested, but CUDA is not available.")
    emit("status", device="cuda" if requested != "cpu" and cuda else "cpu")


def read_mono(numpy, path: Path):
    with wave.open(str(path), "rb") as handle:
        if handle.getsampwidth() != 2:
            raise WorkerError("Expected 16-bit audio.")
        channels, rate, frames = handle.getnchannels(), handle.getframerate(), handle.getnframes()
        audio = numpy.empty(frames, dtype=numpy.float32)
        position = 0
        while position < frames:
            raw = handle.readframes(IO_CHUNK_FRAMES)
            if not raw:
                break
            block = numpy.frombuffer(raw, dtype="<i2").reshape(-1, channels)
            audio[position : position + len(block)] = block.mean(axis=1) / 32768.0
            position += len(block)
    if position == 0:
        raise WorkerError("The vocals track is empty.")
    return audio[:position], rate


def romanize_words(uroman, dictionary: dict[str, int], texts: list[str]) -> list[list[int]]:
    """Token ids per word. A word with no letters the model knows gets none."""
    converter = uroman.Uroman()
    result = []
    for text in texts:
        latin = converter.romanize_string(unicodedata.normalize("NFC", text)).lower()
        # '-' is the CTC blank in this model's dictionary, so it is never a target.
        result.append([dictionary[c] for c in latin if c in dictionary and c != "-"])
    return result


def emissions(torch, model, waveform, device: str):
    """Log-probabilities per 20 ms frame for the whole track, window by window."""
    total = waveform.shape[1]
    window = int(WINDOW_SECONDS * MODEL_RATE)
    context = int(CONTEXT_SECONDS * MODEL_RATE)
    pieces = []
    starts = list(range(0, total, window))
    for index, start in enumerate(starts):
        left = max(0, start - context)
        right = min(total, start + window + context)
        chunk = waveform[:, left:right].to(device)
        with torch.inference_mode():
            output, _ = model(chunk)
        output = output[0].float().cpu()
        if not torch.isfinite(output[:, :-1]).all():
            raise WorkerError("The model produced invalid values on this device.")
        frames_per_sample = output.shape[0] / (right - left)
        keep_from = round((start - left) * frames_per_sample)
        keep_to = round((min(start + window, total) - left) * frames_per_sample)
        pieces.append(output[keep_from:keep_to])
        emit("progress", stage="listening", fraction=round((index + 1) / len(starts), 4))
    return torch.cat(pieces)


def align(audio_path: Path, words_path: Path, output_path: Path, requested: str) -> None:
    started = time.monotonic()
    numpy, torch, torchaudio, uroman = import_libraries()
    from torchaudio.pipelines import MMS_FA

    words = json.loads(words_path.read_text(encoding="utf-8"))
    if not words:
        raise WorkerError("There are no lyrics to time.")

    emit("progress", stage="loading", fraction=0.0)
    try:
        model = MMS_FA.get_model(with_star=True)
    except Exception as error:
        raise WorkerError(
            "The alignment model could not be loaded. The first run downloads it "
            f"(about 1.2 GB), so check the internet connection. ({error})"
        ) from error
    dictionary = MMS_FA.get_dict(star="*")
    star = dictionary["*"]

    audio, rate = read_mono(numpy, audio_path)
    waveform = torch.from_numpy(audio)[None]
    if rate != MODEL_RATE:
        waveform = torchaudio.functional.resample(waveform, rate, MODEL_RATE)
    seconds = waveform.shape[1] / MODEL_RATE

    cuda = torch.cuda.is_available()
    if requested == "cuda" and not cuda:
        raise WorkerError("GPU processing was requested, but CUDA is not available.")
    devices = (["cuda", "cpu"] if cuda else ["cpu"]) if requested == "auto" else [requested]

    emission = None
    for device in devices:
        emit("device", device=device)
        failure = None
        try:
            # Full precision: in half precision this model overflows to NaN.
            model.to(device)
            if device == "cuda":
                torch.cuda.set_per_process_memory_fraction(0.95)
            emission = emissions(torch, model, waveform, device)
            if device == "cuda":
                peak = torch.cuda.max_memory_allocated() / 1024**2
                print(f"Peak GPU memory: {peak:.0f} MiB", file=sys.stderr)
        except (RuntimeError, WorkerError) as error:
            text = str(error).lower()
            gpu_problem = "cuda" in text or "memory" in text or "invalid values" in text
            if device == devices[-1] or not gpu_problem:
                raise
            traceback.print_exc()
            failure = "The graphics card ran out of memory" if "memory" in text else "The graphics card failed"
        if failure is None:
            break
        model.cpu()
        torch.cuda.empty_cache()
        emit("fallback", reason=f"{failure}, so the processor is being used instead.")
    assert emission is not None
    seconds_per_frame = seconds / emission.shape[0]

    # Targets: a star (anything not in the lyrics: music, ad-libs, repeats) before
    # every line and at the end, then the letters of each word.
    tokens = romanize_words(uroman, dictionary, [word["text"] for word in words])
    targets: list[int] = []
    owner: list[int] = []  # word index per target, -1 for stars
    previous_line = None
    for index, (word, word_tokens) in enumerate(zip(words, tokens)):
        if word["line"] != previous_line:
            targets.append(star)
            owner.append(-1)
            previous_line = word["line"]
        targets.extend(word_tokens)
        owner.extend([index] * len(word_tokens))
    targets.append(star)
    owner.append(-1)

    if len(targets) * 2 > emission.shape[0]:
        raise WorkerError("The lyrics are too long for the length of the song.")

    emit("progress", stage="aligning", fraction=0.0)
    log_probs = emission[None].log_softmax(-1) if emission.max() > 0 else emission[None]
    labels, scores = torchaudio.functional.forced_align(
        log_probs, torch.tensor([targets], dtype=torch.int32), blank=0
    )
    spans = torchaudio.functional.merge_tokens(labels[0], scores[0].exp())
    if len(spans) != len(targets):
        raise WorkerError("The alignment did not match the lyrics. Check the text and try again.")

    found: dict[int, list] = {}
    for span, word_index in zip(spans, owner):
        if word_index >= 0:
            found.setdefault(word_index, []).append(span)

    results = []
    for index, word in enumerate(words):
        word_spans = found.get(index)
        if not word_spans:
            results.append({"id": word["id"], "start": None, "end": None, "score": None, "_last": None})
            continue
        start = word_spans[0].start * seconds_per_frame
        last = word_spans[-1].end * seconds_per_frame
        score = sum(span.score * (span.end - span.start) for span in word_spans) / max(
            1, sum(span.end - span.start for span in word_spans)
        )
        results.append({"id": word["id"], "start": start, "end": None, "score": round(float(score), 3), "_last": last})

    # Ends: CTC finds where letters begin, not how long a note is held. Within a
    # line, a word lasts until the next one starts unless there is a clear gap.
    for index, item in enumerate(results):
        if item["start"] is None:
            continue
        following = next((r for r in results[index + 1 :] if r["start"] is not None), None)
        same_line = following is not None and words[results.index(following)]["line"] == words[index]["line"]
        end = item["_last"] + END_PAD
        if following is not None:
            if same_line and following["start"] - item["_last"] <= JOIN_GAP:
                end = following["start"]
            end = min(end, following["start"])
        end = min(end, seconds)
        item["start"] = round(item["start"], 3)
        item["end"] = round(max(end, item["start"] + MIN_WORD), 3)
        if following is not None and item["end"] > following["start"]:
            item["end"] = round(following["start"], 3)
    for item in results:
        del item["_last"]
        if item["start"] is not None and item["end"] - item["start"] < MIN_WORD - 1e-9:
            item["start"] = item["end"] = None  # squeezed out: leave it for the person
            item["score"] = None

    output_path.write_text(json.dumps(results, ensure_ascii=False), encoding="utf-8")
    print(f"Aligned {len(words)} words in {time.monotonic() - started:.1f} s on {device}", file=sys.stderr)
    emit("done", output=str(output_path), device=device)


def main() -> int:
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("probe", "align"):
        command = commands.add_parser(name)
        command.add_argument("--device", choices=["auto", "cpu", "cuda"], default="auto")
        if name == "align":
            command.add_argument("--audio", type=Path, required=True)
            command.add_argument("--words", type=Path, required=True)
            command.add_argument("--output", type=Path, required=True)
    arguments = parser.parse_args()
    try:
        if arguments.command == "probe":
            probe(arguments.device)
        else:
            align(arguments.audio, arguments.words, arguments.output, arguments.device)
    except WorkerError as error:
        emit("error", message=str(error))
        return 1
    except MemoryError:
        emit("error", message="The computer ran out of memory. Close other programs and retry.")
        return 1
    except Exception as error:
        traceback.print_exc()
        emit("error", message=f"Automatic timing failed: {type(error).__name__}: {error}"[:500])
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
