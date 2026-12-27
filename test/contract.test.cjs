'use strict';

/*
 * The command-line contract (CONTRACT.md in the PonderDev tools workshop):
 * what every Just tool promises so a script, an assistant or the tool belt can
 * drive it without guessing.   node test/contract.test.cjs
 */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { tmp, tone, walk } = require('./fixtures.cjs');

const CLI = path.join(__dirname, '..', 'src', 'cli.cjs');
const dir = tmp('contract');

function run(args, opts = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: dir, timeout: 60000, ...opts });
  const lines = args.includes('--json') ? (r.stdout || '').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { ...r, lines };
}

tone(path.join(dir, 'pile', 'a.wav'));
fs.writeFileSync(path.join(dir, 'pile', 'bad.wav'), 'x');

test('--help, --version and --describe answer first and do no work', () => {
  const placements = [
    (flag) => ['--no-such-option', 'missing.wav', flag],
    (flag) => ['pile', '--to', 'wma', flag],
    (flag) => [flag, '-o', '-'],
    (flag) => ['ghost', flag, '--json'],
  ];
  for (const flag of ['--help', '-h', '--version', '-V', '--describe']) {
    for (const args of placements.map((p) => p(flag))) {
      const before = walk(dir);
      // An open stdin pipe that never closes must not be waited on.
      const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8', timeout: 5000, stdio: ['pipe', 'pipe', 'pipe'] });
      assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
      assert.equal(r.stderr, '', `${args.join(' ')} said nothing on stderr`);
      assert.deepEqual(walk(dir), before, `${args.join(' ')} wrote nothing`);
    }
  }
  assert.equal(run(['--version']).stdout.trim(), require('../package.json').version);
});

test('--describe is the shared schema and matches --help', () => {
  const d = JSON.parse(run(['--describe']).stdout);
  assert.equal(d.schema, 'ponderdev.cli-describe/1');
  assert.equal(d.name, 'justmp3');
  assert.equal(d.command, 'justmp3');
  assert.equal(d.version, require('../package.json').version);
  assert.equal(d.network, false);
  assert.equal(d.kit, JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'kit.lock'), 'utf8')).kit);
  assert.deepEqual(d.needs, [{ id: 'ffmpeg', kind: 'binary', bundled: true }]);
  assert.ok(d.accepts.extensions.includes('.amr') && d.accepts.extensions.includes('.mp4') && d.accepts.extensions.includes('.3ga'));
  assert.deepEqual(d.emits.extensions, ['.mp3', '.m4a', '.flac', '.wav', '.ogg']);
  assert.ok(d.result.fields.output && d.guarantees.length);
  const help = run(['--help']).stdout;
  for (const o of d.options) for (const f of o.flags) assert.ok(help.includes(f), `--help lists ${f}`);
  assert.deepEqual(d.exitCodes.map((e) => e.code), [0, 1, 2, 3, 129, 130, 143]);
  assert.ok(!d.options.some((o) => o.flags.includes('-q')));
});

