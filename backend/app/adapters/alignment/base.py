"""Lyrics alignment interface: find when each known word is sung."""

from __future__ import annotations

import threading
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol


@dataclass(frozen=True)
class AlignWord:
    id: str
    text: str
    #: Index of the word's line; lines are where unlisted singing or music may occur.
    line: int


@dataclass(frozen=True)
class AlignmentRequest:
    #: 16-bit PCM WAV of the vocals whose first sample is time 0 of the media.
    audio: Path
    words: list[AlignWord]
    #: Existing empty directory for intermediate files.
    work_dir: Path
    log_path: Path


@dataclass(frozen=True)
class AlignmentUpdate:
    stage: str | None = None
    fraction: float | None = None
    device: str | None = None
    note: str | None = None


@dataclass(frozen=True)
class WordTiming:
    id: str
    start: float | None
    end: float | None
    #: Model confidence from 0 to 1, or None when the word was not placed.
    score: float | None


class AlignmentFailed(Exception):
    """Carries a message that can be shown to the user."""


class AlignmentCancelled(Exception):
    pass


class LyricsAligner(Protocol):
    name: str
    model: str

    def align(
        self,
        request: AlignmentRequest,
        on_update: Callable[[AlignmentUpdate], None],
        cancelled: threading.Event,
    ) -> list[WordTiming]:
        """Block until every word has a timing (or None), or raise."""

    def cancel(self) -> None:
        """Stop the alignment in progress, if any. Safe to call at any time."""
