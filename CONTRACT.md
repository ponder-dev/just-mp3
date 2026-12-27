# Engine contract (what main.cjs calls, what the command line prints)

Working name: Just MP3 (`justmp3`). The name lives in `package.json`, the CLI
`NAME` constant, the help text and the skill folder, so it is easy to change.

The engine is three files and none of them knows about Electron:

- `src/plan.js` is pure: no `fs`, no `child_process`, no clock. It decides
  names, folders, what is skipped and why, and the words of the summary.
- `src/engine.cjs` does the work: walks folders, runs ffprobe and ffmpeg,
  restores dates, checks what it wrote.
- `src/cli.cjs` is a wrapper over the two.

The window and the command line therefore plan and convert identically.

## 1. Calls into the engine (CommonJS)

```js
const plan = require('./plan.js');
const engine = require('./engine.cjs');
```

### Options object (the same in the window and on the command line)

```js
{
  to: 'mp3',            // 'mp3' | 'm4a' | 'flac' | 'wav' | 'ogg'      default 'mp3'
  quality: 'music',     // 'voice' | 'music' | 'best'                  default 'music'
  bitrate: null,        // 32 to 320 kbps, or null for the quality's own; lossy formats only
  beside: false,        // true: each output next to its original
  again: false,         // true: convert files that are already the target format
  output: null,         // a folder to put everything in (mirrors the structure); null = the default
  looseFiles: 'folder', // 'folder' | 'beside': where loose files (not a folder) go; default from src/switches.js
  existingFolder: 'reuse', // 'reuse' | 'new': an output folder already there; default from src/switches.js
}
```

`plan.normaliseOptions(o)` returns the object above filled in, or throws an
error with `code: 'usage'` and a sentence.

### Finding the programs

```js
engine.findBinaries({ dirs: [vendorDir...], allowPath: boolean })
  -> { ffmpeg: '/path', ffprobe: '/path' }       // throws code 'no-ffmpeg' with a sentence
engine.capabilities(bins)
  -> Promise<{ mp3: bool, m4a: bool, flac: bool, wav: bool, ogg: bool, notes: [string] }>
```

`capabilities` says which output formats this ffmpeg can actually encode (for
example `ogg` needs libvorbis, `mp3` needs libmp3lame). The window greys out
what is false. `plan.buildPlan` marks every file `unsupported-format` when the
chosen format is false, so nothing starts and fails one file at a time.

### Reading what is there

```js
engine.scan(inputPaths, { ctl })
  -> Promise<{ entries: Entry[], missing: [{ input, message }] }>
```

Walks files and folders (subfolders too), never follows symbolic links, never
reads file contents. An `Entry`:

```js
{
  path: '/abs/file.amr',        // absolute
  root: '/abs/Recordings',      // the folder or file the person gave
  rel: 'calls/may/file.amr',    // path below the folder they gave (just the name for a loose file)
  rootKind: 'folder' | 'file',
  name: 'file.amr', stem: 'file', ext: 'amr',     // ext lower case, no dot
  size, mtimeMs, birthMs,       // birthMs is null where the system has none
  kind: 'audio' | 'video' | 'other',               // decided from the extension alone
}
```

```js
engine.inspect(bins, entries, { ctl }, onEvent)
  -> Promise<Entry[]>           // the same entries, each audio or video one gaining .probe
```

`.probe` is `{ ok: true, codec, container, durationSec, channels, sampleRate, bitRate, bitsPerSample, hasPicture, tags: {title,artist,album,date,comment,...}, hasVideo }`
or `{ ok: false, reason: 'unreadable' | 'no-sound' | 'protected', message }`.
`other` entries are never probed. Events while inspecting: `{ type: 'inspect', done, total }`.

### Planning (pure, instant)

```js
plan.buildPlan(entries, options, { exists: (absPath) => boolean, caps })
  -> Plan
```

