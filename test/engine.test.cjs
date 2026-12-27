'use strict';

/* engine.cjs against real ffmpeg on small generated sound.   node test/engine.test.cjs */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const engine = require('../src/engine.cjs');
const plan = require('../src/plan.js');
const { bins, tmp, tone, dated, probe, walk } = require('./fixtures.cjs');

const B = bins();

async function prep(inputs, options = {}) { return engine.prepare(B, inputs, options, engine.makeControl()); }
async function go(inputs, options = {}) {
  const p = await prep(inputs, options);
  const events = [];
  const summary = await engine.convert(B, p, engine.makeControl(), (e) => events.push(e));
  return { p, events, summary };
}

test('capabilities say what this ffmpeg can write', async () => {
  const caps = await engine.capabilities(B);
  assert.equal(typeof caps.mp3, 'boolean');
  assert.equal(caps.mp3, true, 'the family build must carry libmp3lame');
  assert.equal(caps.flac && caps.wav && caps.m4a, true);
});

test('scan walks sub-folders, reads no contents, and reports a missing input', async () => {
  const d = tmp('scan');
  tone(path.join(d, 'In', 'a', 'b', 'x.wav'), { seconds: 1 });
  fs.writeFileSync(path.join(d, 'In', 'notes.txt'), 'hi');
  const { entries, missing } = await engine.scan([path.join(d, 'In'), path.join(d, 'nope.wav')]);
  assert.deepEqual(entries.map((e) => e.rel).sort(), ['a/b/x.wav', 'notes.txt']);
  assert.deepEqual(entries.map((e) => e.kind).sort(), ['audio', 'other']);
  assert.equal(missing.length, 1);
  assert.equal(missing[0].top, true);
});

test('a folder of mixed sound becomes MP3 with names, folders and dates kept', async () => {
  const d = tmp('mixed');
  const root = path.join(d, 'Recordings');
  dated(tone(path.join(root, 'calls', 'may', 'one.wav'), { rate: 8000 }), '1999-07-04T15:30:00Z');
  dated(tone(path.join(root, 'music', 'two.flac'), { channels: 2 }), '2003-01-02T03:04:05Z');
  tone(path.join(root, 'music', 'three.m4a'), { args: ['-c:a', 'aac'] });
  const { summary, events } = await go([root]);
  assert.equal(summary.converted, 3);
  assert.equal(summary.exit, 0);
  assert.equal(summary.text, '3 files: 3 converted.');
  const out = path.join(d, 'Recordings (mp3)');
  assert.deepEqual(walk(out).map((f) => path.relative(out, f).split(path.sep).join('/')), ['calls/may/one.mp3', 'music/three.mp3', 'music/two.mp3']);
  assert.equal(fs.statSync(path.join(out, 'calls/may/one.mp3')).mtime.toISOString(), '1999-07-04T15:30:00.000Z');
  assert.equal(fs.statSync(path.join(out, 'music/two.mp3')).mtime.toISOString(), '2003-01-02T03:04:05.000Z');
  assert.equal(probe(path.join(out, 'music/two.mp3')).streams[0].codec_name, 'mp3');
  // The 8 kHz source is not left at a rate players trip over.
  assert.equal(probe(path.join(out, 'calls/may/one.mp3')).streams[0].sample_rate, '16000');
  // Originals untouched.
  assert.equal(fs.existsSync(path.join(root, 'calls/may/one.wav')), true);
  const kinds = events.map((e) => e.type);
  assert.equal(kinds[0], 'start');
  assert.equal(kinds[kinds.length - 1], 'done');
  assert.equal(events.filter((e) => e.type === 'file-done').length, 3);
});

test('created dates: kept where the system allows, and the result says which', async () => {
  const d = tmp('birth');
  const src = dated(tone(path.join(d, 'In', 'a.wav')), '2001-02-03T04:05:06Z');
  const { events } = await go([src], {});
  const done = events.find((e) => e.type === 'file-done');
  assert.equal(done.result.dates.modified, true);
  if (process.platform === 'linux') assert.equal(done.result.dates.created, 'unavailable');
  else assert.ok(['kept', 'not-kept'].includes(done.result.dates.created));
  if (process.platform === 'darwin') {
    // Setting the modified time back drags the birth time with it.
    assert.equal(done.result.dates.created, 'kept');
    assert.ok(Math.abs(fs.statSync(done.output).birthtimeMs - fs.statSync(src).birthtimeMs) < 2000);
  }
});

