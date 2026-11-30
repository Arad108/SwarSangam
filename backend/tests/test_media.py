from __future__ import annotations

import asyncio
import hashlib
from dataclasses import replace

import pytest
from fastapi.testclient import TestClient

from app.core.errors import IncompleteUpload, ProjectBusy
from app.main import create_app
from app.services.media.rules import FILENAME_MAX, display_filename


@pytest.mark.parametrize(
    ("filename", "has_video"),
    [
        ("clip.mp4", True),
        ("clip.mov", True),
        ("tone.mp3", False),
        ("tone.wav", False),
        ("cover-art.mp3", False),
    ],
)
def test_supported_formats_are_imported(client, new_project, upload, media_dir, filename, has_video):
    project_id = new_project()
    response = upload(project_id, media_dir / filename)

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["status"] == "ready"
    media = body["media"]
    assert media["has_video"] is has_video
    assert media["browser_playable"] is True
    assert media["duration_seconds"] == pytest.approx(1.0, abs=0.2)
    assert media["sha256"] == hashlib.sha256((media_dir / filename).read_bytes()).hexdigest()
    assert "relative_path" not in media
    if has_video:
        assert (media["width"], media["height"]) == (160, 120)


def test_original_is_stored_unmodified_under_a_safe_name(
    client, settings, new_project, upload, media_dir
):
    project_id = new_project()
    response = upload(project_id, media_dir / "clip.mp4", filename="..\\..\\वीर गीत.MP4")

    assert response.json()["media"]["original_filename"] == "वीर गीत.MP4"
    original = settings.storage_dir / "projects" / project_id / "original"
    assert [p.name for p in original.iterdir()] == ["source.mp4"]
    assert (original / "source.mp4").read_bytes() == (media_dir / "clip.mp4").read_bytes()


def test_range_requests_allow_seeking(client, new_project, upload, media_dir):
    project_id = new_project()
    url = upload(project_id, media_dir / "clip.mp4").json()["media"]["url"]
    data = (media_dir / "clip.mp4").read_bytes()

    partial = client.get(url, headers={"Range": "bytes=100-199"})
    assert partial.status_code == 206
    assert partial.content == data[100:200]
    assert partial.headers["content-range"] == f"bytes 100-199/{len(data)}"

    full = client.get(url)
    assert full.status_code == 200
    assert full.headers["content-type"] == "video/mp4"
    assert full.headers["accept-ranges"] == "bytes"
    assert client.head(url).status_code == 200


def assert_rejected(client, settings, project_id, response, status, code):
    assert response.status_code == status, response.text
    assert response.json()["error"]["code"] == code
    assert client.get(f"/api/projects/{project_id}").json()["media"] is None
    assert list((settings.storage_dir / ".staging").iterdir()) == []
    assert list((settings.storage_dir / "projects" / project_id / "original").iterdir()) == []


def test_video_without_audio_is_rejected(client, settings, new_project, upload, media_dir):
    project_id = new_project()
    response = upload(project_id, media_dir / "silent.mp4")
    assert_rejected(client, settings, project_id, response, 422, "invalid_media")


def test_unsupported_extension_is_rejected(client, settings, new_project, upload, media_dir):
    project_id = new_project()
    response = upload(project_id, media_dir / "tone.wav", filename="tone.exe")
    assert_rejected(client, settings, project_id, response, 415, "unsupported_media")


@pytest.mark.parametrize("filename", ["junk.mp4", "junk.mov", "junk.mp3", "junk.wav"])
def test_garbage_is_rejected(client, settings, new_project, filename):
    project_id = new_project()
    response = client.put(
        f"/api/projects/{project_id}/media",
        params={"filename": filename},
        content=b"this is not media\n" * 200,
    )
    assert_rejected(client, settings, project_id, response, 422, "invalid_media")


def test_playlist_disguised_as_video_is_rejected(
    client, settings, new_project, media_dir
):
    project_id = new_project()
    playlist = f"#EXTM3U\n#EXTINF:1,\n{(media_dir / 'tone.mp3').as_posix()}\n#EXT-X-ENDLIST\n"
    response = client.put(
        f"/api/projects/{project_id}/media",
        params={"filename": "playlist.mp4"},
        content=playlist.encode(),
    )
    assert_rejected(client, settings, project_id, response, 422, "invalid_media")


def test_content_must_match_extension(client, settings, new_project, upload, media_dir):
    project_id = new_project()
    response = upload(project_id, media_dir / "tone.wav", filename="actually-wav.mp4")
    assert_rejected(client, settings, project_id, response, 422, "invalid_media")


def test_empty_upload_is_rejected(client, settings, new_project):
    project_id = new_project()
    response = client.put(
        f"/api/projects/{project_id}/media", params={"filename": "a.mp3"}, content=b""
    )
    assert response.status_code in (400, 411)


@pytest.mark.parametrize(
    ("override", "status", "code"),
    [
        ({"max_upload_bytes": 1000}, 413, "upload_too_large"),
        ({"min_free_bytes": 10**18}, 507, "insufficient_storage"),
        ({"max_duration_seconds": 0.5}, 422, "invalid_media"),
        ({"ffprobe_path": "no-such-ffprobe"}, 503, "dependency_unavailable"),
    ],
)
def test_limits_and_missing_dependencies(settings, media_dir, override, status, code):
    changed = replace(settings, **override)
    with TestClient(create_app(changed)) as client:
        project_id = client.post("/api/projects", json={"name": "x"}).json()["id"]
        response = client.put(
            f"/api/projects/{project_id}/media",
            params={"filename": "tone.wav"},
            content=(media_dir / "tone.wav").read_bytes(),
        )
        assert_rejected(client, changed, project_id, response, status, code)


def test_second_upload_cannot_replace_the_original(client, new_project, upload, media_dir):
    project_id = new_project()
    upload(project_id, media_dir / "tone.wav")
    response = upload(project_id, media_dir / "tone.mp3")
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "media_already_imported"
    assert client.get(f"/api/projects/{project_id}").json()["media"]["format"] == "wav"


def test_upload_to_unknown_project(client, upload, media_dir):
    assert upload("0" * 32, media_dir / "tone.wav").status_code == 404


def test_interrupted_upload_leaves_nothing_behind(client, settings, new_project):
    project_id = new_project()
    services = client.app.state.services

    async def dropped():
        yield b"x" * 10
        raise ConnectionError("client went away")

    async def short():
        yield b"x" * 10

    for chunks, error in [(dropped(), ConnectionError), (short(), IncompleteUpload)]:
        with pytest.raises(error):
            asyncio.run(services.media.import_media(project_id, "a.mp3", 100, chunks))

    assert list((settings.storage_dir / ".staging").iterdir()) == []
    # The project claim was released, so it can still be deleted.
    assert client.delete(f"/api/projects/{project_id}").status_code == 204


def test_project_cannot_be_deleted_during_upload(client, new_project, media_dir):
    project_id = new_project()
    services = client.app.state.services
    data = (media_dir / "tone.wav").read_bytes()

    async def chunks():
        with pytest.raises(ProjectBusy):
            await asyncio.to_thread(services.projects.delete, project_id)
        yield data

    result = asyncio.run(
        services.media.import_media(project_id, "tone.wav", len(data), chunks())
    )
    assert result.status == "ready"


def test_display_filename():
    assert display_filename("C:\\Users\\a\\song.mp3") == "song.mp3"
    assert display_filename("a/b/\u202egnp.mp3\x00") == "gnp.mp3"
    long_name = display_filename("क" * 500 + ".mp4")
    assert len(long_name) == FILENAME_MAX and long_name.endswith(".mp4")
