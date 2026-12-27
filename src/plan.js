'use strict';

/*
 * Every decision Just MP3 makes, with no disk and no ffmpeg in it: which
 * files are audio, what each becomes, where it goes, what is skipped and why,
 * and the words of the summary. The window and the command line both call
 * this, so they cannot disagree.
 *
 * The one place the product name appears in code is NAME below.
 */

const NAME = { product: 'Just MP3', command: 'justmp3' };

/*
 * The sentences this file and the engine say to a person go through
 * planWords.t / planWords.tn, so the window can have them in its language.
 * Until someone hands over other words they are the English, filled in
 * exactly as a template string would be, which is what the command line
 * prints: it stays English on purpose (its output is read by scripts and
 * assistants), so it never calls useWords and its output does not change by a
 * byte. The main side calls useWords with its kit language, so what it sends
 * the window is translated.
 */
const englishFill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (m, k) => (vars && Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));
const english = {
  t: (source, vars) => englishFill(source, vars),   // strings: passes on
  tn: (n, one, other, vars = {}) => englishFill(n === 1 ? one : other, Object.assign({ n: String(n) }, vars)),
};
let planWords = english;

/*
 * The open choices (src/switches.js), handed over by whoever loads this file
 * (engine.cjs does, so the window, the command line and the tests all have
 * them). This file loads nothing itself, so it stays loadable anywhere; until the
 * switches are given it refuses to decide anything that depends on one.
 */
let given = null;
const switches = new Proxy({}, {
  get(_t, name) {
    if (!given) throw new Error('plan.useSwitches has not been given src/switches.js');
    return given[name];
  },
});
function useSwitches(s) { given = s; return s; }

/** Hand over the words to say things in: { t, tn, num }, as the kit gives them. */
function useWords(w) {
  planWords = w && typeof w.t === 'function' && typeof w.tn === 'function'
    ? { t: w.t, tn: w.tn, num: typeof w.num === 'function' ? w.num : null }
    : english;
  return planWords;
}

/** The words in use now, for the engine, which says things through the same hook. */
function words() {
  return planWords;
}

/** A count the way the words in use write numbers (the command line writes it plain). */
const count = (n) => (planWords.num ? planWords.num(n) : String(n));

/*
 * Output formats. `lossless` formats ignore the quality preset: it is about
 * bitrate and they have none. `encoders` is tried in order against what the
 * ffmpeg in use can actually do (see engine.capabilities).
 */
const FORMATS = {
  mp3: { ext: 'mp3', label: 'MP3', container: 'mp3', encoders: ['libmp3lame'], lossless: false, picture: true },
  m4a: { ext: 'm4a', label: 'M4A', container: 'ipod', encoders: ['aac'], lossless: false, picture: true },
  flac: { ext: 'flac', label: 'FLAC', container: 'flac', encoders: ['flac'], lossless: true, picture: true },
  wav: { ext: 'wav', label: 'WAV', container: 'wav', encoders: ['pcm_s16le'], lossless: true, picture: false },
  ogg: { ext: 'ogg', label: 'OGG', container: 'ogg', encoders: ['libvorbis'], lossless: false, picture: false },
};
const FORMAT_NAMES = Object.keys(FORMATS);

/*
 * What the three presets mean, in bitrate terms. Voice is small and mono,
 * because a phone call or a dictation has one speaker on one microphone and
 * stereo would only double the size. Music keeps the channels. Best is the
 * highest the format sensibly goes.
 */
const QUALITIES = {
  // Voice reads switches.voice each time it is asked (see voiceNow), so the switch can be turned over.
  voice: { label: 'Voice', get mono() { return switches.voice.mono; }, kbps: { get mp3() { return switches.voice.kbps; }, get m4a() { return switches.voice.kbps; }, get ogg() { return switches.voice.kbps; } }, get text() { return `${switches.voice.mono ? 'small and mono' : 'small'}, ${switches.voice.kbps} kbps`; } },
  music: { label: 'Music', mono: false, kbps: { mp3: 192, m4a: 160, ogg: 160 }, text: 'keeps stereo, about 160 to 192 kbps' },
  best: { label: 'Best', mono: false, kbps: { mp3: 320, m4a: 256, ogg: 256 }, text: 'keeps stereo, 256 to 320 kbps' },
};
const QUALITY_NAMES = Object.keys(QUALITIES);

