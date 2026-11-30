"""API contracts. Mirrored in packages/shared/src/contracts.ts."""

from __future__ import annotations

import unicodedata
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.processing import ProcessingStatus

ProjectStatus = Literal["awaiting_media", "ready", "media_missing"]
TrackKind = Literal["original_audio", "vocals", "instrumental"]
MediaFormat = Literal["mp4", "mov", "mp3", "wav"]

PROJECT_NAME_MAX = 120


class ProjectCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        value = unicodedata.normalize("NFC", value).strip()
        if not value:
            raise ValueError("Project name cannot be empty.")
        if len(value) > PROJECT_NAME_MAX:
            raise ValueError(f"Project name cannot exceed {PROJECT_NAME_MAX} characters.")
        # Category "Cc" is control characters. Zero-width joiners (Cf) stay,
        # because Devanagari and other scripts need them.
        if any(unicodedata.category(char) == "Cc" for char in value):
            raise ValueError("Project name cannot contain control characters.")
        return value


class MediaInfo(BaseModel):
    original_filename: str
    format: MediaFormat
    size_bytes: int
    sha256: str
    duration_seconds: float
    has_video: bool
    video_codec: str | None = None
    width: int | None = None
    height: int | None = None
    video_start_seconds: float | None = None
    audio_codec: str
    sample_rate: int | None = None
    channels: int | None = None
    audio_start_seconds: float | None = None
    browser_playable: bool = Field(
        description="False when common browsers are unlikely to decode this media."
    )
    imported_at: datetime


class StoredMedia(MediaInfo):
    """Persisted form: adds the storage location, which clients never see."""

    relative_path: str


class MediaOut(MediaInfo):
    url: str = Field(description="Path relative to the API base URL.")


class AudioTrack(BaseModel):
    kind: TrackKind
    size_bytes: int
    url: str = Field(description="Path relative to the API base URL.")


class ProjectOut(BaseModel):
    id: str
    name: str
    status: ProjectStatus
    created_at: datetime
    updated_at: datetime
    media: MediaOut | None
    tracks: list[AudioTrack]
    processing: ProcessingStatus


class ProjectList(BaseModel):
    projects: list[ProjectOut]


class ToolStatus(BaseModel):
    available: bool
    version: str | None = None


class Health(BaseModel):
    status: Literal["ok", "degraded"]
    ffmpeg: ToolStatus
    ffprobe: ToolStatus
    storage_free_bytes: int
    max_upload_bytes: int
    allowed_extensions: list[str]
