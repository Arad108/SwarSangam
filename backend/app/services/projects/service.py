"""Project lifecycle. The database is the source of truth.

metadata/project.json in each project directory is a portable copy of it.
"""

from __future__ import annotations

import logging
import uuid
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.adapters.storage.base import ProjectStorage
from app.core.errors import MediaNotFound, ProjectNotFound, TrackNotFound
from app.core.locks import ProjectLocks
from app.database.session import Database
from app.models.processing import ProcessingJob
from app.models.project import Project
from app.schemas.processing import ProcessingStatus
from app.schemas.project import AudioTrack, MediaOut, ProjectOut, StoredMedia

logger = logging.getLogger(__name__)


class ProjectService:
    def __init__(self, database: Database, storage: ProjectStorage, locks: ProjectLocks) -> None:
        self.database = database
        self.storage = storage
        self.locks = locks

    def create(self, name: str) -> ProjectOut:
        project_id = uuid.uuid4().hex
        with self.database.session() as session:
            project = Project(id=project_id, name=name)
            session.add(project)
            session.flush()
            self.storage.create_project(project_id)
        view = self._view(project, None)
        self._export(view)
        return view

    def list(self) -> list[ProjectOut]:
        with self.database.session() as session:
            query = (
                select(Project, ProcessingJob)
                .outerjoin(ProcessingJob, ProcessingJob.project_id == Project.id)
                .order_by(Project.created_at.desc(), Project.id)
            )
            rows = session.execute(query).all()
        return [self._view(project, job) for project, job in rows]

    def get(self, project_id: str) -> ProjectOut:
        with self.database.session() as session:
            project = self._require(session, project_id)
            job = session.get(ProcessingJob, project_id)
        return self._view(project, job)

    def attach_media(self, project_id: str, media: StoredMedia) -> ProjectOut:
        with self.database.session() as session:
            project = self._require(session, project_id)
            project.media = media.model_dump(mode="json")
        view = self._view(project, None)
        self._export(view)
        return view

    def source_media(self, project_id: str) -> tuple[Path, StoredMedia]:
        """Local path and description of the original media."""
        with self.database.session() as session:
            project = self._require(session, project_id)
        if project.media is None:
            raise MediaNotFound("This project has no media yet.")
        media = StoredMedia.model_validate(project.media)
        path = self.storage.resolve(project_id, media.relative_path)
        if not path.is_file():
            raise MediaNotFound("The original media file is missing from storage.")
        return path, media

    def track_file(self, project_id: str, kind: str) -> Path:
        with self.database.session() as session:
            self._require(session, project_id)
        path = self.storage.track_path(project_id, kind)
        if path is None:
            raise TrackNotFound()
        return path

    def delete(self, project_id: str) -> None:
        with self.locks.claim(project_id, "deletion"):
            trashed: Path | None = None
            try:
                with self.database.session() as session:
                    project = self._require(session, project_id)
                    trashed = self.storage.trash_project(project_id)
                    session.delete(project)
            except BaseException:
                if trashed is not None:
                    self.storage.restore_project(project_id, trashed)
                raise
            if trashed is not None:
                self.storage.purge(trashed)

    @staticmethod
    def _require(session: Session, project_id: str) -> Project:
        project = session.get(Project, project_id)
        if project is None:
            raise ProjectNotFound()
        return project

    def _view(self, project: Project, job: ProcessingJob | None) -> ProjectOut:
        media: MediaOut | None = None
        status = "awaiting_media"
        if project.media is not None:
            stored = StoredMedia.model_validate(project.media)
            media = MediaOut(
                **stored.model_dump(exclude={"relative_path"}),
                url=f"/api/projects/{project.id}/media",
            )
            exists = self.storage.resolve(project.id, stored.relative_path).is_file()
            status = "ready" if exists else "media_missing"
        tracks = [
            AudioTrack(
                kind=kind,
                size_bytes=size,
                url=f"/api/projects/{project.id}/tracks/{kind}",
            )
            for kind, size in self.storage.track_sizes(project.id).items()
        ]
        processing = (
            ProcessingStatus.model_validate(job, from_attributes=True)
            if job
            else ProcessingStatus()
        )
        return ProjectOut(
            id=project.id,
            name=project.name,
            status=status,
            created_at=project.created_at,
            updated_at=project.updated_at,
            media=media,
            tracks=tracks,
            processing=processing,
        )

    def _export(self, view: ProjectOut) -> None:
        data = view.model_dump(mode="json", exclude={"status", "tracks", "processing"})
        if data["media"] is not None:
            del data["media"]["url"]
        try:
            self.storage.write_metadata(view.id, {"schema_version": 1, **data})
        except OSError:
            logger.warning("Could not write project.json for %s", view.id, exc_info=True)
