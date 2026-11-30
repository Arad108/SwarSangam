from __future__ import annotations

from fastapi import APIRouter
from fastapi.responses import FileResponse

from app.api.deps import ServicesDep
from app.schemas.processing import EngineInfo, ProcessingRequest, ProcessingStatus
from app.schemas.project import TrackKind

router = APIRouter(prefix="/api", tags=["processing"])


@router.get("/processing/engine", response_model=EngineInfo)
def engine_status(services: ServicesDep) -> EngineInfo:
    """The first call loads PyTorch and can take a while."""
    return EngineInfo.model_validate(services.engine.get_status(), from_attributes=True)


@router.post(
    "/projects/{project_id}/processing", response_model=ProcessingStatus, status_code=202
)
def start_processing(
    project_id: str, services: ServicesDep, body: ProcessingRequest | None = None
) -> ProcessingStatus:
    """Queue vocal separation and return at once. Poll the status for progress."""
    return services.processing.submit(project_id, force=bool(body and body.force))


@router.get("/projects/{project_id}/processing", response_model=ProcessingStatus)
def processing_status(project_id: str, services: ServicesDep) -> ProcessingStatus:
    return services.processing.status(project_id)


@router.delete("/projects/{project_id}/processing", response_model=ProcessingStatus)
def cancel_processing(project_id: str, services: ServicesDep) -> ProcessingStatus:
    return services.processing.cancel(project_id)


@router.api_route(
    "/projects/{project_id}/tracks/{kind}",
    methods=["GET", "HEAD"],
    response_class=FileResponse,
)
def stream_track(project_id: str, kind: TrackKind, services: ServicesDep) -> FileResponse:
    return FileResponse(
        services.projects.track_file(project_id, kind),
        media_type="audio/wav",
        # Reprocessing replaces a track behind the same URL, so always revalidate.
        headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "no-cache"},
    )
