'use strict';
process.env.KIT_NO_EXTERNAL = '1';   // never the person's real browser: the kit's guard records every external open instead
const { fitCheck } = require('../scripts/kit/window-test.cjs');   // before main: this is what puts the guard in

/*
 * BRIDGE, below, is the only per-tool part of this file. Everything else is
 * the shared conformance test and stays identical across the family, so a fix
 * found in one tool is a fix in all of them.
 *
 * Boots the real window offscreen and checks it renders.
 *
 *   env -u ELECTRON_RUN_AS_NODE electron test/window.test.cjs [screenshot.png]
 *
 * This layer exists for what nothing else catches, and every check below is
 * here because something got through without it: a policy that blocked its own
 * stylesheet, a preload that died silently because a sandboxed preload cannot
 * require a local file, a footer that quietly lost its credit, a window
 * background that drifted away from --bg and flashed the wrong color. It also
 * exercises the media scheme, because a protocol handler that will stream any
 * absolute path is a file read primitive dressed up as a convenience, and the
 * only proof it is not one is watching it refuse.
 */

const { app, BrowserWindow, session } = require('electron');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const fs = require('node:fs');

// Its own Electron profile for every run, removed on exit: a test that hangs
// cannot leave its language (localStorage) or anything else set for the next
// tool's test, and two runs at once never share a profile.
const profile = fs.mkdtempSync(path.join(os.tmpdir(), path.basename(path.resolve(__dirname, '..')) + '-window-test-'));
app.setPath('userData', profile);
// Windows can hold a file for a moment after it is closed: tried again, and a folder left over fails nothing.
function removeQuietly(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (err) {
    // Said, not failed: it may mean the app still holds a file open, which is worth knowing.
    let left = [];
    try { left = fs.readdirSync(dir, { recursive: true }).slice(0, 5); } catch { /* gone after all */ }
    console.log('note: could not remove a test folder (' + err.code + '), left: ' + JSON.stringify(left));
  }
}
process.on('exit', () => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* left for the system's temp clean-up */ } });

// The real handlers and the real window options, so this checks the window
// main actually builds rather than one written here to make the test pass.
// Set before main is required, so main registers its handlers but leaves the
// window to this test.
process.env.JUST_TEST_NO_WINDOW = '1';
// The test is allowed the ffmpeg on this machine when the pinned one has not
// been fetched into vendor/ yet; the packed app never is.
process.env.JUSTMP3_FFMPEG_ON_PATH = '1';
const main = require('../src/main.cjs');
if (!require('electron').shell.openExternal.kitGuard) throw new Error('shell.openExternal is not guarded, so a click in this test could open the real browser (KIT_NO_EXTERNAL and the kit guard in scripts/kit/window-test.cjs)');
const { dress } = require('../src/kit/window.cjs');
main.registerHandlers();

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');
// The screenshot path is the first plain argument after this script. Not
// argv[2]: on a Linux runner a switch such as --no-sandbox goes before the
// script, which would make argv[2] this file and the screenshot land on it.
const self = process.argv.findIndex((a) => a.endsWith('window.test.cjs'));
const shot = process.argv.slice(self + 1).find((a) => !a.startsWith('-'));
const problems = [];

/* === THE ONE PER-TOOL PART ===============================================
 * Every key the renderer is allowed to expect, and nothing else is promised.
 * The first five are the standard set and are in every tool. Just MP3's own
 * follow.
 *
 * This is checked in both directions on purpose. A key here and not on the
 * bridge is a renderer calling something that does not exist. A key on the
 * bridge and not here is surface nobody decided to expose.
 * ====================================================================== */
const BRIDGE = [
  'openSite', 'openLicences', 'revealFile', 'admitDropped', 'fileUrl',
  'pickFiles', 'pickFolder', 'lookAt', 'replan', 'forget', 'convert', 'cancel',
  'skillText', 'openHowItWorks', 'onProgress', 'onScanning',
  // The window's language (the kit's, kit/lang.cjs): main follows it, a wrong
  // translation opens the tool's own issue page, and a switch has main reload
  // the window, since a page cannot reload itself where navigation is refused.
  'language', 'translationMistake', 'openSibling', 'reloadWindow',
  // Your turn in a flow (the kit's, kit/turn.cjs): an object of three functions.
  'turn',
];
// Not functions: the version (for the start screen) and whether this platform
// needs a Choose a folder button of its own.
const BRIDGE_VALUES = ['version', 'folderButton'];

app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

/* --- checks that do not need a window ---------------------------------- */

function checkWindowOptions() {
  const opts = main.WINDOW_OPTIONS;
  const web = opts.webPreferences || {};
  // The page background is #12131a, and a window that does not match it
  // flashes the old color on launch and shows it around the content while
  // the window is being resized.
  if (String(opts.backgroundColor).toLowerCase() !== '#12131a') {
    problems.push(`window backgroundColor is ${opts.backgroundColor}, should be #12131a`);
  }
  if (web.contextIsolation !== true) problems.push('contextIsolation must be on');
  if (web.nodeIntegration) problems.push('nodeIntegration must be off');
  // The reason the media scheme exists at all. Turning this off to let a
  // local page read local files is not a shortcut, it is removing the wall.
  if (web.webSecurity === false) problems.push('webSecurity is disabled, which the media scheme exists to avoid');
  if (!web.preload) problems.push('no preload, so the page would have no bridge at all');
}

// The two halves of the same color, in two files, which is exactly how they
// came apart last time. Compared rather than assumed.
function checkBackgroundMatchesPalette() {
  // The palette is the kit's (kit/kit.css), not the tool's own stylesheet.
  const file = path.join(RENDERER, 'kit', 'kit.css');
  if (!fs.existsSync(file)) return problems.push('src/renderer/kit/kit.css is missing');
  const declared = (/--bg:\s*(#[0-9a-f]{3,8})/i.exec(fs.readFileSync(file, 'utf8')) || [])[1];
  if (!declared) return problems.push('kit.css does not declare --bg, so the house palette is not there');
  if (declared.toLowerCase() !== String(main.WINDOW_OPTIONS.backgroundColor).toLowerCase()) {
    problems.push(`--bg is ${declared} but the window opens ${main.WINDOW_OPTIONS.backgroundColor}, `
      + 'so the wrong color is painted before the page renders');
  }
}

function checkPolicy() {
  const file = path.join(RENDERER, 'index.html');
  if (!fs.existsSync(file)) return problems.push('src/renderer/index.html is missing');
  const html = fs.readFileSync(file, 'utf8');

  const meta = /<meta[^>]+http-equiv=["']Content-Security-Policy["'][^>]*>/i.exec(html);
  if (!meta) return problems.push('index.html has no Content-Security-Policy');
  // Matched on the quote it opened with, because a policy is full of the
  // other kind: "default-src 'none'" would otherwise be read as "default-src".
  const policy = (/content=(["'])([\s\S]*?)\1/i.exec(meta[0]) || [])[2] || '';

  if (/script-src[^;]*unsafe-(inline|eval)/i.test(policy)) {
    problems.push('the policy allows inline or eval scripts, which defeats it');
  }
  // No unsafe-inline for styles either. Every visual state has to be a class
  // or a custom property, which is what keeps style attributes out.
  if (/style-src[^;]*unsafe-inline/i.test(policy)) {
    problems.push("the policy allows unsafe-inline styles, so a style attribute would work and the rule would rot");
  }
  // If the page shows local files through the scheme, the policy has to say
  // so or they silently never load.
  const media = /media-src([^;]*)/i.exec(policy) || /default-src([^;]*)/i.exec(policy);
  if (!media || !media[1].includes(`${main.MEDIA_SCHEME}:`)) {
    problems.push(`the policy does not allow ${main.MEDIA_SCHEME}:, so local files will not play. `
      + `Add "media-src 'self' ${main.MEDIA_SCHEME}:;" to the meta in index.html`);
  }

  if (!fs.existsSync(path.join(RENDERER, 'licenses.html'))) {
    problems.push('licenses.html is missing, so the licences window would open on nothing');
  }
}

/* --- the media scheme --------------------------------------------------- */

async function checkMediaScheme() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'window-test-'));
  const picked = path.join(dir, 'picked.mp4');
  fs.writeFileSync(picked, Buffer.from('0123456789'));
  const stranger = path.join(dir, 'not-picked.mp4');
  fs.writeFileSync(stranger, Buffer.from('secret'));

  try {
    // Only what was chosen is servable, and this is the one place that grants
    // it. Nothing else in the app may add to that set.
    main.allowMedia([picked]);

    const served = await session.defaultSession.fetch(main.mediaUrl(picked));
    if (served.status !== 200) problems.push(`a picked file was not served, got ${served.status}`);
    else if ((await served.text()) !== '0123456789') problems.push('the picked file came back wrong');

    const ranged = await session.defaultSession.fetch(main.mediaUrl(picked), {
      headers: { Range: 'bytes=2-5' },
    });
    if (ranged.status !== 206) problems.push(`byte ranges are not answered, got ${ranged.status}, so scrubbing would crawl`);
    else if ((await ranged.text()) !== '2345') problems.push('a byte range came back with the wrong bytes');

    // The refusals matter more than the successes. A path that was never
    // chosen, a file outside the working directory entirely, and the same
    // forbidden file reached through a traversal that normalises back to it.
    const forbidden = [
      stranger,
      '/etc/hosts',
      path.join(dir, '..', path.basename(dir), 'not-picked.mp4'),
    ];
    for (const file of forbidden) {
      const refused = await session.defaultSession.fetch(main.mediaUrl(file));
      if (refused.status !== 403 && refused.status !== 404) {
        problems.push(`the media scheme served ${file} with ${refused.status}, which makes it a file read primitive`);
      }
    }
  } catch (err) {
    problems.push('media scheme: ' + err.message);
  } finally {
    removeQuietly(dir);
  }
}

/* --- the interface, driven the way a person drives it ------------------- */

/*
 * What a person does, against the real engine and a pile made here in a temp
 * folder (never anyone's own files): a window with nothing in it, a folder
 * dropped on it, the settings changed, the folder converted, a stop part way
 * through, and a folder with no sound in it. Drops go through Chromium's own
 * drop path (the same one a drag from Finder, Explorer or a Linux file manager
 * takes), so the paths come from the bridge as they would for a person.
 *
 * Set JUSTMP3_SHOTS to a folder to keep a screenshot of each main state.
 */
// The fetched copy first, the machine's own after it: a CI runner has only the
// fetched one, and spawning a bare "ffmpeg" there fails with ENOENT.
function tool(name) {
  return require('../src/kit/binaries.cjs').binary(name, { root: path.join(__dirname, '..'), allowPath: true });
}
function ffmpeg(args) {
  const r = require('node:child_process').spawnSync(tool('ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-y', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('ffmpeg could not make the test pile: ' + (r.stderr || r.error));
}
function probeTags(file) {
  const r = require('node:child_process').spawnSync(tool('ffprobe'), ['-v', 'error', '-show_entries', 'format_tags', '-of', 'json', file], { encoding: 'utf8' });
  try { return JSON.parse(r.stdout).format.tags || {}; } catch (e) { return {}; }
}

// A folder of mixed old audio, a clip that is already MP3, a file that is not
// audio at all, one that only looks like it, and one with tags and an old date.
function makePile(base) {
  const calls = path.join(base, 'Calls');
  fs.mkdirSync(path.join(calls, 'may'), { recursive: true });
  const sine = (hz) => ['-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=2`];
  ffmpeg([...sine(440), '-ar', '8000', '-ac', '1', path.join(calls, 'first call.wav')]);
  ffmpeg([...sine(550), path.join(calls, 'may', 'second.flac')]);
  ffmpeg([...sine(660), '-metadata', 'title=Dictation', '-metadata', 'artist=A Speaker', path.join(calls, 'may', 'third.m4a')]);
  ffmpeg([...sine(770), path.join(calls, 'already.mp3')]);
  fs.writeFileSync(path.join(calls, 'photo.jpg'), 'not really a photo');
  fs.writeFileSync(path.join(calls, 'notes.txt'), 'notes');
  fs.writeFileSync(path.join(calls, 'broken.wma'), 'this has a sound extension and no sound in it');
  const old = new Date('2019-03-04T10:20:30Z');
  for (const f of ['first call.wav', 'may/second.flac', 'may/third.m4a']) fs.utimesSync(path.join(calls, f), old, old);
  return { calls, old };
}

async function checkTheWindow(win) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justmp3-window-')));
  const shots = process.env.JUSTMP3_SHOTS;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const cdp = win.webContents.debugger;
  cdp.attach('1.3');
  const drop = async (paths) => {
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.sendCommand('Input.dispatchDragEvent', { type, x: 360, y: 300, data: { items: [], files: paths, dragOperationsMask: 1 } });
    }
  };
  const js = (code) => win.webContents.executeJavaScript(code);
  const until = (test) => js(`(async () => { for (let i = 0; i < 300; i++) { if (${test}) return true; await new Promise((r) => setTimeout(r, 100)); } return false; })()`);
  const seen = `const seen = (n) => !!n && !n.hidden && getComputedStyle(n).display !== 'none' && n.getClientRects().length > 0;`;
  const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
  const text = (sel) => js(`(${q(sel)} || {}).textContent`);
  const list = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map((f) => f.split(path.sep).join('/')).sort() : []);
  const snap = async (name) => {
    if (!shots) return;
    await new Promise((r) => setTimeout(r, 350));
    fs.writeFileSync(path.join(shots, `${name}.png`), (await win.webContents.capturePage()).toPNG());
  };

  // Every setting and the main button in view at the window's opening size
  // (one plain panel, the tab row hidden) and at its smallest height (the tabs
  // may be back). A picture of each, when JUSTMP3_SHOTS names a folder.
  const fits = async (label) => {
    const sizes = [[main.WINDOW_OPTIONS.width, main.WINDOW_OPTIONS.height], [main.WINDOW_OPTIONS.width, main.WINDOW_OPTIONS.minHeight]];
    problems.push(...(await fitCheck(win, sizes)).map((line) => `${label}: ${line}`));
    if (!shots) return;
    const [w0, h0] = win.getContentSize();
    const before = await js(`(document.querySelector('.k-settings-tabs [aria-selected="true"]') || {}).id || null`);
    for (const [w, h] of sizes) {
      win.setContentSize(w, h);
      await new Promise((r) => setTimeout(r, 400));
      const ids = await js(`[...document.querySelectorAll('.k-settings-tabs:not([hidden]) [role=tab]')].map((b) => b.id)`);
      if (!ids.length) await snap(`fit-${label}-${h}`);
      for (const id of ids) {
        await js(`document.getElementById(${JSON.stringify(id)}).click()`);
        await snap(`fit-${label}-${h}-${id}`);
      }
    }
    if (before) await js(`document.getElementById(${JSON.stringify(before)}).click()`);
    win.setContentSize(w0, h0);
    await new Promise((r) => setTimeout(r, 300));
  };
  // Is the tab row showing now (the settings split) or hidden (one plain panel)?
  const split = () => js(`(() => { const r = document.getElementById('side-tabs'); return !!r && !r.hidden; })()`);
  // How much room is left under the main button at this size, and is every panel showing.
  const room = () => js(`(() => { ${seen} const b = document.getElementById('go').getBoundingClientRect(); return { spare: Math.round(innerHeight - b.bottom), panels: seen(document.getElementById('panel-format')) && seen(document.getElementById('panel-place')) }; })()`);

  try {
    // Before anything is in: the start screen and nothing else.
    const pkgVersion = require('../package.json').version;
    const versionLabel = /-/.test(pkgVersion) ? `${pkgVersion.split('-')[0]} (pre-release)` : pkgVersion;
    const first = await js(`(() => { ${seen} return {
      name: ${q('#start h1')}.firstChild.textContent,
      version: ${q('#start .k-version')}.textContent,
      say: ${q('#start .k-zone-say')}.textContent,
      choose: ${q('#choose-files')}.textContent,
      folder: ${q('#choose-folder')} ? ${q('#choose-folder')}.textContent : null,
      zone: seen(${q('#start .k-zone')}),
      ready: seen(document.getElementById('ready')),
      run: seen(document.getElementById('run')) && document.getElementById('run').dataset.state !== 'idle',
      row: seen(${q('#start .k-file')}),
      skill: seen(${q('#start .k-skill')}),
    }; })()`);
    if (first.name !== 'Just MP3' || first.version !== versionLabel) problems.push(`the start screen's name and version are wrong: ${first.name} / ${first.version}`);
    if (!first.zone || first.ready || first.run || first.row) problems.push('before anything is in, only the start screen should show: ' + JSON.stringify(first));
    if (first.say !== 'Drop sound files or a folder here') problems.push('the drop line is wrong: ' + first.say);
    if (first.choose !== 'Choose files') problems.push('the start button is wrong: ' + first.choose);
    if (process.platform === 'darwin' ? first.folder !== null : first.folder !== 'Choose a folder') problems.push(`Choose a folder on ${process.platform}: ${first.folder}`);
    if (!first.skill) problems.push('the start screen should offer Copy skill');
    await snap('1-start');

    // A file held over the window shows the drag veil, and says what it takes.
    await cdp.sendCommand('Input.dispatchDragEvent', { type: 'dragEnter', x: 360, y: 300, data: { items: [], files: [base], dragOperationsMask: 1 } });
    const veil = await js(`(() => { ${seen} return { shown: seen(${q('.k-veil')}), text: (${q('.k-veil')} || {}).textContent }; })()`);
    await cdp.sendCommand('Input.dispatchDragEvent', { type: 'dragCancel', x: 0, y: 0, data: { items: [], files: [base], dragOperationsMask: 1 } });
    if (!veil.shown || veil.text !== 'Drop sound files or a folder') problems.push('the drag veil should show, and say a folder can be dropped: ' + JSON.stringify(veil));

    // A folder with no sound in it says so under the drop zone and takes nothing in.
    const photos = path.join(base, 'Photos');
    fs.mkdirSync(photos);
    fs.writeFileSync(path.join(photos, 'a.jpg'), 'x');
    fs.writeFileSync(path.join(photos, 'b.txt'), 'x');
    await drop([photos]);
    await until(`document.querySelector('#start .k-error').textContent !== ''`);
    const none = await js(`(() => { ${seen} return { error: ${q('#start .k-error')}.textContent, zone: seen(${q('#start .k-zone')}), ready: seen(document.getElementById('ready')) }; })()`);
    if (!/^No sound files found\. 2 other files passed over\.$/.test(none.error) || !none.zone || none.ready) problems.push('a folder with no sound should be said under the drop zone: ' + JSON.stringify(none));
    await snap('2-nothing');
    if (list(base).some((f) => /\(mp3\)/.test(f))) problems.push('a folder with no sound made an output folder anyway');

    // The pile, dropped on the window: it comes in whole, and says what it will do.
    const { calls, old } = makePile(base);
    const before = list(calls);
    await drop([calls]);
    await until(`document.getElementById('start').classList.contains('landed') && !document.getElementById('ready').hidden`);
    const landed = await js(`(() => { ${seen} return {
      name: ${q('#start .k-file-name')}.textContent,
      facts: ${q('#start .k-file-facts')}.textContent,
      ready: seen(document.getElementById('ready')),
      zone: seen(${q('#start .k-zone')}),
      note: document.getElementById('note').textContent,
      notes: [...document.querySelectorAll('#plan-notes li')].map((n) => n.textContent),
      format: ${q('#format [aria-pressed=true]')}.textContent,
      quality: ${q('#quality [aria-pressed=true]')}.textContent,
      place: ${q('#place [aria-pressed=true]')}.textContent,
      hint: document.getElementById('place-hint').textContent,
      go: seen(document.getElementById('go')) && !document.getElementById('go').disabled,
    }; })()`);
    if (landed.name !== 'Calls' || !/^5 sound files/.test(landed.facts)) problems.push(`the folder dropped on the window did not come in: ${landed.name} / ${landed.facts}`);
    if (!landed.ready || landed.zone || !landed.go) problems.push('with a folder in, the settings and the button should show and the drop zone give way: ' + JSON.stringify(landed));
    if (landed.format !== 'MP3' || landed.quality !== 'Music' || landed.place !== 'In a new folder') problems.push('the defaults are wrong: ' + JSON.stringify(landed));
    if (!/^5 files: 3 will be converted, 1 already MP3, 1 cannot be read\. 2 other files passed over\.$/.test(landed.note)) problems.push('the estimate line is wrong: ' + landed.note);
    if (!landed.notes.some((n) => /^1 file left as they are: already\.mp3\.$|already MP3/.test(n))) problems.push('the already-MP3 note is missing: ' + landed.notes.join(' | '));
    if (!landed.notes.some((n) => /broken\.wma/.test(n))) problems.push('the unreadable file is not named: ' + landed.notes.join(' | '));
    if (!landed.notes.some((n) => /2 other files passed over/.test(n) && /jpg/.test(n) && /txt/.test(n))) problems.push('the passed over files are not shown: ' + landed.notes.join(' | '));
    if (!/Calls \(mp3\)/.test(landed.hint)) problems.push('the place hint should name the new folder: ' + landed.hint);
    await snap('3-ready');
    await fits('ready');
    // At the opening size the settings are one plain panel: no tab row, every panel showing.
    {
      const sizes = [[main.WINDOW_OPTIONS.width, main.WINDOW_OPTIONS.height], [main.WINDOW_OPTIONS.width, main.WINDOW_OPTIONS.minHeight]];
      const [w0, h0] = win.getContentSize();
      win.setContentSize(...sizes[0]);
      await new Promise((r) => setTimeout(r, 500));
      if (await split()) problems.push('at the opening size the settings should be one plain panel, not tabs');
      const r0 = await room();
      if (!r0.panels) problems.push('at the opening size every panel should show');
      if (process.platform === 'darwin' && r0.spare < 90) problems.push(`on the Mac the opening size should leave about 90px spare under the button, left ${r0.spare}`);
      if (process.env.JUSTMP3_ROOM) console.log('room at the opening size:', r0.spare);
      win.setContentSize(...sizes[1]);
      await new Promise((r) => setTimeout(r, 500));
      // Whatever the smallest height needs (tabs or not), the fit check passes there (in fits above).
      win.setContentSize(w0, h0);
      await new Promise((r) => setTimeout(r, 300));
      // A run's card sits under the main button: no tab for it, at either size.
      const rows = JSON.stringify(Array.from({ length: 5 }, (_, i) => ({ name: `memo-${i + 1}.wav`, state: i < 2 ? 'done' : i === 2 ? 'now' : 'waiting' })));
      for (const [state, code] of [
        ['working', `run.working({ what: 'Converting 3 of 5', count: '50%', fraction: 0.5, file: 'memo-3.wav' }); run.queue(${rows});`],
        ['done', `run.done({ title: '5 files converted', detail: 'Size went from 91 KB to 142 KB.', where: 'Written to Calls (mp3)' });`],
        ['failed', `run.reset(); run.failed('The folder it was saving to is gone.');`],
      ]) {
        await js(`(() => { ${code} })()`);
        await new Promise((r) => setTimeout(r, 200));
        const tabs = await js(`[...document.querySelectorAll('#side-tabs [role=tab]')].map((b) => b.dataset.value).join()`);
        if (/k-run/.test(tabs)) problems.push(`${state}: the run should have no tab of its own: ${tabs}`);
        problems.push(...(await fitCheck(win, sizes)).map((line) => `${state}: ${line}`));
      }
      await js(`run.reset()`);
      await new Promise((r) => setTimeout(r, 200));
    }

    // The settings change the plan at once, with nothing asked of the disk again.
    await js(`document.getElementById('to-flac').click()`);
    await until(`document.getElementById('note').textContent.includes('FLAC')`);
    const flac = await js(`(() => { ${seen} return { note: document.getElementById('note').textContent, quality: seen(document.getElementById('quality-field')), hint: document.getElementById('place-hint').textContent }; })()`);
    if (!/^5 files: 4 will be converted, 1 already FLAC/.test(flac.note) && !/already FLAC/.test(flac.note)) problems.push('choosing FLAC should re-plan: ' + flac.note);
    if (flac.quality) problems.push('FLAC has no quality choice, so the quality field should be hidden');
    await js(`document.getElementById('to-mp3').click()`);
    await js(`document.getElementById('place-beside').click()`);
    await until(`document.getElementById('place-hint').textContent.startsWith('Each copy goes')`);
    await js(`document.getElementById('place-new').click()`);
    await js(`document.getElementById('quality-voice').click()`);
    await until(`document.getElementById('quality-hint').textContent.startsWith('Voice')`);
    const voiceHint = await text('#quality-hint');
    if (!/64 kbps/.test(voiceHint)) problems.push('the voice preset should say its bitrate: ' + voiceHint);
    await js(`document.getElementById('quality-music').click()`);
    await until(`document.getElementById('quality-hint').textContent.startsWith('Music')`);
    // A bitrate of one's own: the hint stops naming the quality's, and FLAC has neither.
    const pickRate = (v) => js(`(() => { const s = document.getElementById('bitrate'); s.value = '${v}'; s.dispatchEvent(new Event('change')); })()`);
    await pickRate('128');
    await until(`document.getElementById('quality-hint').textContent === 'Keeps stereo, at the chosen bitrate.'`);
    if ((await text('#quality-hint')) !== 'Keeps stereo, at the chosen bitrate.') problems.push('with a bitrate chosen the quality hint should not name one: ' + await text('#quality-hint'));
    await js(`document.getElementById('to-flac').click()`);
    await until(`document.getElementById('note').textContent.includes('FLAC')`);
    if (await js(`document.getElementById('bitrate').getClientRects().length > 0`)) problems.push('FLAC has no bitrate, so the bitrate choice should be hidden');
    await js(`document.getElementById('to-mp3').click()`);
    await until(`document.getElementById('bitrate').getClientRects().length > 0 && !document.getElementById('note').textContent.includes('FLAC')`);
    if ((await js(`document.getElementById('bitrate').value`)) !== '128') problems.push('the chosen bitrate should still be chosen after FLAC and back');
    await pickRate('');
    await until(`document.getElementById('quality-hint').textContent.startsWith('Music')`);

    // A short window (an 800x600 screen leaves about 520 for the page): with a
    // folder in, the main button stays in view.
    {
      const was = win.getContentSize();
      const least = win.getMinimumSize();
      win.setMinimumSize(320, 320);
      win.setContentSize(720, 520);
      await new Promise((r) => setTimeout(r, 300));
      const small = await js(`(() => {
        const app = document.getElementById('app');
        const b = document.getElementById('go').getBoundingClientRect();
        const box = app.getBoundingClientRect();
        return { bottom: Math.round(b.bottom), top: Math.round(b.top), view: Math.round(Math.min(innerHeight, box.bottom)) };
      })()`);
      win.setMinimumSize(...least);
      win.setContentSize(...was);
      await new Promise((r) => setTimeout(r, 300));
      if (small.bottom > small.view || small.top < 0) problems.push('in a short window Convert is out of view: ' + JSON.stringify(small));
    }

    // A 1280x800 screen leaves about 740 for the page: with a folder in, every setting and the main
    // button are on screen without scrolling.
    {
      const was = win.getContentSize();
      win.setContentSize(1280, 740);
      await new Promise((r) => setTimeout(r, 300));
      const big = await js(`(() => {
        const b = document.getElementById('go').getBoundingClientRect();
        return { bottom: Math.round(b.bottom), top: Math.round(b.top), height: innerHeight, scrolls: document.scrollingElement.scrollHeight > innerHeight + 1 };
      })()`);
      win.setContentSize(...was);
      await new Promise((r) => setTimeout(r, 300));
      if (big.bottom > big.height || big.top < 0) problems.push('at 1280x800 Convert is out of view: ' + JSON.stringify(big));
      if (big.scrolls) problems.push('at 1280x800 the page needs scrolling: ' + JSON.stringify(big));
    }

    // Converted: into a new folder beside, the structure and dates and tags kept, the originals untouched.
    await js(`document.getElementById('go').click()`);
    const madeOk = await until(`document.getElementById('run').dataset.state === 'done'`);
    const made = await js(`(() => ({
      title: ${q('#run .k-run-done-title')}.textContent,
      detail: ${q('#run .k-run-done-detail')}.textContent,
      where: ${q('#run .k-run-done-where')}.textContent,
      short: matchMedia('(max-height: 720px)').matches,
      reveal: document.getElementById('reveal').textContent,
      notes: [...document.querySelectorAll('#done-notes li')].map((n) => n.textContent),
    }))()`);
    if (!madeOk) problems.push('the folder was not converted: ' + await text('#run .k-error'));
    // The tool scrolled the done card into view under the main button, and no run tab came.
    const cardInView = () => js(`(() => { const b = document.getElementById('run').getBoundingClientRect(); const f = document.querySelector('footer').getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), footer: Math.round(f.top), tabs: [...document.querySelectorAll('#side-tabs [role=tab]')].map((x) => x.dataset.value).join() }; })()`);
    {
      await new Promise((r) => setTimeout(r, 1200));
      const card = await cardInView();
      if (card.top < 0 || card.bottom > card.footer + 1) problems.push('the done card should be wholly in view: ' + JSON.stringify(card));
      if (/k-run/.test(card.tabs)) problems.push('the run should have no tab: ' + card.tabs);
      const sizes = [[main.WINDOW_OPTIONS.width, main.WINDOW_OPTIONS.height], [main.WINDOW_OPTIONS.width, main.WINDOW_OPTIONS.minHeight]];
      problems.push(...(await fitCheck(win, sizes)).map((line) => `after the folder run: ${line}`));
      for (const [w, h] of sizes) {
        win.setContentSize(w, h);
        await js(`document.getElementById('run').scrollIntoView({ block: 'nearest' })`);
        await new Promise((r) => setTimeout(r, 900));
        const c = await cardInView();
        if (c.top < 0 || c.bottom > c.footer + 1) problems.push(`after the folder run at ${h} the done card is not wholly in view: ` + JSON.stringify(c));
        // At the smallest height it is in view with nothing scrolled: how far a page was scrolled before it got smaller differs by computer.
        if (h === main.WINDOW_OPTIONS.minHeight) {
          await js(`document.getElementById('app').scrollTo({ top: 0, behavior: 'instant' })`);
          const still = await cardInView();
          if (still.bottom > still.footer + 1) problems.push(`at ${h} the done card needs scrolling to: ` + JSON.stringify(still));
          if (await js(`document.getElementById('side-tabs').hidden`)) problems.push(`at ${h} the settings should be tabs, so the done card fits under them`);
        }
        await snap(`done-${h}`);
      }
      win.setContentSize(...sizes[0]);
      await new Promise((r) => setTimeout(r, 300));
    }
    // The kit's fit check takes the run card out before it measures. This one leaves it in: after a run,
    // at the opening size and the smallest, the page must not scroll, and every setting, the main button
    // and the whole done card must be inside the window at once, on each settings tab there is.
    {
      const sizes = [[main.WINDOW_OPTIONS.width, main.WINDOW_OPTIONS.height], [main.WINDOW_OPTIONS.width, main.WINDOW_OPTIONS.minHeight]];
      const probe = () => js(`(() => { ${seen}
        const doc = document.scrollingElement; doc.scrollTop = 0;
        const out = [];
        const view = innerHeight;
        const card = document.getElementById('run');
        if (!seen(card) || card.dataset.state === 'idle') return ['the run card is not showing'];
        if (doc.scrollHeight - doc.clientHeight > 2) out.push('the page scrolls: ' + doc.clientHeight + ' of ' + doc.scrollHeight + ' pixels in view');
        const footer = document.querySelector('footer');
        const limit = footer && seen(footer) ? Math.min(view, Math.round(footer.getBoundingClientRect().top) + 1) : view;
        const name = (e) => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '');
        for (const c of document.querySelectorAll('#ready select, #ready input, #ready button, #run button')) {
          if (!seen(c) || c.closest('[data-k-scrolls]')) continue;
          const r = c.getBoundingClientRect();
          if (r.bottom > limit || r.top < 0) out.push(name(c) + ' is out of view (' + Math.round(r.top) + ' to ' + Math.round(r.bottom) + ' of ' + limit + ')');
        }
        const r = card.getBoundingClientRect();
        // A few pixels of slack: Linux fonts run slightly taller than a Mac's.
        // Windows' run taller still, so there it must only not run past the footer.
        if (r.bottom > limit - (${process.platform === 'win32' ? 0 : 8})) out.push('the done card runs past the footer, or has under 8 pixels to spare (' + Math.round(r.bottom) + ' of ' + limit + ')');
        for (const e of document.querySelectorAll('#ready *, #run *')) {
          if (!seen(e) || !/(auto|scroll)/.test(getComputedStyle(e).overflowY) || e.scrollHeight - e.clientHeight <= 2) continue;
          if (e.querySelector('select, input, button') && !e.closest('[data-k-scrolls]')) out.push(name(e) + ' scrolls with a setting in it');
        }
        return out;
      })()`);
      const [w0, h0] = win.getContentSize();
      for (const [w, h] of sizes) {
        win.setContentSize(w, h);
        await new Promise((r) => setTimeout(r, 500));
        const tabs = await js(`[...document.querySelectorAll('.k-settings-tabs [role=tab]')].filter((b) => b.getBoundingClientRect().width > 0).map((b) => b.id)`);
        const was = tabs.length ? await js(`(document.querySelector('.k-settings-tabs [aria-selected="true"]') || {}).id || null`) : null;
        for (const id of tabs.length ? tabs : [null]) {
          if (id) { await js(`document.getElementById(${JSON.stringify(id)}).click()`); await new Promise((r) => setTimeout(r, 120)); }
          // Measured with the page at its end: where a glide to the card stops, just in view or further, differs by computer.
          for (let last = null, still = 0, n = 0; still < 4 && n < 100; n++) {
            const top = await js(`(() => { document.getElementById('app').scrollTo({ top: 1e6, behavior: 'instant' }); return document.getElementById('run').getBoundingClientRect().top; })()`);
            still = top === last ? still + 1 : 0; last = top;
            await new Promise((r) => setTimeout(r, 100));
          }
          for (const line of await probe()) problems.push(`with the done card in place at ${w}x${h}${id ? ' ' + id : ''}: ${line}`);
        }
        if (was) await js(`document.getElementById(${JSON.stringify(was)}).click()`);
      }
      win.setContentSize(w0, h0);
      await new Promise((r) => setTimeout(r, 400));
    }
    const out = path.join(base, 'Calls (mp3)');
    if (made.title !== 'Partly done: 3 files converted') problems.push('the done line is wrong: ' + made.title);
    if (!/^5 files: 3 converted, 1 already MP3, 1 could not be converted\. 2 other files passed over\./.test(made.detail)) problems.push('the done detail is wrong: ' + made.detail);
    // A short window (a laptop, or a small screen that caps the window) drops
    // the line, to keep the card clear of the footer.
    if (made.where !== (made.short ? '' : `Written to ${out}`)) problems.push('where the copies went is wrong: ' + made.where + (made.short ? ' (short window)' : ''));
    if (made.reveal !== 'Show me the folder') problems.push('the reveal button should say Show me the folder: ' + made.reveal);
    if (!made.notes.includes('Kept from the original: title.')) problems.push('the title that travelled should be named: ' + made.notes.join(' | '));
    if (!made.notes.some((n) => /^Modified dates kept/.test(n))) problems.push('the dates note is missing: ' + made.notes.join(' | '));
    if (!made.notes.some((n) => /^broken\.wma: /.test(n))) problems.push('the failure should be named with its reason: ' + made.notes.join(' | '));
    if (list(out).join(',') !== 'first call.mp3,may,may/second.mp3,may/third.mp3') problems.push('the new folder holds the wrong things: ' + list(out).join(', '));
    if (list(calls).join(',') !== before.join(',')) problems.push('the folder that was read was changed: ' + list(calls).join(', '));
    const third = path.join(out, 'may', 'third.mp3');
    if (fs.existsSync(third)) {
      const tags = probeTags(third);
      if (tags.title !== 'Dictation' || tags.artist !== 'A Speaker') problems.push('the tags were not kept: ' + JSON.stringify(tags));
      const drift = Math.abs(fs.statSync(third).mtimeMs - old.getTime());
      if (drift > 2000) problems.push(`the modified date was not kept: ${fs.statSync(third).mtime.toISOString()}`);
    }
    await snap('5-done');
    await fits('done');

    // Convert pressed again, the run still on screen: what the command line says of a second run, and no error.
    await js(`document.getElementById('go').click()`);
    await until(`document.querySelector('#run .k-run-done-title') && document.querySelector('#run .k-run-done-title').textContent === 'Nothing was converted' || document.getElementById('run').dataset.state === 'failed'`);
    const pressed = await js(`({ state: document.getElementById('run').dataset.state, detail: ${q('#run .k-run-done-detail')}.textContent })`);
    if (pressed.state !== 'done' || !/^5 files: 1 already MP3, 3 done before, 1 could not be converted\./.test(pressed.detail)) problems.push('a second press of Convert should say what was done before: ' + JSON.stringify(pressed));

    // Start again goes back to the drop zone with nothing else showing.
    await js(`document.getElementById('again-run').click()`);
    const reset = await js(`(() => { ${seen} return seen(${q('#start .k-zone')}) && !seen(document.getElementById('ready')) && document.getElementById('run').dataset.state === 'idle'; })()`);
    if (!reset) problems.push('Start again should go back to the drop zone with nothing else showing');

    // Dropped again: what was made is not made twice, and says so.
    await drop([calls]);
    await until(`document.getElementById('start').classList.contains('landed') && !document.getElementById('ready').hidden`);
    const twice = await text('#note');
    if (!/3 done before/.test(twice)) problems.push('a second go should say what was done before: ' + twice);
    const goTwice = await js(`document.getElementById('go').disabled`);
    if (!goTwice) problems.push('with everything already done there is nothing to convert, so the button should be off');
    // A result that only a later number has, the first one deleted: still done before.
    fs.renameSync(path.join(out, 'first call.mp3'), path.join(out, 'first call 2.mp3'));
    await js(`document.getElementById('place-beside').click()`);
    await until(`document.getElementById('place-hint').textContent.startsWith('Each copy goes')`);
    await js(`document.getElementById('place-new').click()`);
    await until(`document.getElementById('place-hint').textContent.startsWith('Into')`);
    await until(`document.getElementById('note').textContent.includes('done before')`);
    const later = await text('#note');
    if (!/3 done before/.test(later)) problems.push('a result under a later number should count as done before: ' + later);

    // Stop part way: a long file, so it is still going when Cancel is pressed.
    // No half-made file and no new folder is left, and the settings come back.
    const big = path.join(base, 'Long');
    fs.mkdirSync(big);
    ffmpeg(['-f', 'lavfi', '-i', 'anoisesrc=duration=900:sample_rate=44100:amplitude=0.5', '-ac', '2', path.join(big, 'long recording.wav')]);
    const bigBefore = list(big);
    // Start from a clean window: Start again exists once a run is done, so
    // the plain way back here is a drop, which replaces what is in.
    await drop([big]);
    await until(`!document.getElementById('ready').hidden && document.getElementById('note').textContent.startsWith('1 file')`);
    await js(`document.getElementById('quality-best').click()`);
    await until(`document.getElementById('quality-hint').textContent.startsWith('Best')`);
    await js(`document.getElementById('go').click()`);
    await until(`document.getElementById('run').dataset.state === 'working'`);
    await until(`document.querySelector('#run .k-run-file').textContent !== '' && document.querySelector('#run .k-run-count').textContent !== '0%'`);
    const beforeStop = await js(`document.getElementById('run').dataset.state`);
    const working = await js(`(() => ({ what: ${q('#run .k-run-what')}.textContent, file: ${q('#run .k-run-file')}.textContent, count: ${q('#run .k-run-count')}.textContent }))()`);
    if (working.what !== 'Converting 1 of 1' || working.file !== 'long recording.wav') problems.push('the working line is wrong: ' + JSON.stringify(working));
    await snap('4-working');
    await js(`document.getElementById('cancel').click()`);
    const stoppedOk = await until(`document.getElementById('run').dataset.state === 'idle'`);
    await until(`document.getElementById('note').textContent.startsWith('Stopped')`);
    const after = await js(`(() => { ${seen} return { go: !document.getElementById('go').disabled, ready: seen(document.getElementById('ready')), error: seen(${q('#run .k-run-failed')}), note: document.getElementById('note').textContent, format: !document.getElementById('to-mp3').disabled }; })()`);
    if (beforeStop !== 'working') problems.push('the long file had already finished before Cancel: ' + beforeStop);
    if (!stoppedOk || !after.go || !after.ready || after.error || !after.format) problems.push('Cancel should put the settings back with no error: ' + JSON.stringify(after));
    if (!/^Stopped\. Nothing half made was left behind\.$/.test(after.note)) problems.push('the stopped line is wrong: ' + after.note);
    if (list(base).some((f) => /^Long \(mp3\)/.test(f))) problems.push('a stopped run left something behind: ' + list(base).join(', '));
    if (list(big).join(',') !== bigBefore.join(',')) problems.push('the folder that was read was changed by a stop: ' + list(big).join(', '));
    await snap('6-stopped');

    // The stopped line is about that run: another setting brings the estimate back.
    await js(`document.getElementById('quality-music').click()`);
    await until(`document.getElementById('note').textContent.startsWith('1 file')`);
    if (!/^1 file: 1 will be converted\.$/.test(await text('#note'))) problems.push('a changed setting after Cancel should show the estimate: ' + await text('#note'));

    // A tag the new format cannot hold is said on the done card, as the command line says it.
    const liner = path.join(base, 'Liner');
    fs.mkdirSync(liner);
    ffmpeg(['-f', 'lavfi', '-i', 'sine=duration=1', '-metadata', 'composer=A Writer', path.join(liner, 'song.flac')]);
    await drop([liner]);
    await until(`!document.getElementById('ready').hidden && document.getElementById('note').textContent.startsWith('1 file')`);
    await js(`document.getElementById('to-wav').click()`);
    await until(`document.getElementById('note').textContent.includes('will be converted') && document.querySelector('#format [aria-pressed=true]').textContent === 'WAV'`);
    await js(`new Promise((r) => setTimeout(r, 300)).then(() => document.getElementById('go').click())`);
    await until(`document.getElementById('run').dataset.state === 'done'`);
    const lost = await js(`[...document.querySelectorAll('#done-notes li')].map((n) => n.textContent)`);
    if (!lost.includes('Some tags could not be kept in WAV: composer.')) problems.push('a tag that could not be kept should be said: ' + lost.join(' | '));
    await js(`document.getElementById('to-mp3').click()`);

    // Cancel while Convert is still looking at what is already there: nothing is converted.
    const many = path.join(base, 'Many');
    const manyOut = path.join(base, 'Many (mp3)');
    fs.mkdirSync(many);
    ffmpeg(['-f', 'lavfi', '-i', 'sine=duration=1', path.join(many, 'm00.wav')]);
    for (let i = 1; i < 40; i++) fs.copyFileSync(path.join(many, 'm00.wav'), path.join(many, `m${String(i).padStart(2, '0')}.wav`));
    await drop([many]);
    await until(`!document.getElementById('ready').hidden && document.getElementById('note').textContent.startsWith('40 files')`);
    // Made meanwhile from the command line, all but the last: Convert has to look at each.
    const { main: commandLine } = require('../src/cli.cjs');
    const say = [process.stdout.write, process.stderr.write];
    process.stdout.write = process.stderr.write = () => true;
    const signals = ['SIGHUP', 'SIGINT', 'SIGTERM'].map((s) => [s, process.listeners(s)]);
    try { await commandLine([many, '--quiet']); } finally {
      [process.stdout.write, process.stderr.write] = say;
      for (const [s, had] of signals) for (const l of process.listeners(s)) if (!had.includes(l)) process.removeListener(s, l);
    }
    const last = path.join(manyOut, 'm39.mp3');
    fs.rmSync(last);
    await js(`(() => { document.getElementById('go').click(); document.getElementById('cancel').click(); })()`);
    await until(`document.getElementById('run').dataset.state !== 'working'`);
    await new Promise((r) => setTimeout(r, 500));
    const early = await js(`({ run: document.getElementById('run').dataset.state, note: document.getElementById('note').textContent })`);
    if (early.run !== 'idle' || early.note !== 'Stopped. Nothing half made was left behind.' || fs.existsSync(last)) problems.push('Cancel before the converting began should convert nothing: ' + JSON.stringify({ ...early, made: fs.existsSync(last) }));
  } catch (err) {
    problems.push('driving the window: ' + (err && err.stack || err));
  } finally {
    try { cdp.detach(); } catch (e) { /* already detached */ }
    removeQuietly(base);
  }
}

/* --- the language, picked through the footer ------------------------------ */

/* --- your turn in a flow (CONTRACT.md section 13) ------------------------ */

/*
 * The belt opens the window with --belt-turn <handoff.json>. A handoff that is
 * not understood leaves the start screen alone; a good one loads the files as
 * if dropped and shows the bar; the conversion lands in the flow's folder with
 * nothing beside the originals; Done writes the done file naming what was
 * made; Skip writes skipped.
 */
async function checkYourTurn(win) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justmp3-turn-')));
  const js = (code) => win.webContents.executeJavaScript(code);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (code, ms = 8000) => { for (let n = 0; n < ms / 100; n++) { if (await js(code)) return true; await wait(100); } return false; };
  const belt = main.turn();
  const run = path.join(root, 'run');
  const inDir = path.join(root, 'in');
  const clip = path.join(inDir, 'memo.wav');
  const kept = path.join(inDir, 'already.mp3');
  const handoff = (n, extra = {}) => {
    const work = path.join(run, `turn-${n}`);
    fs.mkdirSync(work, { recursive: true });
    const h = { schema: 'ponderdev.turn/1', flow: 'Voice notes', step: n, of: 3, tool: 'justmp3', files: [clip], address: null, args: [],
      workDir: work, done: path.join(run, `turn-${n}.done.json`), rest: [{ tool: 'justsound', mode: 'auto' }], ...extra };
    const file = path.join(run, `turn-${n}.json`);
    fs.writeFileSync(file, JSON.stringify(h));
    return { h, file };
  };
  const bar = () => js(`(() => { const b = document.querySelector('.k-turn'); if (!b || b.hidden) return null;
    return { where: b.querySelector('.k-turn-where').textContent, next: b.querySelector('.k-turn-next').textContent,
      done: b.querySelector('.k-turn-done').disabled, actions: !b.querySelector('.k-turn-actions').hidden,
      high: Math.round(b.getBoundingClientRect().height) }; })()`);
  try {
    fs.mkdirSync(inDir, { recursive: true });
    ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-ar', '8000', '-ac', '1', clip]);
    ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=330:duration=1', '-ar', '8000', '-ac', '1', kept]);
    const open = async () => { await win.loadFile(path.join(RENDERER, 'index.html')); await wait(700); };

    // 1. A handoff that is not understood: the app starts as it always did.
    const bad = handoff(1, { schema: 'ponderdev.turn/9' });
    if (belt.take(['app', '--belt-turn', bad.file])) problems.push('turn: a handoff with another schema was taken');
    if (belt.take(['app', '--belt-turn', path.join(run, 'nothing.json')])) problems.push('turn: a handoff that is not there was taken');
    if (belt.take(['app', '--belt-turn'])) problems.push('turn: a flag with no file was taken');
    await open();
    if (await bar()) problems.push('turn: a handoff that was not understood still showed the bar');
    if (!(await js(`!document.getElementById('start').hidden && document.getElementById('ready').hidden`))) problems.push('turn: a handoff that was not understood did not leave the start screen');
    if (belt.outputFor('x.mp3')) problems.push('turn: a handoff that was not understood still offered a folder');

    // 2. A good one: the file is loaded as if dropped, the bar says where this is.
    const one = handoff(2, { files: [clip, kept] });
    if (!belt.take(['app', '--belt-turn', one.file])) problems.push('turn: a good handoff was refused');
    await open();
    if (!(await until(`!document.getElementById('ready').hidden && !document.getElementById('go').disabled`, 15000))) problems.push('turn: the handed file did not load');
    let b = await bar();
    if (!b || b.where !== 'Step 2 of 3 in Voice notes' || b.next !== 'Next: Just Sound') problems.push('turn: the bar says ' + JSON.stringify(b));
    if (b && (!b.done || !b.actions)) problems.push('turn: Done was awake before there was a result: ' + JSON.stringify(b));
    if (b && b.high > 40) problems.push('turn: the bar is ' + b.high + ' pixels tall, it should be one slim strip');
    problems.push(...(await fitCheck(win, [[main.WINDOW_OPTIONS.width, main.WINDOW_OPTIONS.height], [main.WINDOW_OPTIONS.width, main.WINDOW_OPTIONS.minHeight]])).map((p) => 'fit in a flow: ' + p));
    {
      const least = win.getMinimumSize();
      win.setMinimumSize(320, 320);
      try { problems.push(...(await fitCheck(win, [[least[0], least[1]]])).filter((p) => /flow bar/.test(p)).map((p) => `fit in a flow (smallest): ${p}`)); } finally { win.setMinimumSize(...least); }
    }
    await js(`document.getElementById('go').click()`);
    if (!(await until(`document.getElementById('run').dataset.state === 'done'`, 30000))) problems.push('turn: the conversion did not finish: ' + await js(`document.getElementById('run').textContent`));
    const made = fs.readdirSync(one.h.workDir);
    if (made.sort().join() !== 'already.mp3,memo.mp3') problems.push('turn: the flow\'s folder holds ' + JSON.stringify(made));
    if (fs.readdirSync(inDir).sort().join() !== 'already.mp3,memo.wav') problems.push('turn: something was written beside the original: ' + fs.readdirSync(inDir).join());
    b = await bar();
    if (!b || b.done) problems.push('turn: Done did not wake up after the conversion: ' + JSON.stringify(b));
    if (fs.existsSync(one.h.done)) problems.push('turn: the done file was written before Done was pressed');
    await js(`document.querySelector('.k-turn-done').click()`);
    if (!(await until(`/carries on/.test(document.querySelector('.k-turn-next').textContent)`))) problems.push('turn: the bar did not say the flow carries on');
    if (!fs.existsSync(one.h.done)) problems.push('turn: Done wrote no done file');
    else {
      const o = JSON.parse(fs.readFileSync(one.h.done, 'utf8'));
      if (o.schema !== 'ponderdev.turn-done/1' || o.status !== 'done' || o.outputs.length !== 2 || !o.outputs.includes(path.join(one.h.workDir, 'memo.mp3')) || !o.outputs.includes(path.join(one.h.workDir, 'already.mp3'))) problems.push('turn: the done file says ' + JSON.stringify(o));
    }
    if (fs.readdirSync(run).some((f) => f.endsWith('.tmp'))) problems.push('turn: a .tmp file was left by the done file');
    if (belt.active) problems.push('turn: the turn is still open after Done');

    // 3. Skip: no result, nothing carried.
    const two = handoff(3);
    if (!belt.take(['app', '--belt-turn', two.file])) problems.push('turn: the second handoff was refused');
    await open();
    b = await bar();
    if (!b || b.where !== 'Step 3 of 3 in Voice notes') problems.push('turn: the second bar says ' + JSON.stringify(b));
    await js(`document.querySelector('.k-turn-skip').click()`);
    if (!(await until(`/carries on/.test(document.querySelector('.k-turn-next').textContent)`))) problems.push('turn: Skip did not say the flow carries on');
    const sk = fs.existsSync(two.h.done) ? JSON.parse(fs.readFileSync(two.h.done, 'utf8')) : null;
    if (!sk || sk.status !== 'skipped' || sk.outputs.length) problems.push('turn: Skip wrote ' + JSON.stringify(sk));
    if (fs.readdirSync(two.h.workDir).length) problems.push('turn: a skipped step left files in the flow\'s folder');
  } catch (err) {
    problems.push('turn: ' + err.message);
  } finally {
    if (!win.isDestroyed()) { await win.loadFile(path.join(RENDERER, 'index.html')); await wait(500); }
    removeQuietly(root);
  }
}

/*
 * A switch reloads the window, and main refuses every navigation the page
 * starts, so the kit has main do the reload. A person who has converted
 * something and switches language must not lose where the copies went, nor
 * the settings they chose. No language is translated yet, so the footer's
 * button is not offered; this asks the kit for the switch the button asks for.
 */
async function checkLanguageSwitch(win) {
  const js = (code) => win.webContents.executeJavaScript(code);
  // One look per call, from outside the page: a loop inside the page is lost with it when main reloads the window.
  const until = async (test) => {
    for (let i = 0; i < 300; i++) {
      try { if (await js(`(() => { try { return !!(${test}); } catch (e) { return false; } })()`)) return true; } catch (e) { /* page between loads */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  };
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justmp3-lang-')));
  const cdp = win.webContents.debugger;
  try {
    await js(`window.localStorage.clear()`);
    await js(`document.getElementById('again') && document.getElementById('again').click()`);
    const folder = path.join(base, 'Memos');
    fs.mkdirSync(folder);
    ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-ar', '8000', '-ac', '1', path.join(folder, 'memo.wav')]);
    cdp.attach('1.3');
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.sendCommand('Input.dispatchDragEvent', { type, x: 360, y: 300, data: { items: [], files: [folder], dragOperationsMask: 1 } });
    }
    cdp.detach();
    if (!await until(`!document.getElementById('ready').hidden`)) return problems.push('the language check could not bring a folder in');
    // A setting the person chose, then a finished run.
    await js(`document.getElementById('to-m4a').click()`);
    await until(`document.querySelector('#format [aria-pressed=true]').textContent === 'M4A'`);
    await js(`document.getElementById('go').click()`);
    if (!await until(`document.getElementById('run').dataset.state === 'done'`)) return problems.push('the language check could not convert to switch language on');
    const where = await js(`document.querySelector('#run .k-run-done-where').textContent`);
    // Exactly what a click on a language in the footer's menu does.
    await js(`window.Kit.chooseLanguage('es')`);
    await until(`document.documentElement.lang === 'es'`);
    const back = await until(`!!document.querySelector('#run .k-run-done-where') && document.getElementById('run').dataset.state === 'done'`);
    const kept = await js(`(() => ({
      lang: document.documentElement.lang,
      state: document.getElementById('run').dataset.state,
      where: (document.querySelector('#run .k-run-done-where') || {}).textContent,
      format: (document.querySelector('#format [aria-pressed=true]') || {}).textContent,
      name: (document.querySelector('#start .k-file-name') || {}).textContent,
      reveal: !!document.getElementById('reveal'),
    }))()`);
    if (kept.lang !== 'es') problems.push('picking a language did not reload the window in it: ' + kept.lang);
    // The words around it are in the new language now; the folder itself must be the same one.
    const folderOf = (text) => String(text || '').slice(String(text || '').indexOf('/'));
    if (!back || !kept.where || folderOf(kept.where) !== folderOf(where)) problems.push('switching language on the done screen dropped where the copies went: ' + JSON.stringify(kept) + ' (was ' + where + ')');
    if (kept.format !== 'M4A' || kept.name !== 'Memos') problems.push('switching language dropped what was chosen: ' + JSON.stringify(kept));
    // Once only: the next load starts clean.
    await js(`window.justmp3.reloadWindow()`);
    await new Promise((r) => setTimeout(r, 1500));
    await until(`document.documentElement.lang === 'es' && !!document.getElementById('start')`);
    const clean = await js(`document.getElementById('ready').hidden && !document.getElementById('start').classList.contains('landed')`);
    if (!clean) problems.push('a plain reload brought the last choice back, so it was not kept once only');
    await js(`window.localStorage.clear()`);
  } catch (err) {
    problems.push('language switch: ' + (err && err.stack || err));
  } finally {
    try { cdp.detach(); } catch (e) { /* already detached */ }
    removeQuietly(base);
  }
}

/* --- the window --------------------------------------------------------- */

app.whenReady().then(async () => {
  main.serveMedia();

  checkWindowOptions();
  checkBackgroundMatchesPalette();
  checkPolicy();
  await checkMediaScheme();

  const win = new BrowserWindow({
    ...main.WINDOW_OPTIONS,
    show: false,
    webPreferences: { ...main.WINDOW_OPTIONS.webPreferences, offscreen: true },
  });
  // The kit's frame, as main gives every window (the kit check makes sure it does).
  dress(win);
  // Progress goes to this window, as it goes to the app's own.
  main.attach(win);

  if (win.getBackgroundColor().toLowerCase() !== '#12131a') {
    problems.push(`the window came up ${win.getBackgroundColor()}, not #12131a`);
  }

  // Electron 35 moved the details onto the event. Read either shape, so this
  // keeps working across an upgrade rather than silently catching nothing.
  win.webContents.on('console-message', (...received) => {
    const first = received[0];
    const detail = first && typeof first === 'object' && 'level' in first
      ? first
      : { level: received[1], message: received[2] };
    const level = String(detail.level);
    // A blocked resource is reported here and nowhere else, so a policy that
    // refuses its own stylesheet looks like a page that simply came up wrong.
    if (/Content Security Policy/i.test(String(detail.message))) {
      problems.push('the policy blocked something the page needs: ' + detail.message);
    } else if (level === 'error' || level === 'warning' || Number(level) >= 2) {
      problems.push('console: ' + detail.message);
    }
  });
  win.webContents.on('preload-error', (_e, file, err) => {
    problems.push(`preload ${file}: ${err.message}`);
  });
  win.webContents.on('did-fail-load', (_e, code, why) => {
    problems.push(`the page did not load: ${why} (${code})`);
  });

  await win.loadFile(path.join(RENDERER, 'index.html'));
  await new Promise((r) => setTimeout(r, 1200));

  const checks = await win.webContents.executeJavaScript(`(() => {
    const bridge = window[${JSON.stringify('justmp3')}] || {};
    const site = document.getElementById('site');
    const licences = document.getElementById('licences');
    return {
      bridgeIsThere: typeof window[${JSON.stringify('justmp3')}] === 'object' && window[${JSON.stringify('justmp3')}] !== null,
      turnBridge: bridge.turn && Object.keys(bridge.turn).sort().join(',') + ':' + Object.values(bridge.turn).every((f) => typeof f === 'function'),
      missing: ${JSON.stringify(BRIDGE)}.filter((k) => k !== 'turn' && typeof bridge[k] !== 'function'),
      extra: Object.keys(bridge).filter((k) => !${JSON.stringify(BRIDGE)}.includes(k) && !${JSON.stringify(BRIDGE_VALUES)}.includes(k)),
      valuesOk: typeof bridge.version === 'string' && typeof bridge.folderButton === 'boolean',
      version: bridge.version,
      folderButton: bridge.folderButton,
      mediaUrl: typeof bridge.fileUrl === 'function' ? bridge.fileUrl('/tmp/a b.mp4') : null,
      node: typeof window.require + '/' + typeof window.process,
      bodyBackground: getComputedStyle(document.body).backgroundColor,
      accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
      radius: getComputedStyle(document.documentElement).getPropertyValue('--radius').trim(),
      titlebar: (() => {
        const t = document.querySelector('.titlebar');
        const n = t && t.querySelector('.k-titlebar-name');
        return t ? { h: t.offsetHeight, name: n ? n.textContent : null, title: document.title } : { h: null, name: null, title: document.title };
      })(),
      inlineStyles: document.querySelectorAll('[style]').length,
      hasFooter: !!document.querySelector('footer'),
      siteText: site ? site.innerText.replace(/\\s+/g, ' ').trim() : null,
      licencesText: licences ? licences.innerText.replace(/\\s+/g, ' ').trim() : null,
      licencesFirst: (() => {
        // The licences lead the left place, which the language shares.
        const kids = [...document.querySelectorAll('footer > *')].map((n) => n.id || n.className);
        const left = document.querySelector('footer > .k-footer-start');
        return kids.join(',') === 'k-footer-start,k-footer-promise,site' && !!left && !!left.firstElementChild && left.firstElementChild.id === 'licences';
      })(),
      // The language button is there only when there is a choice to make: with
      // English alone it is absent.
      offered: window.Kit.offered().map(([code]) => code),
      languageButton: !!document.getElementById('language'),
      promise: (document.querySelector('footer .k-footer-promise') || {}).textContent,
      inFooter: !!(site && site.closest('footer')) && !!(licences && licences.closest('footer')),
      title: document.title,
    };
  })()`);

  if (!checks.bridgeIsThere) problems.push('the preload did not expose window.justmp3 at all');
  if (checks.missing.length) problems.push('the bridge is missing: ' + checks.missing.join(', '));
  if (checks.turnBridge !== 'answer,current,onTurn:true') problems.push('the bridge\'s turn is not answer, current and onTurn: ' + checks.turnBridge);
  if (checks.extra.length) problems.push('the bridge exposes more than it promised: ' + checks.extra.join(', '));
  if (checks.node !== 'undefined/undefined') problems.push('node leaked into the page: ' + checks.node);
  if (!/^justmp3-media:\/\//.test(String(checks.mediaUrl))) {
    problems.push('fileUrl does not return a media scheme URL: ' + checks.mediaUrl);
  }
  if (String(checks.mediaUrl).includes(' ')) problems.push('fileUrl left a space unencoded, so paths with spaces will not open');

  // A stylesheet that did not apply is the usual sign of a policy blocking
  // its own assets, so this reads a computed value rather than looking for
  // the tag, which would be there either way.
  if (checks.bodyBackground === 'rgba(0, 0, 0, 0)') {
    problems.push('the stylesheet did not apply, check the Content Security Policy');
  }
  if (!checks.accent) problems.push('--accent is not set, so the house palette is not loaded');
  if (!checks.radius) problems.push('--radius is not set, so the house palette is not loaded');
  // The title strip: under the traffic lights on a Mac; on Windows and Linux
  // the app's own dark title bar, the system buttons' height, with the
  // window's name in it (the kit's frame, decided 2026-11-20).
  if (checks.titlebar.h !== (process.platform === 'darwin' ? 28 : 32)) {
    problems.push(`the title strip on ${process.platform} is ${checks.titlebar.h}px high`);
  }
  if (process.platform === 'darwin' ? checks.titlebar.name !== null : (!checks.titlebar.title || checks.titlebar.name !== checks.titlebar.title)) {
    problems.push(`the title bar's name on ${process.platform}: ${JSON.stringify(checks.titlebar)}`);
  }
  if (checks.inlineStyles) {
    problems.push(`${checks.inlineStyles} style attributes in the page, which the policy blocks. Put them in the stylesheet`);
  }

  if (!checks.hasFooter) problems.push('there is no footer, and the footer is not optional');
  if (!checks.inFooter) problems.push('the two footer controls are not in the footer');
  if (!/^Powered by PonderDev$/.test(String(checks.siteText))) {
    problems.push('the PonderDev credit is wrong or missing: ' + checks.siteText);
  }
  if (!/^Licences and credits$/.test(String(checks.licencesText))) {
    problems.push('the licences control is wrong or missing: ' + checks.licencesText);
  }
  // The kit's footer (decided 2026-11-20): the licences on the left, the
  // promise in the middle and the credit on the right.
  if (!checks.licencesFirst) problems.push('the footer is the licences, then the promise, then the credit: the order is wrong');
  if (checks.promise !== 'Nothing is uploaded, and your originals are never touched.') problems.push('the footer promise is wrong: ' + checks.promise);
  if (checks.languageButton !== (checks.offered.length > 1)) problems.push(`the language button should show only when more than one language is offered: ${checks.offered.join(', ')} / ${checks.languageButton}`);
  // The main side answers the language it is told (kit/lang.cjs through the bridge).
  const told = await win.webContents.executeJavaScript(`window.justmp3.language('en')`);
  if (told !== 'en') problems.push('main did not take the window\'s language: ' + told);
  if (!checks.valuesOk) problems.push(`the bridge's version and folderButton should be a string and a boolean: ${checks.version} / ${checks.folderButton}`);
  if (checks.folderButton !== (process.platform !== 'darwin')) problems.push('folderButton should be true everywhere but a Mac: ' + checks.folderButton);

  await checkTheWindow(win);
  await checkYourTurn(win);
  await checkLanguageSwitch(win);

  if (shot) fs.writeFileSync(shot, (await win.webContents.capturePage()).toPNG());

  console.log(problems.length
    ? 'PROBLEMS:\n  ' + problems.join('\n  ')
    : 'window ok: ' + JSON.stringify(checks));
  app.exit(problems.length ? 1 : 0);
});

// Windows build machines are slow: the whole run takes well over two minutes there.
setTimeout(() => { console.error(['timed out', ...problems].join('\n  ')); app.exit(2); }, process.platform === 'win32' ? 600000 : 120000);
