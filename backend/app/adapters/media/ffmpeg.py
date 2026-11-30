"""Audio extraction with FFmpeg."""

from __future__ import annotations

import subprocess
import tempfile
import threading
from pathlib import Path
from typing import Protocol

from app.adapters.media.ffprobe import DEMUXERS
from app.core.errors import DependencyUnavailable, InvalidMedia

SAMPLE_RATE = 44100
CHANNELS = 2


class ExtractionCancelled(Exception):
    pass


class AudioExtractor(Protocol):
    def extract(
        self, source: Path, media_format: str, destination: Path, cancelled: threading.Event
    ) -> None:
        """Write the first audio stream as a 16-bit stereo 44.1 kHz WAV.

        Sample 0 of the output is time zero of the source media.
        """


class FFmpegExtractor:
    def __init__(self, executable: str = "ffmpeg") -> None:
        self.executable = executable

    def extract(
        self, source: Path, media_format: str, destination: Path, cancelled: threading.Event
    ) -> None:
        command = [
            self.executable,
            "-v", "error",
            "-nostdin",
            "-y",
            "-protocol_whitelist", "file",
            "-f", DEMUXERS[media_format],
            "-i", str(source),
            "-map", "0:a:0",
            "-vn", "-sn", "-dn",
            # Pads (or trims) so that audio starting late stays late, which keeps
            # the stems and lyric timestamps on the original media's timeline.
            "-af", "aresample=async=1:first_pts=0",
            "-ac", str(CHANNELS),
            "-ar", str(SAMPLE_RATE),
            "-c:a", "pcm_s16le",
            "-f", "wav",
            str(destination),
        ]  # fmt: skip
        with tempfile.TemporaryFile() as errors:
            try:
                process = subprocess.Popen(
                    command, stdout=subprocess.DEVNULL, stderr=errors, stdin=subprocess.DEVNULL
                )
            except OSError as error:
                raise DependencyUnavailable(
                    "FFmpeg could not be started. Install it and add it to PATH, "
                    "or set SWARSANGAM_FFMPEG."
                ) from error
            try:
                while True:
                    try:
                        process.wait(timeout=0.2)
                        break
                    except subprocess.TimeoutExpired:
                        if cancelled.is_set():
                            raise ExtractionCancelled() from None
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait()
            if process.returncode != 0:
                errors.seek(0)
                lines = errors.read().decode("utf-8", "replace").strip().splitlines()
                reason = lines[-1][:300] if lines else "unknown error"
                raise InvalidMedia(f"The audio could not be extracted: {reason}")
