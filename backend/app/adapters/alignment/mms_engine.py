"""MMS forced-alignment adapter. The model runs in a child process (mms_worker.py)
under the separation environment's Python, like Demucs, for the same reasons:
PyTorch stays out of the API, GPU memory is freed afterwards, and cancelling
means stopping the process."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

from app.adapters.alignment.base import (
    AlignmentCancelled,
    AlignmentFailed,
    AlignmentRequest,
    AlignmentUpdate,
    WordTiming,
)

BACKEND_DIR = Path(__file__).resolve().parents[3]
WORKER_COMMAND = (sys.executable, "-m", "app.adapters.alignment.mms_worker")


class MmsAligner:
    name = "mms"
    model = "MMS_FA"

    def __init__(
        self,
        device: str = "auto",
        model_cache_dir: Path | None = None,
        command: Sequence[str] = WORKER_COMMAND,
    ) -> None:
        self.device = device
        self.model_cache_dir = model_cache_dir
        self.command = tuple(command)
        self._guard = threading.Lock()
        self._process: subprocess.Popen[str] | None = None

    def align(
        self,
        request: AlignmentRequest,
        on_update: Callable[[AlignmentUpdate], None],
        cancelled: threading.Event,
    ) -> list[WordTiming]:
        words_path = request.work_dir / "words.json"
        output_path = request.work_dir / "timings.json"
        words_path.write_text(
            json.dumps(
                [{"id": w.id, "text": w.text, "line": w.line} for w in request.words],
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        command = [
            *self.command,
            "align",
            "--audio", str(request.audio),
            "--words", str(words_path),
            "--output", str(output_path),
            "--device", self.device,
        ]  # fmt: skip
        environment = {**os.environ, "PYTHONUTF8": "1", "PYTHONUNBUFFERED": "1"}
        if self.model_cache_dir is not None:
            environment["TORCH_HOME"] = str(self.model_cache_dir)

        request.log_path.parent.mkdir(parents=True, exist_ok=True)
        done = False
        failure: str | None = None
        with request.log_path.open("w", encoding="utf-8") as log:
            if cancelled.is_set():
                raise AlignmentCancelled()
            try:
                process = subprocess.Popen(
                    command,
                    cwd=BACKEND_DIR,
                    env=environment,
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.PIPE,
                    stderr=log,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                )
            except OSError as error:
                raise AlignmentFailed(f"Automatic timing could not start: {error}") from error
            with self._guard:
                self._process = process
            try:
                if cancelled.is_set():
                    process.kill()
                assert process.stdout is not None
                for line in process.stdout:
                    event = _parse_event(line)
                    if event is None:
                        log.write(line)
                        continue
                    kind = event.get("event")
                    if kind == "progress":
                        on_update(
                            AlignmentUpdate(stage=event.get("stage"), fraction=float(event["fraction"]))
                        )
                    elif kind == "device":
                        on_update(AlignmentUpdate(device=event.get("device")))
                    elif kind == "fallback":
                        on_update(AlignmentUpdate(note=event.get("reason")))
                    elif kind == "done":
                        done = True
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
            raise AlignmentCancelled()
        if failure is not None:
            raise AlignmentFailed(failure)
        if not done or exit_code != 0:
            raise AlignmentFailed(
                f"Automatic timing stopped unexpectedly (exit code {exit_code}). "
                "Details are in the project's metadata/alignment.log."
            )
        try:
            raw = json.loads(output_path.read_text(encoding="utf-8"))
            timings = [
                WordTiming(
                    id=str(item["id"]),
                    start=None if item["start"] is None else float(item["start"]),
                    end=None if item["end"] is None else float(item["end"]),
                    score=None if item["score"] is None else float(item["score"]),
                )
                for item in raw
            ]
        except (OSError, ValueError, KeyError, TypeError) as error:
            raise AlignmentFailed(f"Automatic timing produced unreadable output: {error}") from error
        if [t.id for t in timings] != [w.id for w in request.words]:
            raise AlignmentFailed("Automatic timing returned a different set of words.")
        return timings

    def cancel(self) -> None:
        with self._guard:
            if self._process is not None and self._process.poll() is None:
                self._process.kill()


def _parse_event(line: str) -> dict[str, Any] | None:
    try:
        value = json.loads(line)
    except ValueError:
        return None
    return value if isinstance(value, dict) and "event" in value else None
