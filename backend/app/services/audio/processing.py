"""Background audio processing: extract the audio, then separate it.

Jobs run one at a time on a single worker thread, because separation needs most
of the machine's memory. A project stays claimed from submission until its job
ends, so it cannot be deleted while files are being written into it.
"""

from __future__ import annotations

import logging
import queue
import threading
import wave
from dataclasses import dataclass, field
from pathlib import Path

from sqlalchemy import select, update

from app.adapters.media.ffmpeg import AudioExtractor, ExtractionCancelled
from app.adapters.separation.base import (
    AudioSeparationEngine,
    SeparationCancelled,
    SeparationFailed,
    SeparationRequest,
    SeparationUpdate,
)
from app.adapters.storage.base import ProjectStorage
from app.core.errors import AppError
from app.core.locks import ProjectLocks
from app.database.session import Database
from app.models.processing import ProcessingJob
from app.models.project import utc_now
from app.schemas.processing import ACTIVE_STATES, ProcessingStatus
from app.services.projects.service import ProjectService

logger = logging.getLogger(__name__)

PROGRESS_STEP = 0.01
INTERRUPTED = "Processing was interrupted because the application stopped. Start it again."


@dataclass
class _Job:
    project_id: str
    cancelled: threading.Event = field(default_factory=threading.Event)
    finished: threading.Event = field(default_factory=threading.Event)
    started: bool = False


