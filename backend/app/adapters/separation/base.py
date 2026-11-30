"""Vocal separation interface. The rest of the application depends only on this."""

from __future__ import annotations

import threading
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol


@dataclass(frozen=True)
class SeparationRequest:
    # 16-bit PCM stereo WAV whose first sample is time zero of the original media.
    input_wav: Path
    # Existing empty directory that receives the stems.
    output_dir: Path
    # Where the engine writes its diagnostic output.
    log_path: Path


@dataclass(frozen=True)
class SeparationUpdate:
    fraction: float | None = None
    device: str | None = None
    note: str | None = None


@dataclass(frozen=True)
class SeparationResult:
    vocals: Path
    instrumental: Path
    device: str
    # Level change applied equally to both stems to prevent clipping.
    gain: float


@dataclass(frozen=True)
class EngineStatus:
    available: bool
    engine: str
    model: str
    device: str | None = None
    device_name: str | None = None
    device_memory_bytes: int | None = None
    detail: str | None = None
    busy: bool = False


class SeparationFailed(Exception):
    """Carries a message that can be shown to the user."""


class SeparationCancelled(Exception):
    pass


class AudioSeparationEngine(Protocol):
    name: str
    model: str

    def separate_audio(
        self,
        request: SeparationRequest,
        on_update: Callable[[SeparationUpdate], None],
        cancelled: threading.Event,
    ) -> SeparationResult:
        """Block until the stems are written, or raise."""

    def get_status(self) -> EngineStatus:
        """Whether the engine can run, and on which device."""

    def cancel_processing(self) -> None:
        """Stop the separation in progress, if any. Safe to call at any time."""
