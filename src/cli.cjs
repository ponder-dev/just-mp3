#!/usr/bin/env node
'use strict';

/*
 * Just MP3 on the command line.
 *
 * The decisions are in plan.js and the work in engine.cjs, neither of which
 * knows about Electron, so this is a wrapper: the window and this plan and
 * convert identically. With --json stdout carries JSON lines and nothing else
 * (CONTRACT.md section 4). --help, --version and --describe answer first and
 * do no work. Nothing here ever prompts and stdin is never read.
 */

const fs = require('node:fs');
const path = require('node:path');

const plan = require('./plan.js');
const engine = require('./engine.cjs');
const { switchOn } = require('./kit/options.cjs');

const VERSION = require('../package.json').version;
const NAME = plan.NAME.command;

const OPTIONS = [
  { flags: ['--to'], name: 'to', metavar: 'format', type: 'string', default: plan.DEFAULTS.to, values: plan.FORMAT_NAMES,
    help: `what to make: ${plan.FORMAT_NAMES.join(', ')}. Default ${plan.DEFAULTS.to}.` },
  { flags: ['--quality'], name: 'quality', metavar: 'name', type: 'string', default: plan.DEFAULTS.quality, values: plan.QUALITY_NAMES,
    help: `voice (${plan.QUALITIES.voice.text}), music (${plan.QUALITIES.music.text}) or best (${plan.QUALITIES.best.text}). FLAC and WAV are lossless and ignore it. Default ${plan.DEFAULTS.quality}.` },
  { flags: ['--bitrate'], name: 'bitrate', metavar: 'rate', type: 'string', default: null,
    help: `an exact bitrate for MP3, M4A and OGG, from ${plan.MIN_KBPS}k to ${plan.MAX_KBPS}k, for example 128k, in place of the one --quality names (voice still makes mono). Held to what the format can do at the file's sample rate: an MP3 of 24 kHz or less stops at 160k. Not for FLAC or WAV.` },
  { flags: ['--beside'], name: 'beside', type: 'boolean', help: 'put each result next to its original instead of in a new folder.' },
  { flags: ['--again'], name: 'again', type: 'boolean', help: 'convert files that are already in the target format too. They are skipped otherwise.' },
  { flags: ['-o', '--output'], name: 'output', metavar: 'folder', type: 'path', default: null,
    help: 'put everything in this folder, with the same sub-folders as the input. Default: a new folder beside the input, named like "Recordings (mp3)". A file already there is never replaced.' },
  { flags: ['--loose'], name: 'loose', metavar: 'where', type: 'string', default: plan.DEFAULTS.looseFiles, values: plan.LOOSE,
    help: 'where the results of loose files go (not a folder you gave): folder, a "<folder> (mp3)" of their own beside them, or beside, next to each file. Default folder.' },
  { flags: ['--existing'], name: 'existing', metavar: 'what', type: 'string', default: plan.DEFAULTS.existingFolder, values: plan.EXISTING,
    help: 'when the new output folder is already there: reuse it and skip what is finished (so a stopped run resumes), or new, a "name 2" folder with everything converted again. Default reuse.' },
  { flags: ['--dry-run'], name: 'dry-run', type: 'boolean', help: 'say what would be written and what would be left alone, and write nothing. With --json the plan is the result.' },
  { flags: ['--json'], name: 'json', type: 'boolean', help: 'results as JSON lines on stdout, and nothing else there.' },
  { flags: ['--progress'], name: 'progress', type: 'boolean', help: 'with --json, progress as JSON lines on stderr.' },
  { flags: ['--quiet'], name: 'quiet', type: 'boolean', help: 'nothing on stderr but errors.' },
  { flags: ['-h', '--help'], name: 'help', type: 'boolean', help: 'this, and nothing else.' },
  { flags: ['-V', '--version'], name: 'version', type: 'boolean', help: 'the version number.' },
  { flags: ['--describe'], name: 'describe', type: 'boolean', help: 'what this command line accepts and promises, as JSON.' },
];