test('tags and a cover picture come across', async () => {
  const d = tmp('tags');
  const cover = path.join(d, 'cover.png');
  require('node:child_process').spawnSync(B.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=64x64:d=1', '-frames:v', '1', cover]);
  const src = path.join(d, 'In', 'song.flac');
  fs.mkdirSync(path.dirname(src), { recursive: true });
  require('node:child_process').spawnSync(B.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=d=2', '-i', cover, '-map', '0', '-map', '1', '-c:a', 'flac', '-disposition:v', 'attached_pic',
    '-metadata', 'title=Old Song', '-metadata', 'artist=Someone', '-metadata', 'album=Ancient', '-metadata', 'date=1998', '-metadata', 'comment=hello', src]);
  const { events } = await go([path.dirname(src)]);
  const done = events.find((e) => e.type === 'file-done');
  assert.equal(done.result.tags, 'kept');
  const t = probe(done.output);
  const tags = Object.fromEntries(Object.entries(t.format.tags || {}).map(([k, v]) => [k.toLowerCase(), v]));
  assert.equal(tags.title, 'Old Song');
  assert.equal(tags.artist, 'Someone');
  assert.equal(tags.album, 'Ancient');
  assert.match(tags.date || tags.tyer || '', /1998/);
  assert.equal(tags.comment, 'hello');
  assert.ok(t.streams.some((s) => s.codec_type === 'video'), 'cover picture kept');
});

test('the sound out of a video file', async () => {
  const d = tmp('video');
  const v = path.join(d, 'In', 'clip.mp4');
  fs.mkdirSync(path.dirname(v), { recursive: true });
  require('node:child_process').spawnSync(B.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=d=2', '-f', 'lavfi', '-i', 'color=s=64x64:d=2', '-shortest', '-c:v', 'mpeg4', v]);
  const { summary, events } = await go([v]);
  assert.equal(summary.converted, 1);
  const out = events.find((e) => e.type === 'file-done').output;
  assert.deepEqual(probe(out).streams.map((s) => s.codec_type).filter((t) => t !== 'video'), ['audio']);
});

test('a video with no sound fails that file with no-sound and the rest go on', async () => {
  const d = tmp('silent');
  const root = path.join(d, 'In');
  fs.mkdirSync(root, { recursive: true });
  require('node:child_process').spawnSync(B.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=s=64x64:d=1', '-c:v', 'mpeg4', path.join(root, 'mute.mp4')]);
  tone(path.join(root, 'ok.wav'));
  const { summary, events } = await go([root]);
  assert.equal(summary.converted, 1);
  assert.equal(summary.failed, 1);
  assert.equal(summary.exit, 3);
  assert.deepEqual(events.filter((e) => e.type === 'file-failed').map((e) => e.code), ['no-sound']);
});

test('garbage named like sound is unreadable, and says so', async () => {
  const d = tmp('garbage');
  const root = path.join(d, 'In');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'bad.wav'), 'this is not audio at all');
  const { summary, events } = await go([root]);
  assert.equal(summary.exit, 1);
  assert.equal(summary.ok, false);
  assert.equal(events.find((e) => e.type === 'file-failed').code, 'unreadable');
  assert.equal(fs.existsSync(path.join(d, 'In (mp3)')), false, 'no empty output folder left');
});

test('already-MP3 is left alone, with --again it is converted again under a new name beside it', async () => {
  const d = tmp('again');
  const root = path.join(d, 'In');
  tone(path.join(root, 'a.mp3'), { args: ['-c:a', 'libmp3lame'] });
  const first = await go([root]);
  assert.equal(first.summary.alreadyTarget, 1);
  assert.equal(first.summary.converted, 0);
  assert.equal(first.summary.exit, 0);
  assert.equal(fs.existsSync(path.join(d, 'In (mp3)')), false);
  const again = await go([root], { again: true });
  assert.equal(again.summary.converted, 1);
  assert.equal(fs.existsSync(path.join(d, 'In (mp3)', 'a.mp3')), true);
});

test('each other format: m4a, flac, wav (ogg where this ffmpeg has libvorbis)', async () => {
  const caps = await engine.capabilities(B);
  for (const to of ['m4a', 'flac', 'wav', 'ogg']) {
    if (!caps[to]) continue;
    const d = tmp(`to-${to}`);
    const src = tone(path.join(d, 'In', 'a.aif'), { channels: 2 });
    const { summary, events } = await go([src], { to });
    assert.equal(summary.converted, 1, to);
    const out = events.find((e) => e.type === 'file-done').output;
    assert.ok(out.endsWith(`.${to}`));
    assert.equal(probe(out).streams.find((s) => s.codec_type === 'audio').channels, 2);
  }
});

test('voice is mono and small, music is bigger, best is bigger still', async () => {
  const d = tmp('presets');
  const src = tone(path.join(d, 'In', 'a.wav'), { channels: 2, seconds: 8, hz: 300, args: ['-af', 'aeval=sin(2*PI*300*t)+0.2*random(0)|sin(2*PI*500*t)+0.2*random(1)'] });
  const size = {};
  for (const q of ['voice', 'music', 'best']) {
    const dest = path.join(d, `out-${q}`);
    const { events } = await go([src], { quality: q, output: dest });
    const done = events.find((e) => e.type === 'file-done');
    size[q] = done.bytes;
    if (q === 'voice') assert.equal(probe(done.output).streams[0].channels, 1);
    else assert.equal(probe(done.output).streams[0].channels, 2);
  }
  assert.ok(size.voice < size.music && size.music < size.best, JSON.stringify(size));
});

