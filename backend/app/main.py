"""Application factory. Run with: uvicorn app.main:create_app --factory"""

from __future__ import annotations

import threading
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.requests import ClientDisconnect
from starlette.responses import Response

from app.adapters.alignment.base import LyricsAligner
from app.adapters.alignment.mms_engine import WORKER_COMMAND as ALIGN_COMMAND
from app.adapters.alignment.mms_engine import MmsAligner
from app.adapters.media.ffmpeg import FFmpegExtractor
from app.adapters.media.ffprobe import FFprobe
from app.adapters.separation.base import AudioSeparationEngine
from app.adapters.separation.demucs_engine import WORKER_COMMAND, DemucsEngine
from app.adapters.storage.local import LocalProjectStorage
from app.api import health, lyrics, media, processing, projects
from app.api.deps import Services
from app.api.errors import error_response, register_error_handlers
from app.core.config import Settings
from app.core.locks import ProjectLocks
from app.database.session import Database
from app.services.audio.processing import ProcessingService
from app.services.lyrics.alignment import AlignmentService
from app.services.lyrics.service import LyricsService
from app.services.media.importer import MediaImportService
from app.services.projects.service import ProjectService

SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


def create_app(
    settings: Settings | None = None,
    engine: AudioSeparationEngine | None = None,
    aligner: LyricsAligner | None = None,
) -> FastAPI:
    settings = settings or Settings.from_env()
    # Replace this line to use a different separation model or library.
    engine = engine or DemucsEngine(
        settings.separation_model,
        settings.separation_device,
        settings.model_cache_dir,
        command=(settings.separation_python, *WORKER_COMMAND[1:]),
    )
    # Replace this to use a different alignment model.
    aligner = aligner or MmsAligner(
        settings.separation_device,
        settings.model_cache_dir,
        command=(settings.separation_python, *ALIGN_COMMAND[1:]),
    )
    storage = LocalProjectStorage(settings.storage_dir)
    storage.prepare()
    database = Database(settings.database_url)
    database.create_tables()

    locks = ProjectLocks()
    gpu = threading.Lock()  # one model on the graphics card at a time
    probe = FFprobe(settings.ffprobe_path)
    project_service = ProjectService(database, storage, locks)
    media_service = MediaImportService(settings, project_service, storage, probe, locks)

    processing_service = ProcessingService(
        database,
        storage,
        project_service,
        locks,
        FFmpegExtractor(settings.ffmpeg_path),
        engine,
        gpu,
    )
    lyrics_service = LyricsService(database, storage)
    alignment_service = AlignmentService(
        project_service, lyrics_service, storage, locks, aligner, gpu
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        processing_service.start()
        alignment_service.start()
        try:
            yield
        finally:
            alignment_service.shutdown()
            processing_service.shutdown()
            database.dispose()

    app = FastAPI(title="SwarSangam API", version="0.1.0", lifespan=lifespan)
    app.state.services = Services(
        settings=settings,
        storage=storage,
        probe=probe,
        projects=project_service,
        media=media_service,
        engine=engine,
        processing=processing_service,
        lyrics=lyrics_service,
        alignment=alignment_service,
    )

    @app.middleware("http")
    async def reject_foreign_origins(request: Request, call_next) -> Response:
        # CORS only hides responses. This stops other websites open in the user's
        # browser from changing local data. Native clients send no Origin header.
        origin = request.headers.get("origin")
        if (
            request.method not in SAFE_METHODS
            and origin is not None
            and origin not in settings.allowed_origins
        ):
            return error_response(403, "forbidden_origin", "Requests from this origin are blocked.")
        return await call_next(request)

    @app.exception_handler(ClientDisconnect)
    async def handle_disconnect(_request: Request, _error: ClientDisconnect) -> Response:
        return Response(status_code=499)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(settings.allowed_origins),
        allow_methods=["GET", "HEAD", "POST", "PUT", "DELETE"],
        allow_headers=["Content-Type", "Range"],
        expose_headers=["Accept-Ranges", "Content-Range", "Content-Length"],
    )
    # Blocks DNS-rebinding attacks against the local server.
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=list(settings.allowed_hosts))

    register_error_handlers(app)
    app.include_router(health.router)
    app.include_router(projects.router)
    app.include_router(media.router)
    app.include_router(processing.router)
    app.include_router(lyrics.router)
    return app