const EXIT = [
  { code: 0, meaning: 'Done. Includes files left alone on purpose, and a dry run.' },
  { code: 1, meaning: 'Failed: nothing usable was written and at least one file failed, or ffmpeg is missing.' },
  { code: 2, meaning: 'Usage: a bad option, no input, an input that does not exist, or an output folder that is a file. Nothing was started.' },
  { code: 3, meaning: 'Partly done: some files written, some could not be converted. Each one is named.' },
  { code: 129, meaning: 'Stopped by a hang-up. Part files removed.' },
  { code: 130, meaning: 'Stopped with Ctrl-C. Part files removed.' },
  { code: 143, meaning: 'Stopped by a terminate signal. Part files removed.' },
];

class UsageError extends Error { constructor(message, code = 'usage') { super(message); this.code = code; } }

/* --- parsing ------------------------------------------------------------ */

function parseArgs(argv) {
  const p = { inputs: [], to: plan.DEFAULTS.to, quality: plan.DEFAULTS.quality, bitrate: null, beside: false, again: false, output: null, loose: null, existing: null, dryRun: false, json: false, progress: false, quiet: false };
  let optionsDone = false;
  for (let i = 0; i < argv.length; i++) {
    let flag = argv[i];
    let inline = null;
    if (optionsDone) { p.inputs.push(flag); continue; }
    if (flag === '--') { optionsDone = true; continue; }
    if (flag.startsWith('--')) {
      const eq = flag.indexOf('=');
      if (eq > 0) { inline = flag.slice(eq + 1); flag = flag.slice(0, eq); }
    }
    const value = () => {
      const next = inline !== null ? inline : argv[++i];
      if (next === undefined || next === '' || (next.startsWith('-') && next !== '-')) throw new UsageError(`${flag} needs a value.`);
      return next;
    };
    const on = () => switchOn(flag, inline, UsageError);
    switch (flag) {
      case '--to': p.to = value(); break;
      case '--quality': p.quality = value(); break;
      case '--bitrate': p.bitrate = value(); break;
      case '--beside': p.beside = on(); break;
      case '--again': p.again = on(); break;
      case '-o': case '--output': p.output = value(); break;
      case '--loose': p.loose = value(); break;
      case '--existing': p.existing = value(); break;
      case '--dry-run': p.dryRun = on(); break;
      case '--json': p.json = on(); break;
      case '--progress': p.progress = on(); break;
      case '--quiet': p.quiet = on(); break;
      // Read before this; all that is left is that the word after = is one a switch takes.
      case '--help': case '--version': case '--describe': on(); break;
      default:
        if (flag.startsWith('-') && flag !== '-') throw new UsageError(`I do not know the option ${flag}.`);
        p.inputs.push(flag);
    }
  }
  // An empty name would mean the folder the command is run in.
  if (p.inputs.includes('')) throw new UsageError('An empty name is not a file or a folder.');
  if (p.output === '-') throw new UsageError('A folder of files cannot go to stdout. Name a folder with -o, or leave -o out.');
  plan.normaliseOptions({ to: p.to, quality: p.quality, bitrate: p.bitrate, beside: p.beside, again: p.again, output: p.output, looseFiles: p.loose, existingFolder: p.existing });
  if (!p.inputs.length) throw new UsageError(`Give me a file or a folder to convert. For example: ${NAME} "Recordings"`);
  return p;
}

/* --- help and describe -------------------------------------------------- */