test('progress events climb to the end and carry both percentages', async () => {
  const d = tmp('progress');
  tone(path.join(d, 'In', 'a.wav'), { seconds: 30, channels: 2 });
  const { events } = await go([path.join(d, 'In')]);
  const prog = events.filter((e) => e.type === 'progress');
  for (const e of prog) assert.ok(e.filePercent >= 0 && e.filePercent <= 100 && e.overallPercent >= 0 && e.overallPercent <= 100);
  for (let i = 1; i < prog.length; i++) assert.ok(prog[i].overallPercent >= prog[i - 1].overallPercent);
});

test('a plan is plain data: it survives a JSON round trip and still converts', async () => {
  const d = tmp('ipc');
  tone(path.join(d, 'In', 'a.wav'));
  const p = JSON.parse(JSON.stringify(await prep([path.join(d, 'In')])));
  const summary = await engine.convert(B, p, engine.makeControl(), () => {});
  assert.equal(summary.converted, 1);
});

/* Running again: "done before" is a result made from this source with these settings, nothing else. */

const OLD = '2019-03-04T10:00:00Z';
const names = (dir) => walk(dir).map((f) => path.basename(f));
const tagsOf = (f) => Object.fromEntries(Object.entries(probe(f).format.tags || {}).map(([k, v]) => [k.toLowerCase(), v]));

test('the same run again is done before, for every format and with tags and a bitrate', async () => {
  const d = tmp('same');
  const root = path.join(d, 'In');
  dated(tone(path.join(root, 'a.wav'), { rate: 16000, args: ['-metadata', 'title=T', '-metadata', 'date=2001'] }), OLD);
  dated(tone(path.join(root, 'b.flac'), { channels: 2, args: ['-metadata', 'title=U', '-metadata', 'album_artist=V'] }), OLD);
  for (const to of ['mp3', 'm4a', 'flac', 'wav', 'ogg']) {
    for (const quality of ['voice', 'music']) {
      const out = path.join(d, `${to}-${quality}`);
      const first = await go([root], { to, quality, output: out, again: true });
      const second = await go([root], { to, quality, output: out, again: true });
      assert.deepEqual([first.summary.converted, second.summary.converted, second.summary.outputExists], [2, 0, 2], `${to} ${quality}`);
    }
  }
});

test('an M4A from before the bit rate was marked is done before; a marked one of another bit rate is not', async () => {
  const d = tmp('unmarked');
  const src = path.join(d, 'In', 'a.wav');
  dated(tone(src, { channels: 2 }), OLD);
  const run = (quality) => go([path.dirname(src)], { to: 'm4a', quality });
  await run('music');
  const out = path.join(d, 'In (m4a)', 'a.m4a');
  assert.equal((await run('voice')).summary.converted, 1, 'marked, and another quality was asked for');
  fs.unlinkSync(path.join(d, 'In (m4a)', 'a 2.m4a'));
  const plain = path.join(d, 'plain.m4a');
  const made = require('node:child_process').spawnSync(B.ffmpeg, ['-v', 'error', '-y', '-i', out, '-c', 'copy', '-metadata:s:a:0', 'handler_name=SoundHandler', plain]);
  assert.equal(made.status, 0, String(made.stderr));
  fs.renameSync(plain, out);
  dated(out, OLD);
  assert.equal((await run('music')).summary.converted, 0, 'nothing says it is another bit rate');
});

test('a different recording under an old name is converted, never taken as done before', async () => {
  for (const [what, was, now, date] of [
    ['longer', { seconds: 3 }, { seconds: 8 }, '2020-01-01T00:00:00Z'],
    ['same date, a little longer', { seconds: 4 }, { seconds: 4.6 }, OLD],
    ['same date and length, other rate and channels', { rate: 8000 }, { channels: 2 }, OLD],
    ['same length, saved again later', {}, { hz: 900 }, '2019-03-04T10:02:00Z'],
  ]) {
    const d = tmp('changed');
    const src = path.join(d, 'In', 'a.wav');
    dated(tone(src, was), OLD);
    await go([path.dirname(src)]);
    const out = path.join(d, 'In (mp3)', 'a.mp3');
    const before = fs.readFileSync(out);
    dated(tone(src, now), date);
    const second = await go([path.dirname(src)]);
    assert.equal(second.summary.converted, 1, what);
    assert.deepEqual(names(path.dirname(out)), ['a 2.mp3', 'a.mp3'], what);
    assert.ok(fs.readFileSync(out).equals(before), what);
    assert.equal((await go([path.dirname(src)])).summary.converted, 0, `${what}: and then it is done`);
  }
});

test('changed tags or another quality make a new file', async () => {
  const d = tmp('settings');
  const src = path.join(d, 'In', 'a.flac');
  dated(tone(src, { rate: 16000, args: ['-metadata', 'title=Wrong'] }), OLD);
  await go([path.dirname(src)]);
  dated(tone(src, { rate: 16000, args: ['-metadata', 'title=Right'] }), OLD);
  assert.equal((await go([path.dirname(src)])).summary.converted, 1);
  assert.equal(tagsOf(path.join(d, 'In (mp3)', 'a 2.mp3')).title, 'Right');
  assert.equal((await go([path.dirname(src)], { quality: 'voice' })).summary.converted, 1);
  assert.equal((await go([path.dirname(src)], { quality: 'voice' })).summary.converted, 0);
  await go([path.dirname(src)], { to: 'm4a' });
  assert.equal((await go([path.dirname(src)], { to: 'm4a', quality: 'voice' })).summary.converted, 1);
  assert.equal((await go([path.dirname(src)], { to: 'm4a', quality: 'voice' })).summary.converted, 0);
});

