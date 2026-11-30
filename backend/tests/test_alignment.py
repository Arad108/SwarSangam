"""Automatic timing: the service and API with a fake aligner, and the MMS adapter
against a scripted child process. The real model is in test_real_alignment.py."""

from __future__ import annotations

import json
import sys
import threading

import pytest
from fastapi.testclient import TestClient

from app.adapters.alignment.base import (
    AlignmentCancelled,
    AlignmentFailed,
    AlignmentRequest,
    AlignmentUpdate,
    AlignWord,
    WordTiming,
)
from app.adapters.alignment.mms_engine import MmsAligner
from app.main import create_app


class FakeAligner:
    name = "fake"
    model = "fake"

    def __init__(self) -> None:
        self.mode = "ok"
        self.release = threading.Event()
        self.running = threading.Event()
        self.requests: list[AlignmentRequest] = []
        self.on_running = None

    def align(self, request, on_update, cancelled):
        self.requests.append(request)
        on_update(AlignmentUpdate(device="cuda"))
        on_update(AlignmentUpdate(stage="listening", fraction=0.5))
        self.running.set()
        if self.on_running:
            self.on_running()
        if self.mode == "block":
            while not self.release.wait(0.02):
                if cancelled.is_set():
                    raise AlignmentCancelled()
        if self.mode == "fail":
            raise AlignmentFailed("Readable failure.")
        timings = []
        for index, word in enumerate(request.words):
            if self.mode == "partial" and index == 1:
                timings.append(WordTiming(word.id, None, None, None))
                continue
            score = 0.1 if index == 2 else 0.9
            timings.append(WordTiming(word.id, 0.1 + index * 0.2, 0.25 + index * 0.2, score))  # the clip is 1 s
        return timings

    def cancel(self):
        self.release.set()


@pytest.fixture
def aligner():
    return FakeAligner()


@pytest.fixture
def app_client(settings, aligner):
    with TestClient(create_app(settings, aligner=aligner)) as test_client:
        yield test_client


def lyrics_body(base=0, timed=False):
    words = ["जय", "जय", "जिसकी", "जयकार"]
    return {
        "base_revision": base,
        "lines": [
            {
                "id": "l0",
                "stanza_start": False,
                "words": [
                    {"id": f"w{i}", "text": t, "start": 0.1 * i if timed else None, "end": 0.1 * i + 0.05 if timed else None}
                    for i, t in enumerate(words[:2])
                ],
            },
            {
                "id": "l1",
                "stanza_start": True,
                "words": [{"id": f"w{i + 2}", "text": t, "start": None, "end": None} for i, t in enumerate(words[2:])],
            },
        ],
    }


@pytest.fixture
def ready_project(app_client, settings, media_dir):
    """A project with media, a published vocals track and saved lyrics."""
    project_id = app_client.post("/api/projects", json={"name": "song"}).json()["id"]
    app_client.put(
        f"/api/projects/{project_id}/media",
        params={"filename": "clip.mp4"},
        content=(media_dir / "clip.mp4").read_bytes(),
    )
    storage = app_client.app.state.services.storage
    staged = settings.storage_dir / "vocals-staged.wav"
    staged.write_bytes((media_dir / "tone.wav").read_bytes())
    storage.commit_tracks(project_id, {"vocals": staged}, {"engine": "test"})
    assert app_client.put(f"/api/projects/{project_id}/lyrics", json=lyrics_body()).status_code == 200
    return project_id


def url(project_id):
    return f"/api/projects/{project_id}/lyrics/alignment"


def run(client, project_id):
    response = client.post(url(project_id))
    assert response.status_code == 202, response.text
    assert client.app.state.services.alignment.wait(project_id, 10)
    return client.get(url(project_id)).json()


def test_times_every_word_and_saves_a_revision(app_client, ready_project, aligner, settings):
    assert app_client.get(url(ready_project)).json()["state"] == "not_started"
    status = run(app_client, ready_project)

    assert status["state"] == "succeeded", status
    assert (status["word_count"], status["timed_count"], status["revision"]) == (4, 4, 2)
    assert status["device"] == "cuda"
    assert status["review"] == ["w2"]  # its score was below the review threshold
    words = [w for line in app_client.get(f"/api/projects/{ready_project}/lyrics").json()["lines"] for w in line["words"]]
    assert [(w["start"], w["end"]) for w in words] == [(0.1, 0.25), (0.3, 0.45), (0.5, 0.65), (0.7, 0.85)]

    request = aligner.requests[0]
    assert request.audio.name == "vocals.wav"
    assert [(w.id, w.line) for w in request.words] == [("w0", 0), ("w1", 0), ("w2", 1), ("w3", 1)]
    assert request.log_path.name == "alignment.log"
    # The work directory is removed afterwards.
    assert not request.work_dir.exists()


def test_words_that_could_not_be_placed_are_left_untimed_and_marked(app_client, ready_project, aligner):
    aligner.mode = "partial"
    status = run(app_client, ready_project)
    assert status["timed_count"] == 3
    assert status["review"] == ["w1", "w2"]


def test_needs_vocals_and_lyrics(app_client, new_project_factory):
    project_id = new_project_factory()
    response = app_client.post(url(project_id))
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "alignment_unavailable"
    assert "Separate the vocals" in response.json()["error"]["message"]


def test_needs_lyrics(app_client, ready_project):
    app_client.put(f"/api/projects/{ready_project}/lyrics", json={"base_revision": 1, "lines": []})
    response = app_client.post(url(ready_project))
    assert response.status_code == 409
    assert "Write the lyrics" in response.json()["error"]["message"]


