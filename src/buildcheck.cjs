'use strict';

/*
 * What an ffmpeg build must be able to write for this tool to ship it, read
 * from its configure line. Used by scripts/kit/fetch-ffmpeg.mjs; kept here so a
 * test can run it without downloading anything.
 */

const defaults = require('./switches.js');

/** A sentence saying why the build is refused, or null when it is fine. */
function encoderProblem(config, tool, sw = defaults) {
  if (tool !== 'ffmpeg') return null;   // ffprobe never encodes
  if (!/--enable-libmp3lame\b/.test(config)) {
    return 'No libmp3lame in this build, so it cannot write MP3, which is what this tool is for.';
  }
  if (sw.requireVorbis && !/--enable-libvorbis\b/.test(config)) {
    return 'No libvorbis in this build, so it cannot write OGG. Every build this tool ships must be able to.';
  }
  return null;
}

module.exports = { encoderProblem };
