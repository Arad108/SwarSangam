"""The parent side of the Demucs adapter, against a scripted child process."""

from __future__ import annotations

import sys
import threading
import time

import pytest

from app.adapters.separation.base import (
    SeparationCancelled,
    SeparationFailed,
    SeparationRequest,
)
from app.adapters.separation.demucs_engine import INSTALL_HINT, DemucsEngine

# The "model" argument selects the scripted behaviour.
WORKER = r"""
import json, sys, time

def emit(**event):
    print(json.dumps(event), flush=True)

if sys.argv[1] == "probe":
    emit(event="status", device="cuda", device_name="Test GPU", device_memory_bytes=2048)
    sys.exit()

mode = sys.argv[sys.argv.index("--model") + 1]
print("library chatter that is not protocol", flush=True)
print("diagnostics", file=sys.stderr, flush=True)
emit(event="device", device="cuda")
emit(event="fallback", reason="GPU memory ran out.")
emit(event="device", device="cpu")
emit(event="progress", fraction=0.5)
if mode == "hang":
    time.sleep(60)
if mode == "error":
    emit(event="error", message="Readable failure.")
    sys.exit(1)
if mode == "crash":
    sys.exit(3)
emit(event="done", vocals="v.wav", instrumental="i.wav", device="cpu", gain=0.5)
"""


@pytest.fixture
def engine_for(tmp_path):
    script = tmp_path / "worker.py"
    script.write_text(WORKER, encoding="utf-8")

    def create(mode: str) -> DemucsEngine:
        return DemucsEngine(model=mode, command=(sys.executable, str(script)))

    return create


@pytest.fixture
def request_(tmp_path):
    return SeparationRequest(tmp_path / "in.wav", tmp_path, tmp_path / "logs" / "run.log")


def test_updates_and_result(engine_for, request_, tmp_path):
    updates = []
    result = engine_for("ok").separate_audio(request_, updates.append, threading.Event())

    assert result.vocals == tmp_path / "v.wav"
    assert (result.device, result.gain) == ("cpu", 0.5)
    assert [u.device for u in updates if u.device] == ["cuda", "cpu"]
    assert [u.note for u in updates if u.note] == ["GPU memory ran out."]
    assert updates[-1].fraction == 0.5
    log = request_.log_path.read_text(encoding="utf-8")
    assert "diagnostics" in log and "library chatter" in log


@pytest.mark.parametrize(("mode", "message"), [("error", "Readable failure."), ("crash", "code 3")])
def test_failures(engine_for, request_, mode, message):
    with pytest.raises(SeparationFailed, match=message):
        engine_for(mode).separate_audio(request_, lambda _: None, threading.Event())


def test_cancel_stops_the_child_process(engine_for, request_):
    engine = engine_for("hang")
    cancelled = threading.Event()

    def cancel_when_running(update):
        if update.fraction == 0.5:
            cancelled.set()
            threading.Thread(target=engine.cancel_processing).start()

    started = time.monotonic()
    with pytest.raises(SeparationCancelled):
        engine.separate_audio(request_, cancel_when_running, cancelled)
    assert time.monotonic() - started < 30
    assert engine.get_status().busy is False


def test_cancelled_before_start(engine_for, request_):
    cancelled = threading.Event()
    cancelled.set()
    updates = []
    with pytest.raises(SeparationCancelled):
        engine_for("ok").separate_audio(request_, updates.append, cancelled)
    assert updates == []


def test_status(engine_for):
    status = engine_for("ok").get_status()
    assert status.available
    assert (status.device, status.device_name) == ("cuda", "Test GPU")


def test_status_when_not_installed():
    engine = DemucsEngine(command=(sys.executable, "-c", "raise SystemExit(1)"))
    status = engine.get_status()
    assert not status.available
    assert status.detail == INSTALL_HINT
