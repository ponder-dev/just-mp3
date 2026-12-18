'use strict';

/*
 * Every open choice in one place. The rest of the code reads these and never
 * decides them itself; SWITCHES.md says what each one means, which side is the
 * default and why, how to flip it and which tests cover each side.
 *
 * This is a plain object on purpose: tests turn a switch over, run, and put it
 * back. Two of them also have a command line flag (looseFiles, existingFolder),
 * which wins over what is written here.
 */

module.exports = {
  // OGG needs libvorbis in the bundled ffmpeg. true: the fetch step refuses a
  // build without it, so every shipped build can write OGG. false: a build
  // without it is accepted and OGG is simply greyed out where it is missing.
  requireVorbis: true,

  // Where the results of loose files (not a dropped folder) go.
  // 'folder': a folder of their own, "<folder> (mp3)", beside them.
  // 'beside': each result next to its own file.
  looseFiles: 'folder',

  // When the new output folder is already there.
  // 'reuse': use it and skip what is finished, so a stopped run resumes.
  // 'new': make "<name> 2" (then 3, ...) and convert everything again.
  existingFolder: 'reuse',

  // A created date that cannot be put back (macOS can only move it earlier).
  // true: the done card says so. false: say nothing (the result still
  // carries created: 'not-kept' for anything reading the JSON).
  reportDatesNotKept: true,

  // The Voice preset: a phone call or dictation is one voice on one microphone.
  voice: { kbps: 64, mono: true },

  // The exit code of a run that wrote nothing because every file left to do is
  // one that cannot be read (a rerun of a folder with a known bad file). 1 is
  // the family rule: nothing usable was written and something failed. 0 would
  // call it done.
  exitWhenOnlyBrokenLeft: 1,
};
