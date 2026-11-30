"""Child process that runs Demucs.

Writes one JSON object per line to stdout; everything else goes to stderr.

    python -m app.adapters.separation.demucs_worker probe --device auto
    python -m app.adapters.separation.demucs_worker separate --input a.wav \
        --output-dir out --model htdemucs --device auto
"""

from __future__ import annotations

import argparse
import json
import random
import sys
import time
import traceback
import wave
from pathlib import Path

# Keep the protocol channel for ourselves; libraries that print go to stderr.
PROTOCOL = sys.stdout
sys.stdout = sys.stderr

SHIFTS = 1
OVERLAP = 0.25
# Fail with an out-of-memory error instead of letting the Windows driver spill GPU
# memory into system RAM, which is far slower than using the processor.
GPU_MEMORY_FRACTION = 0.95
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
        from demucs import apply, pretrained
    except ImportError as error:
        raise WorkerError(
            f"Vocal separation is not installed ({error}). Install "
            "backend/requirements-separation.txt into the backend environment."
        ) from error
    return numpy, torch, apply, pretrained


def probe(requested: str) -> None:
    _, torch, _, _ = import_libraries()
    cuda = torch.cuda.is_available()
    if requested == "cuda" and not cuda:
        raise WorkerError("GPU processing was requested, but CUDA is not available.")
    if requested != "cpu" and cuda:
        properties = torch.cuda.get_device_properties(0)
        emit(
            "status",
            device="cuda",
            device_name=properties.name,
            device_memory_bytes=properties.total_memory,
        )
    else:
        detail = None
        if requested == "auto":
            detail = "No usable NVIDIA GPU was found, so the processor will be used."
        emit("status", device="cpu", detail=detail)


def read_wav(numpy, path: Path):
    """16-bit PCM WAV as float32 [channels, frames]."""
    with wave.open(str(path), "rb") as handle:
        if handle.getsampwidth() != 2:
            raise WorkerError("Expected 16-bit audio.")
        channels, rate, frames = handle.getnchannels(), handle.getframerate(), handle.getnframes()
        if frames == 0:
            raise WorkerError("The audio track is empty.")
        audio = numpy.empty((channels, frames), dtype=numpy.float32)
        position = 0
        while position < frames:
            raw = handle.readframes(IO_CHUNK_FRAMES)
            if not raw:
                break
            block = numpy.frombuffer(raw, dtype="<i2").reshape(-1, channels)
            audio[:, position : position + len(block)] = block.T / 32768.0
            position += len(block)
    return audio[:, :position], rate


def write_wav(numpy, path: Path, audio, rate: int, gain: float) -> None:
    channels, frames = audio.shape
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(channels)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        for start in range(0, frames, IO_CHUNK_FRAMES):
            block = audio[:, start : start + IO_CHUNK_FRAMES].T * (gain * 32768.0)
            samples = numpy.clip(numpy.rint(block), -32768, 32767).astype("<i2")
            handle.writeframes(samples.tobytes())


class ProgressHook:
    """Stands in for the tqdm module inside demucs.apply to observe chunk progress."""

    def __init__(self, passes: int) -> None:
        self.passes = passes
        self.finished = 0

    def tqdm(self, iterable, **_options):
        items = list(iterable)
        for index, item in enumerate(items, start=1):
            yield item  # the chunk is computed while the caller holds it
            overall = (self.finished + index / len(items)) / self.passes
            emit("progress", fraction=round(min(overall, 1.0), 4))
        self.finished += 1


def is_gpu_failure(error: BaseException) -> bool:
    text = f"{type(error).__name__} {error}".lower()
    return any(word in text for word in ("cuda", "cudnn", "cufft", "out of memory"))


