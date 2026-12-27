'use strict';

/* plan.js: pure decisions, no disk, no ffmpeg.   node test/plan.test.cjs */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const plan = require('../src/plan.js');
plan.useSwitches(require('../src/switches.js'));

function entry(rel, over = {}) {
  const name = rel.split('/').pop();
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  const root = over.root || '/in/Recordings';
  return {
    path: `${root}/${rel}`, root, rel, rootKind: over.rootKind || 'folder', name, stem: dot > 0 ? name.slice(0, dot) : name, ext,
    size: 1000, mtimeMs: 1e12, birthMs: 9e11, kind: plan.classifyExt(ext),
    probe: plan.classifyExt(ext) === 'other' ? undefined : { ok: true, codec: 'pcm_s16le', durationSec: 10, channels: 2, sampleRate: 44100, bitsPerSample: 16, tags: {} },
    ...over,
  };
}

test('every input format named in the job is read as sound', () => {
  for (const e of ['wav', 'm4a', 'aac', 'amr', 'wma', 'ogg', 'opus', 'flac', 'aiff', 'aif', 'mp3', '3ga', 'qcp', 'awb']) assert.equal(plan.classifyExt(e), 'audio', e);
  for (const e of ['mp4', 'mov', '3gp', 'mkv', 'avi', 'wmv']) assert.equal(plan.classifyExt(e), 'video', e);
  for (const e of ['txt', 'jpg', 'pdf', '', 'DS_Store']) assert.equal(plan.classifyExt(e), 'other', e);
  assert.equal(plan.classifyExt('AMR'), 'audio');
  assert.equal(plan.classifyExt('.Wav'), 'audio');
});

test('options: defaults, bad values, and the one pair that cannot go together', () => {
  assert.deepEqual(plan.normaliseOptions({}), { to: 'mp3', quality: 'music', bitrate: null, beside: false, again: false, output: null, looseFiles: 'folder', existingFolder: 'reuse' });
  assert.equal(plan.normaliseOptions({ to: 'OGG' }).to, 'ogg');
  assert.throws(() => plan.normaliseOptions({ to: 'wma' }), (e) => e.code === 'usage' && /mp3, m4a, flac, wav, ogg/.test(e.message));
  assert.throws(() => plan.normaliseOptions({ quality: 'ultra' }), (e) => e.code === 'usage');
  assert.throws(() => plan.normaliseOptions({ beside: true, output: '/x' }), (e) => e.code === 'usage');
});

test('the presets mean what the help says, in bitrate terms', () => {
  const stereo = { channels: 2, sampleRate: 44100, bitsPerSample: 16 };
  assert.deepEqual([plan.settingsFor('mp3', 'voice', stereo).bitrateKbps, plan.settingsFor('mp3', 'voice', stereo).channels], [64, 1]);
  assert.deepEqual([plan.settingsFor('mp3', 'music', stereo).bitrateKbps, plan.settingsFor('mp3', 'music', stereo).channels], [192, 2]);
  assert.equal(plan.settingsFor('mp3', 'best', stereo).bitrateKbps, 320);
  assert.equal(plan.settingsFor('m4a', 'best', stereo).bitrateKbps, 256);
  assert.equal(plan.settingsFor('ogg', 'music', stereo).bitrateKbps, 160);
  // A mono source stays mono at any preset: never upmixed.
  assert.equal(plan.settingsFor('mp3', 'best', { channels: 1, sampleRate: 44100 }).channels, 1);
});

test('lossless formats ignore the preset and keep the source rate and channels', () => {
  const src = { channels: 2, sampleRate: 96000, bitsPerSample: 24 };
  for (const q of plan.QUALITY_NAMES) {
    const s = plan.settingsFor('flac', q, src);
    assert.deepEqual([s.bitrateKbps, s.channels, s.sampleRate, s.lossless], [null, 2, 96000, true]);
  }
  for (const q of plan.QUALITY_NAMES) {
    assert.equal(plan.settingsFor('wav', q, src).codec, 'pcm_s24le', q);
    assert.equal(plan.settingsFor('wav', q, { ...src, bitsPerSample: 32 }).codec, 'pcm_s32le', q);
    assert.equal(plan.settingsFor('wav', q, { ...src, bitsPerSample: 16 }).codec, 'pcm_s16le', q);
  }
});

