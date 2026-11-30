"""Lyrics and word timings of a project.

The database is the source of truth; lyrics/lyrics.json in the project folder is
a portable copy that the application does not read back.
"""

from __future__ import annotations

import logging
import threading
from typing import Any

from sqlalchemy.orm import Session

from app.adapters.storage.base import ProjectStorage
from app.core.errors import InvalidLyrics, LyricsChanged, ProjectNotFound
from app.database.session import Database
from app.models.lyrics import LyricsRecord
from app.models.project import Project
from app.schemas.lyrics import (
    DOCUMENT_MAX_WORDS,
    LyricLineIn,
    LyricLineOut,
    LyricsOut,
    LyricsUpdate,
    LyricWordOut,
)
from app.schemas.project import StoredMedia

logger = logging.getLogger(__name__)

#: Rounding noise allowed where one word ends and the next begins.
OVERLAP_TOLERANCE = 0.0005
#: Timings may run this far past the media's probed duration (container rounding).
DURATION_TOLERANCE = 0.25


class LyricsService:
    def __init__(self, database: Database, storage: ProjectStorage) -> None:
        self.database = database
        self.storage = storage
        # Makes check-revision-then-write atomic. The API runs as one process.
        self._write_lock = threading.Lock()

    def get(self, project_id: str) -> LyricsOut:
        with self.database.session() as session:
            _require(session, project_id)
            record = session.get(LyricsRecord, project_id)
        if record is None:
            return LyricsOut(revision=0, updated_at=None, lines=[], word_count=0, timed_count=0)
        return _view(record)

    def save(self, project_id: str, update: LyricsUpdate) -> LyricsOut:
        with self._write_lock:
            with self.database.session() as session:
                project = _require(session, project_id)
                record = session.get(LyricsRecord, project_id)
                current = record.revision if record else 0
                if update.base_revision != current:
                    raise LyricsChanged()
                duration = (
                    StoredMedia.model_validate(project.media).duration_seconds
                    if project.media
                    else None
                )
                _check(update.lines, duration)
                lines = [line.model_dump() for line in update.lines]
                if record is None:
                    record = LyricsRecord(project_id=project_id, revision=1, lines=lines)
                    session.add(record)
                else:
                    record.revision = current + 1
                    record.lines = lines
                session.flush()
            view = _view(record)
        self._export(project_id, view)
        return view

    def _export(self, project_id: str, view: LyricsOut) -> None:
        data: dict[str, Any] = {
            "schema_version": 1,
            "revision": view.revision,
            "updated_at": view.updated_at.isoformat() if view.updated_at else None,
            "text": "\n".join(
                ("\n" if line.stanza_start and index else "")
                + " ".join(word.text for word in line.words)
                for index, line in enumerate(view.lines)
            ),
            "lines": [
                {
                    "id": line.id,
                    "stanza_start": line.stanza_start,
                    "words": [
                        {"id": w.id, "text": w.text, "start": w.start, "end": w.end}
                        for w in line.words
                    ],
                }
                for line in view.lines
            ],
        }
        try:
            self.storage.write_lyrics(project_id, data)
        except OSError:
            logger.warning("Could not write lyrics.json for %s", project_id, exc_info=True)


def _require(session: Session, project_id: str) -> Project:
    project = session.get(Project, project_id)
    if project is None:
        raise ProjectNotFound()
    return project


def _check(lines: list[LyricLineIn], duration: float | None) -> None:
    """Rules that span words. Per-word rules are in the schema."""
    seen: set[str] = set()
    count = 0
    previous_end: float | None = None
    previous_text = ""
    for line_number, line in enumerate(lines, start=1):
        for item_id in (line.id, *(word.id for word in line.words)):
            if item_id in seen:
                raise InvalidLyrics(f"The id {item_id!r} is used more than once.")
            seen.add(item_id)
        for word in line.words:
            count += 1
            if word.start is None or word.end is None:
                continue
            where = f"{word.text!r} (line {line_number})"
            if previous_end is not None and word.start < previous_end - OVERLAP_TOLERANCE:
                raise InvalidLyrics(
                    f"{where} starts at {word.start:.3f} s, before {previous_text!r} "
                    f"ends at {previous_end:.3f} s. Timed words must be in order."
                )
            if duration is not None and word.end > duration + DURATION_TOLERANCE:
                raise InvalidLyrics(
                    f"{where} ends at {word.end:.3f} s, after the song ends ({duration:.3f} s)."
                )
            previous_end = word.end
            previous_text = word.text
    if count > DOCUMENT_MAX_WORDS:
        raise InvalidLyrics(f"Lyrics cannot have more than {DOCUMENT_MAX_WORDS} words.")


def _view(record: LyricsRecord) -> LyricsOut:
    lines: list[LyricLineOut] = []
    sequence = 0
    timed = 0
    for raw in record.lines:
        words = []
        for word in raw["words"]:
            words.append(
                LyricWordOut(
                    id=word["id"],
                    text=word["text"],
                    start=word["start"],
                    end=word["end"],
                    line_id=raw["id"],
                    sequence=sequence,
                )
            )
            sequence += 1
            timed += word["start"] is not None
        lines.append(LyricLineOut(id=raw["id"], stanza_start=raw["stanza_start"], words=words))
    return LyricsOut(
        revision=record.revision,
        updated_at=record.updated_at,
        lines=lines,
        word_count=sequence,
        timed_count=timed,
    )
