from __future__ import annotations

from fastapi import APIRouter

from app.api.deps import ServicesDep
from app.schemas.lyrics import AlignmentStatus, LyricsOut, LyricsUpdate

router = APIRouter(prefix="/api/projects/{project_id}/lyrics", tags=["lyrics"])


@router.get("", response_model=LyricsOut)
def get_lyrics(project_id: str, services: ServicesDep) -> LyricsOut:
    """Revision 0 with no lines when the project has no lyrics yet."""
    return services.lyrics.get(project_id)


@router.put("", response_model=LyricsOut)
def save_lyrics(project_id: str, body: LyricsUpdate, services: ServicesDep) -> LyricsOut:
    """Replace the lyrics. Fails with 409 if `base_revision` is not the latest."""
    return services.lyrics.save(project_id, body)


@router.post("/alignment", response_model=AlignmentStatus, status_code=202)
def start_alignment(project_id: str, services: ServicesDep) -> AlignmentStatus:
    """Time every word automatically from the vocals track. Replaces existing timings
    when it finishes. Needs separated vocals and saved lyrics; poll for progress."""
    return services.alignment.submit(project_id)


@router.get("/alignment", response_model=AlignmentStatus)
def alignment_status(project_id: str, services: ServicesDep) -> AlignmentStatus:
    return services.alignment.status(project_id)


@router.delete("/alignment", response_model=AlignmentStatus)
def cancel_alignment(project_id: str, services: ServicesDep) -> AlignmentStatus:
    return services.alignment.cancel(project_id)