test('lossy output never lands on a rate players trip over', () => {
  assert.equal(plan.chooseRate('mp3', 8000), 16000);
  assert.equal(plan.chooseRate('mp3', 11025), 16000);
  assert.equal(plan.chooseRate('mp3', 22050), 22050);
  assert.equal(plan.chooseRate('mp3', 44100), 44100);
  assert.equal(plan.chooseRate('mp3', 96000), 48000);
  assert.equal(plan.chooseRate('mp3', 88200), 48000);
  assert.equal(plan.chooseRate('mp3', 37800), 32000);
  assert.equal(plan.chooseRate('wav', 8000), 8000);
});

test('a folder gives a sibling folder named for the format, structure kept', () => {
  const p = plan.buildPlan([entry('calls/may/a.wav'), entry('b.flac')], {});
  assert.deepEqual(p.items.map((i) => i.output), ['/in/Recordings (mp3)/b.mp3', '/in/Recordings (mp3)/calls/may/a.mp3']);
  assert.deepEqual(p.outputRoots, ['/in/Recordings (mp3)']);
  assert.equal(plan.buildPlan([entry('a.wav')], { to: 'm4a' }).outputRoots[0], '/in/Recordings (m4a)');
});

test('loose files: one is named after itself, several after their folder', () => {
  const one = entry('call.amr', { root: '/in/Recordings/call.amr', rootKind: 'file', rel: 'call.amr', path: '/in/Recordings/call.amr' });
  assert.equal(plan.buildPlan([one], {}).items[0].output, '/in/Recordings/call (mp3)/call.mp3');
  const two = [entry('a.wav'), entry('b.wav')].map((e) => ({ ...e, root: e.path, rootKind: 'file', rel: e.name }));
  assert.deepEqual(plan.buildPlan(two, {}).items.map((i) => i.output), ['/in/Recordings/Recordings (mp3)/a.mp3', '/in/Recordings/Recordings (mp3)/b.mp3']);
});

test('--beside puts each result next to its original', () => {
  const p = plan.buildPlan([entry('calls/a.wav')], { beside: true });
  assert.equal(p.items[0].output, '/in/Recordings/calls/a.mp3');
  assert.deepEqual(p.outputRoots, []);
});

test('-o puts everything in that folder and keeps the sub-folders', () => {
  const p = plan.buildPlan([entry('calls/a.wav')], { output: '/out/all' });
  assert.equal(p.items[0].output, '/out/all/calls/a.mp3');
});

test('names are kept; only the extension changes, dots and spaces and accents included', () => {
  const p = plan.buildPlan([entry('Voice 001.final.v2.m4a'), entry('café – été.wav')], {});
  assert.deepEqual(p.items.map((i) => i.output.split('/').pop()).sort(), ['Voice 001.final.v2.mp3', 'café – été.mp3'].sort());
});

test('two sources with one name get a number, compared without case', () => {
  const p = plan.buildPlan([entry('a.wav'), entry('a.flac'), entry('A.m4a')], {});
  const names = p.items.map((i) => i.output.split('/').pop().toLowerCase());
  assert.equal(new Set(names).size, 3);
  assert.ok(names.includes('a 2.mp3') && names.includes('a 3.mp3'), names.join());
});

test('a file already on disk is never planned over: it is a skip, output-exists', () => {
  const p = plan.buildPlan([entry('a.wav'), entry('b.wav')], {}, { exists: (f) => f.endsWith('/a.mp3') });
  const a = p.items.find((i) => i.rel === 'a.wav');
  assert.deepEqual([a.action, a.reason], ['skip', 'output-exists']);
  assert.equal(p.items.find((i) => i.rel === 'b.wav').action, 'convert');
  assert.equal(p.counts.outputExists, 1);
});

test('an output can never be the input itself, even with --again beside it', () => {
  const p = plan.buildPlan([entry('a.mp3', { probe: { ok: true, codec: 'mp3', durationSec: 5, channels: 2, sampleRate: 44100 } })], { beside: true, again: true }, { exists: (f) => f === '/in/Recordings/a.mp3' });
  assert.equal(p.items[0].action, 'convert');
  assert.equal(p.items[0].output, '/in/Recordings/a 2.mp3');
});

test('already in the target format is skipped unless --again', () => {
  const mp3 = entry('a.mp3', { probe: { ok: true, codec: 'mp3', durationSec: 5, channels: 2, sampleRate: 44100 } });
  const wrongInside = entry('b.mp3', { probe: { ok: true, codec: 'aac', durationSec: 5, channels: 2, sampleRate: 44100 } });
  const p = plan.buildPlan([mp3, wrongInside], {});
  assert.equal(p.items[0].reason, 'already-target');
  assert.equal(p.items[1].action, 'convert');
  assert.equal(plan.buildPlan([mp3], { again: true }).items[0].action, 'convert');
  assert.equal(plan.buildPlan([entry('c.flac', { probe: { ok: true, codec: 'flac', durationSec: 1, channels: 2, sampleRate: 44100 } })], { to: 'flac' }).items[0].reason, 'already-target');
});