const LOOSE = ['folder', 'beside'];
const EXISTING = ['reuse', 'new'];
// looseFiles and existingFolder default from src/switches.js.
const DEFAULTS = {
  to: 'mp3', quality: 'music', bitrate: null, beside: false, again: false, output: null,
  get looseFiles() { return switches.looseFiles; },
  get existingFolder() { return switches.existingFolder; },
};

/* Read as sound. 3ga and qcp are named in the brief; ffprobe has the last word. */
const AUDIO_EXT = new Set([
  'mp3', 'wav', 'wave', 'm4a', 'm4b', 'm4p', 'aac', 'amr', 'awb', 'wma', 'ogg', 'oga', 'opus', 'flac', 'aif', 'aiff', 'aifc',
  '3ga', 'qcp', 'caf', 'au', 'snd', 'ra', 'mka', 'mp2', 'ac3', 'dss', 'ds2', 'gsm', 'voc', 'webm', 'wv', 'ape', 'mpc', 'weba',
]);
/* Read for the sound inside. */
const VIDEO_EXT = new Set([
  'mp4', 'm4v', 'mov', 'avi', 'mkv', 'wmv', 'asf', 'flv', 'webm', '3gp', '3g2', 'mpg', 'mpeg', 'ts', 'mts', 'm2ts', 'vob', 'ogv', 'mxf',
]);
/* These are ambiguous by name (webm, ogg family), so they count as audio first and ffprobe sorts it out. */

function classifyExt(ext) {
  const e = String(ext || '').toLowerCase().replace(/^\./, '');
  if (AUDIO_EXT.has(e)) return 'audio';
  if (VIDEO_EXT.has(e)) return 'video';
  return 'other';
}

/*
 * By name: the extension decides, except for the files systems leave behind.
 * A Mac resource file (._song.wav) carries the name of the file it belongs to
 * and is not sound, so it is passed over rather than reported as unreadable.
 */
const LEFTOVERS = new Set(['.ds_store', 'thumbs.db', 'desktop.ini', '.localized']);
function classifyName(name) {
  const n = String(name || '');
  const lower = n.toLowerCase();
  if (n.startsWith('._') || LEFTOVERS.has(lower)) return 'other';
  const dot = n.lastIndexOf('.');
  return classifyExt(dot > 0 ? n.slice(dot + 1) : '');
}

function usage(message) {
  return Object.assign(new Error(message), { code: 'usage' });
}

/* A bitrate asked for by number, for the lossy formats, in kbps. It takes the place of the preset's own. */
const MIN_KBPS = 32;
const MAX_KBPS = 320;

/** "128k" or 128 as 128; nothing asked for as null; anything else is refused. */
function parseBitrate(value) {
  if (value === null || value === undefined || value === '') return null;
  const m = /^(\d+)k?$/i.exec(String(value));
  const kbps = m ? Number(m[1]) : 0;
  if (kbps < MIN_KBPS || kbps > MAX_KBPS) throw usage(`--bitrate ${value}: give a number from ${MIN_KBPS}k to ${MAX_KBPS}k, for example 128k.`);
  return kbps;
}

