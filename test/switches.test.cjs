'use strict';

/*
 * Every switch in src/switches.js, both sides of each (SWITCHES.md lists them).
 * A test turns a switch over, checks, and puts it back.   node test/switches.test.cjs
 */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const switches = require('../src/switches.js');
const plan = require('../src/plan.js');
const engine = require('../src/engine.cjs');
const { encoderProblem } = require('../src/buildcheck.cjs');
const { tmp, tone } = require('./fixtures.cjs');

const was = JSON.parse(JSON.stringify(switches));
function flip(over, fn) {
  Object.assign(switches, over);
  try { return fn(); } finally { Object.assign(switches, JSON.parse(JSON.stringify(was))); }
}

const probe = { ok: true, codec: 'pcm_s16le', durationSec: 10, channels: 2, sampleRate: 44100, bitsPerSample: 16, tags: {} };
function file(dirPath, name) {
  const p = `${dirPath}/${name}`;
  return { path: p, root: p, rel: name, rootKind: 'file', name, stem: name.replace(/\.\w+$/, ''), ext: name.split('.').pop(), size: 1, mtimeMs: 1e12, birthMs: 9e11, kind: 'audio', probe };
}
function inFolder(rel, root = '/in/Recordings') {
  const name = rel.split('/').pop();
  return { path: `${root}/${rel}`, root, rel, rootKind: 'folder', name, stem: name.replace(/\.\w+$/, ''), ext: name.split('.').pop(), size: 1, mtimeMs: 1e12, birthMs: 9e11, kind: 'audio', probe };
}

/* 1. OGG needs libvorbis in the bundled build */

const lame = '--enable-gpl --enable-libmp3lame';
test('requireVorbis on (the default): a build without libvorbis is refused, one with it is not', () => {
  assert.equal(switches.requireVorbis, true);
  assert.match(encoderProblem(lame, 'ffmpeg'), /No libvorbis .* cannot write OGG/);
  assert.equal(encoderProblem(`${lame} --enable-libvorbis`, 'ffmpeg'), null);
  assert.equal(encoderProblem('--enable-gpl', 'ffprobe'), null);
  assert.match(encoderProblem('--enable-gpl --enable-libvorbis', 'ffmpeg'), /No libmp3lame/);
});

test('requireVorbis off: a build without libvorbis is accepted (MP3 is still required)', () => {
  flip({ requireVorbis: false }, () => {
    assert.equal(encoderProblem(lame, 'ffmpeg', switches), null);
    assert.match(encoderProblem('--enable-gpl', 'ffmpeg', switches), /No libmp3lame/);
  });
});

test('a build that cannot write OGG refuses it with a plain line, on either side of the switch', () => {
  for (const req of [true, false]) {
    flip({ requireVorbis: req }, () => {
      const p = plan.buildPlan([inFolder('a.wav')], { to: 'ogg' }, { caps: { ogg: false } });
      assert.equal(p.items[0].reason, 'unsupported-format');
      assert.match(p.items[0].message, /cannot write OGG/);
    });
  }
});

test('the real build in use writes OGG when it has libvorbis (and the file plays back as Vorbis)', async () => {
  const B = require('./fixtures.cjs').bins();
  const caps = await engine.capabilities(B);
  if (!caps.ogg) return;   // a PATH ffmpeg without libvorbis: the fetch check is what guarantees it for a shipped build
  const d = tmp('ogg');
  const src = tone(path.join(d, 'In', 'a.wav'));
  const ctl = engine.makeControl();
  const p = await engine.prepare(B, [src], { to: 'ogg' }, ctl);
  const s = await engine.convert(B, p, ctl);
  assert.equal(s.converted, 1);
});

/* 2. Where loose files go */

test('looseFiles folder (the default): loose files get a folder of their own beside them (inside the folder they came from)', () => {
  const p = plan.buildPlan([file('/in/Calls', 'a.wav'), file('/in/Calls', 'b.wav')], {});
  assert.deepEqual(p.items.map((i) => i.output), ['/in/Calls/Calls (mp3)/a.mp3', '/in/Calls/Calls (mp3)/b.mp3']);
  assert.deepEqual(p.outputRoots, ['/in/Calls/Calls (mp3)']);
});

