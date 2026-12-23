'use strict';

/*
 * The work: walk what was given, ask ffprobe what each sound file is, run
 * ffmpeg, check what came out, and put the dates back. Every decision about
 * names and skipping is in plan.js; this only carries them out. No Electron.
 *
 * Nothing here ever replaces a file. Output is written under a temporary name
 * in its final folder and takes its real name only when ffmpeg has finished
 * and the result has been read back and found to be the right length.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const plan = require('./plan.js');
const switches = plan.useSwitches(require('./switches.js'));
const binaries = require('./kit/binaries.cjs');

const PROBE_TIMEOUT_MS = 30000;
const PROBE_PARALLEL = 4;

// What this file says to a person goes through plan's words (plan.useWords):
// English for the command line, the window's language once main hands its
// words over. ffmpeg's and ffprobe's own lines are passed on as they wrote them.
const say = () => plan.words();

function fail(code, message) { return Object.assign(new Error(message), { code }); }

/* --- why a file or folder could not be read or written ------------------- */

/** Why something could not be opened for reading, in words, with no path in it. */
function whyUnreadable(err) {
  const code = err && err.code;
  if (code === 'EACCES' || code === 'EPERM') return say().t('you do not have permission to read it');
  if (code === 'EBUSY' || code === 'ETXTBSY') return say().t('another program has it open');
  if (code === 'ENOENT') return say().t('it went away while it was being read');
  if (code === 'ENOTDIR') return say().t('something that is not a folder is in the way');
  if (code === 'EISDIR') return say().t('it is a folder, not a file');
  if (code === 'EIO') return say().t('the disk could not be read');
  if (code === 'ENAMETOOLONG') return say().t('the name is too long for this disk');
  return code ? say().t('it could not be opened ({code})', { code }) : say().t('it could not be opened');
}

/** Why something could not be written, in words, with no path in it. */
function whyUnwritable(err) {
  const code = err && err.code;
  if (code === 'EACCES' || code === 'EPERM') return say().t('you do not have permission to write there');
  if (code === 'ENOSPC') return say().t('the disk is full');
  if (code === 'EDQUOT') return say().t('the disk space you are allowed is used up');
  if (code === 'EROFS') return say().t('that place is read only');
  if (code === 'ENOTDIR') return say().t('something that is not a folder is in the way');
  if (code === 'EBUSY' || code === 'ETXTBSY') return say().t('another program has it open');
  if (code === 'ENAMETOOLONG') return say().t('the name is too long for this disk');
  if (code === 'EEXIST') return say().t('a file is in the way');
  if (code === 'ENOENT') return say().t('the folder went away while it was being written');
  return code ? say().t('it could not be written ({code})', { code }) : say().t('it could not be written');
}

/** A write failure from ffmpeg's own words, as a Node-style code, when it says one. */
function codeFromFfmpeg(text) {
  const t = String(text || '');
  if (/permission denied|access is denied/i.test(t)) return 'EACCES';
  if (/no space left|not enough space|disk full/i.test(t)) return 'ENOSPC';
  if (/read-only file system/i.test(t)) return 'EROFS';
  if (/file name too long|filename or extension is too long/i.test(t)) return 'ENAMETOOLONG';
  if (/being used by another process|resource busy|text file busy/i.test(t)) return 'EBUSY';
  if (/not a directory/i.test(t)) return 'ENOTDIR';
  if (/disk quota exceeded/i.test(t)) return 'EDQUOT';
  return null;
}

/** Why a read failure from ffmpeg or ffprobe was one, as a code, when it says so. */
function readCodeFromFfmpeg(text) {
  const t = String(text || '');
  if (/permission denied|access is denied/i.test(t)) return 'EACCES';
  if (/being used by another process|resource busy|text file busy/i.test(t)) return 'EBUSY';
  if (/no such file|cannot find the (file|path)/i.test(t)) return 'ENOENT';
  if (/input\/output error/i.test(t)) return 'EIO';
  return null;
}

/* --- finding ffmpeg ------------------------------------------------------ */

