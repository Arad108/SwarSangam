# Architecture

```
 Next.js client ──┐
 (future) Expo ───┼── HTTP/JSON ──> FastAPI routes ──> services ──> adapters
                  │                                      │            ├─ storage (local disk)
   packages/shared┘                                      │            └─ media probe (ffprobe)
                                                         └─> SQLite
```

## Node layout

One `package.json` at the root serves `frontend/` and `packages/shared/`. The
frontend imports the shared code as `@swarsangam/shared`, a path alias declared in
`frontend/tsconfig.json`. npm workspaces are avoided because the project drive is
FAT32 and cannot create links. A future Expo app would add the same alias in its
own TypeScript and Metro configuration.

## Backend layers

- `api/` translates HTTP to service calls. No business rules.
- `services/` hold the rules and do not import FastAPI.
- `adapters/` wrap anything replaceable behind a `Protocol`: storage, media
  probing and audio extraction, and the separation engine.
- `database/` and `models/` are the persistence layer. The database is the source
  of truth; `metadata/project.json` in each project is a portable copy that the
  application does not read back.

The API must run as **one process**: the claims that stop a project being deleted
during an upload or processing, and the processing queue, are held in memory.

## Processing

```
POST …/processing → queue → worker thread (one job at a time)
    1. extracting   FFmpeg → work dir/original_audio.wav
    2. separating   engine → work dir/stems/{vocals,instrumental}.wav
    3. saving       check lengths, publish files, write audio/stems.json
```

- A job is `queued`, `running`, then `succeeded`, `failed` or `cancelled`. Jobs
  unfinished at start-up are marked `failed` as interrupted.
- Tracks are offered **only** when `audio/stems.json` lists them and their sizes
  match, so partial output is never played. The manifest is written last.
- Tracks are reused when the manifest matches the source's SHA-256, the engine and
  the model. `{"force": true}` processes again. A failed run keeps earlier tracks.
- All tracks are 16-bit stereo 44.1 kHz WAV of equal length. Sample 0 is time 0 of
  the original media. If a stem would clip, both stems are lowered by one common
  gain, recorded in the manifest.
- The instrumental is the sum of the model's non-vocal stems.

### The separation engine

`adapters/separation/base.py` defines `AudioSeparationEngine`:
`separate_audio()`, `get_status()` and `cancel_processing()`. To use another
model or library, implement it and change one line in `main.py`.

The Demucs implementation runs in a child process that reports JSON lines. This
keeps PyTorch out of the API, frees GPU memory after each song and makes
cancellation reliable. With the device set to `auto`, a GPU failure (usually
running out of memory) falls back to the processor.

## Playback and mixing

```
<video> (muted) ── master clock ──> SyncController ──> StemOutput.start/stop
                                    (packages/shared)    │
                                                          └─ WebAudioStemOutput (frontend)
                                                              vocals ─┐
                                                                      ├─ gain ─ master ─ speakers
                                                         instrumental ┘
```

- **The video is the clock.** The lyrics will read `video.currentTime` too, so
  volume changes can never affect timing.
- **Stems are sample-locked.** Both are decoded in full and started by the same
  call, so at 100% each they rebuild the original mix without phasing.
- **Starts.** On `playing` and `seeked` the stems start at the video's position,
  compensating for scheduling lead and the reported output latency. They stop on
  `pause`, `waiting`, `seeking` and `ended`.
- **Alignment.** A video clock takes a variable moment to get moving after play or
  a seek. About a second after each start, the median of three drift readings is
  taken; if it exceeds 20 ms, the stems restart once while the clock runs
  steadily. During playback, drift beyond 60 ms on two readings in a row
  triggers a resync.
- **No clicks.** Every start and stop fades over 15 ms.
- **No clipping.** The master gain is set from the decoded stems so that no
  combination of slider positions can exceed full scale.
- **Sliders** map position to gain as position², so 50% is about -12 dB.

Measured in Chrome on this PC, with a 60 second clip and 40 ms output latency:
after each kind of start (first play, seek while playing, resume, restart), the
audio was within ±10 ms of the video. Over 50 seconds of playback the drift stayed
at about 3 ms with no resyncs.

Memory: decoded stems take about 21 MB per minute of song, so a 5 minute song
uses about 106 MB in the browser.

