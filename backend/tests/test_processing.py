"""Job handling with a stand-in engine. Extraction uses the real FFmpeg.

The real Demucs model is exercised in test_real_separation.py.
"""

from __future__ import annotations

import array
import shutil
import threading
import wave
from dataclasses import replace

import pytest
from fastapi.testclient import TestClient

from app.adapters.media.ffmpeg import FFmpegExtractor
from app.adapters.separation.base import (
    EngineStatus,
    SeparationCancelled,
    SeparationFailed,
    SeparationResult,
    SeparationUpdate,
)
from app.main import create_app
from app.models.processing import ProcessingJob
from conftest import PICTURE, SINE, ffmpeg

TIMEOUT = 30


class FakeEngine:
    """Copies the input to both stems. Only used to test job handling."""

    name = "fake"

    def __init__(self) -> None:
        self.model = "test-model"
        self.calls = 0
        self.cancel_calls = 0
        self.failure: str | None = None
        self.truncate = False
        self.block = False
        self.started = threading.Event()
        self.proceed = threading.Event()

    def separate_audio(self, request, on_update, cancelled):
        self.calls += 1
        self.started.set()
        on_update(SeparationUpdate(device="cpu"))
        on_update(SeparationUpdate(fraction=0.5))
        while self.block and not self.proceed.wait(0.02):
            if cancelled.is_set():
                raise SeparationCancelled()
        if self.failure:
            raise SeparationFailed(self.failure)
        vocals = request.output_dir / "vocals.wav"
        instrumental = request.output_dir / "instrumental.wav"
        for target in (vocals, instrumental):
            shutil.copy(request.input_wav, target)
        if self.truncate:
            with wave.open(str(vocals), "wb") as handle:
                handle.setparams((2, 2, 44100, 0, "NONE", ""))
                handle.writeframes(b"\0" * 400)
        return SeparationResult(vocals, instrumental, device="cpu", gain=1.0)

    def get_status(self):
        return EngineStatus(available=True, engine=self.name, model=self.model, device="cpu")

    def cancel_processing(self) -> None:
        self.cancel_calls += 1


@pytest.fixture
def engine():
    return FakeEngine()


@pytest.fixture
def client(settings, engine):
    with TestClient(create_app(settings, engine=engine)) as test_client:
        yield test_client


@pytest.fixture
def song(new_project, upload, media_dir):
    def create(filename: str = "clip.mp4") -> str:
        project_id = new_project()
        assert upload(project_id, media_dir / filename).status_code == 201
        return project_id

    return create


def start(client, project_id, **body):
    return client.post(f"/api/projects/{project_id}/processing", json=body)


def finish(client, project_id) -> dict:
    assert client.app.state.services.processing.wait(project_id, TIMEOUT)
    return client.get(f"/api/projects/{project_id}").json()


def run(client, project_id, **body) -> dict:
    assert start(client, project_id, **body).status_code == 202
    return finish(client, project_id)


def audio_dir(settings, project_id):
    return settings.storage_dir / "projects" / project_id / "audio"


def test_new_projects_are_not_processed(client, song):
    project = client.get(f"/api/projects/{song()}").json()
    assert project["processing"]["state"] == "not_started"
    assert project["tracks"] == []


@pytest.mark.parametrize("filename", ["clip.mp4", "clip.mov", "tone.mp3", "tone.wav"])
def test_processing_publishes_three_tracks(client, settings, song, filename):
    project_id = song(filename)
    original = next((settings.storage_dir / "projects" / project_id / "original").iterdir())
    before = original.read_bytes()

    project = run(client, project_id)

    processing = project["processing"]
    assert processing["state"] == "succeeded", processing
    assert processing["progress"] == 1.0
    assert processing["device"] == "cpu"
    assert processing["stage"] is None and processing["finished_at"]
    assert sorted(t["kind"] for t in project["tracks"]) == [
        "instrumental", "original_audio", "vocals",
    ]  # fmt: skip
    assert original.read_bytes() == before
    names = sorted(p.name for p in audio_dir(settings, project_id).iterdir())
    assert names == ["instrumental.wav", "original_audio.wav", "stems.json", "vocals.wav"]

    with wave.open(str(audio_dir(settings, project_id) / "original_audio.wav")) as handle:
        assert (handle.getnchannels(), handle.getframerate(), handle.getsampwidth()) == (2, 44100, 2)
        assert handle.getnframes() / 44100 == pytest.approx(1.0, abs=0.15)

    for track in project["tracks"]:
        response = client.get(track["url"], headers={"Range": "bytes=0-43"})
        assert response.status_code == 206
        assert response.headers["content-type"] == "audio/wav"
        assert response.content[:4] == b"RIFF"


