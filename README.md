# SwarSangam (स्वरसंगम)

A local application that turns songs into synchronized group sing-alongs.

**Current state: Phase 4.** You can create projects, upload MP4, MOV, MP3 or WAV
files, separate each song into vocals and instrumental tracks, write the lyrics,
time every word by tapping along, and play the original video with the vocals
and music at independent volumes while the words light up as they are sung.
Phase 5 (the final sing-along screen and polish) is not built yet.

See [the plan](docs/IMPLEMENTATION_PLAN.md) and
[the architecture](docs/ARCHITECTURE.md).

## Requirements

- Windows with Python 3.13, Node.js 22 or newer
- FFmpeg (`ffmpeg` and `ffprobe` on PATH)
- For GPU separation, an NVIDIA graphics card with a current driver

## First-time setup

Run from the repository folder (PowerShell).

```powershell
py -3.13 -m venv backend\.venv
```

```powershell
backend\.venv\Scripts\python.exe -m pip install --cache-dir .cache\pip -r backend\requirements-dev.txt
```

Vocal separation runs in its own Python environment, kept on an internal drive
because PyTorch is about 4.5 GB of small files. This PC uses
`D:\SwarSangam\separation-env`:

```powershell
py -3.13 -m venv D:\SwarSangam\separation-env
```

```powershell
D:\SwarSangam\separation-env\Scripts\python.exe -m pip install --no-cache-dir --timeout 90 --retries 15 -r backend\requirements-separation.txt
```

Then tell the app where it is, in a file named `local.env` in the repository
folder (it is already set up on this PC):

```
SWARSANGAM_SEPARATION_PYTHON=D:\SwarSangam\separation-env\Scripts\python.exe
SWARSANGAM_MODEL_DIR=D:\SwarSangam\models
```

```powershell
npm install
```

The first separation also downloads the Demucs model (about 80 MB) into the model
folder. After that, no internet connection is needed.

## Run

Start the API in one terminal:

```powershell
npm run dev:api
```

Start the web app in a second terminal:

```powershell
npm run dev:web
```

Open <http://localhost:3000>.

## Separating a song

Open a project and choose **Separate vocals**. Songs are processed one at a time,
and you can leave the page while it works. The project then offers the vocals,
instrumental and extracted original audio.

The vocals track contains lead and backing voices together. Separation is never
perfect: expect some leftover reverb and some instruments in the wrong track.

The graphics card is used when possible. If it runs out of memory, the processor
takes over automatically. To always use the processor:

```powershell
$env:SWARSANGAM_DEVICE = "cpu"; npm run dev:api
```

If separation fails, see `storage\projects\<id>\metadata\separation.log`.

## The player

Choose **Open player** on a project. The video plays with the separated tracks
underneath:

- **Original**, **Dim vocals** and **Instrumental** set both sliders at once.
  The dim level (20–50%) is adjustable. The sliders can also be moved freely.
- Changes apply instantly and never affect timing. The mix is remembered in this
  browser.
- Keys: Space play or pause, ← → skip 5 seconds, Home restart, 1 2 3 modes,
  F full screen.

Before a song is separated, the player plays its original audio and the mixer is
disabled. Close the player before deleting a project; Windows cannot remove a
file that is still being played.

## Lyrics

On a project, choose **Add lyrics**.

- **Text:** write one line per sung line; a blank line starts a new verse. Any
  script works (Hindi, Sanskrit, English…). Words are separated by spaces, and
  punctuation such as । on its own joins the word before it. Save with the button
  or Ctrl+S.
- **Timing:** play the song and press **T** each time a word starts. A word ends
  when the next one starts; press **E** to end one earlier, before a pause.
  Slow the song to 0.75× or 0.5× for fast passages (the pitch stays the same).
  Click a word to adjust it with the buttons, or with `,` `.` (start) and `<` `>`
  (end); Enter plays from just before it; Ctrl+Z undoes. Changes save
  automatically.
- **Automatic timing:** on the Timing tab, **Time automatically** listens to the
  separated vocals and times every word (about 45 seconds for a 3 minute song on
  this PC's GPU). It replaces existing timings. Words the model was unsure of are
  marked “check” with a dashed outline; **Next word to check** jumps to each and
  plays it. Fixing a word clears its mark. It needs the vocals separated first and
  only times the words you wrote: singing that is not in your text, such as a
  repeated verse, is skipped.
- Editing the text later keeps the timing of every word you did not change.
  Removed or rewritten words lose theirs, and you are told how many first.

In the player, the current line is shown under the video with the word being
sung filling from left to right, and the next line below it. If the words light
up before you hear them (common with Bluetooth speakers), use **Lyrics timing →
Later**.

Automatic timing uses the MMS alignment model (about 1.2 GB, downloaded on first
use into `SWARSANGAM_MODEL_DIR`) and `uroman`, both installed from
`backendequirements-separation.txt` into the separation environment. If it
fails, see `storage\projects\<id>\metadatalignment.log`.

Lyrics are also written to `storage\projects\<id>\lyrics\lyrics.json`, with the
plain text and every word's start and end in seconds.

## Test

```powershell
npm test
```

```powershell
npm run build
```

To also test the real model on both processor and GPU (slow):

```powershell
$env:SWARSANGAM_RUN_MODEL_TESTS = "1"; npm run test:api; Remove-Item Env:SWARSANGAM_RUN_MODEL_TESTS
```

## Your data

Everything is stored in `storage\`: the database and one folder per project.
Back up that folder to keep your songs. A 5 minute song needs about 160 MB for its
separated tracks. Upload only media you own or have permission to process.

## Running from a FAT32 USB drive

The app works there, with limits: installs and builds are slow, no file can
exceed 4 GB, and the drive must not be removed while the app is running. Do not
add npm workspaces or `file:` dependencies; FAT32 cannot create the links they
need.

On 2026-11-29 a USB controller error during a large install left file-system
errors on E:, repaired with `chkdsk E: /F`. If Windows reports the drive needs
repair, close the app and run that command before continuing. Keep a backup of
`storage\`.
