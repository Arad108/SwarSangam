"""Local filesystem storage.

    <root>/projects/<project_id>/{original,audio,lyrics,metadata}/
    <root>/.staging/   uploads in progress
    <root>/.trash/     deleted projects waiting to be purged
"""

from __future__ import annotations

import json
import logging
import os
import re
import shutil
import time
import uuid
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

from app.core.errors import ProjectBusy

logger = logging.getLogger(__name__)

PROJECT_ID = re.compile(r"[0-9a-f]{32}")
PROJECT_SUBDIRS = ("original", "audio", "lyrics", "metadata")
TRACK_FILES = {
    "original_audio": "audio/original_audio.wav",
    "vocals": "audio/vocals.wav",
    "instrumental": "audio/instrumental.wav",
}
MANIFEST = "audio/stems.json"
WORK_PREFIX = ".work-"


def _write_json(target: Path, data: Mapping[str, Any]) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_suffix(".json.tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(temporary, target)


def _retry_while_in_use(operation: Callable[[], None]) -> None:
    """A stream that was just closed releases its file after a moment."""
    for attempt in range(10):
        try:
            operation()
            return
        except PermissionError:
            if attempt == 9:
                raise ProjectBusy(
                    "Project files are in use. Close any player using them and try again."
                ) from None
            time.sleep(0.2)


class LocalProjectStorage:
    def __init__(self, root: Path) -> None:
        self.root = root.resolve()
        self.projects_dir = self.root / "projects"
        self.staging_dir = self.root / ".staging"
        self.trash_dir = self.root / ".trash"

    def prepare(self) -> None:
        for directory in (self.projects_dir, self.staging_dir, self.trash_dir):
            directory.mkdir(parents=True, exist_ok=True)
        for leftover in self.staging_dir.iterdir():
            if leftover.is_file():
                leftover.unlink(missing_ok=True)
        for leftover in self.trash_dir.iterdir():
            self.purge(leftover)
        for leftover in self.projects_dir.glob(f"*/audio/{WORK_PREFIX}*"):
            self.purge(leftover)

    def _project_dir(self, project_id: str) -> Path:
        if not PROJECT_ID.fullmatch(project_id):
            raise ValueError(f"Invalid project id: {project_id!r}")
        return self.projects_dir / project_id

    def create_project(self, project_id: str) -> None:
        base = self._project_dir(project_id)
        for name in PROJECT_SUBDIRS:
            (base / name).mkdir(parents=True, exist_ok=True)

    def new_staging_file(self, suffix: str) -> Path:
        return self.staging_dir / f"{uuid.uuid4().hex}{suffix}"

    def commit_source(self, project_id: str, staged: Path, extension: str) -> str:
        relative = f"original/source.{extension}"
        target = self.resolve(project_id, relative)
        target.parent.mkdir(parents=True, exist_ok=True)
        os.replace(staged, target)
        return relative

    def resolve(self, project_id: str, relative_path: str) -> Path:
        base = self._project_dir(project_id).resolve()
        target = (base / relative_path).resolve()
        if not target.is_relative_to(base):
            raise ValueError(f"Path escapes the project directory: {relative_path!r}")
        return target

    def remove_file(self, project_id: str, relative_path: str) -> None:
        self.resolve(project_id, relative_path).unlink(missing_ok=True)

    def new_work_dir(self, project_id: str) -> Path:
        path = self.resolve(project_id, f"audio/{WORK_PREFIX}{uuid.uuid4().hex[:8]}")
        path.mkdir(parents=True)
        return path

    def remove_work_dir(self, work_dir: Path) -> None:
        if work_dir.name.startswith(WORK_PREFIX) and work_dir.exists():
            self.purge(work_dir)

    def commit_tracks(
        self, project_id: str, files: Mapping[str, Path], manifest: Mapping[str, Any]
    ) -> None:
        manifest_path = self.resolve(project_id, MANIFEST)
        # Without a manifest no track is published, so a failure part way through
        # can never expose a mix of old and new files.
        manifest_path.unlink(missing_ok=True)
        listed: dict[str, int] = {}
        for kind, source in files.items():
            target = self.resolve(project_id, TRACK_FILES[kind])
            _retry_while_in_use(lambda s=source, t=target: os.replace(s, t))
            listed[kind] = target.stat().st_size
        _write_json(manifest_path, {**manifest, "tracks": listed})

    def track_manifest(self, project_id: str) -> dict[str, Any] | None:
        try:
            manifest = json.loads(self.resolve(project_id, MANIFEST).read_text(encoding="utf-8"))
            tracks = manifest["tracks"]
            for kind, size in tracks.items():
                path = self.resolve(project_id, TRACK_FILES[kind])
                if size <= 0 or path.stat().st_size != size:
                    return None
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            return None
        return manifest

    def track_path(self, project_id: str, kind: str) -> Path | None:
        manifest = self.track_manifest(project_id)
        if manifest is None or kind not in manifest["tracks"]:
            return None
        return self.resolve(project_id, TRACK_FILES[kind])

    def log_path(self, project_id: str, name: str) -> Path:
        return self.resolve(project_id, f"metadata/{name}")

    def track_sizes(self, project_id: str) -> dict[str, int]:
        manifest = self.track_manifest(project_id)
        return dict(manifest["tracks"]) if manifest else {}

    def write_metadata(self, project_id: str, data: Mapping[str, Any]) -> None:
        _write_json(self.resolve(project_id, "metadata/project.json"), data)

    def write_lyrics(self, project_id: str, data: Mapping[str, Any]) -> None:
        target = self.resolve(project_id, "lyrics/lyrics.json")
        # Never recreate the folder of a project deleted a moment ago.
        if not target.parent.is_dir():
            return
        _write_json(target, data)

    def trash_project(self, project_id: str) -> Path | None:
        source = self._project_dir(project_id)
        if not source.exists():
            return None
        destination = self.trash_dir / f"{project_id}-{uuid.uuid4().hex[:8]}"
        # Windows refuses to rename a directory while a file inside is open, which
        # makes this all-or-nothing.
        _retry_while_in_use(lambda: os.rename(source, destination))
        return destination

    def restore_project(self, project_id: str, trashed: Path) -> None:
        os.rename(trashed, self._project_dir(project_id))

    def purge(self, trashed: Path) -> None:
        try:
            shutil.rmtree(trashed)
        except OSError:
            logger.warning("Could not purge %s; it will be retried at next start.", trashed)

    def free_bytes(self) -> int:
        return shutil.disk_usage(self.root).free