def test_failure_is_reported_and_lyrics_are_untouched(app_client, ready_project, aligner):
    aligner.mode = "fail"
    status = run(app_client, ready_project)
    assert (status["state"], status["error"]) == ("failed", "Readable failure.")
    assert app_client.get(f"/api/projects/{ready_project}/lyrics").json()["revision"] == 1


def test_edits_during_the_run_are_never_overwritten(app_client, ready_project, aligner):
    aligner.on_running = lambda: app_client.put(
        f"/api/projects/{ready_project}/lyrics", json=lyrics_body(base=1, timed=True)
    )
    status = run(app_client, ready_project)
    assert status["state"] == "failed"
    assert "edited while" in status["error"]
    lyrics = app_client.get(f"/api/projects/{ready_project}/lyrics").json()
    assert lyrics["revision"] == 2 and lyrics["timed_count"] == 2  # the person's edit


def test_cancel_and_project_claim(app_client, ready_project, aligner):
    aligner.mode = "block"
    assert app_client.post(url(ready_project)).status_code == 202
    assert aligner.running.wait(5)
    # A second request while running returns the running job; deleting is refused.
    assert app_client.post(url(ready_project)).json()["state"] == "running"
    assert app_client.delete(f"/api/projects/{ready_project}").status_code == 409

    status = app_client.delete(url(ready_project)).json()
    assert status["state"] == "cancelled"
    assert app_client.get(f"/api/projects/{ready_project}/lyrics").json()["revision"] == 1
    # The claim is released.
    assert app_client.delete(f"/api/projects/{ready_project}").status_code == 204


def test_unknown_project(app_client):
    assert app_client.get(url("0" * 32)).status_code == 404
    assert app_client.post(url("0" * 32)).status_code == 404


@pytest.fixture
def new_project_factory(app_client):
    return lambda: app_client.post("/api/projects", json={"name": "x"}).json()["id"]


# --- The adapter, against a scripted worker ---------------------------------

WORKER = r"""
import json, sys, time
def emit(**event):
    print(json.dumps(event), flush=True)
args = sys.argv
mode = open(args[args.index("--audio") + 1]).read().strip()
words = json.load(open(args[args.index("--words") + 1], encoding="utf-8"))
out = args[args.index("--output") + 1]
print("chatter", flush=True)
print("diagnostics", file=sys.stderr, flush=True)
emit(event="device", device="cuda")
emit(event="progress", stage="listening", fraction=0.5)
if mode == "hang": time.sleep(60)
if mode == "error":
    emit(event="error", message="Readable failure."); sys.exit(1)
if mode == "crash": sys.exit(3)
if mode == "wrong": words = words[:-1]
json.dump([{"id": w["id"], "start": 1.0, "end": 1.5, "score": 0.7} for w in words], open(out, "w"))
emit(event="done", output=out, device="cuda")
"""


@pytest.fixture
def run_adapter(tmp_path):
    script = tmp_path / "worker.py"
    script.write_text(WORKER, encoding="utf-8")

    def go(mode, cancelled=None, on_update=None):
        audio = tmp_path / "mode.txt"
        audio.write_text(mode)
        work = tmp_path / f"work-{mode}"
        work.mkdir(exist_ok=True)
        aligner = MmsAligner(command=(sys.executable, str(script)))
        request = AlignmentRequest(
            audio=audio,
            words=[AlignWord("a", "जय", 0), AlignWord("b", "हो", 0)],
            work_dir=work,
            log_path=tmp_path / "logs" / "alignment.log",
        )
        updates = []
        result = aligner.align(request, on_update or updates.append, cancelled or threading.Event())
        return result, updates, request, aligner

    return go


def test_adapter_reads_events_and_result(run_adapter):
    result, updates, request, _ = run_adapter("ok")
    assert [(t.id, t.start, t.end, t.score) for t in result] == [("a", 1.0, 1.5, 0.7), ("b", 1.0, 1.5, 0.7)]
    assert AlignmentUpdate(device="cuda") in updates
    assert AlignmentUpdate(stage="listening", fraction=0.5) in updates
    words = json.loads((request.work_dir / "words.json").read_text(encoding="utf-8"))
    assert words[0] == {"id": "a", "text": "जय", "line": 0}
    log = request.log_path.read_text(encoding="utf-8")
    assert "chatter" in log and "diagnostics" in log


@pytest.mark.parametrize(
    ("mode", "message"),
    [("error", "Readable failure."), ("crash", "exit code 3"), ("wrong", "different set of words")],
)
def test_adapter_failures(run_adapter, mode, message):
    with pytest.raises(AlignmentFailed, match=message):
        run_adapter(mode)


def test_adapter_cancel_stops_the_process(run_adapter):
    cancelled = threading.Event()
    holder = {}

    def on_update(update):
        if update.fraction == 0.5:
            cancelled.set()
            threading.Thread(target=holder["aligner"].cancel).start()

    # The aligner is created inside run_adapter; reach it through the update hook.
    original = MmsAligner.align

    def capture(self, *args, **kwargs):
        holder["aligner"] = self
        return original(self, *args, **kwargs)

    MmsAligner.align = capture
    try:
        with pytest.raises(AlignmentCancelled):
            run_adapter("hang", cancelled=cancelled, on_update=on_update)
    finally:
        MmsAligner.align = original