// The kit's lookup: the Tool Belt's shared copy, the packaged app's own, then a checkout's vendor/.
// allowPath is for the command line; the packaged app never uses whatever is on the machine.
const ROOT = path.join(__dirname, '..');
function findBinaries({ allowPath = true } = {}) {
  const missing = (name) => [
    say().t("Just MP3's own copy of {name} is missing, so it cannot work on anything.", { name }),
    say().t('Installing Just MP3 again from ponderdev.com puts it back.'),
    say().t('(From a checkout of the source, npm run fetch-ffmpeg fetches it.)'),
  ].join('\n');
  const one = (name) => binaries.binary(name, { root: ROOT, allowPath, missing });
  try {
    return { ffmpeg: one('ffmpeg'), ffprobe: one('ffprobe') };
  } catch (err) {
    throw fail('no-ffmpeg', err.message);
  }
}

function run(cmd, args, { timeout = PROBE_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let out = ''; let err = '';
    let child;
    try { child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { resolve({ code: -1, out, err: e.message }); return; }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch (e) { /* gone */ } }, timeout);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out, err: e.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

const ENCODER_FOR = { mp3: 'libmp3lame', m4a: 'aac', flac: 'flac', wav: 'pcm_s16le', ogg: 'libvorbis' };

/** Which output formats this ffmpeg can write. */
async function capabilities(bins) {
  const r = await run(bins.ffmpeg, ['-hide_banner', '-encoders']);
  const names = new Set();
  for (const line of r.out.split('\n')) {
    const m = /^\s*[A-Z.]{6}\s+(\S+)/.exec(line);
    if (m) names.add(m[1]);
  }
  const caps = { notes: [] };
  for (const [fmt, enc] of Object.entries(ENCODER_FOR)) {
    caps[fmt] = names.has(enc);
    if (!caps[fmt]) caps.notes.push(say().t('This ffmpeg has no {encoder}, so it cannot write {format}.', { encoder: enc, format: plan.FORMATS[fmt].label }));
  }
  return caps;
}

/* --- control ------------------------------------------------------------- */

function makeControl() {
  const ctl = {
    stopped: false,
    children: new Set(),
    stop() {
      ctl.stopped = true;
      for (const c of ctl.children) { try { c.kill('SIGKILL'); } catch (e) { /* gone */ } }
    },
  };
  return ctl;
}

/* --- scanning ------------------------------------------------------------ */

/** The last part of a path, which is all a person is told: not the whole path. */
function nameOf(p) { return path.basename(String(p).replace(/[\\/]+$/, '')) || String(p); }

function entryFor(abs, root, rootKind, rel, st) {
  const name = path.basename(abs);
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  return {
    path: abs, root, rel: rel.split(path.sep).join('/'), rootKind, name,
    stem: dot > 0 ? name.slice(0, dot) : name, ext,
    size: st.size, mtimeMs: st.mtimeMs,
    birthMs: st.birthtimeMs && st.birthtimeMs > 0 ? st.birthtimeMs : null,
    kind: plan.classifyName(name),
  };
}

/**
 * Files and folders in. Symbolic links are listed as passed over and never
 * followed. `exclude` is a list of folders to leave out (an output folder
 * that sits inside an input must not be read back as input).
 */
async function scan(inputs, { ctl, exclude = [] } = {}) {
  const entries = [];
  const missing = [];
  const seen = new Set();
  const skip = new Set(exclude.map((p) => path.resolve(p).toLowerCase()));

  const add = (e) => { const k = e.path.toLowerCase(); if (!seen.has(k)) { seen.add(k); entries.push(e); } };

  for (const input of inputs) {
    if (ctl && ctl.stopped) break;
    const abs = path.resolve(input);
    let st;
    try { st = fs.lstatSync(abs); } catch (err) {
      missing.push({ input, top: true, message: err.code && err.code !== 'ENOENT' && err.code !== 'ENOTDIR'
        ? say().t('{name} cannot be read: {reason}', { name: nameOf(input), reason: whyUnreadable(err) })
        : say().t('{input} was not found.', { input: nameOf(input) }) });
      continue;
    }
    if (st.isSymbolicLink()) {
      const e = entryFor(abs, abs, 'file', path.basename(abs), st);
      e.kind = 'other';
      add(e);
      continue;
    }
    if (st.isFile()) { add(entryFor(abs, abs, 'file', path.basename(abs), st)); continue; }
    if (!st.isDirectory()) { missing.push({ input, top: true, message: say().t('{input} is not a file or a folder.', { input: nameOf(input) }) }); continue; }

    const stack = [abs];
    while (stack.length) {
      if (ctl && ctl.stopped) break;
      const dir = stack.pop();
      let names;
      try { names = fs.readdirSync(dir).sort(); } catch (err) {
        missing.push({ input: dir, message: say().t('{name} cannot be read: {reason}', { name: nameOf(dir), reason: whyUnreadable(err) }) });
        continue;
      }
      for (const name of names) {
        const full = path.join(dir, name);
        if (skip.has(full.toLowerCase())) continue;
        let s;
        try { s = fs.lstatSync(full); } catch (err) { continue; }
        if (s.isSymbolicLink()) {
          const e = entryFor(full, abs, 'folder', path.relative(abs, full), s);
          e.kind = 'other'; add(e); continue;
        }
        if (s.isDirectory()) { stack.push(full); continue; }
        if (s.isFile()) add(entryFor(full, abs, 'folder', path.relative(abs, full), s));
      }
    }
  }
  return { entries, missing };
}

/* --- probing ------------------------------------------------------------- */

function parseProbe(json, stderr, entry) {
  let data;
  try { data = JSON.parse(json); } catch (e) { data = null; }
  if (!data || !Array.isArray(data.streams)) {
    const drm = /drm|protected|encrypted/i.test(stderr) || entry.ext === 'm4p';
    return drm
      ? { ok: false, reason: 'protected', message: 'copy protected' }
      : { ok: false, reason: 'unreadable', message: readCodeFromFfmpeg(stderr) ? whyUnreadable({ code: readCodeFromFfmpeg(stderr) }) : firstLine(stderr) };
  }
  const audio = data.streams.find((s) => s.codec_type === 'audio');
  if (!audio) {
    if (entry.ext === 'm4p') return { ok: false, reason: 'protected', message: 'copy protected' };
    return { ok: false, reason: 'no-sound', message: 'no sound' };
  }
  if (entry.ext === 'm4p' || /drmi|drms|enca/i.test(String(audio.codec_tag_string || ''))) {
    return { ok: false, reason: 'protected', message: 'copy protected' };
  }
  // A file that names a codec and has no rate or channels is not sound, whatever it is called.
  if (!(Number(audio.sample_rate) > 0) || !(Number(audio.channels) > 0)) {
    return { ok: false, reason: 'unreadable', message: say().t('it holds no readable sound') };
  }
  const pic = data.streams.find((s) => s.disposition && s.disposition.attached_pic);
  const fmt = data.format || {};
  const tags = {};
  // Ogg and Opus keep their tags on the stream, most others on the file. ffmpeg
  // copies one source whole, so the one with more in it is the one to copy.
  const fmtCount = Object.keys(fmt.tags || {}).length;
  const streamCount = Object.keys(audio.tags || {}).length;
  for (const src of [fmt.tags, audio.tags]) {
    if (!src) continue;
    for (const [k, v] of Object.entries(src)) if (!(k.toLowerCase() in tags)) tags[k.toLowerCase()] = String(v);
  }
  // The sound's own length where it has one: a video's picture can outrun its sound.
  const duration = Number(audio.duration) || Number(fmt.duration) || 0;
  return {
    ok: true,
    codec: audio.codec_name || null,
    container: fmt.format_name || null,
    durationSec: duration,
    channels: Number(audio.channels) || 0,
    sampleRate: Number(audio.sample_rate) || 0,
    bitRate: Number(audio.bit_rate) || Number(fmt.bit_rate) || 0,
    bitsPerSample: Number(audio.bits_per_raw_sample) || Number(audio.bits_per_sample) || 0,
    audioIndex: audio.index,
    tagsOnStream: streamCount > fmtCount,
    pictureIndex: pic ? pic.index : null,
    hasPicture: !!pic,
    hasVideo: data.streams.some((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic)),
    tags,
  };
}

function firstLine(text) {
  const l = String(text || '').split('\n').map((x) => x.trim()).filter(Boolean)[0] || '';
  // ffmpeg prefixes its own module and a memory address: [mp3 @ 0x1234] text.
  return l.replace(/\[[^\]]*@ 0x[0-9a-f]+\]\s*/gi, '').replace(/^.*?:\s/, '').slice(0, 160);
}

