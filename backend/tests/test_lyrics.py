from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor

from fastapi.testclient import TestClient

from app.main import create_app


def doc(*lines, base=0):
    """Build a request body from lines of (text, start, end) tuples or plain words."""
    body = {"base_revision": base, "lines": []}
    counter = 0
    for index, words in enumerate(lines):
        line = {"id": f"l{index}", "stanza_start": index == 0, "words": []}
        for item in words:
            counter += 1
            text, start, end = item if isinstance(item, tuple) else (item, None, None)
            line["words"].append({"id": f"w{counter}", "text": text, "start": start, "end": end})
        body["lines"].append(line)
    return body


def lyrics_url(project_id: str) -> str:
    return f"/api/projects/{project_id}/lyrics"


def test_new_project_has_empty_lyrics(client, new_project):
    body = client.get(lyrics_url(new_project())).json()
    assert body == {"revision": 0, "updated_at": None, "lines": [], "word_count": 0, "timed_count": 0}


def test_save_and_read_back_devanagari_with_timings(client, settings, new_project):
    project_id = new_project()
    sent = doc(
        [("जय", 1.0, 1.4), ("जय", 1.4, 1.9), "जिसकी"],
        [("क्ष", 3.0, 3.5), "महाराणा।"],
    )
    saved = client.put(lyrics_url(project_id), json=sent)
    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert body["revision"] == 1
    assert body["word_count"] == 5 and body["timed_count"] == 3
    assert body["updated_at"].endswith("Z")
    words = [w for line in body["lines"] for w in line["words"]]
    assert [w["sequence"] for w in words] == [0, 1, 2, 3, 4]
    assert [w["line_id"] for w in words] == ["l0", "l0", "l0", "l1", "l1"]
    assert words[0] == {
        "id": "w1", "text": "जय", "start": 1.0, "end": 1.4, "line_id": "l0", "sequence": 0
    }
    assert words[2]["start"] is None and words[2]["end"] is None
    assert client.get(lyrics_url(project_id)).json() == body

    exported = json.loads(
        (settings.storage_dir / "projects" / project_id / "lyrics" / "lyrics.json").read_text(
            encoding="utf-8"
        )
    )
    assert exported["revision"] == 1
    assert exported["text"] == "जय जय जिसकी\nक्ष महाराणा।"
    assert exported["lines"][0]["words"][0] == {"id": "w1", "text": "जय", "start": 1.0, "end": 1.4}


def test_text_is_normalised_to_nfc(client, new_project):
    project_id = new_project()
    # KA + NUKTA stays two code points under NFC: the precomposed QA is excluded.
    nukta = "क़"
    body = client.put(lyrics_url(project_id), json=doc(["é", "क़"])).json()
    words = body["lines"][0]["words"]
    assert words[0]["text"] == "é"
    assert words[1]["text"] == nukta


def test_times_are_rounded_to_milliseconds(client, new_project):
    project_id = new_project()
    body = client.put(lyrics_url(project_id), json=doc([("a", 1.23456, 2.00049)])).json()
    word = body["lines"][0]["words"][0]
    assert (word["start"], word["end"]) == (1.235, 2.0)


def test_revisions_prevent_lost_updates(client, new_project):
    project_id = new_project()
    assert client.put(lyrics_url(project_id), json=doc(["one"])).json()["revision"] == 1
    # A second editor still working from revision 0.
    stale = client.put(lyrics_url(project_id), json=doc(["two"]))
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "lyrics_changed"
    fresh = client.put(lyrics_url(project_id), json=doc(["two"], base=1))
    assert fresh.json()["revision"] == 2
    assert fresh.json()["lines"][0]["words"][0]["text"] == "two"


def test_concurrent_saves_from_the_same_revision_let_exactly_one_win(client, new_project):
    project_id = new_project()
    with ThreadPoolExecutor(8) as pool:
        codes = list(
            pool.map(
                lambda n: client.put(lyrics_url(project_id), json=doc([f"w{n}"])).status_code,
                range(8),
            )
        )
    assert sorted(codes) == [200] + [409] * 7
    assert client.get(lyrics_url(project_id)).json()["revision"] == 1


