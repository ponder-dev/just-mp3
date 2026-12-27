'use strict';

/* Every safety promise in CONTRACT.md has a test here.   node test/safety.test.cjs */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const engine = require('../src/engine.cjs');
const { bins, tmp, tone, walk } = require('./fixtures.cjs');

const B = bins();
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

async function go(inputs, options = {}, b = B, onEvent = () => {}) {
  const ctl = engine.makeControl();
  const p = await engine.prepare(b, inputs, options, ctl);
  const events = [];
  const summary = await engine.convert(b, p, ctl, (e) => { events.push(e); onEvent(e, ctl); });
  return { p, events, summary };
}

test('1. an output that is already there is never replaced', async () => {
  const d = tmp('exists');
  const root = path.join(d, 'In');
  tone(path.join(root, 'a.wav'));
  tone(path.join(root, 'b.wav'));
  const out = path.join(d, 'In (mp3)');
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, 'a.mp3'), 'someone else made this');
  const { summary, events } = await go([root]);
  assert.equal(fs.readFileSync(path.join(out, 'a.mp3'), 'utf8'), 'someone else made this');
  // It is not this tool's result of a.wav, so a.wav is converted under the next name.
  assert.equal(summary.outputExists, 0);
  assert.equal(summary.converted, 2);
  assert.deepEqual(events.filter((e) => e.type === 'file-skipped'), []);
  assert.equal(fs.existsSync(path.join(out, 'a 2.mp3')), true);
});

test('1. running the same thing twice leaves the first result alone', async () => {
  const d = tmp('twice');
  tone(path.join(d, 'In', 'a.wav'));
  await go([path.join(d, 'In')]);
  const out = path.join(d, 'In (mp3)', 'a.mp3');
  const before = sha(out);
  const mtime = fs.statSync(out).mtimeMs;
  const second = await go([path.join(d, 'In')]);
  assert.equal(second.summary.converted, 0);
  assert.equal(second.summary.outputExists, 1);
  assert.equal(second.summary.exit, 0);
  assert.equal(sha(out), before);
  assert.equal(fs.statSync(out).mtimeMs, mtime);
});

test('1. an output that appears after planning is not written over either', async () => {
  const d = tmp('late');
  const root = path.join(d, 'In');
  tone(path.join(root, 'a.wav'));
  const ctl = engine.makeControl();
  const p = await engine.prepare(B, [root], {}, ctl);
  fs.mkdirSync(path.dirname(p.items[0].output), { recursive: true });
  fs.writeFileSync(p.items[0].output, 'arrived late');
  const events = [];
  const summary = await engine.convert(B, p, ctl, (e) => events.push(e));
  assert.equal(fs.readFileSync(p.items[0].output, 'utf8'), 'arrived late');
  assert.equal(summary.converted, 1);
  assert.equal(events.find((e) => e.type === 'file-done').output, path.join(path.dirname(p.items[0].output), 'a 2.mp3'));
});

test('1. an input is never written over, --beside and --again included', async () => {
  const d = tmp('input');
  const root = path.join(d, 'In');
  const mp3 = tone(path.join(root, 'a.mp3'), { args: ['-c:a', 'libmp3lame'] });
  const wav = tone(path.join(root, 'b.wav'));
  const before = [sha(mp3), sha(wav)];
  const { summary } = await go([root], { beside: true, again: true });
  assert.equal(summary.converted, 2);
  assert.deepEqual([sha(mp3), sha(wav)], before);
  assert.deepEqual(walk(root).map((f) => path.basename(f)), ['a 2.mp3', 'a.mp3', 'b.mp3', 'b.wav']);
});

test('1. even a plan edited to point at an input refuses to write there', async () => {
  const d = tmp('edited');
  const root = path.join(d, 'In');
  const wav = tone(path.join(root, 'a.wav'));
  const ctl = engine.makeControl();
  const p = await engine.prepare(B, [root], {}, ctl);
  p.items[0].output = wav;
  const before = sha(wav);
  const summary = await engine.convert(B, p, ctl, () => {});
  assert.equal(summary.failed, 1);
  assert.equal(sha(wav), before);
});