async function probeOne(bins, entry) {
  // Ask the system first, so a refusal comes back as a reason in words and not as ffprobe's line with a path in it.
  try { fs.closeSync(fs.openSync(entry.path, 'r')); } catch (err) {
    if (err.code === 'EISDIR') return { ok: false, reason: 'no-sound', message: 'no sound' };
    return { ok: false, reason: 'unreadable', message: whyUnreadable(err) };
  }
  const r = await run(bins.ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', entry.path]);
  return parseProbe(r.out, r.err, entry);
}

async function inspect(bins, entries, { ctl } = {}, onEvent = () => {}) {
  const todo = entries.filter((e) => e.kind !== 'other');
  let done = 0;
  let next = 0;
  async function worker() {
    while (next < todo.length) {
      if (ctl && ctl.stopped) return;
      const e = todo[next++];
      e.probe = await probeOne(bins, e);
      done++;
      onEvent({ type: 'inspect', done, total: todo.length });
    }
  }
  await Promise.all(Array.from({ length: Math.min(PROBE_PARALLEL, todo.length) }, worker));
  return entries;
}

/* --- planning ------------------------------------------------------------ */

// plan.js is shared with the window, so it builds paths with forward
// slashes. Give every output path back in the system's own form, so a
// Windows person sees C:\...\a.mp3. The window's main plans by its own
// route and calls this too.
function nativePaths(p) {
  for (const item of p.items) if (item.output) item.output = path.normalize(item.output);
  p.outputRoots = p.outputRoots.map((r) => path.normalize(r));
  return p;
}

async function prepare(bins, inputs, options, ctl, onEvent = () => {}) {
  const o = plan.normaliseOptions(options);
  const caps = await capabilities(bins);
  const exclude = o.output ? [o.output] : [];
  const { entries, missing } = await scan(inputs, { ctl, exclude });
  await inspect(bins, entries, { ctl }, onEvent);
  const p = plan.buildPlan(entries, o, { exists: (f) => fs.existsSync(f), dirExists: (f) => fs.existsSync(f), caps });
  nativePaths(p);
  p.missing = missing;
  p.caps = caps;
  return p;
}

/* --- converting ---------------------------------------------------------- */

function argsFor(item, probe, withPicture) {
  const fmt = plan.FORMATS[item.format];
  const s = item.settings;
  const a = ['-hide_banner', '-nostdin', '-v', 'error', '-nostats', '-progress', 'pipe:1', '-i', item.input,
    '-map', `0:${probe.audioIndex != null ? probe.audioIndex : 'a:0'}`];
  if (withPicture) a.push('-map', `0:${probe.pictureIndex}`, '-c:v', 'copy', '-disposition:v:0', 'attached_pic');
  a.push('-map_metadata', probe.tagsOnStream ? `0:s:${probe.audioIndex != null ? probe.audioIndex : 0}` : '0', '-map_chapters', '-1', '-c:a', s.codec);
  if (s.bitrateKbps) a.push('-b:a', `${s.bitrateKbps}k`);
  a.push('-ac', String(s.channels), '-ar', String(s.sampleRate));
  if (item.format === 'mp3') a.push('-id3v2_version', '3', '-write_id3v1', '1');
  if (item.format === 'm4a') a.push('-movflags', '+faststart');
  a.push('-f', fmt.container);
  return a;
}

function ensureDir(dir, made) {
  const missing = [];
  let d = dir;
  while (!fs.existsSync(d)) { missing.push(d); const up = path.dirname(d); if (up === d) break; d = up; }
  if (missing.length) {
    fs.mkdirSync(dir, { recursive: true });
    for (const m of missing.reverse()) made.push(m);
  }
}

function tidyDirs(made) {
  for (const d of made.slice().reverse()) { try { fs.rmdirSync(d); } catch (e) { /* has something in it, or gone */ } }
}

/* Move a finished file to its name without ever replacing one. */
function finalise(tmp, out) {
  try {
    fs.linkSync(tmp, out);
    fs.unlinkSync(tmp);
    return;
  } catch (err) {
    if (err.code === 'EEXIST') throw fail('output-exists', say().t('{output} appeared while converting, so it was left alone.', { output: path.basename(out) }));
    // A drive with no hard links (FAT, exFAT, some network shares): check, then rename.
  }
  if (fs.existsSync(out)) throw fail('output-exists', say().t('{output} appeared while converting, so it was left alone.', { output: path.basename(out) }));
  fs.renameSync(tmp, out);
}

function ffmpegRun(bins, args, ctl, durationSec, onPercent) {
  return new Promise((resolve) => {
    let stderr = '';
    let buf = '';
    const child = spawn(bins.ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    ctl.children.add(child);
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        // out_time_us is microseconds (out_time_ms is the same number, misnamed).
        const m = /^out_time_us=(\d+)/.exec(line);
        if (m && durationSec > 0) onPercent(Math.min(99, (Number(m[1]) / 1e6 / durationSec) * 100));
      }
    });
    child.stderr.on('data', (d) => { stderr += d; if (stderr.length > 8000) stderr = stderr.slice(-8000); });
    child.on('error', (e) => { ctl.children.delete(child); resolve({ code: -1, stderr: e.message }); });
    child.on('close', (code, signal) => { ctl.children.delete(child); resolve({ code: signal ? -1 : code, stderr, signal }); });
  });
}