test('usage errors exit 2, as JSON under --json, with a done line', () => {
  const cases = [
    ['--bogus'], [], ['pile', '--to'], ['pile', '--to', 'wma'], ['pile', '--quality', 'loud'], ['pile', '-o', ''],
    ['pile', '-o', '-'], ['pile', '--beside', '-o', 'x'], ['pile', '-q'], [''], ['pile', ''], ['pile', '--beside=maybe'],
  ];
  for (const args of cases) {
    const r = run([...args, '--json']);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stderr}`);
    assert.equal(r.lines[0].type, 'error', args.join(' '));
    assert.equal(r.lines[0].ok, false);
    assert.equal(r.lines[0].code, 'usage');
    assert.ok(r.stderr.includes(r.lines[0].message.split('\n')[0]), 'the sentence is on stderr too');
    assert.equal(r.lines.at(-1).type, 'done');
    assert.equal(r.lines.at(-1).exit, 2);
  }
});

test('an on/off option written =false or =no is off, and =true is on', () => {
  const before = walk(dir);
  const on = run(['pile', '--dry-run=true', '--json=yes', '--beside']);
  const off = run(['pile', '--dry-run', '--json', '--beside=false', '--again=no', '--help=false']);
  assert.deepEqual([on.status, off.status], [0, 0], off.stderr + on.stderr);
  assert.ok(off.lines.filter((l) => l.type === 'result').every((l) => path.dirname(l.output) !== path.dirname(l.input)), 'not beside');
  assert.ok(on.stdout.startsWith('{'));
  assert.equal(run(['pile', '--dry-run', '--json=false']).stdout.includes('"type"'), false);
  assert.deepEqual(walk(dir), before);
});

test('-o naming a file, or the input itself, is refused before anything starts', () => {
  fs.writeFileSync(path.join(dir, 'afile'), 'x');
  for (const o of ['afile', 'pile']) {
    const before = walk(dir);
    const r = run(['pile', '-o', o, '--json']);
    assert.equal(r.status, 2, o);
    assert.equal(r.lines[0].code, 'unsafe-output');
    assert.deepEqual(walk(dir), before);
  }
});

test('stdout under --json is JSON lines and nothing else, each with a type', () => {
  const r = spawnSync(process.execPath, [CLI, 'pile', '--dry-run', '--json', '--progress'], { cwd: dir, encoding: 'utf8' });
  for (const l of r.stdout.split('\n').filter(Boolean)) assert.ok(['result', 'skip', 'error', 'done'].includes(JSON.parse(l).type), l);
  assert.equal(JSON.parse(r.stdout.trim().split('\n').at(-1)).type, 'done');
});

test('result, skip and error lines carry what the contract says', () => {
  const r = run(['pile', '--json']);
  const res = r.lines.find((l) => l.type === 'result');
  assert.equal(res.ok, true);
  for (const k of ['input', 'output', 'bytes']) assert.ok(k in res, k);
  const err = r.lines.find((l) => l.type === 'error');
  for (const k of ['ok', 'code', 'message', 'input']) assert.ok(k in err, k);
  const done = r.lines.at(-1);
  for (const k of ['ok', 'results', 'skipped', 'failed', 'exit']) assert.ok(k in done, k);
});

test('--progress puts JSON progress lines on stderr and leaves stdout alone', () => {
  const d = path.join(dir, 'long');
  tone(path.join(d, 'long.wav'), { seconds: 120, channels: 2 });
  const r = run(['long', '--json', '--progress']);
  const prog = r.stderr.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
  assert.ok(prog.length > 0);
  assert.ok(prog.every((p) => p.type === 'progress' && p.stage === 'convert' && p.percent >= 0 && p.percent <= 100));
  assert.ok(r.lines.every((l) => l.type !== 'progress'));
});

test('a stdin that never closes is never read', () => {
  const r = spawnSync(process.execPath, [CLI, 'pile', '--dry-run', '--json'], { cwd: dir, encoding: 'utf8', timeout: 20000, stdio: ['pipe', 'pipe', 'pipe'] });
  assert.equal(r.status, 0);
});

for (const [signal, code] of [['SIGTERM', 143], ['SIGINT', 130], ['SIGHUP', 129]]) {
  test(`${signal} stops a run, leaves no part file or new folder, and exits ${code}`, { skip: process.platform === 'win32', timeout: 90000 }, async () => {
    const root = path.join(dir, `big-${code}`);
    tone(path.join(root, 'long.wav'), { seconds: 1800, channels: 2 });
    const child = spawn(process.execPath, [CLI, root, '--json', '--progress'], { cwd: dir });
    let stdout = '';
    child.stdout.on('data', (d) => { stdout += d; });
    await new Promise((resolve) => { child.stderr.on('data', function first() { child.stderr.off('data', first); resolve(); }); });
    child.kill(signal);
    const status = await new Promise((resolve) => child.on('exit', (c) => resolve(c)));
    assert.equal(status, code);
    assert.equal(fs.existsSync(`${root} (mp3)`), false, 'no output folder');
    assert.deepEqual(walk(dir).filter((n) => n.includes('.part-')), [], 'no part file');
    const lines = stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(lines.find((l) => l.type === 'error').code, 'cancelled');
    assert.equal(lines.at(-1).exit, code);
  });
}
