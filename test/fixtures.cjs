'use strict';

/* Small generated sound files for the tests. Nothing here touches a real folder. */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const engine = require('../src/engine.cjs');

function bins() { return engine.findBinaries({ dirs: [path.join(__dirname, '..', 'vendor', 'ffmpeg')], allowPath: true }); }

const made = [];
process.on('exit', () => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* gone */ } } });

function tmp(prefix) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `justmp3-${prefix}-`)));
  made.push(d);
  return d;
}

/** make(file, { seconds, hz, rate, channels, args:[...] }) writes a tone with ffmpeg. */
function tone(file, { seconds = 2, hz = 440, rate = 44100, channels = 1, args = [] } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const r = spawnSync(bins().ffmpeg, ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=f=${hz}:d=${seconds}:r=${rate}`, '-ac', String(channels), ...args, file], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`could not make ${file}: ${r.stderr}`);
  return file;
}

function dated(file, iso) { const t = new Date(iso); fs.utimesSync(file, t, t); return file; }

function probe(file) {
  const r = spawnSync(bins().ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { encoding: 'utf8' });
  return JSON.parse(r.stdout);
}

function walk(dir) {
  const out = [];
  for (const n of fs.readdirSync(dir)) {
    const p = path.join(dir, n);
    if (fs.statSync(p).isDirectory()) out.push(...walk(p)); else out.push(p);
  }
  return out.sort();
}

module.exports = { bins, tmp, tone, dated, probe, walk };
