"""Lyrics contracts. Mirrored in packages/shared/src/contracts.ts.

A document is a list of lines; a line is a list of words. A word's start and end
are seconds on the original media's timeline, both set or both null (not yet
timed). Order is meaning: `sequence` numbers words across the whole song.
"""

from __future__ import annotations

import unicodedata
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

ITEM_ID = r"^[A-Za-z0-9_-]{1,32}$"
WORD_MAX_CHARS = 100
LINE_MAX_WORDS = 100
DOCUMENT_MAX_LINES = 1000
DOCUMENT_MAX_WORDS = 10000
#: Larger than any allowed media duration; the service checks the real one.
TIME_MAX = 24 * 3600


class LyricWordIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=ITEM_ID)
    text: str
    start: float | None = Field(default=None, ge=0, le=TIME_MAX, allow_inf_nan=False)
    end: float | None = Field(default=None, ge=0, le=TIME_MAX, allow_inf_nan=False)

    @field_validator("text")
    @classmethod
    def clean_text(cls, value: str) -> str:
        value = unicodedata.normalize("NFC", value)
        if not value or len(value) > WORD_MAX_CHARS:
            raise ValueError(f"A word must have 1 to {WORD_MAX_CHARS} characters.")
        # Words are split on whitespace, so a word never contains any. Zero-width
        # joiners (category Cf) stay: Devanagari conjuncts need them.
        if any(char.isspace() or unicodedata.category(char) == "Cc" for char in value):
            raise ValueError("A word cannot contain spaces or control characters.")
        return value

    @model_validator(mode="after")
    def check_timing(self) -> LyricWordIn:
        if (self.start is None) != (self.end is None):
            raise ValueError(f"Word {self.text!r} needs both a start and an end, or neither.")
        if self.start is not None:
            # Millisecond precision is finer than anyone can hear.
            self.start = round(self.start, 3)
            self.end = round(self.end, 3)  # type: ignore[arg-type]
            if self.end <= self.start:
                raise ValueError(f"Word {self.text!r} must end after it starts.")
        return self


class LyricLineIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=ITEM_ID)
    #: The line begins a new verse or chorus (shown with space above it).
    stanza_start: bool = False
    words: list[LyricWordIn] = Field(min_length=1, max_length=LINE_MAX_WORDS)


class LyricsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    #: The revision these lyrics were edited from; 0 when there were none.
    base_revision: int = Field(ge=0)
    lines: list[LyricLineIn] = Field(max_length=DOCUMENT_MAX_LINES)


class LyricWordOut(BaseModel):
    id: str
    text: str
    start: float | None
    end: float | None
    line_id: str
    #: Position of the word in the whole song, from 0.
    sequence: int


class LyricLineOut(BaseModel):
    id: str
    stanza_start: bool
    words: list[LyricWordOut]


AlignmentState = Literal["not_started", "queued", "running", "succeeded", "failed", "cancelled"]
AlignmentStage = Literal["loading", "listening", "aligning", "saving"]


class AlignmentStatus(BaseModel):
    """Automatic timing of a project's lyrics. Kept in memory: a restart forgets it."""

    state: AlignmentState = "not_started"
    stage: AlignmentStage | None = None
    #: Fraction of the current stage, 0 to 1, or null while unknown.
    progress: float | None = None
    device: Literal["cpu", "cuda"] | None = None
    note: str | None = None
    error: str | None = None
    started_at: datetime | None = None
    finished_at: datetime | None = None
    word_count: int = 0
    #: Words that were given a timing.
    timed_count: int = 0
    #: Ids of words worth checking: low model confidence, or not placed at all.
    review: list[str] = []
    #: Lyrics revision the result was saved as.
    revision: int | None = None


class LyricsOut(BaseModel):
    #: 0 when the project has no lyrics yet.
    revision: int
    updated_at: datetime | None
    lines: list[LyricLineOut]
    word_count: int
    timed_count: int
