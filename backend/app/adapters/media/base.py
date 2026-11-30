"""Media inspection interface."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Protocol


@dataclass(frozen=True)
class AudioStream:
    codec: str
    sample_rate: int | None
    channels: int | None
    start_seconds: float | None


@dataclass(frozen=True)
class VideoStream:
    codec: str
    width: int | None
    height: int | None
    start_seconds: float | None


@dataclass(frozen=True)
class ProbeResult:
    duration_seconds: float | None
    audio: AudioStream | None
    video: VideoStream | None


class MediaProbe(Protocol):
    def probe(self, path: Path, media_format: str) -> ProbeResult:
        """Inspect a file that is expected to be of the given format."""

    def version(self) -> str | None:
        """Tool version, or None when the tool is unavailable."""
