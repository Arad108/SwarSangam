"""Storage interface. Paths returned here are local because FFmpeg needs files."""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path
from typing import Any, Protocol


class ProjectStorage(Protocol):
    def prepare(self) -> None:
        """Create base directories and remove leftovers from interrupted work."""

    def create_project(self, project_id: str) -> None: ...

    def new_staging_file(self, suffix: str) -> Path:
        """Reserve a path for an in-progress upload on the same volume as projects."""

    def commit_source(self, project_id: str, staged: Path, extension: str) -> str:
        """Move a staged file into place and return its project-relative path."""

    def resolve(self, project_id: str, relative_path: str) -> Path: ...

    def remove_file(self, project_id: str, relative_path: str) -> None: ...

    def new_work_dir(self, project_id: str) -> Path:
        """Empty directory for processing output that is not yet published."""

    def remove_work_dir(self, work_dir: Path) -> None: ...

    def commit_tracks(
        self, project_id: str, files: Mapping[str, Path], manifest: Mapping[str, Any]
    ) -> None:
        """Publish finished tracks and the manifest that describes them."""

    def track_manifest(self, project_id: str) -> dict[str, Any] | None:
        """The manifest, only when every track it lists is present and intact."""

    def track_path(self, project_id: str, kind: str) -> Path | None: ...

    def log_path(self, project_id: str, name: str) -> Path: ...

    def track_sizes(self, project_id: str) -> dict[str, int]:
        """Sizes of the published audio tracks, keyed by track kind."""

    def write_metadata(self, project_id: str, data: Mapping[str, Any]) -> None: ...

    def write_lyrics(self, project_id: str, data: Mapping[str, Any]) -> None:
        """Portable copy of the lyrics. Skipped if the project folder is gone."""

    def trash_project(self, project_id: str) -> Path | None:
        """Atomically take a project out of service. None if it has no files."""

    def restore_project(self, project_id: str, trashed: Path) -> None: ...

    def purge(self, trashed: Path) -> None: ...

    def free_bytes(self) -> int: ...