function helpText() {
  const lines = [
    `${plan.NAME.product}: turn old audio into something that plays anywhere.`,
    '',
    'Usage',
    `  ${NAME} <file or folder>... [options]`,
    '',
    'Files and folders (sub-folders too) of WAV, M4A, AAC, AMR, WMA, OGG, Opus, FLAC, AIFF, MP3, phone',
    'and voice-recorder files, and the sound from video, become MP3 by default. Names, folders,',
    'dates and tags are kept. Results go in a new folder beside the input unless you say otherwise.',
    'Nothing is ever replaced; other files are passed over and listed.',
    '',
    'Options',
  ];
  for (const o of OPTIONS) {
    const flags = o.flags.join(', ') + (o.metavar ? ` <${o.metavar}>` : '');
    lines.push(`  ${flags.padEnd(26)}${o.help}`);
  }
  lines.push('', 'Exit codes');
  for (const e of EXIT) lines.push(`  ${String(e.code).padEnd(5)}${e.meaning}`);
  lines.push('', 'Examples', `  ${NAME} "Call recordings" --quality voice`, `  ${NAME} song.flac --to m4a --beside`, `  ${NAME} talk.wav --bitrate 128k`, `  ${NAME} "Old music" --dry-run --json`);
  return lines.join('\n');
}

function describe() {
  const audio = Array.from(plan.AUDIO_EXT).sort().map((e) => `.${e}`);
  const video = Array.from(plan.VIDEO_EXT).sort().map((e) => `.${e}`);
  return {
    schema: 'ponderdev.cli-describe/1',
    name: NAME,
    product: plan.NAME.product,
    version: VERSION,
    licence: 'GPL-3.0-or-later',
    kit: require('./kit/scan.cjs').VERSION,
    command: NAME,
    job: 'Convert audio files and folders, and the sound of video, to MP3 or another common format, keeping names, folders, dates and tags.',
    network: false,
    accepts: { mediaTypes: ['audio/*', 'video/*'], extensions: [...audio, ...video] },
    emits: { mediaTypes: ['audio/mpeg', 'audio/mp4', 'audio/flac', 'audio/wav', 'audio/ogg'], extensions: plan.FORMAT_NAMES.map((f) => `.${f}`) },
    arguments: [{ name: 'input', type: 'path', required: true, repeatable: true, help: 'a file, or a folder read with its sub-folders.' }],
    options: OPTIONS.filter((o) => !['help', 'version', 'describe'].includes(o.name)).map((o) => ({
      flags: o.flags, name: o.name, type: o.type, default: o.default === undefined ? false : o.default, ...(o.values ? { values: o.values } : {}), help: o.help,
    })),
    jobFile: null,
    result: {
      fields: {
        input: 'path', output: 'path', bytes: 'integer', format: 'string', quality: 'string', codec: 'string',
        bitrateKbps: 'integer|null', channels: 'integer', sampleRate: 'integer', durationSec: 'number', sourceCodec: 'string',
        dates: 'object {modified: boolean, created: kept|not-kept|unavailable}', tags: 'kept|partly|none-in-source', tagsLost: 'string[], only when tags is partly', picturesLost: 'integer, only when a cover picture was not kept', notes: 'string[], only when the result carries a location, title or comment: which were kept from the original', dryRun: 'boolean',
      },
    },
    needs: [{ id: 'ffmpeg', kind: 'binary', bundled: true }],
    io: { stdin: 'not read', stdout: 'with --json, JSON lines only; otherwise the path of each file written', stderr: 'what happened for a person; with --json --progress, progress as JSON lines' },
    exitCodes: EXIT,
    guarantees: [
      'never writes over any file, input or output',
      'writes under a temporary name and renames, so a stopped run leaves nothing half made',
      'checks each result is the right length before keeping it',
      'keeps the modified date, and the created date where the system allows',
      'keeps tags and a cover picture where the target holds them',
      'passes over files that are not sound and says so',
      'does not follow symbolic links',
    ],
  };
}

/* --- output ------------------------------------------------------------- */

function shown(s) {
  // eslint-disable-next-line no-control-regex
  return String(s).replace(/[\u0000-\u001f\u007f-\u009f]/g, (c) => (c === '\n' ? '\\n' : c === '\r' ? '\\r' : c === '\t' ? '\\t' : `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`));
}

