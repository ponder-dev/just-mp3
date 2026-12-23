# Just MP3

Turn old audio nothing will open into MP3, or another common format, keeping
names, folders, dates and tags. Everything happens on your own machine.

Mac, Windows and Linux, as an app and as a command line.

## The app

Drop sound files or a whole folder on the window, or choose them. It looks at
what is there and says what it will do before it does anything: how many files
it will convert, which are already in the format and will be left as they are,
which cannot be read and why, and how many files that are not sound it is
passing over.

- **Make.** MP3, M4A, FLAC, WAV or OGG. A format the copy of ffmpeg in use
  cannot write is shown greyed out, not left to fail file by file.
- **Quality.** Voice, Music or Best, with the bitrate under it, or a bitrate of your own. FLAC and WAV
  are lossless, so the choice goes away.
- **Put them.** In a new folder beside what you chose (`Recordings (mp3)`, with
  the same folders inside), or beside each original. Nothing already there is
  ever replaced.
- **Convert the ones that are already MP3 too** is a tick box, off by default.

Changing any of these updates the sentence above the button at once. Cancel
stops straight away: the file being written is removed, a folder made for this
run and left empty is removed, and the files finished before the stop are kept.
When it is done, the card says what became what, where it went, which dates
were kept and which files could not be converted, with the reason for each. Show
me the folder opens it.

The files you give it are only read. The copies are new files under new names.

## Command line

    justmp3 <files or folders>... [--to mp3|m4a|flac|wav|ogg] [--quality voice|music|best] [--bitrate 128k]
            [--beside] [--loose folder|beside] [--existing reuse|new] [--again] [-o folder] [--dry-run] [--json] [--progress] [--quiet]

Give it a file, several files or a folder (sub-folders too). It reads WAV, M4A,
AAC, AMR, WMA, OGG, Opus, FLAC, AIFF, MP3, the old phone and voice recorder
formats, and the sound of video files, and writes MP3 unless you say otherwise.

- **Where results go.** A folder `Recordings` gives a new folder `Recordings (mp3)`
  beside it, with the same sub-folders. `--beside` puts each result next to its
  original. `--loose beside` does that for loose files only (a dropped folder still
  gets its own folder). `--existing new` makes `Recordings (mp3) 2` when the folder
  is already there, instead of reusing it. `-o folder` puts everything in one folder. A file already there is
  never replaced, so a second run over the same input does nothing new.
- **Quality.** `voice` is small and mono, 64 kbps, for calls and dictation.
  `music` (the default) keeps stereo at about 160 to 192 kbps. `best` is 256 to
  320 kbps. FLAC and WAV are lossless and ignore it.
- **Bitrate.** `--bitrate 128k` (32k to 320k) asks for that rate exactly, for MP3,
  M4A and OGG, held to what the format can do at the file's sample rate.
- **Kept.** The name, the folders, the modified date, the created date where the
  system lets a program set it (macOS and Windows; Linux cannot), and the tags
  (title, artist, album, date, comment) and a cover picture where the new
  format holds them.
- **Left alone, and said so.** Files already in the target format (unless
  `--again`), files that are not sound, and files already converted are listed
  as skipped. A file that cannot be read, has no sound or is copy protected is
  reported by name and does not stop the rest.
- **Lengths are checked.** Each result is read back before it gets its name; one
  that comes out the wrong length is thrown away and reported.

`--dry-run` says what would happen and writes nothing. `--json` prints one JSON
line per file and a final `done` line; `--progress` adds progress lines on
stderr. `--describe` prints what the command accepts and promises.

| Exit | Means |
|---|---|
| 0 | Done, including everything skipped and a dry run |
| 1 | Nothing usable was written, or ffmpeg is missing |
| 2 | A usage mistake, a missing input, an unusable output folder |
| 3 | Partly done: some written, some failed |
| 129, 130, 143 | Stopped by a signal; part files removed |

### What it needs

ffmpeg and ffprobe. The desktop app carries its own. From a checkout or an npm
install, they are taken from the PATH. The build must have libmp3lame (MP3),
the native AAC encoder (M4A) and, for OGG, libvorbis; `justmp3` says which
formats the ffmpeg it found cannot write.

### Dates on each system

| System | Modified | Created |
|---|---|---|
| macOS | kept | kept (the birth time is pulled back by setting the modified time earlier first, and `SetFile` is used if it is installed) |
| Windows | kept | kept (set through PowerShell) |
| Linux | kept | cannot be set; the result says `unavailable` |

A created date that is later than the modified date (a file that was copied)
cannot be restored on macOS without `SetFile`; the result says `not-kept`.

## Licence

Built with kit 1.5.1, the parts every Just tool shares (the start screen, the
run, the footer, the folder intake), from PonderDev's tools workshop. The app's
licences page says the same.

GPL-3.0-or-later. See `LICENSE`, and `THIRD-PARTY-NOTICES.md` for what is
bundled (ffmpeg, with LAME for MP3).