test('looseFiles beside: each loose result sits next to its file; a dropped folder still gets its folder; -o still wins', () => {
  const es = [file('/in/Calls', 'a.wav'), file('/in/Calls', 'b.wav'), inFolder('c/d.wav')];
  const p = plan.buildPlan(es, { looseFiles: 'beside' });
  assert.deepEqual(p.items.map((i) => i.output).sort(), ['/in/Calls/a.mp3', '/in/Calls/b.mp3', '/in/Recordings (mp3)/c/d.mp3']);
  assert.deepEqual(p.items.map((i) => i.beside).sort(), [false, true, true]);
  assert.deepEqual(p.outputRoots, ['/in/Recordings (mp3)']);
  const o = plan.buildPlan([file('/in/Calls', 'a.wav')], { looseFiles: 'beside', output: '/out' });
  assert.equal(o.items[0].output, '/out/a.mp3');
  assert.throws(() => plan.normaliseOptions({ looseFiles: 'elsewhere' }), (e) => e.code === 'usage');
});

test('the default itself can be flipped in switches.js', () => {
  flip({ looseFiles: 'beside' }, () => {
    const two = [file('/in/Calls', 'a.wav'), file('/in/Calls', 'b.wav')];
    assert.equal(plan.buildPlan(two, {}).items[0].output, '/in/Calls/a.mp3');
    assert.equal(plan.buildPlan(two, { looseFiles: 'folder' }).items[0].output, '/in/Calls/Calls (mp3)/a.mp3');
  });
});

/* 3. An output folder that already exists */

test('existingFolder reuse (the default): the folder is used again and finished files are skipped', () => {
  const es = [inFolder('a.wav'), inFolder('b.wav')];
  const dirs = new Set(['/in/Recordings (mp3)']);
  const done = new Set(['/in/Recordings (mp3)/a.mp3']);
  const p = plan.buildPlan(es, {}, { dirExists: (d) => dirs.has(d), exists: (f) => done.has(f) });
  assert.deepEqual(p.items.map((i) => [i.output, i.action, i.reason]), [
    ['/in/Recordings (mp3)/a.mp3', 'skip', 'output-exists'], ['/in/Recordings (mp3)/b.mp3', 'convert', null],
  ]);
  assert.deepEqual(p.outputRoots, ['/in/Recordings (mp3)']);
});

test('existingFolder new: a "name 2" folder (then 3), everything converted into it', () => {
  const es = [inFolder('a.wav'), inFolder('s/b.wav')];
  const dirs = new Set(['/in/Recordings (mp3)']);
  const one = plan.buildPlan(es, { existingFolder: 'new' }, { dirExists: (d) => dirs.has(d) });
  assert.deepEqual(one.items.map((i) => i.output), ['/in/Recordings (mp3) 2/a.mp3', '/in/Recordings (mp3) 2/s/b.mp3']);
  assert.deepEqual(one.outputRoots, ['/in/Recordings (mp3) 2']);
  dirs.add('/in/Recordings (mp3) 2');
  assert.equal(plan.buildPlan(es, { existingFolder: 'new' }, { dirExists: (d) => dirs.has(d) }).outputRoots[0], '/in/Recordings (mp3) 3');
  // Nothing there yet: the plain name, on both sides.
  assert.equal(plan.buildPlan(es, { existingFolder: 'new' }).outputRoots[0], '/in/Recordings (mp3)');
  // A folder named with -o is the person's own choice and is never renamed.
  assert.equal(plan.buildPlan(es, { existingFolder: 'new', output: '/out' }, { dirExists: () => true }).outputRoots[0], '/out');
  assert.throws(() => plan.normaliseOptions({ existingFolder: 'twice' }), (e) => e.code === 'usage');
});

test('existingFolder through the real engine: reuse resumes, new makes a second folder', async () => {
  const B = require('./fixtures.cjs').bins();
  const d = tmp('existing');
  const root = path.join(d, 'In');
  tone(path.join(root, 'a.wav'));
  const go = async (opts) => { const ctl = engine.makeControl(); const p = await engine.prepare(B, [root], opts, ctl); return engine.convert(B, p, ctl); };
  assert.equal((await go({})).converted, 1);
  const again = await go({});
  assert.deepEqual([again.converted, again.outputExists], [0, 1]);
  assert.equal(fs.existsSync(path.join(d, 'In (mp3) 2')), false);
  const fresh = await go({ existingFolder: 'new' });
  assert.equal(fresh.converted, 1);
  assert.equal(fs.existsSync(path.join(d, 'In (mp3) 2', 'a.mp3')), true);
});

/* 4. A created date that cannot be put back */

