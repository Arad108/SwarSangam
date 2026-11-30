"""Original media upload and streaming.

Uploads are the raw file as the request body (not multipart). The body streams
straight to the storage drive, and browsers and native mobile uploaders can both
send it this way.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query, Request
from fastapi.responses import FileResponse

from app.api.deps import ServicesDep
from app.schemas.project import ProjectOut
from app.services.media.rules import CONTENT_TYPES

router = APIRouter(prefix="/api/projects/{project_id}/media", tags=["media"])


@router.put(
    "",
    response_model=ProjectOut,
    status_code=201,
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {"application/octet-stream": {"schema": {"type": "string", "format": "binary"}}},
        }
    },
)
async def upload_media(
    project_id: str,
    request: Request,
    services: ServicesDep,
    filename: Annotated[str, Query(min_length=1, max_length=1024)],
) -> ProjectOut:
    length = request.headers.get("content-length")
    return await services.media.import_media(
        project_id,
        filename,
        int(length) if length and length.isdigit() else None,
        request.stream(),
    )


@router.api_route("", methods=["GET", "HEAD"], response_class=FileResponse)
def stream_media(project_id: str, services: ServicesDep) -> FileResponse:
    """The untouched original. Range requests are supported for seeking."""
    path, media = services.projects.source_media(project_id)
    return FileResponse(
        path,
        media_type=CONTENT_TYPES[media.format],
        headers={"X-Content-Type-Options": "nosniff"},
    )