function normaliseOptions(input) {
  const o = { to: DEFAULTS.to, quality: DEFAULTS.quality, bitrate: DEFAULTS.bitrate, beside: false, again: false, output: null, looseFiles: DEFAULTS.looseFiles, existingFolder: DEFAULTS.existingFolder, ...(input || {}) };
  o.to = String(o.to).toLowerCase();
  if (o.to === 'oga') o.to = 'ogg';
  if (!FORMATS[o.to]) throw usage(`--to ${o.to}: pick one of ${FORMAT_NAMES.join(', ')}.`);
  o.quality = String(o.quality).toLowerCase();
  if (!QUALITIES[o.quality]) throw usage(`--quality ${o.quality}: pick one of ${QUALITY_NAMES.join(', ')}.`);
  o.bitrate = parseBitrate(o.bitrate);
  if (o.bitrate && FORMATS[o.to].lossless) throw usage(`--bitrate does not go with --to ${o.to}: ${FORMATS[o.to].label} keeps every bit of the sound, so there is no bitrate to choose.`);
  o.beside = !!o.beside;
  o.again = !!o.again;
  o.output = o.output ? String(o.output) : null;
  o.looseFiles = String(o.looseFiles || DEFAULTS.looseFiles).toLowerCase();
  if (!LOOSE.includes(o.looseFiles)) throw usage(`--loose ${o.looseFiles}: pick one of ${LOOSE.join(', ')}.`);
  o.existingFolder = String(o.existingFolder || DEFAULTS.existingFolder).toLowerCase();
  if (!EXISTING.includes(o.existingFolder)) throw usage(`--existing ${o.existingFolder}: pick one of ${EXISTING.join(', ')}.`);
  if (o.output && o.beside) throw usage('Use either --beside or -o, not both: one says "next to each original", the other "all into this folder".');
  return o;
}

/* --- rates and settings ------------------------------------------------- */

const LOSSY_RATES = [16000, 22050, 24000, 32000, 44100, 48000];

/*
 * Never upsample past what a player expects, and never leave the old 8 kHz
 * phone rates in an MP3: MPEG 2.5 files (8, 11.025, 12 kHz) are the ones that
 * fail to play on car stereos and some phones. So a lossy file is at least
 * 16 kHz, at most 48 kHz, and on one of the standard rates. Lossless output
 * keeps the source's rate exactly.
 */
function chooseRate(format, sourceRate) {
  const src = Number(sourceRate) || 44100;
  if (FORMATS[format].lossless) return src;
  if (src <= LOSSY_RATES[0]) return LOSSY_RATES[0];
  if (src >= LOSSY_RATES[LOSSY_RATES.length - 1]) return LOSSY_RATES[LOSSY_RATES.length - 1];
  let best = LOSSY_RATES[0];
  for (const r of LOSSY_RATES) if (r <= src) best = r;
  return best;
}

/*
 * The most an encoder will take at a given rate and channel count, so a preset
 * is asked for what can be made and not more. MPEG-2 Layer III (24 kHz and
 * under) stops at 160. libvorbis has a ceiling per rate and channels, found by
 * trying the build the family ships. AAC is not listed: its encoder takes any
 * ask and makes what the sound allows, which the read-back then reports.
 */
function maxKbps(format, sampleRate, channels) {
  const rate = Number(sampleRate) || 44100;
  if (format === 'mp3') return rate <= 24000 ? 160 : 320;
  if (format === 'ogg') {
    if (channels === 1) return rate <= 16000 ? 96 : rate <= 24000 ? 80 : rate <= 32000 ? 160 : 224;
    return rate <= 16000 ? 192 : rate <= 24000 ? 160 : 320;
  }
  return Infinity;
}

/* The least an encoder will take: libvorbis refuses stereo under these at the higher rates. */
function minKbps(format, sampleRate, channels) {
  if (format !== 'ogg' || channels === 1) return 0;
  return sampleRate >= 44100 ? 48 : sampleRate >= 32000 ? 40 : 0;
}

function settingsFor(format, quality, probe, bitrate = null) {
  const f = FORMATS[format];
  const q = QUALITIES[quality];
  const srcChannels = Math.max(1, Number(probe && probe.channels) || 2);
  const mono = f.lossless ? false : (q.mono || srcChannels === 1);
  const channels = f.lossless ? Math.min(srcChannels, 8) : (mono ? 1 : Math.min(srcChannels, 2));
  const settings = {
    codec: f.encoders[0],
    bitrateKbps: null,
    channels,
    sampleRate: chooseRate(format, probe && probe.sampleRate),
    mono: channels === 1,
    lossless: f.lossless,
  };
  if (!f.lossless) {
    const asked = Math.max(bitrate || q.kbps[format], minKbps(format, settings.sampleRate, channels));
    settings.bitrateKbps = Math.min(asked, maxKbps(format, settings.sampleRate, channels));
  }
  if (format === 'wav') {
    const bits = Number(probe && probe.bitsPerSample) || 16;
    // Lossless keeps the source's depth at every preset.
    if (bits > 24) settings.codec = 'pcm_s32le';
    else if (bits > 16) settings.codec = 'pcm_s24le';
  }
  return settings;
}