test('2. stopping part way leaves no part file and no new folder', async () => {
  const d = tmp('stop');
  const root = path.join(d, 'In');
  tone(path.join(root, 'long.wav'), { seconds: 1500, channels: 2 });
  tone(path.join(root, 'later.wav'));
  let stopped = false;
  const { summary, events } = await go([root], {}, B, (e, ctl) => { if (e.type === 'progress' && !stopped) { stopped = true; ctl.stop(); } });
  assert.equal(stopped, true, 'the long file gave progress to stop on');
  assert.equal(summary.stopped, true);
  assert.equal(events.some((e) => e.type === 'file-done'), false);
  assert.equal(fs.existsSync(path.join(d, 'In (mp3)')), false, 'the folder this run made is gone');
  assert.deepEqual(walk(d).map((f) => path.basename(f)).sort(), ['later.wav', 'long.wav']);
});

test('2. stopping after one file keeps that file and the folder, and nothing half made', async () => {
  const d = tmp('stop2');
  const root = path.join(d, 'In');
  tone(path.join(root, 'a.wav'));
  tone(path.join(root, 'b.wav'), { seconds: 1500, channels: 2 });
  let stopped = false;
  await go([root], {}, B, (e, ctl) => { if (e.type === 'progress' && e.index === 1 && !stopped) { stopped = true; ctl.stop(); } });
  assert.equal(stopped, true);
  assert.deepEqual(walk(path.join(d, 'In (mp3)')).map((f) => path.basename(f)), ['a.mp3']);
  assert.equal(walk(d).some((f) => f.includes('.part-')), false);
});

test('2. a failing file leaves no part file either', async () => {
  const d = tmp('fail');
  const root = path.join(d, 'In');
  tone(path.join(root, 'ok.wav'));
  fs.writeFileSync(path.join(root, 'bad.flac'), 'nope');
  await go([root]);
  assert.equal(walk(d).some((f) => f.includes('.part-')), false);
});

function shim(dir, extraArgs) {
  // An ffmpeg that cuts every conversion short, so the length check has something to catch.
  const file = path.join(dir, 'ffmpeg-short.cjs');
  fs.writeFileSync(file, `#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const a = process.argv.slice(2);
const isConvert = a.includes('-progress');
const out = isConvert ? [...a.slice(0, -3), ...${JSON.stringify(extraArgs)}, ...a.slice(-3)] : a;
const r = spawnSync(${JSON.stringify(B.ffmpeg)}, out, { stdio: 'inherit' });
process.exit(r.status === null ? 1 : r.status);
`);
  fs.chmodSync(file, 0o755);
  return file;
}

// The stand-in is a node script, which Windows will not run in place of an .exe; the length check
// itself is the same code on every system.
test('3. a result that comes out the wrong length is thrown away, not kept', { skip: process.platform === 'win32' && 'a script cannot stand in for ffmpeg.exe' }, async () => {
  const d = tmp('short');
  const root = path.join(d, 'In');
  tone(path.join(root, 'a.wav'), { seconds: 20 });
  const fake = { ffmpeg: shim(d, ['-t', '3']), ffprobe: B.ffprobe };
  const { summary, events } = await go([root], {}, fake);
  assert.equal(summary.converted, 0);
  assert.equal(events.find((e) => e.type === 'file-failed').code, 'short-output');
  assert.equal(fs.existsSync(path.join(d, 'In (mp3)')), false);
  assert.equal(walk(d).some((f) => f.includes('.part-') || f.endsWith('.mp3')), false);
});