def test_clearing_lyrics(client, new_project):
    project_id = new_project()
    client.put(lyrics_url(project_id), json=doc(["one"]))
    body = client.put(lyrics_url(project_id), json={"base_revision": 1, "lines": []}).json()
    assert body["revision"] == 2 and body["lines"] == [] and body["word_count"] == 0


def test_invalid_words_are_rejected(client, new_project):
    project_id = new_project()
    bad_documents = [
        doc(["two words"]),
        doc(["tab\tinside"]),
        doc([""]),
        doc(["x" * 101]),
        doc(["bad\x00"]),
        doc([("a", 2.0, 1.0)]),  # ends before it starts
        doc([("a", 1.0, 1.0)]),  # zero length
        doc([("a", -1.0, 1.0)]),
        {"base_revision": 0, "lines": [{"id": "l", "words": [{"id": "w", "text": "a", "start": 1}]}]},
        {"base_revision": 0, "lines": [{"id": "l", "words": []}]},
        {"base_revision": 0, "lines": [{"id": "bad id", "words": [{"id": "w", "text": "a"}]}]},
        {"base_revision": 0, "lines": [], "extra": 1},
    ]
    for body in bad_documents:
        response = client.put(lyrics_url(project_id), json=body)
        assert response.status_code == 422, body
        assert response.json()["error"]["message"]
    assert client.get(lyrics_url(project_id)).json()["revision"] == 0


def test_duplicate_ids_are_rejected(client, new_project):
    project_id = new_project()
    body = doc(["a", "b"])
    body["lines"][0]["words"][1]["id"] = "w1"
    response = client.put(lyrics_url(project_id), json=body)
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_lyrics"


def test_timed_words_must_not_overlap_or_go_backwards(client, new_project):
    project_id = new_project()
    # Untimed words between timed ones are fine; touching words are fine.
    ok = doc([("a", 1.0, 2.0), "b", ("c", 2.0, 3.0)], [("d", 3.0, 3.5)])
    assert client.put(lyrics_url(project_id), json=ok).status_code == 200

    for body in [
        doc([("a", 1.0, 2.0), ("b", 1.5, 2.5)], base=1),
        doc([("a", 5.0, 6.0)], [("b", 1.0, 2.0)], base=1),
    ]:
        response = client.put(lyrics_url(project_id), json=body)
        assert response.status_code == 422
        assert "in order" in response.json()["error"]["message"]


def test_timings_cannot_pass_the_end_of_the_song(client, new_project, upload, media_dir):
    project_id = new_project()
    upload(project_id, media_dir / "tone.wav")  # one second long
    response = client.put(lyrics_url(project_id), json=doc([("a", 0.5, 2.0)]))
    assert response.status_code == 422
    assert "after the song ends" in response.json()["error"]["message"]
    assert client.put(lyrics_url(project_id), json=doc([("a", 0.5, 1.0)])).status_code == 200


def test_unknown_project(client):
    assert client.get(lyrics_url("0" * 32)).status_code == 404
    assert client.put(lyrics_url("0" * 32), json=doc(["a"])).status_code == 404


def test_lyrics_are_deleted_with_the_project(client, settings, new_project):
    project_id = new_project()
    client.put(lyrics_url(project_id), json=doc(["a"]))
    assert client.delete(f"/api/projects/{project_id}").status_code == 204
    assert client.get(lyrics_url(project_id)).status_code == 404
    with TestClient(create_app(settings)) as restarted:
        # A new project never inherits old rows (the foreign key cascades).
        new_id = restarted.post("/api/projects", json={"name": "n"}).json()["id"]
        assert restarted.get(lyrics_url(new_id)).json()["revision"] == 0


def test_lyrics_survive_a_restart(settings):
    with TestClient(create_app(settings)) as first:
        project_id = first.post("/api/projects", json={"name": "p"}).json()["id"]
        saved = first.put(lyrics_url(project_id), json=doc([("a", 0.1, 0.2)])).json()
    with TestClient(create_app(settings)) as second:
        assert second.get(lyrics_url(project_id)).json() == saved


def test_foreign_origin_cannot_save_lyrics(client, new_project):
    project_id = new_project()
    response = client.put(
        lyrics_url(project_id), json=doc(["a"]), headers={"Origin": "https://evil.example"}
    )
    assert response.status_code == 403
