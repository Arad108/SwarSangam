"""Streams an uploaded file into a project. Independent of the web framework."""

from __future__ import annotations

import asyncio
import hashlib
from collections.abc import AsyncIterable
from pathlib import Path

from app.adapters.media.base import MediaProbe
from app.adapters.storage.base import ProjectStorage
from app.core.config import Settings
from app.core.errors import (
    IncompleteUpload,
    InsufficientStorage,
    LengthRequired,
    MediaAlreadyImported,
    UploadTooLarge,
)
from app.core.locks import ProjectLocks
from app.models.project import utc_now
from app.schemas.project import ProjectOut, StoredMedia
from app.services.media import rules
from app.services.projects.service import ProjectService

WRITE_BUFFER_BYTES = 1024 * 1024


class MediaImportService:
    def __init__(
        self,
        settings: Settings,
        projects: ProjectService,
        storage: ProjectStorage,
        probe: MediaProbe,
        locks: ProjectLocks,
    ) -> None:
        self.settings = settings
        self.projects = projects
        self.storage = storage
        self.probe = probe
        self.locks = locks

    async def import_media(
        self,
        project_id: str,
        filename: str,
        declared_size: int | None,
        chunks: AsyncIterable[bytes],
    ) -> ProjectOut:
        with self.locks.claim(project_id, "a media upload"):
            if self.projects.get(project_id).media is not None:
                raise MediaAlreadyImported()
            name = rules.display_filename(filename)
            extension = rules.extension_of(name)
            size = self._check_size(declared_size)

            staged = self.storage.new_staging_file(f".{extension}")
            try:
                digest = await self._receive(chunks, staged, size)
                result = await asyncio.to_thread(self.probe.probe, staged, extension)
                duration = rules.check_probe(result, self.settings.max_duration_seconds)
                assert result.audio is not None  # guaranteed by check_probe
                video = result.video

                relative_path = self.storage.commit_source(project_id, staged, extension)
                media = StoredMedia(
                    original_filename=name,
                    format=extension,
                    size_bytes=size,
                    sha256=digest,
                    duration_seconds=duration,
                    has_video=video is not None,
                    video_codec=video.codec if video else None,
                    width=video.width if video else None,
                    height=video.height if video else None,
                    video_start_seconds=video.start_seconds if video else None,
                    audio_codec=result.audio.codec,
                    sample_rate=result.audio.sample_rate,
                    channels=result.audio.channels,
                    audio_start_seconds=result.audio.start_seconds,
                    browser_playable=rules.is_browser_playable(result, extension),
                    imported_at=utc_now(),
                    relative_path=relative_path,
                )
                try:
                    return self.projects.attach_media(project_id, media)
                except BaseException:
                    self.storage.remove_file(project_id, relative_path)
                    raise
            finally:
                # Already moved on success; removes partial or rejected files.
                staged.unlink(missing_ok=True)

    def _check_size(self, declared: int | None) -> int:
        if declared is None:
            raise LengthRequired()
        if declared <= 0:
            raise IncompleteUpload("The uploaded file is empty.")
        if declared > self.settings.max_upload_bytes:
            limit = self.settings.max_upload_bytes / 1024**2
            raise UploadTooLarge(f"The file is larger than the {limit:,.0f} MB upload limit.")
        if declared + self.settings.min_free_bytes > self.storage.free_bytes():
            raise InsufficientStorage("There is not enough free disk space for this file.")
        return declared

    async def _receive(
        self, chunks: AsyncIterable[bytes], destination: Path, expected: int
    ) -> str:
        digest = hashlib.sha256()
        received = 0
        buffer = bytearray()
        with destination.open("xb") as handle:
            async for chunk in chunks:
                received += len(chunk)
                if received > expected:
                    raise IncompleteUpload("The upload is larger than its declared size.")
                digest.update(chunk)
                buffer.extend(chunk)
                if len(buffer) >= WRITE_BUFFER_BYTES:
                    await asyncio.to_thread(handle.write, bytes(buffer))
                    buffer.clear()
            if buffer:
                await asyncio.to_thread(handle.write, bytes(buffer))
        if received != expected:
            raise IncompleteUpload("The upload was interrupted before the whole file arrived.")
        return digest.hexdigest()
