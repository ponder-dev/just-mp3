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
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const plan = require('./plan.js');
const switches = plan.useSwitches(require('./switches.js'));
const binaries = require('./kit/binaries.cjs');
const { cutOff } = require('./kit/cut-off.cjs');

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

/* With a control, a Stop ends the program, and after one no other is started. */
function run(cmd, args, { timeout = PROBE_TIMEOUT_MS, ctl } = {}) {
  return new Promise((resolve) => {
    let out = ''; let err = '';
    let child;
    if (ctl && ctl.stopped) { resolve({ code: -1, out, err }); return; }
    try { child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { resolve({ code: -1, out, err: e.message }); return; }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch (e) { /* gone */ } }, timeout);
    if (ctl) ctl.children.add(child);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out, err: e.message }); });
    child.on('close', (code) => { clearTimeout(timer); if (ctl) ctl.children.delete(child); resolve({ code, out, err }); });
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
  // Every cover picture, the front first: M4A keeps their order and nothing that says which is which.
  const front = (s) => (/front/i.test(String((s.tags || {}).comment)) ? 0 : 1);
  const pics = data.streams.filter((s) => s.disposition && s.disposition.attached_pic).sort((a, b) => front(a) - front(b));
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
    channelLayout: audio.channel_layout && audio.channel_layout !== 'unknown' ? audio.channel_layout : null,
    sampleRate: Number(audio.sample_rate) || 0,
    bitRate: Number(audio.bit_rate) || Number(fmt.bit_rate) || 0,
    bitsPerSample: Number(audio.bits_per_raw_sample) || Number(audio.bits_per_sample) || 0,
    audioIndex: audio.index,
    tagsOnStream: streamCount > fmtCount,
    pictureIndexes: pics.map((s) => s.index),
    hasPicture: !!pics.length,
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
      // A file that stops part way would convert short and pass for whole.
      e.probe = cutOff(e.path) ? { ok: false, reason: 'unreadable', message: say().t('it is damaged: it stops part way') } : await probeOne(bins, e);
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
  const p = await doneCheck(bins, ctl).answered((done) => plan.buildPlan(entries, o, { exists: (f) => fs.existsSync(f), dirExists: (f) => fs.existsSync(f), done, caps }));
  nativePaths(p);
  p.missing = missing;
  p.caps = caps;
  return p;
}

/* --- length --------------------------------------------------------------- */

/* Raw AAC, and an MP3 with no index of its length, only guess it from the bit rate at the start. */
function lengthIsGuess(file, container) {
  if (container === 'aac') return true;
  if (container !== 'mp3') return false;
  const fd = fs.openSync(file, 'r');
  try {
    const b = Buffer.alloc(4096);
    fs.readSync(fd, b, 0, 10, 0);
    // An ID3v2 tag comes first where there is one; it says its own size, seven bits to a byte.
    const tag = b.toString('latin1', 0, 3) === 'ID3' ? 10 + b.readUInt8(6) * 2097152 + b.readUInt8(7) * 16384 + b.readUInt8(8) * 128 + b.readUInt8(9) : 0;
    const n = fs.readSync(fd, b, 0, b.length, tag);
    return !/Xing|Info|VBRI/.test(b.toString('latin1', 0, n));
  } finally { fs.closeSync(fd); }
}

/* The sound decoded from end to end and counted. */
const measureArgs = (file, audioIndex) => ['-v', 'error', '-nostdin', '-nostats', '-progress', 'pipe:1', '-i', file, '-map', `0:${audioIndex}`, '-af', 'asetpts=N/SR/TB', '-f', 'null', '-'];

/* --- done before --------------------------------------------------------- */