test('an empty file, or another one written during the run, is left alone and a new name is used', async () => {
  const d = tmp('leftover');
  const src = dated(tone(path.join(d, 'In', 'a.wav')), OLD);
  const out = path.join(d, 'out');
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, 'a.mp3'), '');
  dated(path.join(out, 'a.mp3'), OLD);
  assert.equal((await go([src], { output: out })).summary.converted, 1);
  assert.equal(fs.statSync(path.join(out, 'a.mp3')).size, 0);
  assert.ok(fs.statSync(path.join(out, 'a 2.mp3')).size > 0);

  const p = await prep([src]);
  const late = p.items[0].output;
  fs.mkdirSync(path.dirname(late), { recursive: true });
  fs.writeFileSync(late, 'written while the run went');
  const events = [];
  const summary = await engine.convert(B, p, engine.makeControl(), (e) => events.push(e));
  assert.deepEqual([summary.converted, summary.outputExists], [1, 0]);
  assert.equal(fs.readFileSync(late, 'utf8'), 'written while the run went');
  assert.equal(events.find((e) => e.type === 'file-done').output, path.join(path.dirname(late), 'a 2.mp3'));
});

test('beside the originals: a second run makes nothing, and a file added later is the one converted', async () => {
  const d = tmp('beside-again');
  const root = path.join(d, 'b');
  dated(tone(path.join(root, 'memo.wav')), OLD);
  await go([root], { beside: true });
  for (let i = 0; i < 2; i++) assert.equal((await go([root], { beside: true })).summary.converted, 0);
  assert.deepEqual(names(root), ['memo.mp3', 'memo.wav']);

  const rec = path.join(d, 'rec');
  dated(tone(path.join(rec, 'memo.wav')), OLD);
  await go([rec]);
  dated(tone(path.join(rec, 'memo.m4a'), { seconds: 6 }), '2019-04-01T00:00:00Z');
  const { events } = await go([rec]);
  assert.deepEqual(events.filter((e) => e.type === 'file-done').map((e) => path.basename(e.input)), ['memo.m4a']);
});

test('the copies this tool made are not taken as sources', async () => {
  const d = tmp('own');
  dated(tone(path.join(d, 't', 'sub', 'a.wav')), OLD);
  await go([path.join(d, 't', 'sub')]);
  let r = await go([path.join(d, 't')], { to: 'm4a' });
  assert.deepEqual([r.summary.converted, r.summary.outputExists], [1, 1], 'a results folder inside');

  dated(tone(path.join(d, 'src', 'a.wav')), OLD);
  await go([path.join(d, 'src')], { output: path.join(d, 'src', 'mine') });
  r = await go([path.join(d, 'src')], { to: 'flac' });
  assert.equal(r.summary.converted, 1, 'a folder named with -o');

  // Originals from a recorder carry no ffmpeg mark: bitexact writes none.
  const m = path.join(d, 'm');
  dated(tone(path.join(m, 'memo.m4a'), { args: ['-fflags', '+bitexact', '-flags:a', '+bitexact'] }), OLD);
  await go([m], { beside: true });
  r = await go([m], { to: 'flac' });
  assert.equal(r.summary.converted, 1);
  assert.deepEqual(names(path.join(d, 'm (flac)')), ['memo.flac']);
  assert.equal(tone(path.join(d, 'alone', 'x.mp3')).length > 0, true);
  assert.equal((await go([path.join(d, 'alone')], { to: 'wav' })).summary.converted, 1, 'a copy on its own is converted');
});

/* Tags and pictures: kept where the new format holds them, and named when it does not. */

const ff = (args) => assert.equal(require('node:child_process').spawnSync(B.ffmpeg, ['-v', 'error', '-y', ...args]).status, 0, args.join(' '));
const meta = (o) => Object.entries(o).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]);

test('tags a format cannot hold are named, and the result does not say "kept"', async () => {
  const d = tmp('lost');
  const src = path.join(d, 'a.flac');
  ff(['-f', 'lavfi', '-i', 'sine=d=2', ...meta({ title: 'T', album_artist: 'AA', composer: 'C', date: '1999', disc: '1', lyrics: 'L', publisher: 'P' }), src]);
  const done = async (to) => (await go([src], { to, output: path.join(d, to) })).events.find((e) => e.type === 'file-done').result;
  for (const to of ['mp3', 'ogg']) {
    const r = await done(to);
    assert.deepEqual([r.tags, r.tagsLost], ['kept', undefined], to);
  }
  const wav = await done('wav');
  assert.equal(wav.tags, 'partly');
  assert.deepEqual(wav.tagsLost, ['album_artist', 'composer', 'disc', 'lyrics', 'publisher']);
  const m4a = await done('m4a');
  assert.equal(m4a.tags, 'partly');
  assert.deepEqual(m4a.tagsLost, ['publisher']);
});

