"""Application settings.

Set through SWARSANGAM_* environment variables, or as KEY=VALUE lines in the
repository's local.env file. Environment variables take precedence.
"""

from __future__ import annotations

import os
import sys
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
LOCAL_ENV_FILE = REPO_ROOT / "local.env"
GIB = 1024**3
MIB = 1024**2


@dataclass(frozen=True)
class Settings:
    storage_dir: Path = REPO_ROOT / "storage"
    ffmpeg_path: str = "ffmpeg"
    ffprobe_path: str = "ffprobe"
    max_upload_bytes: int = 2 * GIB
    max_duration_seconds: float = 60 * 60
    # Free space that must remain on the storage drive after an upload.
    min_free_bytes: int = 512 * MIB
    allowed_origins: tuple[str, ...] = (
        "http://localhost:3000",
        "http://127.0.0.1:3000",
    )
    allowed_hosts: tuple[str, ...] = ("localhost", "127.0.0.1")
    separation_model: str = "htdemucs"
    # "auto" uses an NVIDIA GPU when possible and falls back to the processor.
    separation_device: str = "auto"
    # Downloaded model weights. Kept beside the project, not on the system drive.
    model_cache_dir: Path = REPO_ROOT / ".cache" / "torch"
    # Python that runs the separation worker. It may be a separate environment,
    # for example on a faster drive, that has PyTorch and Demucs installed.
    separation_python: str = sys.executable

    @property
    def database_url(self) -> str:
        return f"sqlite:///{(self.storage_dir / 'swarsangam.db').as_posix()}"

    @classmethod
    def from_env(
        cls, env: Mapping[str, str] | None = None, env_file: Path | None = LOCAL_ENV_FILE
    ) -> Settings:
        if env is None:
            env = {**read_env_file(env_file), **os.environ}
        defaults = cls()

        def text(name: str, default: str) -> str:
            return env.get(f"SWARSANGAM_{name}") or default

        def items(name: str, default: tuple[str, ...]) -> tuple[str, ...]:
            raw = env.get(f"SWARSANGAM_{name}")
            if not raw:
                return default
            return tuple(part.strip() for part in raw.split(",") if part.strip())

        device = text("DEVICE", defaults.separation_device).lower()
        if device not in {"auto", "cpu", "cuda"}:
            raise ValueError("SWARSANGAM_DEVICE must be auto, cpu or cuda.")

        return cls(
            separation_python=text("SEPARATION_PYTHON", defaults.separation_python),
            separation_model=text("SEPARATION_MODEL", defaults.separation_model),
            separation_device=device,
            model_cache_dir=Path(text("MODEL_DIR", str(defaults.model_cache_dir))).resolve(),
            storage_dir=Path(text("STORAGE_DIR", str(defaults.storage_dir))).resolve(),
            ffmpeg_path=text("FFMPEG", defaults.ffmpeg_path),
            ffprobe_path=text("FFPROBE", defaults.ffprobe_path),
            max_upload_bytes=int(text("MAX_UPLOAD_BYTES", str(defaults.max_upload_bytes))),
            max_duration_seconds=float(
                text("MAX_DURATION_SECONDS", str(defaults.max_duration_seconds))
            ),
            min_free_bytes=int(text("MIN_FREE_BYTES", str(defaults.min_free_bytes))),
            allowed_origins=items("ALLOWED_ORIGINS", defaults.allowed_origins),
            allowed_hosts=items("ALLOWED_HOSTS", defaults.allowed_hosts),
        )


def read_env_file(path: Path | None) -> dict[str, str]:
    """KEY=VALUE lines; blank lines and lines starting with # are ignored."""
    if path is None or not path.is_file():
        return {}
    values: dict[str, str] = {}
    for number, line in enumerate(path.read_text(encoding="utf-8-sig").splitlines(), start=1):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        key, separator, value = line.partition("=")
        if not separator or not key.strip():
            raise ValueError(f"{path.name} line {number}: expected KEY=VALUE.")
        values[key.strip()] = value.strip().strip('"')
    return values
