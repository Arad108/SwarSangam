# SwarSangam: implementation plan

## Environment (inspected 2026-11-29)

| Item | Found |
|---|---|
| OS | Windows 11 |
| Python | 3.13 (default for `py`), 3.10 (first on PATH), 3.8 |
| Node / npm | 24.16.0 / 11.13.0 |
| FFmpeg | 7.1.1 essentials (`D:\ffmpeg-7.1.1-essentials_build`) |
| CPU / RAM | Intel i5-1135G7 (4C/8T), 15.7 GB |
| GPU | NVIDIA GeForce MX450, 2 GB VRAM, driver 581.83 |
| PyTorch | 2.8.0 + CUDA 12.6 in `D:\SwarSangam\separation-env` (installed for Phase 2) |
| Demucs | 4.0.1 in the same environment; `htdemucs` model in `D:\SwarSangam\models` |
| Alignment | torchaudio MMS_FA model (1.26 GB) in `D:\SwarSangam\models`, uroman 1.3.1.1 (added 2026-11-30) |

Measured in Phase 2: a 30 second clip separated in 14 s on the MX450, with peak
GPU memory of 551 MiB. A 12 second test clip took 23 s on the GPU and 53 s on
the processor, both including start-up.
| Free disk | C: 5.9 GB, D: 14.4 GB, E: 24.8 GB |
| Project drive | E: is a removable USB flash drive formatted **FAT32** |

### Decision: the project stays on E:

FAT32 on a USB stick has consequences, accepted on 2026-11-29:

- No symlinks or junctions, so npm workspaces cannot be used. There is one
  `package.json` at the root, and `packages/shared` is imported through a
  TypeScript path alias.
- Files cannot exceed 4 GB.
- Operations on many small files (installs, builds, Python imports) are slow.
  This will also affect the PyTorch installation and start-up in Phase 2.
- Pulling the drive out while the app runs can corrupt data. Eject it safely and
  back up `storage/`.
- During the first PyTorch install (2026-11-29) a USB controller error left
  file-system damage on E: (outside this project), repaired with `chkdsk /F`. The
  user then chose to keep PyTorch on D: (internal NVMe) while the project stays
  on E:. The separation environment installed in 5 minutes on D:, against over
  an hour of unfinished unpacking on E:.

## Phases

| Phase | Scope | Status |
|---|---|---|
| 1 | Structure, project management, upload, local storage | Built |
| 2 | FFmpeg audio extraction, separation engine, background jobs, processing status | Built |
| 3 | Video playback, synchronized stems, gain controls | Built |
| 4 | Lyrics editor, word-level data, timing editor, live highlighting | Built |
| 5 | Final sing-along screen, full workflow testing, polish | Not started |

## Technical risks

### Audio/video synchronization (Phase 3)

- **Two media elements drift.** Playing stems through separate `<audio>` elements
  gives no sample lock. Plan: decode both stems into `AudioBuffer`s, start them
  from one `AudioContext` time, mute the video's own audio, and treat
  `video.currentTime` as the master clock. Restart the sources on seek, pause and
  whenever measured drift passes a threshold.
- **Memory.** A 5 minute stereo 44.1 kHz stem decodes to about 106 MB, so two
  stems are about 212 MB. Acceptable on this PC; a limit for mobile.
- **Timeline offsets.** Containers can start audio and video at different
  timestamps. Phase 2 extraction must pad or trim so that sample 0 of every WAV is
  time 0 of the original media. Phase 1 already records stream start times.
- **MP3 decoder delay** may differ between the browser and FFmpeg by tens of
  milliseconds. To be measured, not assumed.
- **Playback speed.** `AudioBufferSourceNode.playbackRate` changes pitch. Speed
  control needs time stretching or a different audio adapter.
- **Speaker latency.** Bluetooth speakers can lag by 100 ms or more. The player
  needs a user-adjustable lyrics offset.

### Vocal separation (Phase 2)

- **2 GB VRAM is marginal.** A CUDA PyTorch build is a multi-gigabyte download and
  Demucs may run out of memory. Plan: short segments on GPU, automatic CPU
  fallback. CPU speed on this machine must be measured.
- **Quality.** The vocal stem contains lead, backing singers and chorus together.
  Reverb tails remain, and melodic instruments (flute, shehnai, violin) can leak
  between stems.
- **Dependency drift.** Demucs 4.0.1 is old. `torchaudio` 2.9 and later changed its
  audio I/O, so pin `torch`/`torchaudio` 2.8 or do file I/O with `soundfile`.
- **Disk space.** Set `PIP_CACHE_DIR` and `TORCH_HOME` to E: so the nearly full C:
  drive is not used.
- **Memory pressure.** Only 3.6 GB RAM was free at inspection time.

### Other

- Some MOV/MP4 codecs (HEVC, ProRes) do not play in browsers. Phase 1 flags them.
  A playback proxy can be generated later without touching the original.
- Singing alignment: tap timing (Phase 4) plus automatic forced alignment
  (added 2026-11-30). Automatic transcription of unknown lyrics is not built:
  accuracy on Hindi singing would be low.

## Folder structure

```
backend/
  app/
    api/            HTTP routes and error mapping
    core/           settings, errors, per-project locks
    models/         SQLAlchemy tables
    schemas/        Pydantic API contracts
    services/
      projects/     project lifecycle
      media/        upload import and validation rules
    adapters/
      storage/      storage interface + local filesystem
      media/        probe interface + ffprobe
    database/       engine and sessions
    main.py         application factory
  tests/
frontend/           Next.js client
packages/shared/    platform-neutral TypeScript contracts and API client
storage/            runtime data (ignored by git)
docs/
```

Phase 2 added `services/audio` and `adapters/separation`; Phase 4 added
`services/lyrics` and `packages/shared/src/lyrics`. Word timing needed no separate
synchronization service: the timeline lookup is shared code used by the player.