test('files that are not sound are passed over, and counted by type', () => {
  const p = plan.buildPlan([entry('a.wav'), entry('x.jpg'), entry('y.jpg'), entry('notes.txt'), entry('Makefile')], {});
  assert.equal(p.counts.passedOver, 4);
  assert.deepEqual(p.passedOverByExt, { jpg: 2, txt: 1, '(no extension)': 1 });
  assert.ok(p.items.filter((i) => i.reason === 'not-audio').every((i) => i.action === 'skip' && i.output === null && /passed over/.test(i.message)));
});

test('unreadable, silent and protected files are refused with their own words', () => {
  const bad = (name, reason) => entry(name, { probe: { ok: false, reason, message: 'x' } });
  const p = plan.buildPlan([bad('a.wav', 'unreadable'), bad('b.mp4', 'no-sound'), bad('c.m4p', 'protected')], {});
  assert.deepEqual(p.items.map((i) => i.reason), ['unreadable', 'no-sound', 'protected']);
  assert.ok(p.items.every((i) => i.action === 'skip' && i.output === null));
  assert.match(p.items[1].message, /no sound/);
  assert.match(p.items[2].message, /copy protected/);
});

test('a format this ffmpeg cannot write stops every file up front', () => {
  const p = plan.buildPlan([entry('a.wav')], { to: 'ogg' }, { caps: { ogg: false } });
  assert.equal(p.items[0].reason, 'unsupported-format');
  assert.equal(p.counts.convert, 0);
});

test('the summary says it the way the job does', () => {
  const entries = [];
  for (let i = 0; i < 5; i++) entries.push(entry(`s${i}.wav`));
  entries.push(entry('m.mp3', { probe: { ok: true, codec: 'mp3', durationSec: 1, channels: 2, sampleRate: 44100 } }));
  entries.push(entry('bad.wav', { probe: { ok: false, reason: 'unreadable' } }));
  entries.push(entry('p.jpg'));
  const p = plan.buildPlan(entries, {});
  assert.equal(p.summaryText, '7 files: 5 will be converted, 1 already MP3, 1 cannot be read. 1 other file passed over.');
  assert.equal(plan.summariseText({ total: 212, passedOver: 0, converted: 205, alreadyTarget: 4, failed: 3 }, 'mp3', { done: true }), '212 files: 205 converted, 4 already MP3, 3 could not be converted.');
  assert.equal(plan.summariseText({ total: 2, passedOver: 2 }, 'mp3'), 'No sound files found. 2 other files passed over.');
  assert.equal(plan.summariseText({ total: 1, passedOver: 0, converted: 1 }, 'mp3', { done: true }), '1 file: 1 converted.');
});

test('the plan is plain data and the same every time', () => {
  const es = [entry('b.wav'), entry('a.flac'), entry('c/d.m4a')];
  const one = plan.buildPlan(es, {});
  const two = plan.buildPlan(es.slice().reverse(), {});
  assert.deepEqual(JSON.parse(JSON.stringify(one)), one);
  assert.deepEqual(two.items.map((i) => i.output), one.items.map((i) => i.output));
});

