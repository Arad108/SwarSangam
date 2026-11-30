from __future__ import annotations

from fastapi import APIRouter

from app.adapters.media.ffprobe import tool_version
from app.api.deps import ServicesDep
from app.schemas.project import Health, ToolStatus
from app.services.media.rules import ALLOWED_EXTENSIONS

router = APIRouter(prefix="/api", tags=["health"])


@router.get("/health", response_model=Health)
def health(services: ServicesDep) -> Health:
    ffmpeg = tool_version(services.settings.ffmpeg_path)
    ffprobe = services.probe.version()
    return Health(
        status="ok" if ffmpeg and ffprobe else "degraded",
        ffmpeg=ToolStatus(available=ffmpeg is not None, version=ffmpeg),
        ffprobe=ToolStatus(available=ffprobe is not None, version=ffprobe),
        storage_free_bytes=services.storage.free_bytes(),
        max_upload_bytes=services.settings.max_upload_bytes,
        allowed_extensions=list(ALLOWED_EXTENSIONS),
    )