class ProcessingService:
    def __init__(
        self,
        database: Database,
        storage: ProjectStorage,
        projects: ProjectService,
        locks: ProjectLocks,
        extractor: AudioExtractor,
        engine: AudioSeparationEngine,
        gpu: threading.Lock | None = None,
    ) -> None:
        self.database = database
        self.storage = storage
        self.projects = projects
        self.locks = locks
        self.extractor = extractor
        self.engine = engine
        #: Shared with automatic timing: a 2 GB graphics card fits one model at a time.
        self.gpu = gpu or threading.Lock()
        self._guard = threading.RLock()
        self._jobs: dict[str, _Job] = {}
        self._queue: queue.Queue[_Job | None] = queue.Queue()
        self._thread: threading.Thread | None = None
        self._stopping = False

    # Lifecycle

    def start(self) -> None:
        with self.database.session() as session:
            session.execute(
                update(ProcessingJob)
                .where(ProcessingJob.state.in_(ACTIVE_STATES))
                .values(state="failed", stage=None, error=INTERRUPTED, finished_at=utc_now())
            )
        self._stopping = False
        self._thread = threading.Thread(target=self._work, name="audio-processing", daemon=True)
        self._thread.start()

    def shutdown(self) -> None:
        with self._guard:
            self._stopping = True
            for job in self._jobs.values():
                job.cancelled.set()
        self.engine.cancel_processing()
        self._queue.put(None)
        if self._thread is not None:
            self._thread.join(timeout=30)
            self._thread = None

    # Requests

    def submit(self, project_id: str, force: bool = False) -> ProcessingStatus:
        with self._guard:
            if project_id in self._jobs:
                return self.status(project_id)  # already queued or running
            self.locks.acquire(project_id, "audio processing")
            queued = False
            try:
                _, media = self.projects.source_media(project_id)
                if not force and self._stems_are_current(project_id, media.sha256):
                    self._record(
                        project_id,
                        state="succeeded",
                        progress=1.0,
                        note="Existing tracks are up to date, so nothing was processed again.",
                        finished_at=utc_now(),
                    )
                else:
                    self._record(project_id, state="queued")
                    job = _Job(project_id)
                    self._jobs[project_id] = job
                    self._queue.put(job)
                    queued = True
            finally:
                if not queued:
                    self.locks.release(project_id)
            return self.status(project_id)

    def status(self, project_id: str) -> ProcessingStatus:
        return self.projects.get(project_id).processing

    def cancel(self, project_id: str) -> ProcessingStatus:
        with self._guard:
            self.projects.get(project_id)  # 404 for unknown projects
            job = self._jobs.get(project_id)
            if job is not None:
                job.cancelled.set()
                if job.started:
                    self.engine.cancel_processing()
                else:
                    self._finish(job, state="cancelled")
        if job is not None:
            # A running job stops within moments; report its real final state.
            job.finished.wait(timeout=10)
        return self.status(project_id)

    def wait(self, project_id: str, timeout: float) -> bool:
        """Block until the project's job ends. False on timeout."""
        with self._guard:
            job = self._jobs.get(project_id)
        return job is None or job.finished.wait(timeout)

    # Worker

    def _work(self) -> None:
        while (job := self._queue.get()) is not None:
            with self._guard:
                if job.finished.is_set():
                    continue  # cancelled while waiting
                job.started = True
            try:
                self._run(job)
            except BaseException:
                logger.exception("Processing worker error for %s", job.project_id)
            finally:
                if not job.finished.is_set():
                    self._finish(job, state="failed", error="Processing stopped unexpectedly.")

    def _run(self, job: _Job) -> None:
        project_id = job.project_id
        work_dir: Path | None = None
        outcome: dict[str, object]
        try:
            self._checkpoint(job)
            self._record(project_id, state="running", stage="extracting", started_at=utc_now())
            source, media = self.projects.source_media(project_id)
            work_dir = self.storage.new_work_dir(project_id)

            original = work_dir / "original_audio.wav"
            self.extractor.extract(source, media.format, original, job.cancelled)
            self._checkpoint(job)

            self._update(project_id, stage="separating", progress=None)
            output_dir = work_dir / "stems"
            output_dir.mkdir()
            with self.gpu:
                result = self.engine.separate_audio(
                    SeparationRequest(
                        input_wav=original,
                        output_dir=output_dir,
                        log_path=self.storage.log_path(project_id, "separation.log"),
                    ),
                    self._progress_writer(project_id),
                    job.cancelled,
                )
            self._checkpoint(job)

            self._update(project_id, stage="saving")
            frames = _frames(original)
            for stem in (result.vocals, result.instrumental):
                if abs(_frames(stem) - frames) > 1:
                    raise SeparationFailed("A separated track has the wrong length.")
            self.storage.commit_tracks(
                project_id,
                {
                    "original_audio": original,
                    "vocals": result.vocals,
                    "instrumental": result.instrumental,
                },
                {
                    "schema_version": 1,
                    "source_sha256": media.sha256,
                    "engine": self.engine.name,
                    "model": self.engine.model,
                    "device": result.device,
                    "gain": result.gain,
                    "frames": frames,
                    "created_at": utc_now().isoformat(),
                },
            )
            outcome = {"state": "succeeded", "progress": 1.0, "device": result.device}
        except (SeparationCancelled, ExtractionCancelled):
            if self._stopping:
                outcome = {"state": "failed", "error": INTERRUPTED}
            else:
                outcome = {"state": "cancelled"}
        except (SeparationFailed, AppError) as error:
            outcome = {"state": "failed", "error": str(error)[:1000]}
        except Exception as error:
            logger.exception("Processing failed for %s", project_id)
            outcome = {"state": "failed", "error": f"Processing failed: {error}"[:1000]}
        finally:
            if work_dir is not None:
                self.storage.remove_work_dir(work_dir)
        # Only now release the project: nothing is writing into it any more.
        self._finish(job, **outcome)

    @staticmethod
    def _checkpoint(job: _Job) -> None:
        if job.cancelled.is_set():
            raise SeparationCancelled()

    def _progress_writer(self, project_id: str):
        last = -1.0

        def write(change: SeparationUpdate) -> None:
            nonlocal last
            values: dict[str, object] = {}
            if change.device is not None:
                values["device"] = change.device
            if change.note is not None:
                values["note"] = change.note[:500]
            if change.fraction is not None and (
                change.fraction >= 1 or abs(change.fraction - last) >= PROGRESS_STEP
            ):
                last = change.fraction
                values["progress"] = change.fraction
            if values:
                self._update(project_id, **values)

        return write

    def _finish(self, job: _Job, **values: object) -> None:
        with self._guard:
            try:
                self._update(job.project_id, stage=None, finished_at=utc_now(), **values)
            finally:
                self._jobs.pop(job.project_id, None)
                self.locks.release(job.project_id)
                job.finished.set()

    def _stems_are_current(self, project_id: str, source_sha256: str) -> bool:
        manifest = self.storage.track_manifest(project_id)
        return (
            manifest is not None
            and manifest.get("source_sha256") == source_sha256
            and manifest.get("engine") == self.engine.name
            and manifest.get("model") == self.engine.model
            and {"original_audio", "vocals", "instrumental"} <= set(manifest["tracks"])
        )

    def _record(self, project_id: str, **values: object) -> None:
        """Replace the project's job with a new one, keeping its creation time."""
        with self.database.session() as session:
            existing = session.scalar(
                select(ProcessingJob).where(ProcessingJob.project_id == project_id)
            )
            continuing = existing is not None and existing.state == "queued"
            fields: dict[str, object] = {
                "stage": None,
                "progress": None,
                "device": None,
                "note": None,
                "error": None,
                "started_at": None,
                "finished_at": None,
                "created_at": existing.created_at if continuing else utc_now(),
                **values,
            }
            if existing is None:
                session.add(ProcessingJob(project_id=project_id, **fields))
            else:
                for name, value in fields.items():
                    setattr(existing, name, value)

    def _update(self, project_id: str, **values: object) -> None:
        with self.database.session() as session:
            session.execute(
                update(ProcessingJob)
                .where(ProcessingJob.project_id == project_id)
                .values(**values)
            )


def _frames(path: Path) -> int:
    try:
        with wave.open(str(path), "rb") as handle:
            return handle.getnframes()
    except (OSError, wave.Error, EOFError) as error:
        raise SeparationFailed(f"A processed audio file is missing or damaged: {path.name}") from error