def test_valid_tracks_are_not_processed_again(client, engine, song):
    project_id = song()
    run(client, project_id)

    again = run(client, project_id)
    assert engine.calls == 1
    assert again["processing"]["state"] == "succeeded"
    assert "up to date" in again["processing"]["note"]

    forced = run(client, project_id, force=True)
    assert engine.calls == 2
    assert forced["processing"]["note"] is None


def test_damaged_tracks_are_withdrawn_and_rebuilt(client, settings, engine, song):
    project_id = song()
    run(client, project_id)
    (audio_dir(settings, project_id) / "vocals.wav").write_bytes(b"short")

    assert client.get(f"/api/projects/{project_id}").json()["tracks"] == []
    assert client.get(f"/api/projects/{project_id}/tracks/instrumental").status_code == 404

    assert len(run(client, project_id)["tracks"]) == 3
    assert engine.calls == 2


def test_changing_the_model_processes_again(client, engine, song):
    project_id = song()
    run(client, project_id)
    engine.model = "better-model"
    run(client, project_id)
    assert engine.calls == 2


def test_failure_is_reported_and_can_be_retried(client, settings, engine, song):
    project_id = song()
    engine.failure = "The model exploded."

    project = run(client, project_id)
    assert project["processing"]["state"] == "failed"
    assert project["processing"]["error"] == "The model exploded."
    assert project["tracks"] == []
    assert list(audio_dir(settings, project_id).iterdir()) == []

    engine.failure = None
    retried = run(client, project_id)
    assert retried["processing"]["state"] == "succeeded"
    assert retried["processing"]["error"] is None


def test_failed_reprocessing_keeps_the_previous_tracks(client, engine, song):
    project_id = song()
    run(client, project_id)
    engine.failure = "nope"

    project = run(client, project_id, force=True)
    assert project["processing"]["state"] == "failed"
    assert len(project["tracks"]) == 3


def test_tracks_of_the_wrong_length_are_not_published(client, engine, song):
    engine.truncate = True
    project = run(client, song())
    assert project["processing"]["state"] == "failed"
    assert "wrong length" in project["processing"]["error"]
    assert project["tracks"] == []


def test_missing_ffmpeg_fails_with_a_useful_message(settings, engine, media_dir):
    broken = replace(settings, ffmpeg_path="no-such-ffmpeg")
    with TestClient(create_app(broken, engine=engine)) as client:
        project_id = client.post("/api/projects", json={"name": "x"}).json()["id"]
        client.put(
            f"/api/projects/{project_id}/media",
            params={"filename": "tone.wav"},
            content=(media_dir / "tone.wav").read_bytes(),
        )
        project = run(client, project_id)
    assert project["processing"]["state"] == "failed"
    assert "FFmpeg" in project["processing"]["error"]
    assert engine.calls == 0


def test_start_returns_immediately_and_protects_the_project(client, engine, song):
    project_id = song()
    engine.block = True

    response = start(client, project_id)
    assert response.status_code == 202
    assert response.json()["state"] in ("queued", "running")
    assert engine.started.wait(TIMEOUT)

    status = client.get(f"/api/projects/{project_id}/processing").json()
    assert (status["state"], status["stage"], status["progress"]) == ("running", "separating", 0.5)

    assert start(client, project_id, force=True).status_code == 202
    blocked = client.delete(f"/api/projects/{project_id}")
    assert blocked.status_code == 409
    assert "audio processing" in blocked.json()["error"]["message"]

    engine.proceed.set()
    assert finish(client, project_id)["processing"]["state"] == "succeeded"
    assert engine.calls == 1
    assert client.delete(f"/api/projects/{project_id}").status_code == 204


