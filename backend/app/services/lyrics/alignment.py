"""Automatic word timing: align the saved lyrics to the separated vocals.

Runs one job at a time on its own worker thread and shares the graphics card
with vocal separation through a lock. The result is saved as a new lyrics
revision, so it can be corrected in the timing editor like hand-made timings.
Job status lives in memory; after a restart a project reports "not_started".
"""

from __future__ import annotations

import logging
import queue
import threading
from dataclasses import dataclass, field
from pathlib import Path

from app.adapters.alignment.base import (
    AlignmentCancelled,
    AlignmentFailed,
    AlignmentRequest,
    AlignmentUpdate,
    AlignWord,
    LyricsAligner,
)
from app.adapters.storage.base import ProjectStorage
from app.core.errors import AlignmentUnavailable, AppError, LyricsChanged
from app.core.locks import ProjectLocks
from app.models.project import utc_now
from app.schemas.lyrics import (
    AlignmentStatus,
    LyricLineIn,
    LyricsUpdate,
    LyricWordIn,
)
from app.services.lyrics.service import LyricsService
from app.services.projects.service import ProjectService

logger = logging.getLogger(__name__)

#: Words the model placed with less confidence than this are marked for review.
REVIEW_BELOW = 0.15


@dataclass
class _Job:
    project_id: str
    status: AlignmentStatus = field(default_factory=lambda: AlignmentStatus(state="queued"))
    cancelled: threading.Event = field(default_factory=threading.Event)
    finished: threading.Event = field(default_factory=threading.Event)
    started: bool = False


