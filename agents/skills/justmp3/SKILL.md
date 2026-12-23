---
name: justmp3
description: Turn old or awkward audio into MP3, or M4A, FLAC, WAV or OGG, with Just MP3 (`justmp3`), PonderDev's free command line and app, keeping file names, folders, dates and tags. Use when the user has audio nothing will open or play, or wants one or many sound files, a whole folder, or the sound of a video, converted so it plays anywhere: "convert these recordings to mp3", "these AMR call recordings won't open", "make this folder of WMA and M4A files mp3", "get the audio out of this video", "turn these wavs into small voice files". Keeps the original dates, writes to a new folder and never replaces a file. Runs entirely on the user's machine. Covers checking it's installed, the options, reading its JSON result, and reporting back.
---

# Audio to MP3 with Just MP3

**Just MP3** (`justmp3`) turns a file, several files or a whole folder (sub-folders
too) of mixed audio into MP3 by default, or M4A, FLAC, WAV or OGG. It reads WAV,
M4A, AAC, AMR, WMA, OGG, Opus, FLAC, AIFF, MP3 and the old phone and voice
recorder formats (3GP, 3GA, QCP where ffmpeg reads it), and takes the sound out
of video files. It is PonderDev's free tool. Use it instead of an ffmpeg command
written by hand: it keeps names, the folder layout, the original modified and
created dates and the tags, never writes over a file, checks each result is the
right length, and says what it left alone.

## Is it installed?

    command -v justmp3 && justmp3 --version

If not, the command line installs with `npm install -g @ponderdev/justmp3`
(Node 22 or newer) and needs ffmpeg and ffprobe on the PATH (the desktop app
carries its own). Ask before installing anything.

`justmp3 --help` and `justmp3 --describe` only print, so they're safe to run.

## Run it

    justmp3 "Call recordings" --quality voice --dry-run --json
    justmp3 "Call recordings" --quality voice --json

Look first with `--dry-run`: it writes nothing and says which files would be
converted, which are left alone and why, and which cannot be read.

- **Where it goes.** A folder `Recordings` gives a new folder `Recordings (mp3)`
  beside it with the same sub-folders. A single loose file gets `name (mp3)`
  beside it. `--beside` puts each result next to its original instead. `-o
  folder` puts everything in one named folder. `--loose beside` puts loose files
  next to themselves while a dropped folder still gets its own folder. `--existing
  new` makes `Recordings (mp3) 2` when that folder is already there (the default
  reuses it and skips what is finished). A file already there is left
  alone, so running it again does nothing new.
- **Format.** `--to mp3|m4a|flac|wav|ogg`, default mp3.
- **Quality.** `--quality voice` is small and mono, 64 kbps, for calls and
  dictation. `music` (default) keeps stereo at about 160 to 192 kbps. `best` is
  256 to 320 kbps. FLAC and WAV are lossless and ignore it. Older phone
  recordings at 8 kHz are written at 16 kHz or more, so every player takes them.
- **An exact bitrate.** `--bitrate 128k` (32k to 320k) for MP3, M4A and OGG, in
  place of the quality's own; `--quality voice` still makes it mono. It is held
  to what the format can do at the file's sample rate (an MP3 of 24 kHz or less
  stops at 160k); `bitrateKbps` in the result says what was written. Not for
  FLAC or WAV.
- **Already in the target format** (an MP3 when asked for MP3) is skipped unless
  `--again`.
- A name starting with a dash goes after `--`. `--quiet` silences everything but
  errors.

## Read the result

With `--json`, stdout is JSON lines: a `result` line for each file written (its
`input`, `output`, `bytes`, `codec`, `bitrateKbps`, `channels`, `sampleRate`,
`dates` and `tags`), a `skip` line for each file left alone (`already-target`,
`output-exists`, `not-audio`), an `error` line for each file that failed
(`unreadable`, `no-sound`, `protected`, `encode-failed`, `short-output`, `write-failed`), then a
final `done` line with the counts, a plain `summary` sentence and the
`outputRoots`.

Exit codes: 0 done (including everything skipped, and a dry run); 3 partly done,
some written and some failed, each named; 2 a usage mistake, a missing input or
an unusable output folder, nothing started; 1 nothing usable was written, or
ffmpeg is missing; 129, 130 or 143 stopped by a signal, part files removed.

## Report back

Give the output folder in full and the `summary` sentence. Name each file that
could not be converted and why, in plain words ("copy protected", "no sound in
it"). Say if created dates could not be kept (Linux cannot set them). Passed-over
files are not sound; mention how many. Nothing is uploaded by Just MP3; do not
send or upload anything yourself unless the user asks.