/* What can be read back from a finished file: its length, and everything the settings and the source's tags decide. */
async function header(bins, file, ctl) {
  const r = await run(bins.ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { ctl });
  let data;
  try { data = JSON.parse(r.out); } catch (e) { return null; }
  const a = (data.streams || []).find((s) => s.codec_type === 'audio');
  if (!a) return null;
  const tags = Object.entries({ ...(data.format || {}).tags, ...a.tags }).filter(([k]) => !/^(encoder|duration)$/i.test(k)).sort();
  // An AAC or FLAC bit rate follows the sound, so it says nothing about what was asked for.
  const rate = /^(mp3|vorbis)$/.test(a.codec_name) ? a.bit_rate : null;
  return {
    durationSec: Number(a.duration) || Number((data.format || {}).duration) || 0,
    made: JSON.stringify([a.codec_name, a.sample_rate, a.channels, a.bits_per_raw_sample, rate, data.streams.length, tags]),
  };
}

/*
 * Is the file there this source's result? It must have the source's date and length, and read
 * the same as a tenth of a second of this very conversion, made aside: format, rate, channels,
 * bit rate (for M4A, the mark argsFor writes) and tags.
 */
async function isDone(bins, file, entry, settings, format, atItsName, ctl) {
  let st;
  try { st = fs.statSync(file); } catch (e) { return false; }
  if (!st.size || Math.abs(st.mtimeMs - entry.mtimeMs) >= 2000) return false;
  const have = await header(bins, file, ctl);
  if (!have) return false;
  if (Math.abs(have.durationSec - entry.probe.durationSec) > 0.3) {
    // The source's header may only guess, so count its sound before calling the result another one.
    const r = await run(bins.ffmpeg, measureArgs(entry.path, entry.probe.audioIndex), { timeout: 600000, ctl });
    const real = Number((r.out.match(/^out_time_us=\d+$/gm) || ['=0']).pop().split('=')[1]) / 1e6;
    if (Math.abs(have.durationSec - real) > 0.3) return false;
  }
  const aside = fs.mkdtempSync(path.join(os.tmpdir(), 'justmp3-'));
  try {
    const trial = path.join(aside, `trial.${plan.FORMATS[format].ext}`);
    const item = { input: entry.path, format, settings };
    for (const pictures of picturesToTry(entry.probe, format)) {
      const args = argsFor(item, entry.probe, pictures);
      if ((await run(bins.ffmpeg, [...args, '-t', '0.1', trial], { ctl })).code === 0) break;
      fs.rmSync(trial, { force: true });
    }
    const would = await header(bins, trial, ctl);
    if (!would) return false;
    // An M4A made before the mark was written says nothing about its bit rate. Under the result's own name that is
    // not held against it; anywhere else it may be a file of the person's own.
    const unmarked = atItsName && have.made.includes('"SoundHandler"');
    return (unmarked ? would.made.replace(/"SoundHandler \d+k"/, '"SoundHandler"') : would.made) === have.made;
  } finally {
    fs.rmSync(aside, { recursive: true, force: true });
  }
}

/*
 * The planner asks done() as it goes and cannot wait. A question not answered yet is "no" for
 * now; it is worked out aside, a few at a time, and the plan made again until none is left.
 * Answers are kept, since the window plans again on every change.
 */
function doneCheck(bins, ctl) {
  const known = new Map();
  const asked = new Map();
  const waiting = [];
  let working = 0;
  const next = () => { while (working < PROBE_PARALLEL && waiting.length) { working++; waiting.shift()(); } };
  const inTurn = (job) => new Promise((resolve, reject) => {
    waiting.push(() => job().then(resolve, reject).finally(() => { working--; next(); }));
    next();
  });
  let now = ctl;   // whose Stop the questions being asked answer to
  const done = (file, entry, settings, n) => {
    let st;
    try { st = fs.statSync(file); } catch (e) { return false; }
    const format = path.extname(file).slice(1).toLowerCase();
    const key = JSON.stringify([file, st.size, st.mtimeMs, entry.path, settings, !!n]);
    if (known.has(key)) return known.get(key);
    const by = now;
    const stopped = () => !!(by && by.stopped);
    // What a stopped or failed check says is not an answer, so it is not kept.
    if (!asked.has(key)) asked.set(key, inTurn(async () => !stopped() && isDone(bins, file, entry, settings, format, !!n, by)).then((v) => { if (!stopped()) known.set(key, v); }).finally(() => asked.delete(key)));
    return false;
  };
  done.answered = async (make, by = ctl) => {
    for (;;) {
      now = by;
      const made = make(done);
      now = ctl;
      if (!asked.size || (by && by.stopped)) return made;
      await Promise.all(asked.values());
    }
  };
  return done;
}