```js
Plan = {
  options,                       // normalised
  items: [Item],                 // in a stable order: folder order, then name
  outputRoots: ['/abs/Recordings (mp3)'],   // folders the run will create or use
  counts: { total, convert, alreadyTarget, outputExists, passedOver, unreadable, noSound, protected, unsupported },
  passedOverByExt: { jpg: 10, txt: 2 },     // for "12 other files passed over"
  totalDurationSec,              // of what will be converted, 0 where unknown
  summaryText: '212 files: 205 will be converted, 4 already MP3, 3 cannot be read.',
}

Item = {
  index,                         // position in items
  input, rel, kind,              // as the entry
  action: 'convert' | 'skip',
  reason: null | 'already-target' | 'output-exists' | 'not-audio' | 'unreadable' | 'no-sound' | 'protected' | 'unsupported-format',
  message: 'plain sentence a person reads',
  output: '/abs/Recordings (mp3)/calls/may/file.mp3',    // null for a skip, except output-exists (the file in the way)
  format, quality,               // 'mp3', 'voice'
  settings: { codec, bitrateKbps, channels, sampleRate, mono: bool, lossless: bool }, // what will be written
  durationSec, sourceCodec,
  source: { name, ext, size, mtimeMs, birthMs, probe },   // all `convert` needs, so a plan survives IPC as plain data
}
```

`buildPlan` never reads the disk except through `exists` and `done`. Name clashes inside
the plan (`a.wav` and `a.flac` both becoming `a.mp3`) become `a.mp3` and
`a 2.mp3`, compared case-insensitively. A file that is already on disk is
**never** replaced. It is a skip with reason `output-exists` only when it is this
source's result: the source's date and length, and the same format, rate,
channels, bit rate and tags as this run would write. Otherwise the next number
is taken. A copy of another file in the same run is skipped the same way.

### Running

```js
engine.makeControl() -> { stop(), stopped: bool }
engine.convert(bins, plan, ctl, onEvent) -> Promise<Summary>
engine.prepare(bins, inputPaths, options, ctl, onEvent) -> Promise<Plan>   // scan + inspect + buildPlan
```

`convert` walks every item in order: skips and refusals are reported as events, `convert` items are converted one after another. Each is written to a
temporary name in the destination folder and renamed when ffmpeg has finished
and the result checked. `ctl.stop()` kills ffmpeg at once, removes the part
file, removes any output folder this run created and left empty, and `convert`
resolves with `summary.stopped = true`. It never rejects for a file's own
failure: that file's `file-failed` event is sent and the run goes on.

**Events** (`onEvent(ev)`, plain objects, in this order per file):

```js
{ type: 'start',        total, totalDurationSec }
{ type: 'file-start',   index, input, output, ordinal, total }
{ type: 'progress',     index, filePercent, overallPercent }      // 0 to 100, about every 250 ms
{ type: 'file-done',    index, input, output, bytes, result }     // result is the CLI result object, section 2
{ type: 'file-failed',  index, input, code, message }             // also sent, in order, for items the plan refused (unreadable, no-sound, protected, unsupported-format). code: 'unreadable'|'no-sound'|'protected'|'encode-failed'|'short-output'|'output-exists'|'write-failed'
{ type: 'file-skipped', index, input, reason, message }           // every skip item in order (already-target, output-exists, not-audio), and an item whose output appeared since planning
{ type: 'done',         summary }
```

```js
Summary = {
  ok: bool,                      // false only when nothing usable was written and something failed
  stopped: bool,
  total, converted, alreadyTarget, outputExists, passedOver, failed,
  bytesIn, bytesOut,
  outputRoots: [...],            // the folders to "show"
  failures: [{ input, code, message }],
  datesNote: 'Modified dates kept. Created dates kept.' | '... Created dates cannot be kept on this system.',
  text: '212 files: 205 converted, 4 already MP3, 3 could not be converted. 12 other files passed over.',
  exit: 0 | 1 | 3,
}
```

`plan.summariseText(counts, format, { done })` builds `text` and `summaryText`
so the window and the command line say the same words.

### What a converted file keeps

- The name (new extension) and the folder structure below the folder given.
- Modified time. Created time where the system lets us set it: macOS and
  Windows yes, Linux no (the system has no way to set it). The result says
  which: `dates: { modified: true, created: 'kept' | 'not-kept' | 'unavailable' }`.
- Tags: title, artist, album, date, comment and the rest ffmpeg carries
  across (`-map_metadata 0`), and a cover picture where the source has one and
  the target holds one (mp3, m4a, flac). `tags: 'kept' | 'none-in-source' | 'partly'`, with `tagsLost: [names]` when partly, and
  `picturesLost: n` when a cover picture was not kept.