def test_running_job_can_be_cancelled(client, settings, engine, song):
    project_id = song()
    engine.block = True
    start(client, project_id)
    assert engine.started.wait(TIMEOUT)

    response = client.delete(f"/api/projects/{project_id}/processing")
    assert response.json()["state"] == "cancelled"
    assert engine.cancel_calls == 1
    assert list(audio_dir(settings, project_id).iterdir()) == []
    assert client.delete(f"/api/projects/{project_id}").status_code == 204


def test_queued_job_can_be_cancelled_without_running(client, engine, song):
    first, second = song(), song()
    engine.block = True
    start(client, first)
    assert engine.started.wait(TIMEOUT)

    assert start(client, second).json()["state"] == "queued"
    assert client.delete(f"/api/projects/{second}/processing").json()["state"] == "cancelled"

    engine.proceed.set()
    assert finish(client, first)["processing"]["state"] == "succeeded"
    assert engine.calls == 1
    assert engine.cancel_calls == 0
    engine.block = False
    assert run(client, second)["processing"]["state"] == "succeeded"


def test_cancel_without_a_job_changes_nothing(client, song):
    project_id = song()
    response = client.delete(f"/api/projects/{project_id}/processing")
    assert response.json()["state"] == "not_started"


def test_shutdown_marks_unfinished_jobs_as_interrupted(settings, media_dir):
    engine = FakeEngine()
    engine.block = True
    with TestClient(create_app(settings, engine=engine)) as client:
        ids = []
        for name in ("running", "queued"):
            project_id = client.post("/api/projects", json={"name": name}).json()["id"]
            client.put(
                f"/api/projects/{project_id}/media",
                params={"filename": "tone.wav"},
                content=(media_dir / "tone.wav").read_bytes(),
            )
            start(client, project_id)
            ids.append(project_id)
        assert engine.started.wait(TIMEOUT)

    with TestClient(create_app(settings, engine=FakeEngine())) as client:
        for project_id in ids:
            processing = client.get(f"/api/projects/{project_id}").json()["processing"]
            assert processing["state"] == "failed", processing
            assert "interrupted" in processing["error"]


def test_jobs_left_behind_by_a_crash_are_recovered(settings, engine, media_dir):
    app = create_app(settings, engine=engine)
    project = app.state.services.projects.create("crashed")
    database = app.state.services.projects.database
    with database.session() as session:
        session.add(ProcessingJob(project_id=project.id, state="running", stage="separating"))

    with TestClient(create_app(settings, engine=engine)) as client:
        processing = client.get(f"/api/projects/{project.id}").json()["processing"]
        assert processing["state"] == "failed"
        assert processing["stage"] is None
    database.dispose()


def test_processing_requires_media(client, new_project):
    response = start(client, new_project())
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "media_not_found"
    assert start(client, "0" * 32).status_code == 404


def test_a_refused_start_releases_the_project(client, new_project, upload, media_dir):
    project_id = new_project()
    start(client, project_id)
    assert upload(project_id, media_dir / "tone.wav").status_code == 201


def test_unknown_track_kind_is_rejected(client, song):
    assert client.get(f"/api/projects/{song()}/tracks/drums").status_code == 422


def test_engine_status_endpoint(client):
    body = client.get("/api/processing/engine").json()
    assert body["available"] is True and body["engine"] == "fake"


@pytest.mark.parametrize("delay", [0.5, 1.25])
def test_extraction_preserves_a_late_audio_start(tmp_path, delay):
    """Sample 0 of the WAV must be time 0 of the video, or lyrics would drift."""
    source = tmp_path / "late.mp4"
    ffmpeg(
        *PICTURE, "-itsoffset", str(delay), *SINE,
        "-map", "0:v", "-map", "1:a",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
        str(source),
    )  # fmt: skip
    output = tmp_path / "audio.wav"

    FFmpegExtractor().extract(source, "mp4", output, threading.Event())

    with wave.open(str(output)) as handle:
        rate = handle.getframerate()
        samples = array.array("h", handle.readframes(handle.getnframes()))[::2]
    first_loud = next(i for i, value in enumerate(samples) if abs(value) > 500)
    assert first_loud / rate == pytest.approx(delay, abs=0.06)
