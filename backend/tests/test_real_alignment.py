"""Runs the real alignment model on synthetic speech. Slow; needs the model
(downloaded on first use) and Windows speech synthesis to make the test audio.

    $env:SWARSANGAM_RUN_MODEL_TESTS = "1"
"""

from __future__ import annotations

import os
import subprocess
import sys
import threading

import pytest

from app.adapters.alignment.base import AlignmentRequest, AlignWord
from app.adapters.alignment.mms_engine import WORKER_COMMAND, MmsAligner
from app.core.config import Settings
from conftest import ffmpeg

pytestmark = [
    pytest.mark.skipif(
        os.environ.get("SWARSANGAM_RUN_MODEL_TESTS") != "1",
        reason="set SWARSANGAM_RUN_MODEL_TESTS=1 to run the real model",
    ),
    pytest.mark.skipif(sys.platform != "win32", reason="uses Windows speech synthesis"),
]

GAP = 3.0


def speak(text: str, target) -> None:
    script = (
        "Add-Type -AssemblyName System.Speech; "
        "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
        f"$s.SetOutputToWaveFile('{target}'); $s.Speak('{text}'); $s.Dispose()"
    )
    subprocess.run(["powershell", "-NoProfile", "-Command", script], check=True, capture_output=True)


@pytest.mark.parametrize("device", ["cpu", "cuda"])
def test_real_alignment_places_words_in_order_and_across_a_gap(tmp_path, device):
    first, second = tmp_path / "first.wav", tmp_path / "second.wav"
    speak("hello my friend", first)
    speak("good morning", second)
    vocals = tmp_path / "vocals.wav"
    # 1 s of silence, the first phrase, a gap, the second phrase, 1 s of silence.
    ffmpeg(
        "-f", "lavfi", "-t", "1", "-i", "anullsrc=r=44100:cl=stereo",
        "-i", str(first),
        "-f", "lavfi", "-t", str(GAP), "-i", "anullsrc=r=44100:cl=stereo",
        "-i", str(second),
        "-f", "lavfi", "-t", "1", "-i", "anullsrc=r=44100:cl=stereo",
        "-filter_complex",
        "[1]aresample=44100,aformat=channel_layouts=stereo[a];"
        "[3]aresample=44100,aformat=channel_layouts=stereo[b];"
        "[0][a][2][b][4]concat=n=5:v=0:a=1",
        "-c:a", "pcm_s16le", str(vocals),
    )  # fmt: skip
    first_seconds = float(
        subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(first)],
            check=True, capture_output=True, text=True,
        ).stdout
    )  # fmt: skip

    settings = Settings.from_env()
    aligner = MmsAligner(
        device=device,
        model_cache_dir=settings.model_cache_dir,
        command=(settings.separation_python, *WORKER_COMMAND[1:]),
    )
    words = [AlignWord(f"w{i}", text, 0 if i < 3 else 1) for i, text in enumerate("hello my friend good morning".split())]
    work = tmp_path / "work"
    work.mkdir()
    timings = aligner.align(
        AlignmentRequest(vocals, words, work, tmp_path / "alignment.log"), lambda _: None, threading.Event()
    )

    assert all(t.start is not None for t in timings), timings
    starts = [t.start for t in timings]
    assert starts == sorted(starts)
    gap_start = 1 + first_seconds
    # The first phrase is placed before the gap, the second after it.
    assert 0.8 < timings[0].start < 1.6
    assert timings[2].end <= gap_start + 0.4
    assert gap_start + GAP - 0.3 < timings[3].start < gap_start + GAP + 1.0