/* --- names -------------------------------------------------------------- */

function posix(p) { return String(p).split('\\').join('/'); }
function dirOf(p) { const s = posix(p); const i = s.lastIndexOf('/'); return i < 0 ? '' : (i === 0 ? '/' : s.slice(0, i)); }
function baseOf(p) { const s = posix(p).replace(/\/+$/, ''); return s.slice(s.lastIndexOf('/') + 1); }
function join(...parts) {
  const kept = parts.filter((p) => p !== '' && p != null);
  const flat = kept.join('/').replace(/\/{2,}/g, '/');
  // A network path (//server/share) starts with two slashes that mean something.
  return kept.length && /^\/\/[^/]/.test(kept[0]) ? `/${flat}` : flat;
}
function stemOf(name) { const i = name.lastIndexOf('.'); return i > 0 ? name.slice(0, i) : name; }

/* A name fit to be a folder: a drive ("D:") is its letter, and a root with no name is "Converted". */
function folderName(name) {
  const drive = /^([A-Za-z]):$/.exec(name);
  return drive ? drive[1] : name || 'Converted';
}

/*
 * The folder a run writes into for one thing the person gave: beside a folder
 * they dropped ("Recordings" gives "Recordings (mp3)"), or, for loose files,
 * inside the folder they came from, named after it. One loose file is named
 * after itself, so a lone call.amr does not land in a folder called after the
 * place it sits.
 */
function outputRootFor(root, rootKind, format, soleFile) {
  const tag = `(${FORMATS[format].ext})`;
  if (rootKind === 'folder') return join(dirOf(root), `${folderName(baseOf(root))} ${tag}`);
  const parent = dirOf(root);
  const label = soleFile ? stemOf(baseOf(root)) : folderName(baseOf(parent));
  return join(parent, `${label} ${tag}`);
}

/* Windows and macOS compare names without case, so clashes are found that way. */
function key(p) { return posix(p).toLowerCase(); }

function numbered(file, n) {
  const dir = dirOf(file);
  const base = baseOf(file);
  const i = base.lastIndexOf('.');
  const stem = i > 0 ? base.slice(0, i) : base;
  const ext = i > 0 ? base.slice(i) : '';
  return join(dir, `${stem} ${n}${ext}`);
}

/* --- messages ----------------------------------------------------------- */

function refusal(entry, probe) {
  const name = entry.name;
  if (!probe) return null;
  if (probe.reason === 'protected') return { reason: 'protected', message: planWords.t('{name} is copy protected, so it cannot be read.', { name }) };
  if (probe.reason === 'no-sound') return { reason: 'no-sound', message: planWords.t('{name} has no sound in it.', { name }) };
  return {
    reason: 'unreadable',
    message: probe.message
      ? planWords.t('{name} could not be read: {reason}', { name, reason: probe.message })
      : planWords.t('{name} could not be read.', { name }),
  };
}

function alreadyTarget(entry, probe, format) {
  if (!probe || !probe.ok) return false;
  const f = FORMATS[format];
  const ext = entry.ext;
  const codec = String(probe.codec || '').toLowerCase();
  switch (format) {
    case 'mp3': return ext === 'mp3' && codec === 'mp3';
    case 'm4a': return (ext === 'm4a' || ext === 'm4b') && codec === 'aac';
    case 'flac': return ext === 'flac' && codec === 'flac';
    case 'wav': return (ext === 'wav' || ext === 'wave') && /^pcm_/.test(codec);
    case 'ogg': return (ext === 'ogg' || ext === 'oga') && codec === 'vorbis';
    default: return f && false;
  }
}

/* --- this tool's own copies --------------------------------------------- */

