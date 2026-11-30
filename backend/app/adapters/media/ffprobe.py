"""ffprobe adapter, hardened for untrusted uploads."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

from app.adapters.media.base import AudioStream, ProbeResult, VideoStream
from app.core.errors import DependencyUnavailable, InvalidMedia

# Forcing the demuxer stops a playlist or script renamed to ".mp4" from being
# interpreted as one and pulling in other files.
DEMUXERS = {"mp4": "mov", "mov": "mov", "mp3": "mp3", "wav": "wav"}
TIMEOUT_SECONDS = 60


def tool_version(executable: str) -> str | None:
    try:
        completed = subprocess.run(
            [executable, "-version"],
            capture_output=True,
            text=True,
            errors="replace",
            timeout=15,
            check=True,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    words = completed.stdout.split()
    return words[2] if len(words) > 2 else None


class FFprobe:
    def __init__(self, executable: str = "ffprobe") -> None:
        self.executable = executable

    def version(self) -> str | None:
        return tool_version(self.executable)

    def probe(self, path: Path, media_format: str) -> ProbeResult:
        command = [
            self.executable,
            "-v", "error",
            "-protocol_whitelist", "file",
            "-f", DEMUXERS[media_format],
            "-print_format", "json",
            "-show_format",
            "-show_streams",
            "-i", str(path),
        ]  # fmt: skip
        try:
            completed = subprocess.run(
                command, capture_output=True, timeout=TIMEOUT_SECONDS, check=False
            )
        except OSError as error:
            raise DependencyUnavailable(
                "ffprobe could not be started. Install FFmpeg and add it to PATH, "
                "or set SWARSANGAM_FFPROBE."
            ) from error
        except subprocess.TimeoutExpired as error:
            raise InvalidMedia("The file took too long to inspect.") from error

        if completed.returncode != 0:
            raise InvalidMedia(
                f"The file is damaged or is not a valid {media_format.upper()} file."
            )
        return parse_probe_output(json.loads(completed.stdout.decode("utf-8", "replace")))


def parse_probe_output(data: dict[str, Any]) -> ProbeResult:
    audio: AudioStream | None = None
    video: VideoStream | None = None
    for stream in data.get("streams", []):
        kind = stream.get("codec_type")
        codec = stream.get("codec_name")
        if not codec:
            continue
        if kind == "audio" and audio is None:
            audio = AudioStream(
                codec=codec,
                sample_rate=_to_int(stream.get("sample_rate")),
                channels=_to_int(stream.get("channels")),
                start_seconds=_to_float(stream.get("start_time")),
            )
        # Cover art in audio files is reported as a video stream.
        elif (
            kind == "video"
            and video is None
            and not stream.get("disposition", {}).get("attached_pic")
        ):
            video = VideoStream(
                codec=codec,
                width=_to_int(stream.get("width")),
                height=_to_int(stream.get("height")),
                start_seconds=_to_float(stream.get("start_time")),
            )
    return ProbeResult(
        duration_seconds=_to_float(data.get("format", {}).get("duration")),
        audio=audio,
        video=video,
    )


def _to_float(value: Any) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _to_int(value: Any) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None