/* --- converting ---------------------------------------------------------- */

/*
 * Mixing down can lose the sound: two sides that cancel out, or a channel with no label that the
 * mix leaves out. When the mix is far quieter than the loudest channel, that channel's number.
 */
async function channelToUse(bins, item, probe, ctl) {
  const to = item.settings.channels;
  // A labelled surround recording is mixed as its labels say.
  if (to > 2 || probe.channels <= to || (probe.channels > 2 && probe.channelLayout)) return null;
  const stats = 'astats=measure_overall=none:measure_perchannel=RMS_level';
  const r = await ffmpegRun(bins, ['-hide_banner', '-nostdin', '-nostats', '-i', item.input, '-filter_complex',
    `[0:${probe.audioIndex}]asplit[a][b];[a]${stats}[x];[b]aformat=channel_layouts=${to === 1 ? 'mono' : 'stereo'},${stats}[y]`,
    '-map', '[x]', '-f', 'null', '-', '-map', '[y]', '-f', 'null', '-'], ctl, 0, () => {});
  const levels = {};
  let filter;
  for (const [, id, level] of r.stderr.matchAll(/Parsed_astats_(\d+) .*?RMS level dB: (\S+)/g)) {
    filter = levels[id] || (levels[id] = []);
    filter.push(level === '-inf' ? -Infinity : Number(level));
  }
  const [source, mix] = Object.values(levels).sort((a, b) => b.length - a.length);
  if (!mix) return null;
  const top = Math.max(...source);
  // 12 dB: sound on one side only mixes 6 dB down, and that is left as it is.
  return Math.max(...mix) < top - 12 ? source.indexOf(top) : null;
}

/* The cover pictures to ask for: all of them, else the first, else none. A format that holds none gets none. */
function picturesToTry(probe, format) {
  const all = plan.FORMATS[format].picture ? probe.pictureIndexes || [] : [];
  return [all, ...(all.length > 1 ? [all.slice(0, 1)] : []), ...(all.length ? [[]] : [])];
}

/* Tags another container names differently, so they are not lost on the way. */
function renamed(tags, format) {
  const add = [];
  const year = tags.year || tags['wm/year'] || tags.tyer;
  if (year && !tags.date) add.push('-metadata', `date=${year}`);
  const lyrics = Object.keys(tags).filter((k) => /^lyrics-/.test(k)).map((k) => tags[k]);
  if (format === 'm4a' && lyrics.length && !tags.lyrics) add.push('-metadata', `lyrics=${lyrics.join('\n\n')}`);
  // A field recorder's WAV says the time of day here and the day under `date`; M4A would take the time as today's.
  if (format === 'm4a' && /^\d\d\D\d\d\D\d\d$/.test(tags.creation_time || '')) {
    const day = /^(\d{4})\D(\d\d)\D(\d\d)$/.exec(tags.date || '');
    add.push('-metadata', `creation_time=${day ? `${day[1]}-${day[2]}-${day[3]}T${tags.creation_time.replace(/\D/g, ':')}` : ''}`);
  }
  return add;
}