/* ffmpeg signs what it writes; recorders and phones do not. */
const madeByFfmpeg = (e) => /^lav[fc]/i.test(String((e.probe.tags || {}).encoder || ''));
const exact = (e) => /^(pcm_|flac$|alac$|ape$|wavpack$)/.test(String(e.probe.codec || ''));
const inResults = (e) => new RegExp(`\\((${FORMAT_NAMES.join('|')})\\)( \\d+)?/`, 'i').test(posix(e.path));
const stemKey = (e) => stemOf(e.name).toLowerCase().replace(/ \d+$/, '');

/*
 * For each file that is this tool's copy of another one in this run, the one it was copied
 * from: same name, date and length, and it reads as that one converted to its format would.
 */
function ownCopies(entries, done) {
  const byName = new Map();
  const sounds = entries.filter((e) => e.kind !== 'other' && e.probe && e.probe.ok);
  for (const e of sounds) byName.set(stemKey(e), [...(byName.get(stemKey(e)) || []), e]);
  const copies = new Map();
  for (const f of sounds.filter((e) => madeByFfmpeg(e) && FORMATS[e.ext])) {
    const from = byName.get(stemKey(f)).find((g) => g !== f
      && Math.abs(g.mtimeMs - f.mtimeMs) < 2000 && Math.abs(g.probe.durationSec - f.probe.durationSec) <= 0.3
      && (!madeByFfmpeg(g) || (exact(g) && !exact(f)) || (g.probe.hasVideo && !f.probe.hasVideo) || (inResults(f) && !inResults(g)))
      && QUALITY_NAMES.some((q) => done(f.path, g, settingsFor(f.ext, q, g.probe))));
    if (from) copies.set(f, from);
  }
  return copies;
}

/* --- the plan ----------------------------------------------------------- */

/**
 * @param entries  from engine.scan, audio and video ones carrying .probe
 * @param options  as given, normalised here
 * @param env      { exists(absPath) => bool, dirExists(absPath) => bool, caps?: {mp3: bool, ...},
 *                   done?(absPath, entry, settings) => bool: is the file there this source's result with these settings }
 */