class AlignmentService:
    def __init__(
        self,
        projects: ProjectService,
        lyrics: LyricsService,
        storage: ProjectStorage,
        locks: ProjectLocks,
        aligner: LyricsAligner,
        gpu: threading.Lock,
    ) -> None:
        self.projects = projects
        self.lyrics = lyrics
        self.storage = storage
        self.locks = locks
        self.aligner = aligner
        self.gpu = gpu
        self._guard = threading.RLock()
        #: Latest job per project, finished or not.
        self._jobs: dict[str, _Job] = {}
        self._queue: queue.Queue[_Job | None] = queue.Queue()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        self._thread = threading.Thread(target=self._work, name="lyrics-alignment", daemon=True)
        self._thread.start()

    def shutdown(self) -> None:
        with self._guard:
            for job in self._jobs.values():
                job.cancelled.set()
        self.aligner.cancel()
        self._queue.put(None)
        if self._thread is not None:
            self._thread.join(timeout=30)
            self._thread = None

    def submit(self, project_id: str) -> AlignmentStatus:
        with self._guard:
            current = self._jobs.get(project_id)
            if current is not None and not current.finished.is_set():
                return current.status.model_copy()
            self.projects.get(project_id)  # 404 for unknown projects
            if self.storage.track_path(project_id, "vocals") is None:
                raise AlignmentUnavailable(
                    "Separate the vocals first: automatic timing listens to the vocals track."
                )
            if self.lyrics.get(project_id).word_count == 0:
                raise AlignmentUnavailable("Write the lyrics first, then time them automatically.")
            self.locks.acquire(project_id, "automatic timing")
            job = _Job(project_id)
            self._jobs[project_id] = job
            self._queue.put(job)
            return job.status.model_copy()

    def status(self, project_id: str) -> AlignmentStatus:
        with self._guard:
            job = self._jobs.get(project_id)
            if job is not None:
                return job.status.model_copy()
        self.projects.get(project_id)  # 404 for unknown projects
        return AlignmentStatus()

    def cancel(self, project_id: str) -> AlignmentStatus:
        with self._guard:
            job = self._jobs.get(project_id)
            if job is None or job.finished.is_set():
                return self.status(project_id)
            job.cancelled.set()
            if job.started:
                self.aligner.cancel()
            else:
                self._finish(job, state="cancelled")
        job.finished.wait(timeout=10)
        return self.status(project_id)

    def wait(self, project_id: str, timeout: float) -> bool:
        with self._guard:
            job = self._jobs.get(project_id)
        return job is None or job.finished.wait(timeout)

    # Worker

    def _work(self) -> None:
        while (job := self._queue.get()) is not None:
            with self._guard:
                if job.finished.is_set():
                    continue
                job.started = True
            try:
                self._run(job)
            except BaseException:
                logger.exception("Alignment worker error for %s", job.project_id)
            finally:
                if not job.finished.is_set():
                    self._finish(job, state="failed", error="Automatic timing stopped unexpectedly.")

    def _run(self, job: _Job) -> None:
        project_id = job.project_id
        work_dir: Path | None = None
        try:
            with self.gpu:
                if job.cancelled.is_set():
                    raise AlignmentCancelled()
                self._set(job, state="running", stage="loading", started_at=utc_now())
                lyrics = self.lyrics.get(project_id)
                words = [
                    AlignWord(id=word.id, text=word.text, line=index)
                    for index, line in enumerate(lyrics.lines)
                    for word in line.words
                ]
                if not words:
                    raise AlignmentFailed("The lyrics are empty.")
                vocals = self.storage.track_path(project_id, "vocals")
                if vocals is None:
                    raise AlignmentFailed("The vocals track is missing. Separate the vocals again.")
                work_dir = self.storage.new_work_dir(project_id)
                timings = self.aligner.align(
                    AlignmentRequest(
                        audio=vocals,
                        words=words,
                        work_dir=work_dir,
                        log_path=self.storage.log_path(project_id, "alignment.log"),
                    ),
                    lambda update: self._on_update(job, update),
                    job.cancelled,
                )
            if job.cancelled.is_set():
                raise AlignmentCancelled()

            self._set(job, stage="saving", progress=None)
            by_id = {timing.id: timing for timing in timings}
            lines = [
                LyricLineIn(
                    id=line.id,
                    stanza_start=line.stanza_start,
                    words=[
                        LyricWordIn(
                            id=word.id,
                            text=word.text,
                            start=by_id[word.id].start,
                            end=by_id[word.id].end,
                        )
                        for word in line.words
                    ],
                )
                for line in lyrics.lines
            ]
            try:
                saved = self.lyrics.save(
                    project_id, LyricsUpdate(base_revision=lyrics.revision, lines=lines)
                )
            except LyricsChanged:
                raise AlignmentFailed(
                    "The lyrics were edited while automatic timing ran. Run it again."
                ) from None
            review = [
                t.id for t in timings if t.start is None or t.score is None or t.score < REVIEW_BELOW
            ]
            self._finish(
                job,
                state="succeeded",
                word_count=saved.word_count,
                timed_count=saved.timed_count,
                review=review,
                revision=saved.revision,
            )
        except AlignmentCancelled:
            self._finish(job, state="cancelled")
        except (AlignmentFailed, AppError) as error:
            message = error.message if isinstance(error, AppError) else str(error)
            self._finish(job, state="failed", error=message)
        except Exception as error:  # e.g. a pydantic error for impossible timings
            logger.exception("Automatic timing failed for %s", project_id)
            self._finish(job, state="failed", error=f"Automatic timing failed: {error}"[:500])
        finally:
            if work_dir is not None:
                self.storage.remove_work_dir(work_dir)

    def _on_update(self, job: _Job, update: AlignmentUpdate) -> None:
        changes: dict[str, object] = {}
        if update.stage is not None:
            changes["stage"] = update.stage
        if update.fraction is not None:
            changes["progress"] = update.fraction
        if update.device is not None:
            changes["device"] = update.device
        if update.note is not None:
            changes["note"] = update.note
        if changes:
            self._set(job, **changes)

    def _set(self, job: _Job, **changes: object) -> None:
        with self._guard:
            job.status = job.status.model_copy(update=changes)

    def _finish(self, job: _Job, *, state: str, **changes: object) -> None:
        with self._guard:
            if job.finished.is_set():
                return
            job.status = job.status.model_copy(
                update={"state": state, "stage": None, "finished_at": utc_now(), **changes}
            )
            job.finished.set()
        self.locks.release(job.project_id)