### Safety promises (each has a test)

1. Never writes over a file: not an input, not an earlier output.
2. A run that is stopped, or fails, leaves no part file and no new empty folder.
3. An output is checked (readable, length within 1 second or 2 percent of the
   source) before it takes its final name, or it is removed and the file fails
   with `short-output`.
4. The output folder cannot be inside the thing being read in a way that makes
   the run read its own output: a destination under an input folder is skipped
   from the scan.
5. Symbolic links are not followed. Names are never rewritten except the
   extension and a clash number.
6. Non-audio files are passed over and listed, never silently ignored.

## 2. The command line

```
justmp3 <files or folders>... [--to mp3|m4a|flac|wav|ogg] [--quality voice|music|best] [--bitrate Nk]
        [--beside] [--loose folder|beside] [--existing reuse|new] [--again] [-o folder] [--dry-run] [--json] [--progress] [--quiet]
justmp3 --help | --version | --describe
```

`--help`, `--version` and `--describe` answer first and do no work, with any
other argument present. No prompt, ever. Stdin is not read.

### JSON lines (stdout, with `--json`)

Result for one file written (or, with `--dry-run`, that would be):

```json
{"type":"result","ok":true,"input":"/abs/a.amr","output":"/abs/Recordings (mp3)/a.mp3","bytes":48211,
 "format":"mp3","quality":"voice","codec":"libmp3lame","bitrateKbps":64,"channels":1,"sampleRate":16000,
 "durationSec":61.3,"sourceCodec":"amr_nb",
 "dates":{"modified":true,"created":"kept"},"tags":"none-in-source","dryRun":false}
```

A file left alone:

```json
{"type":"skip","ok":true,"input":"/abs/b.mp3","reason":"already-target","message":"Already an MP3, left as it is."}
```

`reason` is one of `already-target`, `output-exists`, `not-audio`. A file that
could not be converted is an `error` line with `input`:

```json
{"type":"error","ok":false,"input":"/abs/c.wma","code":"protected","message":"c.wma is copy protected and cannot be read."}
```

`code` is one of `unreadable`, `no-sound`, `protected`, `unsupported-format`,
`encode-failed`, `short-output`, `write-failed`. Errors that are about the
whole run have no `input`: `usage`, `no-ffmpeg`, `not-found`, `unsafe-output`.

Every failure in reading or writing, in the window and on the command line, is
one plain sentence: the file or folder by name only (never the whole path), the
reason in words (no permission, the disk is full, that place is read only, the
name is too long, another program has it open, it went away), and the system's
code in brackets only for a cause with no words of its own. For example
`a.mp3 cannot be written: you do not have permission to write there`. A refused
read comes out as `unreadable`, a refused write as `write-failed`. The `input`
field of a line is the path as given.

Last line, always:

```json
{"type":"done","ok":true,"results":205,"skipped":16,"failed":3,"exit":3,
 "summary":"212 files: 205 converted, 4 already MP3, 3 could not be converted. 12 other files passed over.",
 "outputRoots":["/abs/Recordings (mp3)"],"dryRun":false}
```

With `--progress` stderr carries `{"type":"progress","stage":"convert","percent":42,"file":"a.amr","index":3,"total":212}`
lines. `--quiet`: nothing on stderr but errors.

### `--describe`

`ponderdev.cli-describe/1`. `accepts.extensions` lists every audio and video
extension read. `emits.extensions` is `[".mp3",".m4a",".flac",".wav",".ogg"]`.
`result.fields` lists the fields above. `needs`: `ffmpeg` (binary, bundled in the app).

### Exit codes

| Code | Means |
|---|---|
| 0 | Done. Includes everything skipped, and a dry run. |
| 1 | Failed: nothing usable was written and at least one file failed, or ffmpeg is missing. |
| 2 | Usage: a bad option, no input, an input that does not exist, an output folder that is a file. Nothing was started. |
| 3 | Partly done: some written, some failed. |
| 129, 130, 143 | Stopped by a signal. Part files removed. |

## Open

(Disagreements between engine and window go here, one line each.)