function makeReport(parsed) {
  const counts = { results: 0, skipped: 0, failed: 0 };
  const line = (o) => { if (parsed.json) process.stdout.write(`${JSON.stringify(o)}\n`); };
  const say = (t) => { if (!parsed.quiet && !parsed.json) process.stderr.write(`${t}\n`); };
  return {
    counts,
    say,
    result(o) { counts.results++; line(o); if (!parsed.json) process.stdout.write(`${o.output}\n`); },
    skip(item) {
      counts.skipped++;
      line({ type: 'skip', ok: true, input: item.input, reason: item.reason, message: item.message });
      // Passed-over files are summed up by type in the end, so a folder of photos is not a wall of lines.
      if (item.reason !== 'not-audio') say(`  left alone: ${shown(item.message)}`);
    },
    error(code, message, input) {
      counts.failed++;
      line({ type: 'error', ok: false, code, message, ...(input ? { input } : {}) });
      process.stderr.write(`${shown(message)}\n`);
    },
    done(exit, extra) { line({ type: 'done', ok: exit === 0, ...counts, exit, ...extra }); },
  };
}

function passedOverText(byExt) {
  const parts = Object.entries(byExt).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([e, n]) => `${e} ${n}`);
  return parts.join(', ');
}

/* --- the run ------------------------------------------------------------ */

function installSignals(onSignal) {
  const map = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };
  for (const [sig, code] of Object.entries(map)) {
    process.on(sig, () => { onSignal(code); });
  }
}