/* --- dates --------------------------------------------------------------- */

function seconds(ms) { return ms / 1000; }

function setCreatedWindows(file, ms) {
  const ps = '$p=$env:JM_FILE; (Get-Item -LiteralPath $p).CreationTime=[DateTimeOffset]::FromUnixTimeMilliseconds([int64]$env:JM_MS).LocalDateTime';
  spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { env: { ...process.env, JM_FILE: file, JM_MS: String(Math.round(ms)) }, windowsHide: true, timeout: 15000 });
}

function setCreatedMacSetFile(file, ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  const text = `${p(d.getMonth() + 1)}/${p(d.getDate())}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  spawnSync('SetFile', ['-d', text, file], { timeout: 15000 });
}

/**
 * Put the original's dates on the result. Modified everywhere. Created where
 * the system allows: macOS (pulling the birth time back by setting an earlier
 * modified time first, or SetFile if installed) and Windows (PowerShell).
 * Linux has no way to set it. Returns what happened, never throws.
 */
function restoreDates(file, entry) {
  const mtime = seconds(entry.mtimeMs);
  const dates = { modified: false, created: 'unavailable' };
  try {
    if (process.platform === 'darwin' && entry.birthMs != null && entry.birthMs < entry.mtimeMs) {
      fs.utimesSync(file, seconds(entry.birthMs), seconds(entry.birthMs));
    }
    fs.utimesSync(file, mtime, mtime);
    dates.modified = true;
  } catch (e) { return dates; }

  if (entry.birthMs == null || process.platform === 'linux') return dates;
  const close = () => { try { return Math.abs(fs.statSync(file).birthtimeMs - entry.birthMs) < 2000; } catch (e) { return false; } };
  if (close()) { dates.created = 'kept'; return dates; }
  if (process.platform === 'win32') setCreatedWindows(file, entry.birthMs);
  else if (process.platform === 'darwin') {
    setCreatedMacSetFile(file, entry.birthMs);
    try { fs.utimesSync(file, mtime, mtime); } catch (e) { /* keep going */ }
  }
  dates.created = close() ? 'kept' : 'not-kept';
  return dates;
}

/* --- one file ------------------------------------------------------------ */

function tagState(srcTags, outProbe) {
  const keys = ['title', 'artist', 'album', 'date', 'comment', 'genre', 'track'];
  const had = keys.filter((k) => srcTags && srcTags[k]);
  if (!had.length) return 'none-in-source';
  const out = (outProbe && outProbe.tags) || {};
  const kept = had.filter((k) => out[k]);
  return kept.length === had.length ? 'kept' : 'partly';
}

async function convertOne(bins, item, entry, ctl, onPercent, made) {
  const probe = entry.probe;
  const out = item.output;
  const dir = path.dirname(out);
  const outName = path.basename(out);
  const unwritable = (err) => fail('write-failed', say().t('{name} cannot be written: {reason}', { name: outName, reason: whyUnwritable(err) }));
  try { ensureDir(dir, made); } catch (err) { throw unwritable(err); }
  const tmp = path.join(dir, `.${outName}.part-${process.pid}`);
  // Make the part file first: a folder that will not take it says why here, in the system's own terms.
  try { fs.closeSync(fs.openSync(tmp, 'w')); fs.rmSync(tmp, { force: true }); } catch (err) { throw unwritable(err); }
  const fmt = plan.FORMATS[item.format];
  const withPicture = !!(probe.hasPicture && fmt.picture && probe.pictureIndex != null);

  const attempt = async (pic) => {
    try { fs.rmSync(tmp, { force: true }); } catch (e) { /* none */ }
    return ffmpegRun(bins, [...argsFor(item, probe, pic), tmp], ctl, probe.durationSec, onPercent);
  };

  let r = await attempt(withPicture);
  // A cover picture some muxer will not take must not cost the sound.
  if (r.code !== 0 && withPicture && !ctl.stopped) r = await attempt(false);
  if (ctl.stopped) { try { fs.rmSync(tmp, { force: true }); } catch (e) { /* none */ } throw fail('stopped', 'stopped'); }
  if (r.code !== 0) {
    try { fs.rmSync(tmp, { force: true }); } catch (e) { /* none */ }
    const wcode = codeFromFfmpeg(r.stderr);
    if (wcode) throw unwritable({ code: wcode });
    const rcode = readCodeFromFfmpeg(r.stderr);
    if (rcode) throw fail('unreadable', say().t('{name} cannot be read: {reason}', { name: entry.name, reason: whyUnreadable({ code: rcode }) }));
    throw fail('encode-failed', firstLine(r.stderr)
      ? say().t('{name} could not be converted: {reason}', { name: entry.name, reason: firstLine(r.stderr) })
      : say().t('{name} could not be converted.', { name: entry.name }));
  }

  // Read it back before it gets its name.
  const check = await probeOne(bins, { path: tmp, ext: fmt.ext });
  const want = probe.durationSec;
  const got = check.ok ? check.durationSec : 0;
  const tolerance = Math.max(1, want * 0.02);
  if (!check.ok || (want > 0 && Math.abs(got - want) > tolerance)) {
    try { fs.rmSync(tmp, { force: true }); } catch (e) { /* none */ }
    throw fail('short-output', say().t('{name} came out the wrong length, so the result was thrown away.', { name: entry.name }));
  }

  try { finalise(tmp, out); } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch (e) { /* none */ }
    throw err.code === 'output-exists' ? err : unwritable(err);
  }
  const dates = restoreDates(out, entry);
  const bytes = fs.statSync(out).size;
  // What was written, read back: the stream's rate, else the file's, else what was asked for.
  const written = check.bitRate > 0 ? Math.round(check.bitRate / 1000) : item.settings.bitrateKbps;
  return {
    type: 'result', ok: true, input: item.input, output: out, bytes,
    format: item.format, quality: item.quality, codec: item.settings.codec,
    bitrateKbps: item.settings.lossless ? null : written, channels: item.settings.channels, sampleRate: item.settings.sampleRate,
    durationSec: got || want, sourceCodec: probe.codec,
    dates, tags: tagState(probe.tags, check), dryRun: false,
  };
}

/**
 * Convert what the plan says to convert. Resolves with a summary; a file's own
 * failure is an event, not a rejection.
 */
async function convert(bins, thePlan, ctl, onEvent = () => {}) {
  const items = thePlan.items;
  const inputs = new Set(items.map((i) => path.resolve(i.input).toLowerCase()));
  const made = [];
  const summary = {
    ok: true, stopped: false, total: items.length, converted: 0, alreadyTarget: 0, outputExists: 0, passedOver: 0, failed: 0,
    bytesIn: 0, bytesOut: 0, outputRoots: thePlan.outputRoots.slice(), failures: [], datesNote: '', text: '', exit: 0,
  };
  const toConvert = items.filter((i) => i.action === 'convert');
  const totalDur = toConvert.reduce((s, i) => s + (i.durationSec || 0), 0);
  let doneDur = 0;
  let ordinal = 0;
  const createdKinds = new Set();
  const outputDirs = new Set();

  onEvent({ type: 'start', total: toConvert.length, totalDurationSec: totalDur });

  for (const item of items) {
    if (ctl.stopped) break;
    if (item.action === 'skip') {
      if (['already-target', 'output-exists', 'not-audio'].includes(item.reason)) {
        if (item.reason === 'already-target') summary.alreadyTarget++;
        else if (item.reason === 'output-exists') summary.outputExists++;
        else summary.passedOver++;
        onEvent({ type: 'file-skipped', index: item.index, input: item.input, reason: item.reason, message: item.message });
      } else {
        summary.failed++;
        summary.failures.push({ input: item.input, code: item.reason, message: item.message });
        onEvent({ type: 'file-failed', index: item.index, input: item.input, code: item.reason, message: item.message });
      }
      continue;
    }

    ordinal++;
    onEvent({ type: 'file-start', index: item.index, input: item.input, output: item.output, ordinal, total: toConvert.length });
    const entry = item.source;
    const base = path.basename(item.input);
    try {
      if (!entry) throw fail('unreadable', say().t('{name} is no longer in the plan.', { name: base }));
      // Two more refusals, checked at the moment of writing and not only at planning.
      if (inputs.has(path.resolve(item.output).toLowerCase())) throw fail('write-failed', say().t('{output} is one of the files being read, so it was left alone.', { output: path.basename(item.output) }));
      if (fs.existsSync(item.output)) {
        summary.outputExists++;
        onEvent({ type: 'file-skipped', index: item.index, input: item.input, reason: 'output-exists', message: say().t('{output} is already there, so {name} was not converted again.', { output: path.basename(item.output), name: base }) });
        continue;
      }
      const filePart = item.durationSec || 0;
      const result = await convertOne(bins, item, entry, ctl, (pct) => {
        const overall = totalDur > 0 ? ((doneDur + (pct / 100) * filePart) / totalDur) * 100 : (ordinal - 1 + pct / 100) / toConvert.length * 100;
        onEvent({ type: 'progress', index: item.index, filePercent: Math.round(pct), overallPercent: Math.min(99, Math.round(overall)) });
      }, made);
      doneDur += filePart;
      summary.converted++;
      summary.bytesIn += entry.size;
      summary.bytesOut += result.bytes;
      createdKinds.add(result.dates.created);
      outputDirs.add(path.dirname(item.output));
      onEvent({ type: 'file-done', index: item.index, input: item.input, output: item.output, bytes: result.bytes, result });
    } catch (err) {
      if (err.code === 'stopped') break;
      if (err.code === 'output-exists') {
        summary.outputExists++;
        onEvent({ type: 'file-skipped', index: item.index, input: item.input, reason: 'output-exists', message: err.message });
        continue;
      }
      summary.failed++;
      summary.failures.push({ input: item.input, code: err.code || 'encode-failed', message: err.message });
      onEvent({ type: 'file-failed', index: item.index, input: item.input, code: err.code || 'encode-failed', message: err.message });
    }
  }

  summary.stopped = ctl.stopped;
  tidyDirs(made);
  summary.outputRoots = summary.outputRoots.filter((d) => fs.existsSync(d));
  // Results written beside their originals have no folder of their own: name where they went.
  const besideDirs = new Set(items.filter((i) => i.beside && i.action === 'convert' && outputDirs.has(path.dirname(i.output))).map((i) => path.dirname(i.output)));
  for (const d of besideDirs) if (!summary.outputRoots.includes(d)) summary.outputRoots.push(d);
  summary.passedOver = summary.passedOver || 0;
  summary.datesNote = datesNote(createdKinds);
  summary.text = plan.summariseText({
    total: items.length, passedOver: summary.passedOver, converted: summary.converted,
    alreadyTarget: summary.alreadyTarget, outputExists: summary.outputExists, failed: summary.failed,
  }, thePlan.options.to, { done: true }).replace(/^/, summary.stopped ? `${say().t('Stopped.')} ` : '');
  summary.exit = exitFor(summary);
  summary.ok = summary.exit === 0 || summary.exit === 3;
  onEvent({ type: 'done', summary });
  return summary;
}

/*
 * The exit code of a run: 0 clean, 3 partly done, and, when nothing was
 * written and something failed (a rerun with only the known bad files left),
 * what switches.exitWhenOnlyBrokenLeft says (1, the family rule).
 */
function exitFor(summary) {
  if (!summary.failed) return 0;
  return summary.converted > 0 ? 3 : switches.exitWhenOnlyBrokenLeft;
}

function datesNote(kinds) {
  if (!kinds.size) return '';
  if (!switches.reportDatesNotKept && (kinds.has('not-kept') || kinds.has('unavailable'))) return '';
  if (kinds.has('not-kept') || kinds.has('unavailable')) {
    return kinds.has('kept')
      ? say().t('Modified dates kept. Created dates kept on some.')
      : say().t('Modified dates kept. Created dates cannot be kept on this system.');
  }
  return say().t('Modified dates kept. Created dates kept.');
}

module.exports = {
  nativePaths,
  findBinaries, capabilities, exitFor, datesNote, makeControl, scan, inspect, prepare, convert, restoreDates, probeOne, whyUnreadable, whyUnwritable, codeFromFfmpeg, parseProbe, argsFor,
};