test('4. an output folder inside the input is not read back as input', async () => {
  const d = tmp('inside');
  const root = path.join(d, 'In');
  tone(path.join(root, 'a.wav'));
  const out = path.join(root, 'converted');
  const first = await go([root], { output: out });
  assert.equal(first.summary.converted, 1);
  const second = await go([root], { output: out });
  // The mp3 in converted/ was not scanned, so nothing was seen except a.wav, which is already done.
  assert.equal(second.p.counts.total, 1);
  assert.equal(second.summary.outputExists, 1);
  assert.deepEqual(walk(out).map((f) => path.basename(f)), ['a.mp3']);
});

test('5. symbolic links are not followed', async (t) => {
  const d = tmp('links');
  const root = path.join(d, 'In');
  const real = path.join(d, 'Elsewhere');
  tone(path.join(real, 'secret.wav'));
  tone(path.join(root, 'a.wav'));
  try {
    fs.symlinkSync(real, path.join(root, 'folderlink'));
    fs.symlinkSync(path.join(real, 'secret.wav'), path.join(root, 'filelink.wav'));
  } catch (e) { t.skip('no symlinks here'); return; }
  const { summary, p } = await go([root]);
  assert.equal(summary.converted, 1);
  assert.equal(p.items.filter((i) => i.reason === 'not-audio').length, 2);
  assert.deepEqual(walk(path.join(d, 'In (mp3)')).map((f) => path.basename(f)), ['a.mp3']);
});

test('5. names are never rewritten: only the extension changes', async () => {
  const d = tmp('names');
  const root = path.join(d, 'In');
  const odd = ['Call #3 (final) – café.wav', 'a.b.c.wav', '  spaced  .wav', '日本語.wav'];
  for (const n of odd) tone(path.join(root, 'sub folder', n), { seconds: 1 });
  await go([root]);
  const got = walk(path.join(d, 'In (mp3)')).map((f) => path.relative(path.join(d, 'In (mp3)'), f).split(path.sep).join('/')).sort();
  assert.deepEqual(got, odd.map((n) => `sub folder/${n.replace(/\.wav$/, '.mp3')}`).sort());
});

test('6. files that are not sound are passed over, listed, and left untouched', async () => {
  const d = tmp('passed');
  const root = path.join(d, 'In');
  tone(path.join(root, 'a.wav'));
  fs.writeFileSync(path.join(root, 'photo.jpg'), 'jpg');
  fs.writeFileSync(path.join(root, 'notes.txt'), 'txt');
  const before = [sha(path.join(root, 'photo.jpg')), sha(path.join(root, 'notes.txt'))];
  const { summary, events } = await go([root]);
  assert.equal(summary.passedOver, 2);
  assert.deepEqual(events.filter((e) => e.type === 'file-skipped').map((e) => e.reason), ['not-audio', 'not-audio']);
  assert.match(summary.text, /2 other files passed over\./);
  assert.deepEqual([sha(path.join(root, 'photo.jpg')), sha(path.join(root, 'notes.txt'))], before);
  assert.deepEqual(walk(path.join(d, 'In (mp3)')).map((f) => path.basename(f)), ['a.mp3']);
});

test('the originals are byte for byte the same after a whole run', async () => {
  const d = tmp('orig');
  const root = path.join(d, 'In');
  tone(path.join(root, 'a.wav'));
  tone(path.join(root, 'sub', 'b.flac'));
  const before = walk(root).map((f) => [f, sha(f), fs.statSync(f).mtimeMs]);
  await go([root]);
  await go([root], { beside: true });
  for (const [f, h, m] of before) { assert.equal(sha(f), h); assert.equal(fs.statSync(f).mtimeMs, m); }
});

/* --- failures a person can meet are said in plain words ------------------ */

const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const skipPerm = process.platform === 'win32' || isRoot ? 'chmod does not refuse here' : false;

function plain(text, ...dirs) {
  assert.ok(text && text.length > 0);
  assert.doesNotMatch(text, /EACCES|EPERM|ENOSPC|EROFS|ENOENT|ENOTDIR|errno|Error:/);
  for (const d of dirs) assert.equal(text.includes(d), false, `"${text}" has a whole path`);
  assert.equal(/[\\/]/.test(text), false, `"${text}" has a path separator`);
}