test('a year under another name and lyrics with a language come across', async () => {
  const d = tmp('alias');
  const wma = path.join(d, 'a.wma');
  ff(['-f', 'lavfi', '-i', 'sine=d=2', ...meta({ title: 'T', 'WM/Year': '1999' }), wma]);
  const mp3 = path.join(d, 'b.mp3');
  ff(['-f', 'lavfi', '-i', 'sine=d=2', ...meta({ title: 'T', 'lyrics-eng': 'one', 'lyrics-fra': 'deux' }), mp3]);
  const { events } = await go([wma, mp3], { to: 'm4a', output: path.join(d, 'out') });
  const made = events.filter((e) => e.type === 'file-done').map((e) => e.result);
  assert.deepEqual(made.map((r) => [r.tags, r.tagsLost]), [['kept', undefined], ['kept', undefined]]);
  assert.equal(tagsOf(made[0].output).date, '1999');
  assert.equal(tagsOf(made[1].output).lyrics, 'one\n\ndeux');
});

test('every cover picture comes across with the front first, and a format with none says so', async () => {
  const d = tmp('covers');
  for (const c of ['red', 'blue']) ff(['-f', 'lavfi', '-i', `color=${c}:s=64x64:d=1`, '-frames:v', '1', path.join(d, `${c}.png`)]);
  const src = path.join(d, 'two.mp3');
  ff(['-f', 'lavfi', '-i', 'sine=d=2', '-i', path.join(d, 'red.png'), '-i', path.join(d, 'blue.png'), '-map', '0', '-map', '1', '-map', '2',
    '-c:v', 'copy', '-disposition:v', 'attached_pic', '-metadata:s:v:0', 'comment=Cover (back)', '-metadata:s:v:1', 'comment=Cover (front)', src]);
  const firstColour = (f) => require('node:child_process').spawnSync(B.ffmpeg, ['-v', 'error', '-i', f, '-map', '0:v:0', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']).stdout;
  for (const to of ['m4a', 'flac', 'mp3']) {
    const { events } = await go([src], { to, again: true, output: path.join(d, to) });
    const r = events.find((e) => e.type === 'file-done').result;
    assert.equal(probe(r.output).streams.filter((s) => s.codec_type === 'video').length, 2, to);
    assert.ok(firstColour(r.output)[2] > 200, `${to}: the front, which is blue, is first`);
    assert.equal(r.picturesLost, undefined);
    assert.equal((await go([src], { to, again: true, output: path.join(d, to) })).summary.converted, 0, `${to}: then done`);
  }
  for (const to of ['wav', 'ogg']) {
    const { events } = await go([src], { to, output: path.join(d, to) });
    assert.equal(events.find((e) => e.type === 'file-done').result.picturesLost, 2, to);
  }
});

/* Mixing down to fewer channels must not lose the sound. */

const loudest = (f) => Number(/max_volume: (\S+) dB/.exec(require('node:child_process').spawnSync(B.ffmpeg, ['-hide_banner', '-i', f, '-map', '0:a', '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' }).stderr)[1]);

test('channels that cancel out, or one unlabelled channel, still come out as loud as they were', async () => {
  const d = tmp('mix');
  const make = (name, expr) => { const f = path.join(d, `${name}.wav`); ff(['-f', 'lavfi', '-i', `aevalsrc=${expr}:d=3:s=16000`, f]); return f; };
  const tone_ = '0.5*sin(440*2*PI*t)';
  const six = make('six', `0|0|0|${tone_}|0|0`);
  const bytes = fs.readFileSync(six);
  const fmtAt = bytes.indexOf('fmt ') + 8;
  if (bytes.readUInt16LE(fmtAt) === 0xfffe) bytes.writeUInt32LE(0, fmtAt + 20); // no channel mask: unlabelled
  fs.writeFileSync(six, bytes);
  for (const [src, options] of [[make('anti', `${tone_}|-${tone_}`), { quality: 'voice' }], [make('rev', `${tone_}|-0.45*sin(440*2*PI*t)`), { quality: 'voice' }], [six, { quality: 'voice' }], [six, {}]]) {
    const { events } = await go([src], { ...options, output: path.join(d, `out-${options.quality || 'music'}`) });
    const out = events.find((e) => e.type === 'file-done').output;
    assert.ok(loudest(out) > -8, `${path.basename(src)} ${options.quality}: ${loudest(out)} dB`);
  }
  // A stereo recording with sound on one side only mixes as it always did, at half the level.
  const side = (await go([make('side', `${tone_}|0`)], { quality: 'voice', output: path.join(d, 'side') })).events.find((e) => e.type === 'file-done').output;
  assert.ok(loudest(side) < -10 && loudest(side) > -14, `${loudest(side)} dB`);
});

test('a file that stops part way, or says it is far longer than it is, is damaged and not converted', async () => {
  const d = tmp('cut');
  const root = path.join(d, 'In');
  const cut = tone(path.join(root, 'cut.wav'), { seconds: 20 });
  fs.truncateSync(cut, Math.round(fs.statSync(cut).size * 0.4));
  const opus = tone(path.join(root, 'cut.opus'), { seconds: 20, args: ['-c:a', 'opus', '-strict', '-2'] });
  fs.truncateSync(opus, Math.round(fs.statSync(opus).size * 0.4));
  const claims = tone(path.join(root, 'claims.wav'));
  const bytes = fs.readFileSync(claims);
  bytes.writeUInt32LE(2306867200, bytes.indexOf('data') + 4);
  fs.writeFileSync(claims, bytes);
  tone(path.join(root, 'whole.wav'));
  const { summary, events } = await go([root]);
  assert.deepEqual([summary.converted, summary.failed], [1, 3]);
  for (const e of events.filter((x) => x.type === 'file-failed')) assert.match(e.message, /is damaged|it is damaged/);
});

test('a varying bit rate with no index is converted at its real length, and is then done', async () => {
  const d = tmp('vbr');
  const root = path.join(d, 'In');
  fs.mkdirSync(root);
  const sound = 'aevalsrc=if(lt(t\\,20)\\,0\\,random(0)-0.5):d=40:s=44100';
  ff(['-f', 'lavfi', '-i', sound, '-c:a', 'aac', '-q:a', '2', path.join(root, 'a.aac')]);
  ff(['-f', 'lavfi', '-i', sound, '-c:a', 'libmp3lame', '-q:a', '4', '-write_xing', '0', '-id3v2_version', '0', path.join(root, 'b.mp3')]);
  const first = await go([root], { to: 'wav' });
  assert.deepEqual([first.summary.converted, first.summary.failed], [2, 0]);
  for (const e of first.events.filter((x) => x.type === 'file-done')) assert.ok(Math.abs(e.result.durationSec - 40) < 0.5, `${e.result.durationSec}`);
  const second = await go([root], { to: 'wav' });
  assert.deepEqual([second.summary.converted, second.summary.outputExists], [0, 2]);
});

test('no helper program is run for a created date: on a Mac without developer tools it would ask to install them', { skip: process.platform !== 'darwin' }, () => {
  const d = tmp('helper');
  const ran = path.join(d, 'ran');
  fs.writeFileSync(path.join(d, 'SetFile'), `#!/bin/sh\ntouch '${ran}'\n`, { mode: 0o755 });
  const file = path.join(d, 'out.mp3');
  fs.writeFileSync(file, 'x');
  const PATH = process.env.PATH;
  process.env.PATH = `${d}:${PATH}`;
  try {
    const dates = engine.restoreDates(file, { mtimeMs: Date.parse('2020-01-01T12:00:00Z'), birthMs: Date.parse('2024-01-01T12:00:00Z') });
    assert.deepEqual(dates, { modified: true, created: 'not-kept' });
  } finally { process.env.PATH = PATH; }
  assert.equal(fs.existsSync(ran), false);
});

test('a field recorder’s WAV made into M4A keeps the day it was recorded', async () => {
  const d = tmp('bext');
  const src = path.join(d, 'field.wav');
  ff(['-f', 'lavfi', '-i', 'sine=d=2', '-write_bext', '1', ...meta({ origination_date: '2019-03-14', origination_time: '09:26:53' }), src]);
  const { events } = await go([src], { to: 'm4a' });
  const made = events.find((e) => e.type === 'file-done').output;
  assert.equal(new Date(tagsOf(made).creation_time).getTime(), new Date('2019-03-14T09:26:53').getTime());
});

test('a stop ends the done-before checks: none still waiting is started', async () => {
  const d = tmp('stop');
  const src = dated(tone(path.join(d, 'a.wav')), OLD);
  const [first] = (await go([src])).p.items;
  const ctl = engine.makeControl();
  ctl.stop();
  const done = engine.doneCheck(B, ctl);
  const answer = await done.answered((ask) => ask(first.output, { ...first.source, path: first.input }, first.settings));
  assert.equal(answer, false);
  const running = engine.doneCheck(B, engine.makeControl());
  assert.equal(await running.answered((ask) => ask(first.output, { ...first.source, path: first.input }, first.settings)), true);
});

test('a done-before check that failed once is asked again by the next plan', async () => {
  const d = tmp('failed');
  const src = dated(tone(path.join(d, 'a.wav')), OLD);
  const [first] = (await go([src])).p.items;
  const done = engine.doneCheck(B, engine.makeControl());
  const plan = () => done.answered((ask) => ask(first.output, { ...first.source, path: first.input }, first.settings));
  const os = require('node:os');
  const real = os.tmpdir;
  os.tmpdir = () => path.join(d, 'not there');
  try { await assert.rejects(plan()); } finally { os.tmpdir = real; }
  assert.equal(await plan(), true);
});

/* A control that stops as soon as the first program it holds has started, and counts them. */
function stoppingControl() {
  const ctl = engine.makeControl();
  const add = ctl.children.add.bind(ctl.children);
  ctl.started = 0;
  ctl.children.add = (child) => { add(child); if (!ctl.started++) ctl.stop(); return ctl.children; };
  return ctl;
}

test('a stop during the channel check starts no conversion', async () => {
  const d = tmp('stopmix');
  const src = tone(path.join(d, 'In', 'long.wav'), { seconds: 30, channels: 2 });
  const p = await prep([src], { quality: 'voice' });
  const ctl = stoppingControl();
  const summary = await engine.convert(B, p, ctl);
  assert.equal(summary.stopped, true);
  assert.equal(summary.failed, 0);
  assert.equal(ctl.started, 1, 'only the channel check was started');
  assert.equal(fs.existsSync(path.join(d, 'long (mp3)')), false);
});

test('a stop ends the done-before check that is running', async () => {
  const d = tmp('stopdone');
  const src = dated(tone(path.join(d, 'a.wav')), OLD);
  const [first] = (await go([src])).p.items;
  const ctl = stoppingControl();
  const done = engine.doneCheck(B, ctl);
  assert.equal(await done.answered((ask) => ask(first.output, { ...first.source, path: first.input }, first.settings)), false);
  assert.equal(ctl.started, 1, 'nothing more was started after the stop');
});

test('restoreDates reports what it could do and never throws', () => {
  const d = tmp('dates');
  const f = path.join(d, 'x.bin');
  fs.writeFileSync(f, 'x');
  const r = engine.restoreDates(f, { mtimeMs: Date.UTC(2000, 0, 1), birthMs: null });
  assert.deepEqual(r, { modified: true, created: 'unavailable' });
  assert.equal(fs.statSync(f).mtime.toISOString(), '2000-01-01T00:00:00.000Z');
  assert.deepEqual(engine.restoreDates(path.join(d, 'gone.bin'), { mtimeMs: 1, birthMs: null }), { modified: false, created: 'unavailable' });
});

test('tags that sit on the stream (Opus, Ogg) come across to the MP3', async () => {
  const d = tmp('streamtags');
  const src = tone(path.join(d, 'In', 'voice.opus'), { args: ['-c:a', 'libopus', '-metadata', 'title=Voice note', '-metadata', 'artist=Me', '-metadata', 'album=Notes', '-metadata', 'date=2004', '-metadata', 'comment=hi'] });
  const { events } = await go([src]);
  const done = events.find((e) => e.type === 'file-done');
  const tags = Object.fromEntries(Object.entries(probe(done.output).format.tags || {}).map(([k, v]) => [k.toLowerCase(), v]));
  assert.equal(tags.title, 'Voice note');
  assert.equal(tags.artist, 'Me');
  assert.equal(tags.album, 'Notes');
  assert.equal(tags.comment, 'hi');
  assert.equal(done.result.tags, 'kept');
});

test('a file that probes but has no sound parameters is unreadable up front, so the dry run is honest', async () => {
  const d = tmp('fake');
  fs.mkdirSync(path.join(d, 'In'));
  fs.writeFileSync(path.join(d, 'In', 'fake.flac'), 'this is text pretending to be audio');
  tone(path.join(d, 'In', 'ok.wav'));
  const p = await prep([path.join(d, 'In')]);
  assert.equal(p.counts.convert, 1);
  assert.equal(p.counts.unreadable, 1);
});

test('a Mac resource file next to a tune is passed over and does not fail the run', async () => {
  const d = tmp('appledouble');
  tone(path.join(d, 'In', 'tone.wav'));
  fs.writeFileSync(path.join(d, 'In', '._tone.wav'), 'x');
  const { summary } = await go([path.join(d, 'In')]);
  assert.equal(summary.exit, 0);
  assert.equal(summary.passedOver, 1);
});

test('running it twice over clashing names makes no third copy', async () => {
  const d = tmp('clash');
  tone(path.join(d, 'In', 'call.wav'));
  tone(path.join(d, 'In', 'call.m4a'), { args: ['-c:a', 'aac'] });
  const one = await go([path.join(d, 'In')]);
  assert.equal(one.summary.converted, 2);
  const two = await go([path.join(d, 'In')]);
  assert.equal(two.summary.converted, 0);
  assert.equal(two.summary.outputExists, 2);
  assert.equal(walk(path.join(d, 'In (mp3)')).length, 2);
});

test('an ffmpeg complaint is read without its module name and address', () => {
  const r = engine.parseProbe('', '[mp3 @ 0x12d608480] Failed to find two consecutive MPEG audio frames.\n', { ext: 'mp3' });
  assert.equal(r.message, 'Failed to find two consecutive MPEG audio frames.');
});

test('a video whose sound is shorter than its picture converts to the length of the sound', async () => {
  const d = tmp('shortsound');
  const v = path.join(d, 'In', 'clip.mp4');
  fs.mkdirSync(path.dirname(v), { recursive: true });
  const made = require('node:child_process').spawnSync(B.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=d=3', '-f', 'lavfi', '-i', 'color=s=64x64:d=6:r=10', '-c:v', 'mpeg4', '-c:a', 'aac', v], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  const src = probe(v);
  assert.ok(Number(src.format.duration) > 5.5, 'the picture runs 6 s');
  const { p, summary, events } = await go([v]);
  assert.equal(Math.round(p.items[0].durationSec), 3, 'the plan is the length of the sound');
  assert.equal(summary.exit, 0);
  assert.equal(summary.converted, 1);
  assert.equal(summary.failed, 0);
  const out = events.find((e) => e.type === 'file-done').output;
  assert.ok(Math.abs(Number(probe(out).format.duration) - 3) < 0.2, 'a 3 s file');
});

test('WAV and FLAC keep the source bit depth and rate at every preset', async () => {
  const d = tmp('depth');
  const hi = tone(path.join(d, 'In', 'hires.flac'), { seconds: 1, rate: 96000, channels: 2, args: ['-c:a', 'flac', '-sample_fmt', 's32', '-bits_per_raw_sample', '24'] });
  const wide = tone(path.join(d, 'In', 'wide.wav'), { seconds: 1, args: ['-c:a', 'pcm_s32le'] });
  const plain = tone(path.join(d, 'In', 'plain.wav'), { seconds: 1 });
  const hi24 = tone(path.join(d, 'In', 'hi24.wav'), { seconds: 1, rate: 96000, args: ['-c:a', 'pcm_s24le'] });
  for (const quality of ['voice', 'music', 'best']) {
    const w = await go([hi, wide, plain], { to: 'wav', quality, again: true, output: path.join(d, `w-${quality}`) });
    const by = (name) => probe(path.join(d, `w-${quality}`, name)).streams[0];
    assert.equal(by('hires.wav').codec_name, 'pcm_s24le', quality);
    assert.equal(by('hires.wav').sample_rate, '96000', quality);
    assert.equal(by('wide.wav').codec_name, 'pcm_s32le', quality);
    assert.equal(by('plain.wav').codec_name, 'pcm_s16le', quality);
    assert.equal(w.summary.converted, 3);
    // FLAC holds up to 24 bits here, so a 24-bit source stays 24 and a 16-bit one stays 16.
    const f = await go([hi24, plain], { to: 'flac', quality, output: path.join(d, `f-${quality}`) });
    assert.equal(f.summary.converted, 2);
    assert.equal(probe(path.join(d, `f-${quality}`, 'hi24.flac')).streams[0].bits_per_raw_sample, '24', quality);
    assert.equal(probe(path.join(d, `f-${quality}`, 'hi24.flac')).streams[0].sample_rate, '96000', quality);
    assert.equal(probe(path.join(d, `f-${quality}`, 'plain.flac')).streams[0].bits_per_raw_sample, '16', quality);
  }
});

test('the reported bit rate is what was written, and a preset is held to what the encoder can do', async () => {
  const d = tmp('rates');
  const phone = tone(path.join(d, 'In', 'phone.wav'), { seconds: 3, rate: 8000 });
  for (const to of ['mp3', 'm4a', 'ogg']) {
    for (const quality of ['music', 'best']) {
      const out = path.join(d, `${to}-${quality}`);
      const { summary, events } = await go([phone], { to, quality, output: out });
      assert.equal(summary.failed, 0, `${to} ${quality} converts`);
      assert.equal(summary.converted, 1, `${to} ${quality}`);
      const result = events.find((e) => e.type === 'file-done').result;
      const s = probe(path.join(out, `phone.${to}`));
      const real = Number(s.streams[0].bit_rate) || Number(s.format.bit_rate);
      assert.ok(Math.abs(result.bitrateKbps * 1000 - real) / real < 0.05, `${to} ${quality}: reported ${result.bitrateKbps}, file ${real}`);
    }
  }
});

test('the Tool Belt\'s shared ffmpeg comes first, in the desktop app too', () => {
  const d = tmp('shared');
  const exe = process.platform === 'win32' ? '.exe' : '';
  for (const n of ['ffmpeg', 'ffprobe']) fs.writeFileSync(path.join(d, n + exe), '', { mode: 0o755 });
  const was = process.env.JUST_SHARED_FFMPEG;
  process.env.JUST_SHARED_FFMPEG = d;
  try {
    for (const allowPath of [false, true]) {
      assert.deepEqual(engine.findBinaries({ allowPath }), { ffmpeg: path.join(d, `ffmpeg${exe}`), ffprobe: path.join(d, `ffprobe${exe}`) });
    }
  } finally {
    if (was === undefined) delete process.env.JUST_SHARED_FFMPEG; else process.env.JUST_SHARED_FFMPEG = was;
  }
});

test('a chosen bitrate is one every encoder accepts, at the lowest and the highest, at awkward rates', async () => {
  const d = tmp('bitrates');
  const inputs = [8000, 32000, 44100].flatMap((rate) => [1, 2].map((channels) => tone(path.join(d, 'In', `${rate}-${channels}.wav`), { rate, channels, seconds: 2 })));
  for (const to of ['mp3', 'm4a', 'ogg']) {
    if (!(await engine.capabilities(B))[to]) continue;
    for (const bitrate of ['32k', '320k']) {
      const { summary } = await go(inputs, { to, bitrate, output: path.join(d, `${to}-${bitrate}`) });
      assert.equal(summary.failed, 0, `${to} ${bitrate}: ${JSON.stringify(summary.failures)}`);
      assert.equal(summary.converted, inputs.length, `${to} ${bitrate}`);
    }
  }
});
