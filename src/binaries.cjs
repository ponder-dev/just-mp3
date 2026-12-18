'use strict';

/*
 * Finding the programs this app runs.
 *
 * Two kinds, and they are not treated the same.
 *
 * ffmpeg and ffprobe are required. The desktop app carries its own copies,
 * because someone downloading a free app should not then have to install a
 * video encoder. The command line does not carry them: anyone in a terminal
 * either has ffmpeg or can install it with one command, and a 300MB npm
 * package to spare them that would be rude. So: the bundled copy if there is
 * one, otherwise whatever is on PATH, one resolver with a flag for which of
 * the two behaviours the caller wants.
 *
 */

const fs = require('node:fs');
const path = require('node:path');

const plan = require('./plan.js');

const EXE = process.platform === 'win32' ? '.exe' : '';

function fromDir(dir, name) {
  if (!dir) return null;
  // Platform first: linux and mac both call themselves x64, so an arch alone
  // is not enough to tell a linux binary from a mac one sitting side by side.
  for (const candidate of [
    `${name}-${process.platform}-${process.arch}${EXE}`,
    `${name}-${process.arch}${EXE}`,
    `${name}${EXE}`,
  ]) {
    const full = path.join(dir, candidate);
    // Runnable, not only present: a copy unzipped by hand without its
    // execute bit would otherwise win over a good one on PATH and fail at spawn.
    try {
      if (!fs.statSync(full).isFile()) continue;
      if (process.platform !== 'win32') fs.accessSync(full, fs.constants.X_OK);
      return full;
    } catch (err) {
      // Not here or not runnable: try the next name.
    }
  }
  return null;
}

/*
 * PATH searched here rather than by asking `which`, because minimal Linux
 * images (debian-slim, many containers) do not have `which`, and a missing
 * finder read as a missing ffmpeg. `where` on Windows had the same weakness.
 */
function fromPath(name) {
  const dirs = String(process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const full = path.join(dir, name + EXE);
    try {
      if (!fs.statSync(full).isFile()) continue;
      if (process.platform !== 'win32') fs.accessSync(full, fs.constants.X_OK);
      return full;
    } catch (err) {
      // Not here, or here and not runnable: keep looking further down PATH.
    }
  }
  return null;
}

/**
 * A program this app cannot work without.
 *
 * @param name       'ffmpeg' or 'ffprobe'
 * @param dirs       vendor directories to try first, in order
 * @param allowPath  false for the packaged app, which must not depend on the
 *                   machine having its own ffmpeg
 */
function resolve(name, dirs = [], allowPath = true) {
  for (const dir of dirs) {
    const hit = fromDir(dir, name);
    if (hit) return hit;
  }
  if (allowPath) {
    const hit = fromPath(name);
    if (hit) return hit;
  }
  // The packaged app always carries its own copy, so the second message only
  // reaches a person whose installation has lost a file. It says what fixes
  // that, and only then what a developer in a checkout runs.
  const say = plan.words();
  throw new Error(allowPath
    ? [
      say.t('{name} not found, bundled or on PATH.', { name }),
      say.t('Install it with your package manager, for example:'),
      '  arch    sudo pacman -S ffmpeg',
      '  debian  sudo apt install ffmpeg',
      '  mac     brew install ffmpeg',
    ].join('\n')
    : [
      say.t("Just MP3's own copy of {name} is missing, so it cannot work on anything.", { name }),
      say.t('Installing Just MP3 again from ponderdev.com puts it back.'),
      say.t('(From a checkout of the source, npm run fetch-ffmpeg fetches it.)'),
    ].join('\n'));
}

module.exports = { resolve, fromDir, fromPath };
