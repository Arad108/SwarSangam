"""Demucs adapter.

Demucs runs in a child process (demucs_worker.py). That keeps PyTorch out of the
API process, releases GPU memory after every song, survives a crash in native
code, and allows cancellation by stopping the process.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
from collections.abc import Callable, Sequence
from dataclasses import replace
from pathlib import Path
from typing import Any

from app.adapters.separation.base import (
    EngineStatus,
    SeparationCancelled,
    SeparationFailed,
    SeparationRequest,
    SeparationResult,
    SeparationUpdate,
)

BACKEND_DIR = Path(__file__).resolve().parents[3]
WORKER_COMMAND = (sys.executable, "-m", "app.adapters.separation.demucs_worker")
# The first import of PyTorch from a slow drive can take minutes.
PROBE_TIMEOUT_SECONDS = 300
INSTALL_HINT = (
    "Vocal separation is not installed. Run: backend\\.venv\\Scripts\\python.exe "
    "-m pip install -r backend\\requirements-separation.txt"
)


class DemucsEngine:
    name = "demucs"

    def __init__(
        self,
        model: str = "htdemucs",
        device: str = "auto",
        model_cache_dir: Path | None = None,
        command: Sequence[str] = WORKER_COMMAND,
    ) -> None:
        self.model = model
        self.device = device
        self.model_cache_dir = model_cache_dir
        self.command = tuple(command)
        self._guard = threading.Lock()
        self._process: subprocess.Popen[str] | None = None
        self._probe_guard = threading.Lock()
        self._status: EngineStatus | None = None

    def _environment(self) -> dict[str, str]:
        environment = {**os.environ, "PYTHONUTF8": "1", "PYTHONUNBUFFERED": "1"}
        if self.model_cache_dir is not None:
            environment["TORCH_HOME"] = str(self.model_cache_dir)
        return environment

    def separate_audio(
        self,
        request: SeparationRequest,
        on_update: Callable[[SeparationUpdate], None],
        cancelled: threading.Event,
    ) -> SeparationResult:
        command = [
            *self.command,
            "separate",
            "--input", str(request.input_wav),
            "--output-dir", str(request.output_dir),
            "--model", self.model,
            "--device", self.device,
        ]  # fmt: skip
        request.log_path.parent.mkdir(parents=True, exist_ok=True)
        done: dict[str, Any] | None = None
        failure: str | None = None

        with request.log_path.open("w", encoding="utf-8") as log:
            if cancelled.is_set():
                raise SeparationCancelled()
            try:
                process = subprocess.Popen(
                    command,
                    cwd=BACKEND_DIR,
                    env=self._environment(),
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.PIPE,
                    stderr=log,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                )
            except OSError as error:
                raise SeparationFailed(f"The separation process could not start: {error}") from error

            with self._guard:
                self._process = process
            try:
                # Covers a cancellation that arrived while the process was starting.
                if cancelled.is_set():
                    process.kill()
                assert process.stdout is not None
                for line in process.stdout:
                    event = _parse_event(line)
                    if event is None:
                        log.write(line)
                        continue
                    kind = event.get("event")
                    if kind == "device":
                        on_update(SeparationUpdate(device=event.get("device")))
                    elif kind == "progress":
                        on_update(SeparationUpdate(fraction=float(event["fraction"])))
                    elif kind == "fallback":
                        on_update(SeparationUpdate(fraction=0.0, note=event.get("reason")))
                    elif kind == "done":
                        done = event
                    elif kind == "error":
                        failure = str(event.get("message"))
                exit_code = process.wait()
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait()
                if process.stdout is not None:
                    process.stdout.close()
                with self._guard:
                    self._process = None

        if cancelled.is_set():
            raise SeparationCancelled()
        if failure is not None:
            raise SeparationFailed(failure)
        if done is None or exit_code != 0:
            raise SeparationFailed(
                f"The separation process stopped unexpectedly (exit code {exit_code}). "
                "Details are in the project's metadata/separation.log."
            )
        return SeparationResult(
            vocals=request.output_dir / done["vocals"],
            instrumental=request.output_dir / done["instrumental"],
            device=done["device"],
            gain=float(done["gain"]),
        )

    def cancel_processing(self) -> None:
        with self._guard:
            if self._process is not None and self._process.poll() is None:
                self._process.kill()

    def get_status(self) -> EngineStatus:
        with self._probe_guard:
            if self._status is None or not self._status.available:
                self._status = self._probe()
            status = self._status
        with self._guard:
            return replace(status, busy=self._process is not None)

    def _probe(self) -> EngineStatus:
        unavailable = EngineStatus(available=False, engine=self.name, model=self.model)
        try:
            completed = subprocess.run(
                [*self.command, "probe", "--device", self.device],
                cwd=BACKEND_DIR,
                env=self._environment(),
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=PROBE_TIMEOUT_SECONDS,
                check=False,
            )
        except subprocess.TimeoutExpired:
            return replace(unavailable, detail="Checking the separation engine timed out.")
        except OSError as error:
            return replace(unavailable, detail=f"The separation engine could not start: {error}")

        events = [_parse_event(line) for line in completed.stdout.splitlines()]
        for event in events:
            if event and event.get("event") == "status":
                return EngineStatus(
                    available=True,
                    engine=self.name,
                    model=self.model,
                    device=event.get("device"),
                    device_name=event.get("device_name"),
                    device_memory_bytes=event.get("device_memory_bytes"),
                    detail=event.get("detail"),
                )
        for event in events:
            if event and event.get("event") == "error":
                return replace(unavailable, detail=str(event.get("message")))
        return replace(unavailable, detail=INSTALL_HINT)


def _parse_event(line: str) -> dict[str, Any] | None:
    try:
        value = json.loads(line)
    except ValueError:
        return None
    return value if isinstance(value, dict) and "event" in value else None