test('plan.js touches neither the disk nor a process', () => {
  const src = require('node:fs').readFileSync(require.resolve('../src/plan.js'), 'utf8');
  assert.doesNotMatch(src, /require\(['"]node:(fs|child_process|os)['"]\)|require\(['"](fs|child_process)['"]\)|Date\.now|Math\.random/);
});

test('a second run over the same input finds every result already there, even when names clash', () => {
  const es = [entry('call 01.wav'), entry('call 01.m4a'), entry('call 01.flac')];
  const first = plan.buildPlan(es, {});
  const made = new Set(first.items.map((i) => i.output));
  assert.equal(made.size, 3);
  const again = plan.buildPlan(es, {}, { exists: (f) => made.has(f) });
  assert.equal(again.counts.convert, 0);
  assert.deepEqual(again.items.map((i) => i.reason), ['output-exists', 'output-exists', 'output-exists']);
  // And with one of the three missing, only that one is made, at its own name.
  const gone = first.items[1].output;
  const some = plan.buildPlan(es, {}, { exists: (f) => made.has(f) && f !== gone });
  assert.deepEqual(some.items.filter((i) => i.action === 'convert').map((i) => i.output), [gone]);
});

test('Mac resource files (._name) and other hidden leftovers are passed over, not read as sound', () => {
  assert.equal(plan.classifyName('._tone.wav'), 'other');
  assert.equal(plan.classifyName('tone.wav'), 'audio');
  assert.equal(plan.classifyName('.DS_Store'), 'other');
  assert.equal(plan.classifyName('Thumbs.db'), 'other');
});

test('a file already in the target format claims its own name, so a sibling that would land on it is numbered', () => {
  const wav = entry('same-stem.wav');
  const flac = entry('same-stem.flac', { probe: { ok: true, codec: 'flac', durationSec: 10, channels: 2, sampleRate: 44100, bitsPerSample: 16, tags: {} } });
  const onDisk = new Set(['/in/Recordings/same-stem.wav', '/in/Recordings/same-stem.flac']);
  const exists = (f) => onDisk.has(f);
  const p = plan.buildPlan([wav, flac], { to: 'wav', beside: true }, { exists });
  const byName = Object.fromEntries(p.items.map((i) => [i.source.name, i]));
  assert.equal(byName['same-stem.wav'].reason, 'already-target');
  assert.equal(byName['same-stem.flac'].action, 'convert');
  assert.equal(byName['same-stem.flac'].output, '/in/Recordings/same-stem 2.wav');
  // A rerun, with the copy now on disk and read as an input too, adds nothing new.
  onDisk.add('/in/Recordings/same-stem 2.wav');
  const copy = entry('same-stem 2.wav');
  const again = plan.buildPlan([wav, flac, copy], { to: 'wav', beside: true }, { exists });
  assert.equal(again.counts.convert, 0);
  assert.equal(again.items.find((i) => i.source.name === 'same-stem.flac').reason, 'output-exists');
});

test('loose files beside: an MP3 in the way of a WAV is a clash, not earlier work', () => {
  const mp3 = entry('speech.mp3', { rootKind: 'file', probe: { ok: true, codec: 'mp3', durationSec: 10, channels: 1, sampleRate: 44100, tags: {} } });
  const wav = entry('speech.wav', { rootKind: 'file' });
  const exists = (f) => f === '/in/Recordings/speech.mp3' || f === '/in/Recordings/speech.wav';
  const p = plan.buildPlan([wav, mp3], { to: 'mp3', looseFiles: 'beside' }, { exists });
  const w = p.items.find((i) => i.source.name === 'speech.wav');
  assert.equal(w.action, 'convert');
  assert.equal(w.output, '/in/Recordings/speech 2.mp3');
  assert.equal(p.counts.outputExists, 0);
});

test('a preset is asked for no more than the encoder can do at the output rate', () => {
  const phone = { channels: 1, sampleRate: 8000, bitsPerSample: 16 };
  assert.equal(plan.settingsFor('mp3', 'best', phone).bitrateKbps, 160);
  assert.equal(plan.settingsFor('mp3', 'music', phone).bitrateKbps, 160);
  assert.equal(plan.settingsFor('mp3', 'best', { channels: 2, sampleRate: 44100 }).bitrateKbps, 320);
  assert.equal(plan.settingsFor('mp3', 'best', { channels: 2, sampleRate: 22050 }).bitrateKbps, 160);
  assert.equal(plan.settingsFor('ogg', 'best', phone).bitrateKbps, 96);
  assert.equal(plan.settingsFor('ogg', 'music', phone).bitrateKbps, 96);
  assert.equal(plan.settingsFor('ogg', 'best', { channels: 2, sampleRate: 8000 }).bitrateKbps, 192);
  assert.equal(plan.settingsFor('ogg', 'best', { channels: 2, sampleRate: 44100 }).bitrateKbps, 256);
  assert.equal(plan.settingsFor('m4a', 'best', phone).bitrateKbps, 256);
  assert.equal(plan.settingsFor('flac', 'best', phone).bitrateKbps, null);
});

function winEntry(winPath, rootKind, root) {
  const p = winPath.split('\\').join('/');
  const name = p.slice(p.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  // As the scan gives them: a dropped file is its own root, a dropped folder keeps the slash a drive root has.
  const r = rootKind === 'file' ? p : root.split('\\').join('/');
  const rel = rootKind === 'file' ? name : p.slice(r.replace(/\/+$/, '').length + 1);
  return entry(rel, { root: r, rootKind, path: p, name, ext });
}

test('a network path keeps its leading double slash in every output', () => {
  assert.equal(plan.join('//server/share/Calls', 'a (mp3)'), '//server/share/Calls/a (mp3)');
  assert.equal(plan.join('/a//b', 'c'), '/a/b/c');
  assert.equal(plan.join('C:/a', '', 'b//c'), 'C:/a/b/c');
  const one = winEntry('\\\\server\\share\\Calls\\a.amr', 'file');
  assert.equal(plan.buildPlan([one], {}).items[0].output, '//server/share/Calls/a (mp3)/a.mp3');
  assert.equal(plan.buildPlan([one], { beside: true }).items[0].output, '//server/share/Calls/a.mp3');
  const folder = winEntry('\\\\server\\share\\Calls\\sub\\a.amr', 'folder', '\\\\server\\share\\Calls');
  const p = plan.buildPlan([folder], {});
  assert.equal(p.items[0].output, '//server/share/Calls (mp3)/sub/a.mp3');
  assert.deepEqual(p.outputRoots, ['//server/share/Calls (mp3)']);
  const two = [winEntry('\\\\server\\share\\Calls\\a.amr', 'file'), winEntry('\\\\server\\share\\Calls\\b.amr', 'file')];
  assert.deepEqual(plan.buildPlan(two, {}).items.map((i) => i.output), ['//server/share/Calls/Calls (mp3)/a.mp3', '//server/share/Calls/Calls (mp3)/b.mp3']);
});

test('a drive root gives a results folder with a valid name', () => {
  assert.equal(plan.outputRootFor('D:\\', 'folder', 'mp3'), 'D:/D (mp3)');
  assert.equal(plan.outputRootFor('D:/', 'folder', 'm4a'), 'D:/D (m4a)');
  const d = winEntry('D:\\Calls\\a.amr', 'folder', 'D:\\');
  const p = plan.buildPlan([d], {});
  assert.equal(p.outputRoots[0], 'D:/D (mp3)');
  assert.equal(p.items[0].output, 'D:/D (mp3)/Calls/a.mp3');
  // A file at a drive root is fine, and so are two of them.
  assert.equal(plan.buildPlan([winEntry('D:\\a.wav', 'file')], {}).items[0].output, 'D:/a (mp3)/a.mp3');
  const two = [winEntry('D:\\a.wav', 'file'), winEntry('D:\\b.wav', 'file')];
  assert.deepEqual(plan.buildPlan(two, {}).items.map((i) => i.output), ['D:/D (mp3)/a.mp3', 'D:/D (mp3)/b.mp3']);
  assert.equal(plan.outputRootFor('/', 'folder', 'mp3'), '/Converted (mp3)');
});

test('a chosen bitrate takes the place of the preset, held to what the encoder can do', () => {
  const stereo = { channels: 2, sampleRate: 44100 };
  assert.equal(plan.normaliseOptions({ bitrate: '128k' }).bitrate, 128);
  assert.equal(plan.normaliseOptions({ bitrate: '96' }).bitrate, 96);
  for (const bad of ['fast', '0k', '31k', '321k', '128000', '1.5k', '-128k']) {
    assert.throws(() => plan.normaliseOptions({ bitrate: bad }), (e) => e.code === 'usage' && /32k to 320k/.test(e.message), bad);
  }
  assert.throws(() => plan.normaliseOptions({ to: 'flac', bitrate: '128k' }), (e) => e.code === 'usage' && /no bitrate to choose/.test(e.message));
  assert.equal(plan.settingsFor('mp3', 'best', stereo, 128).bitrateKbps, 128);
  assert.deepEqual([plan.settingsFor('mp3', 'voice', stereo, 128).bitrateKbps, plan.settingsFor('mp3', 'voice', stereo, 128).channels], [128, 1]);
  assert.equal(plan.settingsFor('mp3', 'music', { channels: 1, sampleRate: 8000 }, 320).bitrateKbps, 160);
  assert.equal(plan.settingsFor('ogg', 'music', stereo, 32).bitrateKbps, 48);
});

test('a result under a later number is still found when the one before it is gone', () => {
  const there = new Set(['/in/Recordings (mp3)/a 2.mp3']);
  const env = { exists: (p) => there.has(p), done: (p) => p.endsWith('a 2.mp3') };
  const [item] = plan.buildPlan([entry('a.wav')], {}, env).items;
  assert.equal(item.reason, 'output-exists');
  assert.equal(item.output, '/in/Recordings (mp3)/a 2.mp3');
  // Where "a 2" is another source's own name, its result is left to it.
  const two = plan.buildPlan([entry('a.wav'), entry('a 2.wav')], {}, env).items;
  assert.deepEqual(two.map((i) => `${i.rel}:${i.action}`).sort(), ['a 2.wav:skip', 'a.wav:convert']);
});
