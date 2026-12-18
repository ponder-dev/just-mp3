# Switches

Every open choice in Just MP3 is behind a switch, so the person who walks the
tool can turn a choice over without new code. The constants live in one place,
`src/switches.js`; the two with a command line flag take the flag over the
constant. Tests turn each switch over and put it back (`test/switches.test.cjs`,
run by `npm test`).

| # | Question | Default | Flip it |
|---|----------|---------|---------|
| 1 | OGG needs libvorbis in the bundled ffmpeg | require it | `requireVorbis` |
| 2 | Where do loose files' results go | their own folder | `--loose`, `looseFiles` |
| 3 | The output folder is already there | reuse it | `--existing`, `existingFolder` |
| 4 | A created date that cannot be put back | say so | `reportDatesNotKept` |
| 5 | The Voice preset | 64 kbps mono | `voice` |
| 6 | A rerun with only broken files left | exit 1 | `exitWhenOnlyBrokenLeft` |

None of these is a window setting. The window already carries the choices a
person makes per run (format, quality, new folder or beside, convert the ones
already in the target format); these are the choices a maintainer or a
scripter makes once.

## 1. OGG and libvorbis

**Question.** Should every shipped ffmpeg be able to write OGG?
**Options.** `requireVorbis: true`: `npm run fetch-ffmpeg` refuses a build with
no `--enable-libvorbis` in its configure line (the same check that refuses one
with no libmp3lame), so OGG works everywhere. `false`: such a build is
accepted and OGG is greyed out in the window and refused on the command line
where it is missing.
**Default and why.** Require it. OGG is in the list of formats, and a format
that is sometimes there is worse than one that always is. The shipped builds
all carry it (see below). With either side, a build that cannot write OGG
says so in one line: "This copy of ffmpeg cannot write OGG, so a.wav was not
converted." (window: the OGG button is disabled with the same reason).
**Flip.** `requireVorbis` in `src/switches.js`.
**Tests.** `requireVorbis on ...`, `requireVorbis off ...`, `a build that cannot
write OGG refuses it ...`, `the real build in use writes OGG ...`.

Builds checked for `--enable-libvorbis`:

- macOS arm64 and x64: found in the configure line of the builds the sibling
  tools bundle (same publishers, same fetch script).
- Windows x64 (BtbN GPL build): found in the same way.
- Linux x64 (johnvansickle static build): its published readme lists libvorbis.

The fetch step now checks it for every build it installs, so a publisher
dropping libvorbis stops the build instead of shipping without OGG.

## 2. Loose files

**Question.** Where do results go when the person gave files, not a folder?
**Options.** `folder`: a folder of their own beside them, named after the
folder they came from (`Calls (mp3)`), or after the file when there is only
one. `beside`: next to each file. A dropped folder always gets its own
`<folder> (mp3)` whichever side is chosen, and `-o` always wins.
**Default and why.** `folder`: the family rule, the result is never mixed in
with the originals.
**Flip.** `--loose beside` for one run; `looseFiles` in `src/switches.js` for
the default. `--beside` (everything next to its original) is the window's
"Beside each original" and is separate.
**Tests.** `looseFiles folder`, `looseFiles beside`, `the default itself can be
flipped`, and the flag test.

## 3. An output folder that is already there

**Question.** A second run, or a run that was stopped: use the folder again?
**Options.** `reuse`: use it and skip what is finished ("done before"), so a
stopped run resumes. `new`: take `<name> 2` (then 3...) and convert everything
again into it.
**Default and why.** `reuse`: nothing is ever replaced, and a stopped run
picks up where it stopped. A folder named with `-o` is the person's own choice
and is never renamed.
**Flip.** `--existing new`; `existingFolder` in `src/switches.js`. In the
window the constant applies, and with `new` the plan is made again after a
finished run, so it offers the next numbered folder.
**Tests.** `existingFolder reuse`, `existingFolder new`, `existingFolder
through the real engine`, and the flag test.

## 4. Created dates that cannot be put back

**Question.** macOS can only move a created date earlier (a copied file is
created now and modified long ago). Say so, or stay quiet?
**Options.** `true`: the done card and the command line say "Created dates
kept on some" or "cannot be kept on this system". `false`: nothing is said.
Each result's JSON still carries `dates.created` (`kept`, `not-kept`,
`unavailable`) either way.
**Default and why.** Say so: a promise to keep dates should say when it
could not.
**Flip.** `reportDatesNotKept` in `src/switches.js`.
**Tests.** `reportDatesNotKept on ...; off ...`.

## 5. The Voice preset

**Question.** How small is Voice?
**Default.** `voice: { kbps: 64, mono: true }`, kept as is: one voice on one
microphone, at the source rate (16 kHz or more). Nothing offers other sides in
the window; the constant is read by the plan, the help text and the window's
preset line.
**Flip.** `voice` in `src/switches.js`.
**Tests.** `the Voice preset is 64 kbps mono ...` (default and a flipped
constant).

## 6. A rerun with only broken files left

**Question.** A rerun of a folder where the only things left are files that
cannot be read: exit 1 or 0?
**Default and why.** 1, the family rule: nothing usable was written and
something failed. A rerun of a folder with a known bad file therefore never
exits 0. Anything written alongside a failure is still 3.
**Flip.** `exitWhenOnlyBrokenLeft` in `src/switches.js`; documented in the
`--help` exit codes. A constant only.
**Tests.** `exitWhenOnlyBrokenLeft ...` (both values) and the command line
rerun test (the default).

## Decided, not a switch

Beside mode and a name another source of the same format already holds
(`--to wav --beside` with `call 01.wav` and `call 01.m4a`): a file already in
the target format keeps its name and claims it, so the m4a is a clash and
becomes `call 01 2.wav`. A rerun adds nothing: a number that is already on
disk is "done before", as everywhere else. Test: `beside a clash with another
source ...` and, in plan.test.cjs, `a file already in the target format
claims its own name ...`.