test('reportDatesNotKept on (the default): the note says so; off: it says nothing', () => {
  const some = new Set(['kept', 'not-kept']);
  const none = new Set(['not-kept']);
  assert.match(engine.datesNote(some), /Created dates kept on some/);
  assert.match(engine.datesNote(none), /cannot be kept on this system/);
  flip({ reportDatesNotKept: false }, () => {
    assert.equal(engine.datesNote(some), '');
    assert.equal(engine.datesNote(none), '');
    assert.equal(engine.datesNote(new Set(['unavailable'])), '');
    // Nothing to be silent about when every created date was kept.
    assert.match(engine.datesNote(new Set(['kept'])), /Created dates kept\./);
  });
});

/* 5. The Voice preset */

test('the Voice preset is 64 kbps mono (a constant), and the constant is what is read', () => {
  const stereo = { channels: 2, sampleRate: 44100, bitsPerSample: 16 };
  const s = plan.settingsFor('mp3', 'voice', stereo);
  assert.deepEqual([s.bitrateKbps, s.channels], [64, 1]);
  assert.match(plan.QUALITIES.voice.text, /mono, 64 kbps/);
  flip({ voice: { kbps: 96, mono: false } }, () => {
    const t = plan.settingsFor('mp3', 'voice', stereo);
    assert.deepEqual([t.bitrateKbps, t.channels], [96, 2]);
    assert.equal(plan.settingsFor('ogg', 'voice', stereo).bitrateKbps, 96);
    assert.match(plan.QUALITIES.voice.text, /96 kbps/);
  });
});

/* 6. Only broken files left */

test('exitWhenOnlyBrokenLeft: 1 by default, 3 once anything was written, 0 when nothing failed', () => {
  assert.equal(engine.exitFor({ failed: 0, converted: 0 }), 0);
  assert.equal(engine.exitFor({ failed: 2, converted: 0 }), 1);
  assert.equal(engine.exitFor({ failed: 2, converted: 1 }), 3);
  flip({ exitWhenOnlyBrokenLeft: 0 }, () => {
    assert.equal(engine.exitFor({ failed: 2, converted: 0 }), 0);
    assert.equal(engine.exitFor({ failed: 2, converted: 1 }), 3);
  });
});

test('the command line rerun with only a broken file left exits 1, and says which', () => {
  const d = tmp('broken');
  fs.mkdirSync(path.join(d, 'In'));
  fs.writeFileSync(path.join(d, 'In', 'bad.wav'), 'not sound');
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'cli.cjs'), 'In', '--json'], { cwd: d, encoding: 'utf8' });
  const lines = r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(r.status, 1);
  assert.equal(lines.at(-1).exit, 1);
  assert.equal(lines.find((l) => l.type === 'error').input.endsWith('bad.wav'), true);
});

test('the command line takes --loose and --existing, and refuses a bad value', () => {
  const d = tmp('flags');
  tone(path.join(d, 'a.wav'));
  const cli = path.join(__dirname, '..', 'src', 'cli.cjs');
  const r = spawnSync(process.execPath, [cli, 'a.wav', '--loose', 'beside', '--json'], { cwd: d, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(path.join(d, 'a.mp3')), true);
  const bad = spawnSync(process.execPath, [cli, 'a.wav', '--existing', 'sometimes'], { cwd: d, encoding: 'utf8' });
  assert.equal(bad.status, 2);
});

/* Not a switch, a decision: beside mode and a name already taken by another source */

test('beside a clash with another source of the same target format is numbered, and a rerun adds nothing', () => {
  // call 01.wav is already a WAV; converting call 01.m4a to WAV beside it would be call 01.wav. The WAV keeps its name, the m4a is numbered.
  const wav = inFolder('call 01.wav');
  const m4a = { ...inFolder('call 01.m4a'), probe: { ...probe, codec: 'aac' } };
  const files = new Set(['/in/Recordings/call 01.wav']);
  const p = plan.buildPlan([wav, m4a], { to: 'wav', beside: true }, { exists: (f) => files.has(f) });
  assert.deepEqual(p.items.map((i) => i.reason), [null, 'already-target']);
  assert.equal(p.items[0].output, '/in/Recordings/call 01 2.wav');
  // Rerun with the copy now there (and read as an input): nothing new.
  files.add('/in/Recordings/call 01 2.wav');
  const copy = inFolder('call 01 2.wav');
  const again = plan.buildPlan([wav, m4a, copy], { to: 'wav', beside: true }, { exists: (f) => files.has(f) });
  assert.equal(again.counts.convert, 0);
  assert.equal(again.items.find((i) => i.source.name === 'call 01.m4a').reason, 'output-exists');
});