function buildPlan(entries, options, env = {}) {
  const o = normaliseOptions(options);
  const exists = env.exists || (() => false);
  const caps = env.caps || null;
  // With no done() given, whatever is there counts, except a name this plan reads and leaves as it is.
  const done = env.done || ((file, e, settings, n) => !(n === 1 && held.has(key(file))));
  const f = FORMATS[o.to];

  const counts = { total: 0, convert: 0, alreadyTarget: 0, outputExists: 0, passedOver: 0, unreadable: 0, noSound: 0, protected: 0, unsupported: 0 };
  const passedOverByExt = {};
  const items = [];
  const taken = new Set();
  const soleFile = entries.length > 0 && entries.every((e) => e.rootKind === 'file') && entries.length === 1;
  const roots = [];
  // A folder of results that is already there is used again, so a stopped run
  // resumes; with existingFolder 'new' the next free "name 2", "name 3" is
  // taken instead. Every file bound for one base shares the one answer.
  const dirExists = env.dirExists || (() => false);
  const rootChoice = new Map();
  const freshRoot = (base) => {
    if (o.existingFolder !== 'new') return base;
    if (!rootChoice.has(base)) {
      let n = 1;
      while (dirExists(n === 1 ? base : `${base} ${n}`)) n++;
      rootChoice.set(base, n === 1 ? base : `${base} ${n}`);
    }
    return rootChoice.get(base);
  };

  // A file already in the target format stays where it is and keeps its name, so a
  // sibling that would land on that name is a clash and is numbered, not "done before".
  const held = new Set();
  for (const e of entries) {
    if (e.kind !== 'other' && !o.again && alreadyTarget(e, e.probe, o.to)) held.add(key(e.path));
  }

  const ordered = entries.slice().sort((a, b) => {
    const ka = key(`${a.root}\u0000${a.rel}`);
    const kb = key(`${b.root}\u0000${b.rel}`);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });

  const copies = ownCopies(entries, done);

  for (const e of ordered) {
    counts.total++;
    const item = {
      index: items.length, input: e.path, rel: e.rel, kind: e.kind, action: 'skip', reason: null, message: '',
      output: null, format: o.to, quality: o.quality, settings: null, durationSec: 0, sourceCodec: null,
      // What the engine needs to convert and to put the dates back, so a plan is all it takes (and survives IPC).
      source: { name: e.name, ext: e.ext, size: e.size, mtimeMs: e.mtimeMs, birthMs: e.birthMs, probe: e.probe || null },
    };
    items.push(item);

    if (e.kind === 'other') {
      item.reason = 'not-audio';
      item.message = planWords.t('{name} is not a sound file, so it was passed over.', { name: e.name });
      counts.passedOver++;
      const x = e.ext || '(no extension)';
      passedOverByExt[x] = (passedOverByExt[x] || 0) + 1;
      continue;
    }

    const probe = e.probe;
    if (probe && !probe.ok) {
      const r = refusal(e, probe);
      item.reason = r.reason; item.message = r.message;
      if (r.reason === 'no-sound') counts.noSound++;
      else if (r.reason === 'protected') counts.protected++;
      else counts.unreadable++;
      continue;
    }
    if (probe) { item.durationSec = Number(probe.durationSec) || 0; item.sourceCodec = probe.codec || null; }

    if (caps && caps[o.to] === false) {
      item.reason = 'unsupported-format';
      item.message = planWords.t('This copy of ffmpeg cannot write {format}, so {name} was not converted.', { format: f.label, name: e.name });
      counts.unsupported++;
      continue;
    }

    if (!o.again && alreadyTarget(e, probe, o.to)) {
      item.reason = 'already-target';
      item.message = planWords.t('{name} is already {format}, left as it is.', { name: e.name, format: f.label });
      counts.alreadyTarget++;
      continue;
    }

    if (copies.has(e)) {
      item.reason = 'output-exists';
      item.message = planWords.t('{output} is already there, so {name} was not converted again.', { output: baseOf(copies.get(e).path), name: e.name });
      counts.outputExists++;
      continue;
    }

    // Where it goes.
    let dir;
    const relDir = dirOf(e.rel);
    // Beside the original: asked for everything, or (a switch) for loose files only.
    const beside = o.beside || (o.looseFiles === 'beside' && e.rootKind === 'file' && !o.output);
    item.beside = beside;
    if (beside) dir = dirOf(e.path);
    else {
      let base;
      if (o.output) base = posix(o.output);
      else base = freshRoot(outputRootFor(e.root, e.rootKind, o.to, soleFile));
      if (!roots.includes(base)) roots.push(base);
      dir = relDir && e.rootKind === 'folder' ? join(base, relDir) : base;
    }
    const wanted = join(dir, `${stemOf(e.name)}.${f.ext}`);

    // A file on disk is never replaced. It is "done before" only when done() says it was made
    // from this source with these settings; anything else in the way, the input itself or a
    // name another file of this plan has taken moves on to "name 2", "name 3".
    const settings = settingsFor(o.to, o.quality, probe, o.bitrate);
    let out;
    let before = false;
    for (let n = 1; ; n++) {
      out = n === 1 ? wanted : numbered(wanted, n);
      if (key(out) === key(e.path) || taken.has(key(out))) continue;
      if (exists(out)) {
        before = done(out, e, settings, n);
        if (before) break;
      } else if (!(n === 1 && held.has(key(out)))) break;
    }
    // The name is free, but a later number may still be this source's result, the one before it
    // deleted since. Another source's own name is left to that source.
    for (let n = 2; !before && exists(numbered(wanted, n)); n++) {
      const later = numbered(wanted, n);
      if (key(later) === key(e.path) || taken.has(key(later))) continue;
      const theirs = stemOf(baseOf(later)).toLowerCase();
      if (ordered.some((x) => x !== e && x.kind !== 'other' && dirOf(x.path) === dirOf(e.path) && stemOf(x.name).toLowerCase() === theirs)) continue;
      if (done(later, e, settings, n)) { out = later; before = true; }
    }
    taken.add(key(out));

    if (before) {
      item.reason = 'output-exists';
      item.output = out;
      item.message = planWords.t('{output} is already there, so {name} was not converted again.', { output: baseOf(out), name: e.name });
      counts.outputExists++;
      continue;
    }

    item.action = 'convert';
    item.output = out;
    item.settings = settings;
    item.message = planWords.t('{name} becomes {output}.', { name: e.name, output: baseOf(out) });
    counts.convert++;
  }

  const totalDurationSec = items.filter((i) => i.action === 'convert').reduce((s, i) => s + (i.durationSec || 0), 0);
  return {
    options: o,
    items,
    outputRoots: roots,
    counts,
    passedOverByExt,
    totalDurationSec,
    summaryText: summariseText(counts, o.to, { done: false }),
  };
}

