"""Fixtures. Media files are generated with the real FFmpeg, not faked."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app

SINE = ["-f", "lavfi", "-i", "sine=frequency=440:duration=1"]
PICTURE = ["-f", "lavfi", "-i", "testsrc=size=160x120:rate=25:duration=1"]


def ffmpeg(*arguments: str) -> None:
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", *arguments], check=True, capture_output=True
    )


@pytest.fixture(scope="session")
def media_dir(tmp_path_factory: pytest.TempPathFactory) -> Path:
    if shutil.which("ffmpeg") is None:
        pytest.fail("FFmpeg must be on PATH to run these tests.")
    root = tmp_path_factory.mktemp("media")
    ffmpeg(*SINE, str(root / "tone.wav"))
    ffmpeg(*SINE, "-c:a", "libmp3lame", str(root / "tone.mp3"))
    for name in ("clip.mp4", "clip.mov"):
        ffmpeg(
            *PICTURE, *SINE,
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
            str(root / name),
        )  # fmt: skip
    ffmpeg(*PICTURE, "-c:v", "libx264", "-pix_fmt", "yuv420p", str(root / "silent.mp4"))
    ffmpeg(*PICTURE, "-frames:v", "1", str(root / "cover.png"))
    ffmpeg(
        "-i", str(root / "tone.mp3"), "-i", str(root / "cover.png"),
        "-map", "0:a", "-map", "1:v", "-c:a", "copy", "-c:v", "png",
        "-disposition:v", "attached_pic", str(root / "cover-art.mp3"),
    )  # fmt: skip
    return root


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    return Settings(
        storage_dir=tmp_path / "storage",
        min_free_bytes=0,
        allowed_hosts=("testserver",),
    )


@pytest.fixture
def client(settings: Settings):
    with TestClient(create_app(settings)) as test_client:
        yield test_client


@pytest.fixture
def new_project(client: TestClient):
    def create(name: str = "महाराणा प्रताप") -> str:
        response = client.post("/api/projects", json={"name": name})
        assert response.status_code == 201, response.text
        return response.json()["id"]

    return create


@pytest.fixture
def upload(client: TestClient):
    def send(project_id: str, path: Path, filename: str | None = None):
        return client.put(
            f"/api/projects/{project_id}/media",
            params={"filename": filename or path.name},
            content=path.read_bytes(),
        )

    return send