## Lyrics and word timing

```
lines[]  { id, stanza_start, words[] }
words[]  { id, text, start, end }      seconds on the original media's timeline
API adds { line_id, sequence }         sequence = position in the whole song
```

- Stored in the `lyrics` table as one validated JSON document per project, with a
  `revision`. A save sends the revision it was edited from; if someone else saved
  in between, it is refused (409 `lyrics_changed`) instead of overwriting.
- Server rules: words have 1–100 characters and no spaces (NFC normalised);
  `start` and `end` are both set or both null; `end > start`; timed words are in
  order and do not overlap; nothing ends after the media; ids are unique. Times
  are rounded to milliseconds.
- `lyrics/lyrics.json` in the project folder is a portable copy, not read back.

Shared code (`packages/shared/src/lyrics`), so a mobile app reuses it:

- `text.ts`: text to lines and back. Editing keeps the ids and timings of words
  that did not change (longest common subsequence, ignoring punctuation and case).
- `timing.ts`: tap, end, nudge (touching neighbours move together), shift all,
  clear, validation, and `locate()`, which finds the line and word being sung at a
  media time by binary search.

The player reads `video.currentTime` every animation frame, minus the user's
lyrics offset. React re-renders only when the line or word changes; the fill of
the active word is a CSS variable set directly. In a browser test over ten
seconds of playback, the highlighted word matched the saved timings on every
frame (603 frames, ignoring frames within 20 ms of a word boundary).

### Automatic timing (forced alignment)

```
POST …/lyrics/alignment → queue → worker thread (one job at a time, shares a GPU lock with separation)
    child process (separation Python): mms_worker.py
      vocals.wav → mono 16 kHz → MMS_FA emissions in 15 s windows (+2 s context)
      lyrics → uroman (Latin letters) → CTC targets, with a "star" token before
      every line and at the end that absorbs music and unlisted singing
      → torchaudio forced_align → word start = first letter, end = next word's
        start within a line (gap ≤ 0.6 s) or last letter + 0.25 s
    → saved as a new lyrics revision (base revision checked: edits made during
      the run are never overwritten; the job fails and asks to run again)
```

- `adapters/alignment/base.py` defines `LyricsAligner`; `MmsAligner` runs the
  worker. To use another aligner, implement it and change one line in `main.py`.
- Words with confidence below 0.15, or not placed, are returned as `review` ids.
  The status is kept in memory only.
- The model runs in full precision: in half precision it overflows to NaN on this
  GPU. Peak GPU memory on the MX450 was 1.57 GB of 2 GB; a GPU failure falls
  back to the processor.
- `torchaudio.functional.forced_align` is deprecated and removed in torchaudio
  2.9; the separation environment is pinned to 2.8.

Measured on the 3:06 test song (118 words, Hindi): 44 s on the GPU including
model loading. All words were placed; none in a part where the vocals track is
silent; the 15 s instrumental gap fell between the right lines. The file holds the
song twice ("old + new version") and the lyrics once, so the second half was
left unassigned, as designed. Median confidence 0.41; 25 words marked to check.
Word-level accuracy has not been measured against hand timings. With synthetic
speech (`tests/test_real_alignment.py`, CPU and GPU), words came out in order
and on the correct side of a 3 s gap.

The timing editor plays the original media with its own audio, so speed changes
keep the pitch, and records `video.currentTime` at each key press.

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | FFmpeg availability, upload limits, free space |
| POST | `/api/projects` | Create `{ "name": "..." }` |
| GET | `/api/projects` | List, newest first |
| GET | `/api/projects/{id}` | Retrieve |
| DELETE | `/api/projects/{id}` | Delete record and files |
| PUT | `/api/projects/{id}/media?filename=` | Upload; the raw file is the request body |
| GET, HEAD | `/api/projects/{id}/media` | Stream the original, with Range support |
| GET | `/api/processing/engine` | Whether separation can run, and on which device |
| POST | `/api/projects/{id}/processing` | Queue separation, `{ "force": false }`; returns 202 |
| GET | `/api/projects/{id}/processing` | Processing status |
| DELETE | `/api/projects/{id}/processing` | Cancel |
| GET, HEAD | `/api/projects/{id}/tracks/{kind}` | `original_audio`, `vocals` or `instrumental` |
| GET | `/api/projects/{id}/lyrics` | Lyrics and word timings; revision 0 when none |
| POST | `/api/projects/{id}/lyrics/alignment` | Time every word automatically; returns 202 |
| GET | `/api/projects/{id}/lyrics/alignment` | Automatic timing status, with `review` word ids |
| DELETE | `/api/projects/{id}/lyrics/alignment` | Cancel |
| PUT | `/api/projects/{id}/lyrics` | Replace, `{ "base_revision": n, "lines": [...] }`; 409 if not the latest |

