"""Domain errors. Services raise these; the API layer turns them into responses."""

from __future__ import annotations


class AppError(Exception):
    status_code = 400
    code = "bad_request"

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


class ProjectNotFound(AppError):
    status_code = 404
    code = "project_not_found"

    def __init__(self) -> None:
        super().__init__("Project not found.")


class MediaNotFound(AppError):
    status_code = 404
    code = "media_not_found"


class TrackNotFound(AppError):
    status_code = 404
    code = "track_not_found"

    def __init__(self) -> None:
        super().__init__("That audio track has not been created yet.")


class ProjectBusy(AppError):
    status_code = 409
    code = "project_busy"


class MediaAlreadyImported(AppError):
    status_code = 409
    code = "media_already_imported"

    def __init__(self) -> None:
        super().__init__(
            "This project already has media. Create a new project for a different file."
        )


class UnsupportedMedia(AppError):
    status_code = 415
    code = "unsupported_media"


class InvalidMedia(AppError):
    status_code = 422
    code = "invalid_media"


class UploadTooLarge(AppError):
    status_code = 413
    code = "upload_too_large"


class LengthRequired(AppError):
    status_code = 411
    code = "length_required"

    def __init__(self) -> None:
        super().__init__("The upload must declare its size with a Content-Length header.")


class IncompleteUpload(AppError):
    status_code = 400
    code = "incomplete_upload"


class InsufficientStorage(AppError):
    status_code = 507
    code = "insufficient_storage"


class InvalidLyrics(AppError):
    status_code = 422
    code = "invalid_lyrics"


class LyricsChanged(AppError):
    status_code = 409
    code = "lyrics_changed"

    def __init__(self) -> None:
        super().__init__(
            "These lyrics were changed somewhere else since you opened them. "
            "Reload to see the latest version."
        )


class AlignmentUnavailable(AppError):
    status_code = 409
    code = "alignment_unavailable"


class DependencyUnavailable(AppError):
    status_code = 503
    code = "dependency_unavailable"