def separate(input_path: Path, output_dir: Path, model_name: str, requested: str) -> None:
    started = time.monotonic()
    numpy, torch, apply, pretrained = import_libraries()

    try:
        model = pretrained.get_model(model_name)
    except Exception as error:
        raise WorkerError(
            f"The {model_name} model could not be loaded. The first run downloads it, "
            f"so check the internet connection. ({error})"
        ) from error
    if "vocals" not in model.sources:
        raise WorkerError(f"The {model_name} model does not produce a vocals stem.")

    audio, rate = read_wav(numpy, input_path)
    if rate != model.samplerate or audio.shape[0] != model.audio_channels:
        raise WorkerError(f"Expected {model.audio_channels} channels at {model.samplerate} Hz.")

    mix = torch.from_numpy(audio)
    reference = mix.mean(0)
    mean = reference.mean()
    spread = reference.std().clamp_min(1e-8)
    normalized = (mix - mean) / spread

    cuda = torch.cuda.is_available()
    if requested == "cuda" and not cuda:
        raise WorkerError("GPU processing was requested, but CUDA is not available.")
    if requested == "auto":
        devices = ["cuda", "cpu"] if cuda else ["cpu"]
    else:
        devices = [requested]

    passes = len(getattr(model, "models", [model])) * max(SHIFTS, 1)
    sources = None
    for device in devices:
        emit("device", device=device)
        apply.tqdm = ProgressHook(passes)
        random.seed(0)  # the random shift is the only nondeterminism we control
        failure = None
        try:
            if device == "cuda":
                torch.cuda.set_per_process_memory_fraction(GPU_MEMORY_FRACTION)
            sources = apply.apply_model(
                model,
                normalized[None],
                device=device,
                shifts=SHIFTS,
                split=True,
                overlap=OVERLAP,
                progress=True,
            )[0]
            if device == "cuda":
                peak = torch.cuda.max_memory_allocated() / 1024**2
                print(f"Peak GPU memory: {peak:.0f} MiB", file=sys.stderr)
        except RuntimeError as error:
            if device == devices[-1] or not is_gpu_failure(error):
                raise
            traceback.print_exc()
            failure = (
                "The graphics card ran out of memory"
                if "out of memory" in str(error).lower()
                else "The graphics card failed"
            )
        if failure is None:
            break
        # Outside the except block, so the failed tensors can be freed.
        model.cpu()
        torch.cuda.empty_cache()
        emit("fallback", reason=f"{failure}, so the processor is being used instead.")

    assert sources is not None
    vocals_index = model.sources.index("vocals")
    vocals = sources[vocals_index] * spread
    accompaniment = [i for i in range(len(model.sources)) if i != vocals_index]
    instrumental = sources[accompaniment].sum(0) * spread + mean

    peak = max(float(vocals.abs().max()), float(instrumental.abs().max()))
    if not numpy.isfinite(peak):
        raise WorkerError("The model produced invalid audio.")
    # One gain for both stems keeps their balance intact.
    gain = min(1.0, 0.999 / peak) if peak > 0 else 1.0

    write_wav(numpy, output_dir / "vocals.wav", vocals.numpy(), rate, gain)
    write_wav(numpy, output_dir / "instrumental.wav", instrumental.numpy(), rate, gain)
    print(f"Separated in {time.monotonic() - started:.1f} s on {device}", file=sys.stderr)
    emit(
        "done",
        vocals="vocals.wav",
        instrumental="instrumental.wav",
        device=device,
        gain=gain,
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("probe", "separate"):
        command = commands.add_parser(name)
        command.add_argument("--device", choices=["auto", "cpu", "cuda"], default="auto")
        if name == "separate":
            command.add_argument("--input", type=Path, required=True)
            command.add_argument("--output-dir", type=Path, required=True)
            command.add_argument("--model", default="htdemucs")
    arguments = parser.parse_args()

    try:
        if arguments.command == "probe":
            probe(arguments.device)
        else:
            separate(arguments.input, arguments.output_dir, arguments.model, arguments.device)
    except WorkerError as error:
        emit("error", message=str(error))
        return 1
    except MemoryError:
        emit("error", message="The computer ran out of memory. Close other programs and retry.")
        return 1
    except Exception as error:
        traceback.print_exc()
        if "not enough memory" in str(error).lower():
            message = "The computer ran out of memory. Close other programs and retry."
        else:
            message = f"Separation failed: {type(error).__name__}: {error}"
        emit("error", message=message[:500])
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