Errors are always `{"error": {"code": "...", "message": "..."}}`. Interactive
documentation is at `http://127.0.0.1:8000/docs`.

A project's `status` is `awaiting_media`, `ready` (original imported) or
`media_missing`. Its `processing` object and `tracks` list describe separation.

## Media rules

- A project holds one original, which is never modified or replaced.
- Stored as `original/source.<ext>`; the client's filename is kept only for display.
- ffprobe is forced to the demuxer matching the extension and limited to the
  `file` protocol, so a playlist renamed to `.mp4` is rejected.
- Media must contain audio. Video is optional; MP3 cover art does not count.

## Local security

The server listens on `127.0.0.1` only. It checks the `Host` header (DNS
rebinding) and rejects state-changing requests from other web origins. There is
**no authentication**. Add it before exposing the API to a network, including for
phone testing over Wi-Fi.

## Settings (environment variables)

| Variable | Default |
|---|---|
| `SWARSANGAM_STORAGE_DIR` | `<repo>/storage` |
| `SWARSANGAM_FFMPEG`, `SWARSANGAM_FFPROBE` | found on PATH |
| `SWARSANGAM_MAX_UPLOAD_BYTES` | 2 GiB |
| `SWARSANGAM_MAX_DURATION_SECONDS` | 3600 |
| `SWARSANGAM_MIN_FREE_BYTES` | 512 MiB |
| `SWARSANGAM_ALLOWED_ORIGINS` | localhost:3000, 127.0.0.1:3000 |
| `SWARSANGAM_ALLOWED_HOSTS` | localhost, 127.0.0.1 |
| `SWARSANGAM_DEVICE` | `auto` (also `cpu`, `cuda`) |
| `SWARSANGAM_SEPARATION_MODEL` | `htdemucs` |
| `SWARSANGAM_MODEL_DIR` | `<repo>/.cache/torch` |
| `SWARSANGAM_SEPARATION_PYTHON` | the API's own Python |
| `NEXT_PUBLIC_API_BASE_URL` (frontend) | `http://127.0.0.1:8000` |

Settings can also be written as `KEY=VALUE` lines in `local.env` at the
repository root (git-ignored). Environment variables win over the file.

The API environment (`backend/.venv`) holds only the web dependencies. The
separation worker runs under `SWARSANGAM_SEPARATION_PYTHON`, which needs only
`requirements-separation.txt`; it imports the worker module from `backend/`, and
that module uses nothing else from the application.

## Reuse for a React Native / Expo app

| Part | Mobile reuse |
|---|---|
| Backend and API contracts | As is, plus authentication and network configuration |
| `packages/shared` types and formatting | As is |
| `packages/shared` API client: JSON calls | As is (`fetch`) |
| `packages/shared` upload | Works with `Blob`s over XHR. For large files, prefer Expo's native binary upload to the same endpoint |
| Stored project data (JSON, relative paths) | As is |
| `frontend/` components and styling | Rewrite |
| Mixer settings, modes, gain curve, clipping guard (`packages/shared/src/playback/mixer.ts`) | As is |
| Sync logic: start, stop, alignment, resync (`packages/shared/src/playback/sync.ts`) | As is; needs a `MasterClock` wrapper around the native video player's status events |
| `WebAudioStemOutput` | Rewrite as a native `StemOutput` (a sample-locked two-track player) |
| Player components | Rewrite |
| Lyrics text parsing, timing edits, `locate()` (`packages/shared/src/lyrics`) | As is |
| Live lyrics display, lyrics and timing editors | Rewrite; a native display calls `locate()` with the player's position on each frame |
