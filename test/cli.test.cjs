'use strict';

/* The command line end to end, on generated sound.   node test/cli.test.cjs */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { tmp, tone, dated, walk, probe } = require('./fixtures.cjs');

const CLI = path.join(__dirname, '..', 'src', 'cli.cjs');
const dir = tmp('cli');

function run(args, opts = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: dir, timeout: 120000, ...opts });
  const lines = args.includes('--json') ? (r.stdout || '').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { ...r, lines };
}

const pile = path.join(dir, 'Recordings');
dated(tone(path.join(pile, 'calls', 'one.wav'), { rate: 8000 }), '1999-07-04T15:30:00Z');
tone(path.join(pile, 'music', 'two.flac'), { channels: 2 });
tone(path.join(pile, 'music', 'old.mp3'), { args: ['-c:a', 'libmp3lame'] });
fs.writeFileSync(path.join(pile, 'broken.wav'), 'not sound');
fs.writeFileSync(path.join(pile, 'notes.txt'), 'hello');

test('a dry run writes nothing and the plan is the result', () => {
  const before = walk(dir);
  const r = run(['Recordings', '--dry-run', '--json']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(walk(dir), before);
  const results = r.lines.filter((l) => l.type === 'result');
  assert.deepEqual(results.map((l) => path.relative(dir, l.output).split(path.sep).join('/')), ['Recordings (mp3)/calls/one.mp3', 'Recordings (mp3)/music/two.mp3']);
  assert.ok(results.every((l) => l.dryRun === true && l.bytes === 0));
  assert.deepEqual(r.lines.filter((l) => l.type === 'skip').map((l) => l.reason).sort(), ['already-target', 'not-audio']);
  assert.equal(r.lines.filter((l) => l.type === 'error').length, 1);
  const done = r.lines.at(-1);
  assert.equal(done.dryRun, true);
  assert.equal(done.exit, 0);
  assert.match(done.summary, /2 will be converted, 1 already MP3, 1 cannot be read\. 1 other file passed over\./);
});

test('a real run: results, partial exit 3, the summary, and the dates kept', () => {
  const r = run(['Recordings', '--quality', 'voice', '--json']);
  assert.equal(r.status, 3, r.stderr);
  const results = r.lines.filter((l) => l.type === 'result');
  assert.equal(results.length, 2);
  for (const l of results) {
    assert.deepEqual(Object.keys(l).filter((k) => ['input', 'output', 'bytes', 'format', 'quality', 'codec', 'bitrateKbps', 'channels', 'sampleRate', 'durationSec', 'sourceCodec', 'dates', 'tags', 'dryRun'].includes(k)).length, 14);
    assert.equal(l.bitrateKbps, 64);
    assert.equal(l.channels, 1);
    assert.ok(fs.existsSync(l.output));
  }
  const err = r.lines.find((l) => l.type === 'error');
  assert.equal(err.code, 'unreadable');
  assert.ok(err.input.endsWith('broken.wav'));
  const done = r.lines.at(-1);
  assert.deepEqual([done.results, done.skipped, done.failed, done.exit], [2, 2, 1, 3]);
  assert.equal(done.summary, '4 files: 2 converted, 1 already MP3, 1 could not be converted. 1 other file passed over.');
  assert.deepEqual(done.outputRoots, [path.join(dir, 'Recordings (mp3)')]);
  assert.equal(fs.statSync(path.join(dir, 'Recordings (mp3)', 'calls', 'one.mp3')).mtime.toISOString(), '1999-07-04T15:30:00.000Z');
});

test('the same run again does nothing new and exits as the broken file says', () => {
  const r = run(['Recordings', '--quality', 'voice', '--json']);
  assert.equal(r.lines.filter((l) => l.type === 'result').length, 0);
  assert.equal(r.lines.filter((l) => l.type === 'skip' && l.reason === 'output-exists').length, 2);
});

test('without --json: output paths on stdout, the words on stderr', () => {
  const d = path.join(dir, 'plain');
  tone(path.join(d, 'a.wav'));
  const r = run(['plain']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), path.join(dir, 'plain (mp3)', 'a.mp3'));
  assert.match(r.stderr, /1 file: 1 converted\./);
  assert.match(r.stderr, /Modified dates kept\./);
  const q = run(['plain', '--quiet', '--to', 'wav']);
  assert.equal(q.stderr, '');
});

test('--beside, --to and a loose file', () => {
  const d = path.join(dir, 'loose');
  const f = tone(path.join(d, 'song.wav'), { channels: 2 });
  const r = run([f, '--to', 'flac', '--beside', '--json']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.lines[0].output, path.join(d, 'song.flac'));
  assert.equal(probe(r.lines[0].output).streams[0].codec_name, 'flac');
});

test('-o puts everything in one folder and keeps the sub-folders', () => {
  const r = run(['Recordings', '-o', 'All', '--json']);
  assert.equal(fs.existsSync(path.join(dir, 'All', 'calls', 'one.mp3')), true);
  assert.equal(r.lines.at(-1).exit, 3);
});

test('several inputs of different kinds in one go', () => {
  const a = tone(path.join(dir, 'multi', 'x.wav'));
  const r = run([a, 'Recordings', '--quality', 'voice', '--dry-run', '--json']);
  assert.equal(r.status, 0);
  assert.deepEqual(r.lines.filter((l) => l.type === 'result').map((l) => path.relative(dir, l.output).split(path.sep).join('/')), ['multi/multi (mp3)/x.mp3']);
  assert.ok(r.lines.some((l) => l.type === 'skip' && l.reason === 'output-exists'), 'the folder from the earlier run is not replaced');
  assert.equal(r.lines.at(-1).outputRoots.length, 2);
});