test('7. an output folder that will not take a write fails as one plain sentence, no path, no raw code', { skip: skipPerm }, async () => {
  const d = tmp('perm');
  const root = path.join(d, 'In');
  tone(path.join(root, 'a.wav'));
  const out = path.join(d, 'Out');
  fs.mkdirSync(out);
  fs.chmodSync(out, 0o555);
  try {
    const { summary, events } = await go([root], { output: out });
    const failed = events.filter((e) => e.type === 'file-failed');
    assert.equal(summary.converted, 0);
    assert.equal(failed.length, 1);
    assert.equal(failed[0].code, 'write-failed');
    plain(failed[0].message, d, out);
    assert.match(failed[0].message, /a\.mp3/);
    assert.match(failed[0].message, /permission/);
    plain(summary.failures[0].message, d);
    assert.equal(walk(out).length, 0);
  } finally { fs.chmodSync(out, 0o755); }
});

test('7. beside the originals in a folder that is read only says so the same way', { skip: skipPerm }, async () => {
  const d = tmp('perm-beside');
  const root = path.join(d, 'In');
  tone(path.join(root, 'a.wav'));
  fs.chmodSync(root, 0o555);
  try {
    const { events } = await go([root], { beside: true });
    const failed = events.find((e) => e.type === 'file-failed');
    assert.ok(failed);
    plain(failed.message, d);
  } finally { fs.chmodSync(root, 0o755); }
});

test('7. a sound file that may not be read is named with the reason in words', { skip: skipPerm }, async () => {
  const d = tmp('noread');
  const root = path.join(d, 'In');
  const f = tone(path.join(root, 'a.wav'));
  fs.chmodSync(f, 0o000);
  try {
    const { p } = await go([root]);
    const item = p.items.find((i) => i.input === f);
    assert.equal(item.reason, 'unreadable');
    plain(item.message, d);
    assert.match(item.message, /a\.wav/);
    assert.match(item.message, /permission/);
  } finally { fs.chmodSync(f, 0o644); }
});

test('7. a folder that may not be listed is named without its path', { skip: skipPerm }, async () => {
  const d = tmp('nolist');
  const root = path.join(d, 'In');
  tone(path.join(root, 'a.wav'));
  const sub = path.join(root, 'locked');
  fs.mkdirSync(sub);
  fs.chmodSync(sub, 0o000);
  try {
    const { p } = await go([root]);
    assert.equal(p.missing.length, 1);
    plain(p.missing[0].message, d);
    assert.match(p.missing[0].message, /locked/);
  } finally { fs.chmodSync(sub, 0o755); }
});

test('7. an input that is not there is named, not its whole path', async () => {
  const d = tmp('gone');
  const ctl = engine.makeControl();
  const p = await engine.prepare(B, [path.join(d, 'nowhere', 'old.wav')], {}, ctl);
  assert.equal(p.missing.length, 1);
  plain(p.missing[0].message, d);
  assert.match(p.missing[0].message, /old\.wav/);
});

test('7. what ffmpeg says about a full disk, a read only place or a long name becomes words too', () => {
  for (const code of ['ENOSPC', 'EROFS', 'ENAMETOOLONG', 'EACCES', 'EBUSY', 'EDQUOT']) {
    const text = engine.whyUnwritable({ code });
    plain(text);
  }
  assert.match(engine.whyUnwritable({ code: 'ENOSPC' }), /disk is full/);
  assert.match(engine.whyUnwritable({ code: 'EWEIRD' }), /\(EWEIRD\)/);
  assert.equal(engine.codeFromFfmpeg('/a/b/.x.part-1: No space left on device'), 'ENOSPC');
  assert.equal(engine.codeFromFfmpeg('/a/b: Read-only file system'), 'EROFS');
  assert.equal(engine.codeFromFfmpeg('/a/b: File name too long'), 'ENAMETOOLONG');
});