/* --- words -------------------------------------------------------------- */

/* What a run's results could not hold, summed up: the tags by name, and the cover pictures. */
function lostNotes(format, tags, pictures) {
  const label = FORMATS[format].label;
  return [
    tags.length ? planWords.t('Some tags could not be kept in {format}: {names}.', { format: label, names: tags.join(', ') }) : '',
    pictures ? planWords.tn(pictures, '{n} cover picture could not be kept in {format}.', '{n} cover pictures could not be kept in {format}.', { format: label }) : '',
  ].filter(Boolean);
}

/* The private details that travelled into a result (the engine's keptDetails), named. */
function keptNote(kept) {
  if (!kept.length) return '';
  const names = { location: planWords.t('location'), title: planWords.t('title'), comment: planWords.t('comment') };
  return planWords.t('Kept from the original: {names}.', { names: Object.keys(names).filter((n) => kept.includes(n)).map((n) => names[n]).join(', ') });
}

/** Parts of one sentence, joined the way the words in use join a list. */
const joinParts = (parts) => parts.reduce((first, second) => planWords.t('{first}, {second}', { first, second }));

/**
 * "212 files: 205 converted, 4 already MP3, 3 could not be converted. 12 other files passed over."
 * `counts` has the plan's fields; for a finished run also `converted` and `failed`.
 */
function summariseText(counts, format, { done } = {}) {
  const label = FORMATS[format] ? FORMATS[format].label : String(format).toUpperCase();
  const sound = counts.total - counts.passedOver;
  const converted = done ? (counts.converted || 0) : counts.convert;
  const parts = [];
  if (converted) parts.push(done ? planWords.tn(converted, '{n} converted', '{n} converted') : planWords.tn(converted, '{n} will be converted', '{n} will be converted'));
  if (counts.alreadyTarget) parts.push(planWords.tn(counts.alreadyTarget, '{n} already {format}', '{n} already {format}', { format: label }));
  if (counts.outputExists) parts.push(planWords.tn(counts.outputExists, '{n} done before', '{n} done before'));
  const failedRead = (counts.unreadable || 0) + (counts.noSound || 0) + (counts.protected || 0) + (counts.unsupported || 0);
  const failed = done ? (counts.failed || 0) + failedRead : failedRead;
  if (failed) parts.push(done ? planWords.tn(failed, '{n} could not be converted', '{n} could not be converted') : planWords.tn(failed, '{n} cannot be read', '{n} cannot be read'));
  let text;
  if (sound === 0) text = counts.passedOver ? planWords.t('No sound files found.') : planWords.t('Nothing to convert.');
  else text = planWords.tn(sound, '{n} file: {parts}.', '{n} files: {parts}.', { parts: parts.length ? joinParts(parts) : planWords.t('nothing to do') });
  if (counts.passedOver) text += ' ' + planWords.tn(counts.passedOver, '{n} other file passed over.', '{n} other files passed over.');
  return text;
}

module.exports = {
  NAME, FORMATS, FORMAT_NAMES, QUALITIES, QUALITY_NAMES, DEFAULTS, AUDIO_EXT, VIDEO_EXT,
  LOOSE, EXISTING, MIN_KBPS, MAX_KBPS, classifyExt, classifyName, normaliseOptions, chooseRate, maxKbps, settingsFor, buildPlan, summariseText, keptNote, lostNotes,
  outputRootFor, numbered, useSwitches, dirOf, baseOf, stemOf, join, posix, useWords, words,
};