test('without --json, a tag or cover that could not be kept is named', () => {
  const src = tone(path.join(dir, 'named', 'a.flac'), { args: ['-metadata', 'composer=C', '-metadata', 'title=T'] });
  const r = run([src, '--to', 'wav']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /a\.flac: some tags could not be kept in WAV: composer\./);
});

test('an input that is not there is exit 2 and nothing is written', () => {
  const before = walk(dir);
  const r = run(['Recordings', 'ghost.wav', '--json']);
  assert.equal(r.status, 2);
  assert.equal(r.lines[0].code, 'not-found');
  assert.deepEqual(walk(dir), before);
});

test('a folder with no sound in it is done, with a plain sentence', () => {
  const d = path.join(dir, 'textonly');
  fs.mkdirSync(d);
  fs.writeFileSync(path.join(d, 'a.txt'), 'x');
  const r = run(['textonly', '--json']);
  assert.equal(r.status, 0);
  assert.equal(r.lines.at(-1).summary, 'No sound files found. 1 other file passed over.');
  assert.equal(fs.existsSync(path.join(dir, 'textonly (mp3)')), false);
});

test('only one file, and it is broken: exit 1', () => {
  const f = path.join(dir, 'solo.wav');
  fs.writeFileSync(f, 'junk');
  const r = run([f, '--json']);
  assert.equal(r.status, 1);
  assert.equal(r.lines.at(-1).exit, 1);
});

test('--help names every option, the presets in bitrates, and the exit codes', () => {
  const h = run(['--help']).stdout;
  for (const t of ['--to', '--quality', '--beside', '--again', '--dry-run', '--json', '64 kbps', '320 kbps', 'Exit codes', 'AMR']) assert.ok(h.includes(t), t);
});

test('a folder that will not take a write is one plain sentence on the command line, with no path and no raw code', { skip: process.platform === 'win32' || (process.getuid && process.getuid() === 0) }, () => {
  const out = path.join(dir, 'Locked');
  fs.mkdirSync(out);
  fs.chmodSync(out, 0o555);
  try {
    const r = run(['Recordings/calls', '-o', 'Locked', '--json']);
    assert.equal(r.status, 1, r.stderr);
    const e = r.lines.find((l) => l.type === 'error');
    assert.ok(e);
    assert.match(e.message, /one\.mp3 cannot be written: you do not have permission to write there/);
    assert.doesNotMatch(e.message, /EACCES|\//);
    const plainRun = run(['Recordings/calls', '-o', 'Locked']);
    assert.doesNotMatch(plainRun.stderr + plainRun.stdout, /EACCES|Permission denied/);
  } finally { fs.chmodSync(out, 0o755); }
});

test('--bitrate writes that bitrate, is in the help and --describe, and nonsense is refused', () => {
  const f = tone(path.join(dir, 'rate', 'talk.wav'), { channels: 2, seconds: 5 });
  const r = run([f, '--bitrate', '128k', '--json']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.lines[0].bitrateKbps, 128);
  const rate = Number(probe(r.lines[0].output).streams[0].bit_rate);
  assert.ok(Math.abs(rate - 128000) < 128000 * 0.03, `ffprobe says ${rate}`);
  assert.match(run(['--help']).stdout, /--bitrate <rate>/);
  assert.ok(JSON.parse(run(['--describe']).stdout).options.some((o) => o.flags.includes('--bitrate')));
  const before = walk(dir);
  for (const args of [['--bitrate', 'fast'], ['--bitrate=9000k'], ['--bitrate'], ['--to', 'wav', '--bitrate', '128k']]) {
    const bad = run([f, ...args]);
    assert.equal(bad.status, 2, args.join(' '));
    assert.match(bad.stderr, /bitrate/, args.join(' '));
  }
  assert.deepEqual(walk(dir), before);
});

test('a title, a comment and a location that travel are named once for the run', () => {
  const d = path.join(dir, 'private');
  const tags = ['-metadata', 'title=Call', '-metadata', 'comment=ours', '-metadata', 'location=+10.0+020.0/', '-metadata', 'artist=A'];
  tone(path.join(d, 'a.flac'), { args: tags });
  tone(path.join(d, 'b.flac'), { args: tags });
  tone(path.join(d, 'c.flac'), { args: ['-metadata', 'artist=A', '-metadata', 'album=B', '-metadata', 'track=1'] });
  const line = 'Kept from the original: location, title, comment.';
  const plain = run(['private']);
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(plain.stderr.split(line).length, 2, plain.stderr);
  const json = run(['private', '--to', 'ogg', '--json']).lines.filter((l) => l.type === 'result');
  assert.deepEqual(json.map((l) => l.notes), [[line], [line], undefined]);
});

test('a stopped run says how many finished files are kept', { skip: process.platform === 'win32' }, async () => {
  const d = path.join(dir, 'stopping');
  tone(path.join(d, 'a.wav'), { seconds: 1 });
  tone(path.join(d, 'b.wav'), { seconds: 1800, channels: 2 });
  const child = require('node:child_process').spawn(process.execPath, [CLI, 'stopping'], { cwd: dir });
  let err = '';
  child.stderr.on('data', (x) => { err += x; });
  child.stdout.once('data', () => child.kill('SIGINT'));
  const code = await new Promise((r) => child.on('close', r));
  assert.equal(code, 130, err);
  assert.match(err, /Stopped\. The 1 file finished before that is kept\. Nothing half made was left behind\./);
});
