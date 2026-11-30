from __future__ import annotations

import json

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app


def test_create_makes_project_directories_and_metadata(client, settings, new_project):
    project_id = new_project()

    base = settings.storage_dir / "projects" / project_id
    assert sorted(p.name for p in base.iterdir()) == ["audio", "lyrics", "metadata", "original"]
    metadata = json.loads((base / "metadata" / "project.json").read_text(encoding="utf-8"))
    assert metadata["name"] == "महाराणा प्रताप"
    assert metadata["media"] is None

    body = client.get(f"/api/projects/{project_id}").json()
    assert body["status"] == "awaiting_media"
    assert body["tracks"] == []
    assert body["created_at"].endswith("Z")


def test_names_are_trimmed_and_zero_width_joiners_survive(client):
    name = "  क्‍ष गीत  "
    body = client.post("/api/projects", json={"name": name}).json()
    assert body["name"] == name.strip()


def test_invalid_names_are_rejected_with_a_message(client):
    for name in ["", "   ", "a" * 121, "bad\x00name"]:
        response = client.post("/api/projects", json={"name": name})
        assert response.status_code == 422, name
        assert response.json()["error"]["code"] == "validation_error"
        assert response.json()["error"]["message"]


def test_list_is_newest_first(client, new_project):
    first = new_project("first")
    second = new_project("second")
    listed = [p["id"] for p in client.get("/api/projects").json()["projects"]]
    assert listed == [second, first]


def test_unknown_and_malformed_ids_are_not_found(client):
    for project_id in ["0" * 32, "..", "not-an-id"]:
        assert client.get(f"/api/projects/{project_id}").status_code in (404,)
        assert client.delete(f"/api/projects/{project_id}").status_code in (404, 405)


def test_delete_removes_record_and_files(client, settings, new_project, upload, media_dir):
    project_id = new_project()
    upload(project_id, media_dir / "tone.wav")

    assert client.delete(f"/api/projects/{project_id}").status_code == 204
    assert client.get(f"/api/projects/{project_id}").status_code == 404
    assert not (settings.storage_dir / "projects" / project_id).exists()
    assert list((settings.storage_dir / ".trash").iterdir()) == []


def test_delete_keeps_the_project_when_files_are_in_use(
    client, settings, new_project, upload, media_dir
):
    project_id = new_project()
    upload(project_id, media_dir / "tone.wav")
    source = settings.storage_dir / "projects" / project_id / "original" / "source.wav"

    import os

    with source.open("rb"):
        response = client.delete(f"/api/projects/{project_id}")

    if os.name == "nt":
        assert response.status_code == 409
        assert client.get(f"/api/projects/{project_id}").json()["status"] == "ready"
        assert source.exists()
    else:
        assert response.status_code == 204


def test_projects_survive_an_application_restart(
    settings: Settings, media_dir
):
    with TestClient(create_app(settings)) as first:
        project_id = first.post("/api/projects", json={"name": "persist"}).json()["id"]
        first.put(
            f"/api/projects/{project_id}/media",
            params={"filename": "clip.mp4"},
            content=(media_dir / "clip.mp4").read_bytes(),
        )
        before = first.get(f"/api/projects/{project_id}").json()

    with TestClient(create_app(settings)) as second:
        assert second.get(f"/api/projects/{project_id}").json() == before
        assert second.get(before["media"]["url"]).status_code == 200


def test_missing_media_file_is_reported(client, settings, new_project, upload, media_dir):
    project_id = new_project()
    upload(project_id, media_dir / "tone.wav")
    (settings.storage_dir / "projects" / project_id / "original" / "source.wav").unlink()

    assert client.get(f"/api/projects/{project_id}").json()["status"] == "media_missing"
    response = client.get(f"/api/projects/{project_id}/media")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "media_not_found"


def test_unpublished_track_files_are_not_listed(client, settings, new_project):
    project_id = new_project()
    audio = settings.storage_dir / "projects" / project_id / "audio"
    # Files without a manifest could be partial output, so they are not offered.
    (audio / "vocals.wav").write_bytes(b"data")

    assert client.get(f"/api/projects/{project_id}").json()["tracks"] == []
    assert client.get(f"/api/projects/{project_id}/tracks/vocals").status_code == 404


def test_foreign_origin_cannot_change_data(client):
    response = client.post(
        "/api/projects", json={"name": "x"}, headers={"Origin": "https://evil.example"}
    )
    assert response.status_code == 403
    assert client.get("/api/projects").json()["projects"] == []


def test_frontend_origin_is_allowed(client):
    response = client.post(
        "/api/projects", json={"name": "x"}, headers={"Origin": "http://localhost:3000"}
    )
    assert response.status_code == 201
    assert response.headers["access-control-allow-origin"] == "http://localhost:3000"


def test_unknown_host_header_is_rejected(client):
    response = client.get("/api/projects", headers={"Host": "attacker.example"})
    assert response.status_code == 400


def test_health_reports_ffmpeg(client):
    body = client.get("/api/health").json()
    assert body["status"] == "ok"
    assert body["ffmpeg"]["available"] and body["ffprobe"]["version"]
    assert body["allowed_extensions"] == ["mp4", "mov", "mp3", "wav"]


def test_health_is_degraded_without_ffmpeg(settings):
    from dataclasses import replace

    broken = replace(settings, ffmpeg_path="no-such-ffmpeg", ffprobe_path="no-such-ffprobe")
    with TestClient(create_app(broken)) as client:
        body = client.get("/api/health").json()
        assert body["status"] == "degraded"
        assert body["ffprobe"] == {"available": False, "version": None}
