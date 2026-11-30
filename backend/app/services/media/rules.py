"""Rules deciding which uploads are accepted."""

from __future__ import annotations

import unicodedata

from app.adapters.media.base import ProbeResult
from app.core.errors import InvalidMedia, UnsupportedMedia

ALLOWED_EXTENSIONS = ("mp4", "mov", "mp3", "wav")
CONTENT_TYPES = {
    "mp4": "video/mp4",
    "mov": "video/quicktime",
    "mp3": "audio/mpeg",
    "wav": "audio/wav",
}
FILENAME_MAX = 200

_BROWSER_VIDEO = {"h264", "vp8", "vp9", "av1"}
_BROWSER_AUDIO = {
    "mp4": {"aac", "mp3", "opus", "flac"},
    "mov": {"aac", "mp3"},
    "mp3": {"mp3"},
    "wav": {"pcm_u8", "pcm_s16le", "pcm_s24le", "pcm_s32le", "pcm_f32le"},
}


def display_filename(raw: str) -> str:
    """Clean a client filename for display. It is never used as a storage path."""
    name = raw.replace("\\", "/").rsplit("/", 1)[-1]
    name = unicodedata.normalize("NFC", name)
    # Drop control characters and bidirectional overrides.
    name = "".join(
        char
        for char in name
        if unicodedata.category(char) not in {"Cc", "Cs"}
        and not "‪" <= char <= "‮"
        and not "⁦" <= char <= "⁩"
    ).strip()
    if len(name) > FILENAME_MAX:
        stem, dot, extension = name.rpartition(".")
        if dot and len(extension) <= 10:
            name = f"{stem[: FILENAME_MAX - len(extension) - 1]}.{extension}"
        else:
            name = name[:FILENAME_MAX]
    return name


def extension_of(filename: str) -> str:
    _, dot, extension = filename.rpartition(".")
    extension = extension.lower()
    if not dot or extension not in ALLOWED_EXTENSIONS:
        supported = ", ".join(item.upper() for item in ALLOWED_EXTENSIONS)
        raise UnsupportedMedia(f"Unsupported file type. Supported formats: {supported}.")
    return extension


def check_probe(result: ProbeResult, max_duration_seconds: float) -> float:
    """Return the duration of acceptable media, or raise."""
    if result.audio is None:
        raise InvalidMedia("The file has no audio track, so there is nothing to sing along to.")
    duration = result.duration_seconds
    if duration is None or duration <= 0:
        raise InvalidMedia("The file's duration could not be determined.")
    if duration > max_duration_seconds:
        minutes = int(max_duration_seconds // 60)
        raise InvalidMedia(f"The file is longer than the {minutes} minute limit.")
    return duration


def is_browser_playable(result: ProbeResult, media_format: str) -> bool:
    if result.video is not None and result.video.codec not in _BROWSER_VIDEO:
        return False
    return result.audio is not None and result.audio.codec in _BROWSER_AUDIO[media_format]