function argsFor(item, probe, pictures) {
  const fmt = plan.FORMATS[item.format];
  const s = item.settings;
  const a = ['-hide_banner', '-nostdin', '-v', 'error', '-nostats', '-progress', 'pipe:1', '-i', item.input,
    '-map', `0:${probe.audioIndex != null ? probe.audioIndex : 'a:0'}`];
  if (item.channel != null) a.push('-af', s.channels === 1 ? `pan=mono|c0=c${item.channel}` : `pan=stereo|c0=c${item.channel}|c1=c${item.channel}`);
  for (const i of pictures) a.push('-map', `0:${i}`);
  if (pictures.length) a.push('-c:v', 'copy', '-disposition:v', 'attached_pic');
  a.push('-map_metadata', probe.tagsOnStream ? `0:s:${probe.audioIndex != null ? probe.audioIndex : 0}` : '0', '-map_chapters', '-1', '-c:a', s.codec);
  if (s.bitrateKbps) a.push('-b:a', `${s.bitrateKbps}k`);
  a.push(...renamed(probe.tags || {}, item.format), '-ac', String(s.channels), '-ar', String(s.sampleRate));
  if (item.format === 'mp3') a.push('-id3v2_version', '3', '-write_id3v1', '1');
  // M4A does not say what bit rate was asked for, so the track's name does.
  if (item.format === 'm4a') a.push('-movflags', '+faststart', '-metadata:s:a:0', `handler_name=SoundHandler ${s.bitrateKbps}k`);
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
  if (ctl.stopped) return Promise.resolve({ code: -1, stderr: '', seconds: 0 });
  return new Promise((resolve) => {
    let stderr = '';
    let buf = '';
    let reached = 0;
    const child = spawn(bins.ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    ctl.children.add(child);
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        // out_time_us is microseconds (out_time_ms is the same number, misnamed).
        const m = /^out_time_us=(\d+)/.exec(line);
        if (m) reached = Number(m[1]) / 1e6;
        if (m && durationSec > 0) onPercent(Math.min(99, (Number(m[1]) / 1e6 / durationSec) * 100));
      }
    });
    child.stderr.on('data', (d) => { stderr += d; if (stderr.length > 8000) stderr = stderr.slice(-8000); });
    child.on('error', (e) => { ctl.children.delete(child); resolve({ code: -1, stderr: e.message }); });
    child.on('close', (code, signal) => { ctl.children.delete(child); resolve({ code: signal ? -1 : code, stderr, signal, seconds: reached }); });
  });
}

/* --- dates --------------------------------------------------------------- */

function seconds(ms) { return ms / 1000; }

function setCreatedWindows(file, ms) {
  const ps = '$p=$env:JM_FILE; (Get-Item -LiteralPath $p).CreationTime=[DateTimeOffset]::FromUnixTimeMilliseconds([int64]$env:JM_MS).LocalDateTime';
  spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { env: { ...process.env, JM_FILE: file, JM_MS: String(Math.round(ms)) }, windowsHide: true, timeout: 15000 });
}

/**
 * Put the original's dates on the result. Modified everywhere. Created where
 * the system allows: macOS (pulling the birth time back by setting an earlier
 * modified time first; no helper program) and Windows (PowerShell).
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
  dates.created = close() ? 'kept' : 'not-kept';
  return dates;
}

/* --- one file ------------------------------------------------------------ */

/* What containers and encoders write about themselves, which is not anybody's tag. */
const TECHNICAL = /^(encoder|major_brand|minor_version|compatible_brands|handler_name|vendor_id|creation_time|duration|gapless_playback|time_reference|coding_history|umid|encodingsettings|deviceconformancetemplate|isvbr)$|^(itun|com\.|_statistics|number_of_|bps|wmfsdk|wm\/(?!year$))/;

/* The private details a result carries. */
function keptDetails(tags) {
  const keys = Object.keys(tags || {});
  return [['location', /location/], ['title', /^title(-|$)/], ['comment', /^(comment|description)(-|$)/]]
    .filter(([, is]) => keys.some((k) => is.test(k))).map(([name]) => name);
}

