"""Access to the application's services from route handlers."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Annotated

from fastapi import Depends, Request

from app.adapters.media.base import MediaProbe
from app.adapters.separation.base import AudioSeparationEngine
from app.adapters.storage.base import ProjectStorage
from app.core.config import Settings
from app.services.audio.processing import ProcessingService
from app.services.lyrics.alignment import AlignmentService
from app.services.lyrics.service import LyricsService
from app.services.media.importer import MediaImportService
from app.services.projects.service import ProjectService


@dataclass(frozen=True)
class Services:
    settings: Settings
    storage: ProjectStorage
    probe: MediaProbe
    projects: ProjectService
    media: MediaImportService
    engine: AudioSeparationEngine
    processing: ProcessingService
    lyrics: LyricsService
    alignment: AlignmentService


def get_services(request: Request) -> Services:
    return request.app.state.services


ServicesDep = Annotated[Services, Depends(get_services)]