async function main(argv) {
  // Answered first, before anything is looked at. `--json=false` is off here too.
  const asked = (flag) => argv.some((a) => a === flag || (a.startsWith(`${flag}=`) && /^(true|yes|on|1)$/i.test(a.slice(flag.length + 1))));
  if (asked('--help') || argv.includes('-h')) { process.stdout.write(`${helpText()}\n`); return 0; }
  if (asked('--version') || argv.includes('-V')) { process.stdout.write(`${VERSION}\n`); return 0; }
  if (asked('--describe')) { process.stdout.write(`${JSON.stringify(describe(), null, 2)}\n`); return 0; }

  const json = asked('--json');
  let parsed;
  try { parsed = parseArgs(argv); } catch (err) {
    if (json) {
      process.stdout.write(`${JSON.stringify({ type: 'error', ok: false, code: err.code || 'usage', message: err.message })}\n`);
      process.stdout.write(`${JSON.stringify({ type: 'done', ok: false, results: 0, skipped: 0, failed: 1, exit: 2 })}\n`);
    }
    process.stderr.write(`${err.message}\n`);
    return 2;
  }

  const report = makeReport(parsed);
  const usageFail = (code, message) => { report.error(code, message); report.done(2); return 2; };

  if (parsed.output) {
    const out = path.resolve(parsed.output);
    let st = null;
    try { st = fs.statSync(out); } catch (e) { /* not there yet */ }
    if (st && !st.isDirectory()) return usageFail('unsafe-output', `${path.basename(out)} is a file, not a folder.`);
    for (const i of parsed.inputs) if (path.resolve(i).toLowerCase() === out.toLowerCase()) return usageFail('unsafe-output', 'The output folder cannot be the folder being read.');
  }

  let bins;
  try { bins = engine.findBinaries({ allowPath: true }); } catch (err) {
    report.error('no-ffmpeg', err.message); report.done(1); return 1;
  }

  const ctl = engine.makeControl();
  let signalCode = 0;
  installSignals((code) => { signalCode = signalCode || code; ctl.stop(); });

  const options = { to: parsed.to, quality: parsed.quality, bitrate: parsed.bitrate, beside: parsed.beside, again: parsed.again, output: parsed.output ? path.resolve(parsed.output) : null, looseFiles: parsed.loose, existingFolder: parsed.existing };
  const progressJson = parsed.json && parsed.progress;

  let thePlan;
  try {
    thePlan = await engine.prepare(bins, parsed.inputs, options, ctl, () => {});
  } catch (err) {
    report.error(err.code || 'failed', err.message); report.done(1); return 1;
  }
  // The window's two sentences, so both say the same of a stopped run.
  const stopped = (n) => (n
    ? plan.words().tn(n, 'Stopped. The {n} file finished before that is kept. Nothing half made was left behind.', 'Stopped. The {n} files finished before that are kept. Nothing half made was left behind.')
    : plan.words().t('Stopped. Nothing half made was left behind.'));
  if (signalCode) { report.error('cancelled', stopped(0)); report.done(signalCode); return signalCode; }

  const lostTop = thePlan.missing.filter((m) => m.top);
  if (lostTop.length) {
    for (const m of lostTop) report.error('not-found', m.message, m.input);
    report.done(2);
    return 2;
  }
  for (const m of thePlan.missing) report.error('unreadable', m.message, m.input);

  if (parsed.dryRun) return finishDryRun(parsed, report, thePlan);

  let last = -1;
  const onEvent = (ev) => {
    if (ev.type === 'file-done') {
      report.result(ev.result);
      const r = ev.result;
      const what = [r.tagsLost && `some tags could not be kept in ${plan.FORMATS[r.format].label}: ${r.tagsLost.join(', ')}.`,
        r.picturesLost && `${r.picturesLost} cover picture${r.picturesLost > 1 ? 's' : ''} could not be kept in ${plan.FORMATS[r.format].label}.`].filter(Boolean);
      for (const text of what) report.say(`  ${shown(path.basename(r.input))}: ${text}`);
    } else if (ev.type === 'file-skipped') {
      const item = thePlan.items[ev.index];
      report.skip({ input: item.input, reason: ev.reason, message: ev.message });
    } else if (ev.type === 'file-failed') {
      report.error(ev.code, ev.message, ev.input);
    } else if (ev.type === 'progress' && progressJson) {
      const pct = ev.overallPercent;
      if (pct !== last) {
        last = pct;
        const item = thePlan.items[ev.index];
        process.stderr.write(`${JSON.stringify({ type: 'progress', stage: 'convert', percent: pct, file: path.basename(item.input), index: ev.index, total: thePlan.counts.convert })}\n`);
      }
    }
  };

  const summary = await engine.convert(bins, thePlan, ctl, onEvent);
  if (signalCode) { report.error('cancelled', stopped(summary.converted)); report.done(signalCode, { summary: summary.text }); return signalCode; }
  summary.failed += thePlan.missing.length;
  const passed = Object.keys(thePlan.passedOverByExt).length ? ` (${passedOverText(thePlan.passedOverByExt)})` : '';
  const exit = signalCode || engine.exitFor(summary);
  report.say(`${summary.text}${passed && summary.passedOver ? ` Passed over${passed}.` : ''}`);
  if (summary.outputRoots.length) for (const r of summary.outputRoots) report.say(`In: ${r}`);
  if (summary.datesNote) report.say(summary.datesNote);
  if (summary.keptNote) report.say(summary.keptNote);
  report.done(exit, { summary: summary.text, outputRoots: summary.outputRoots, dryRun: false });
  return exit;
}

function finishDryRun(parsed, report, thePlan) {
  for (const item of thePlan.items) {
    if (item.action === 'convert') {
      report.result({
        type: 'result', ok: true, input: item.input, output: item.output, bytes: 0, format: item.format, quality: item.quality,
        codec: item.settings.codec, bitrateKbps: item.settings.bitrateKbps, channels: item.settings.channels, sampleRate: item.settings.sampleRate,
        durationSec: item.durationSec, sourceCodec: item.sourceCodec, dates: null, tags: null, dryRun: true,
      });
      if (!parsed.json) report.say(`  ${shown(item.input)} -> ${shown(item.output)}`);
    } else if (['already-target', 'output-exists', 'not-audio'].includes(item.reason)) report.skip(item);
    else report.error(item.reason, item.message, item.input);
  }
  const c = thePlan.counts;
  const text = plan.summariseText(c, thePlan.options.to, { done: false });
  report.say(text);
  report.done(0, { summary: text, outputRoots: thePlan.outputRoots, dryRun: true });
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => {
    process.stderr.write(`${err && err.message ? err.message : err}\n`);
    process.exitCode = 1;
  });
}

module.exports = { main, parseArgs, describe, helpText, OPTIONS, EXIT };