/* The source's tags that are not in the result, under their own name or the one `renamed` gives them. */
function tagState(srcTags, outProbe) {
  const had = Object.keys(srcTags || {}).filter((k) => srcTags[k] && !TECHNICAL.test(k) && !(k === 'language' && srcTags[k] === 'und'));
  const out = (outProbe && outProbe.tags) || {};
  const there = (k) => out[k] || (/^(year|wm\/year|tyer)$/.test(k) && out.date) || (/^lyrics-/.test(k) && out.lyrics);
  const lost = had.filter((k) => !there(k)).sort();
  if (lost.length) return { tags: 'partly', tagsLost: lost };
  return { tags: had.length ? 'kept' : 'none-in-source' };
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
  const [first, ...others] = picturesToTry(probe, item.format);
  let pictures = first;

  const channel = await channelToUse(bins, item, probe, ctl);

  const attempt = async (pic) => {
    pictures = pic;
    try { fs.rmSync(tmp, { force: true }); } catch (e) { /* none */ }
    return ffmpegRun(bins, [...argsFor({ ...item, channel }, probe, pic), tmp], ctl, probe.durationSec, onPercent);
  };

  let r = await attempt(first);
  // A cover picture some muxer will not take must not cost the sound.
  for (const fewer of others) if (r.code !== 0 && !ctl.stopped) r = await attempt(fewer);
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
  let want = probe.durationSec;
  const got = check.ok ? check.durationSec : 0;
  const wrong = () => want > 0 && Math.abs(got - want) > Math.max(1, want * 0.02);
  if (check.ok && wrong() && lengthIsGuess(item.input, probe.container)) want = (await ffmpegRun(bins, measureArgs(item.input, probe.audioIndex), ctl, 0, () => {})).seconds;
  // A count that a Stop cut short says nothing about the result.
  if (ctl.stopped) { try { fs.rmSync(tmp, { force: true }); } catch (e) { /* none */ } throw fail('stopped', 'stopped'); }
  if (!check.ok || wrong()) {
    try { fs.rmSync(tmp, { force: true }); } catch (e) { /* none */ }
    throw fail('short-output', say().t('{name} came out the wrong length, so the result was thrown away.', { name: entry.name }));
  }

  // A file that took the name while this one was being made keeps it; this result takes the next number.
  let kept = out;
  for (let n = 2; ; n++) {
    try { finalise(tmp, kept); break; } catch (err) {
      if (err.code !== 'output-exists') {
        try { fs.rmSync(tmp, { force: true }); } catch (e) { /* none */ }
        throw unwritable(err);
      }
      kept = path.normalize(plan.numbered(out, n));
    }
  }
  const dates = restoreDates(kept, entry);
  const bytes = fs.statSync(kept).size;
  const picturesLost = (probe.pictureIndexes || []).length - pictures.length;
  // What was written, read back: the stream's rate, else the file's, else what was asked for.
  const written = check.bitRate > 0 ? Math.round(check.bitRate / 1000) : item.settings.bitrateKbps;
  const details = keptDetails(check.tags);
  return {
    type: 'result', ok: true, input: item.input, output: kept, bytes,
    format: item.format, quality: item.quality, codec: item.settings.codec,
    bitrateKbps: item.settings.lossless ? null : written, channels: item.settings.channels, sampleRate: item.settings.sampleRate,
    durationSec: got || want, sourceCodec: probe.codec,
    dates, ...tagState(probe.tags, check), ...(picturesLost > 0 ? { picturesLost } : {}),
    ...(details.length ? { kept: details, notes: [plan.keptNote(details)] } : {}), dryRun: false,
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
  const keptNames = new Set();
  const tagsLost = new Set();
  let picturesLost = 0;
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
      const there = fs.existsSync(item.output) && await isDone(bins, item.output, entry, item.settings, item.format, true, ctl);
      if (ctl.stopped) break;
      if (there) {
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
      for (const name of result.kept || []) keptNames.add(name);
      delete result.kept;
      for (const name of result.tagsLost || []) tagsLost.add(name);
      picturesLost += result.picturesLost || 0;
      outputDirs.add(path.dirname(item.output));
      onEvent({ type: 'file-done', index: item.index, input: item.input, output: result.output, bytes: result.bytes, result });
    } catch (err) {
      if (err.code === 'stopped') break;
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
  summary.keptNote = plan.keptNote([...keptNames]);
  summary.lostNotes = plan.lostNotes(thePlan.options.to, [...tagsLost].sort(), picturesLost);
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
  findBinaries, capabilities, doneCheck, exitFor, datesNote, makeControl, scan, inspect, prepare, convert, restoreDates, probeOne, whyUnreadable, whyUnwritable, codeFromFfmpeg, parseProbe, argsFor,
};
