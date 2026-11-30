"""Runs the real Demucs model. Slow, and downloads the model on first use.

    $env:SWARSANGAM_RUN_MODEL_TESTS = "1"
"""

from __future__ import annotations

import os
import threading
import wave

import pytest

from app.adapters.separation.base import SeparationRequest
from app.adapters.separation.demucs_engine import WORKER_COMMAND, DemucsEngine
from app.core.config import Settings
from conftest import ffmpeg

pytestmark = pytest.mark.skipif(
    os.environ.get("SWARSANGAM_RUN_MODEL_TESTS") != "1",
    reason="set SWARSANGAM_RUN_MODEL_TESTS=1 to run the real model",
)

SECONDS = 12


@pytest.mark.parametrize("device", ["cpu", "cuda"])
def test_real_separation(tmp_path, device):
    settings = Settings.from_env()
    engine = DemucsEngine(
        device=device,
        model_cache_dir=settings.model_cache_dir,
        command=(settings.separation_python, *WORKER_COMMAND[1:]),
    )
    status = engine.get_status()
    if not status.available:
        pytest.skip(status.detail or "engine unavailable")

    mix = tmp_path / "mix.wav"
    ffmpeg(
        "-f", "lavfi", "-i", f"sine=frequency=220:duration={SECONDS}",
        "-f", "lavfi", "-i", f"anoisesrc=amplitude=0.1:duration={SECONDS}",
        "-filter_complex", "amix=inputs=2", "-ac", "2", "-ar", "44100",
        "-c:a", "pcm_s16le", str(mix),
    )  # fmt: skip
    output = tmp_path / "stems"
    output.mkdir()
    updates = []

    result = engine.separate_audio(
        SeparationRequest(mix, output, tmp_path / "run.log"), updates.append, threading.Event()
    )

    assert result.device == device
    fractions = [u.fraction for u in updates if u.fraction is not None]
    assert fractions == sorted(fractions) and fractions[-1] == 1.0
    with wave.open(str(mix)) as handle:
        frames = handle.getnframes()
    for path in (result.vocals, result.instrumental):
        with wave.open(str(path)) as handle:
            assert (handle.getnframes(), handle.getnchannels()) == (frames, 2)
