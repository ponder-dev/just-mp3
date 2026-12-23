'use strict';

/*
 * The wiring, and nothing else.
 *
 * Lifecycle, window options, the licences window, reveal, open-site, the media
 * scheme, and then Just MP3's own handlers at the bottom. Everything this app
 * decides is in src/plan.js and everything it does is in src/engine.cjs,
 * neither of which knows Electron exists, so src/cli.cjs is a wrapper rather
 * than a second implementation and the two cannot drift apart.
 *
 * Just MP3: turn old audio nothing will open into MP3 or another common
 * format, keeping names, folders, dates and tags. It all happens on your own
 * machine.
 *
 * Two rules hold throughout. The files you pick are only ever read (what is
 * written is new files, under new names, never over anything), and the app
 * never touches the network: no updater, no telemetry, no version check. The
 * single things that can leave this machine are a browser being told to open
 * ponderdev.com, from hardcoded handlers that take no arguments.
 */

const { app, BrowserWindow, screen, ipcMain, dialog, shell, protocol, session } = require('electron');
// The frame: a dark title bar of the app's own on Windows and Linux, the traffic lights on a Mac.
const { frame, dress } = require('./kit/window.cjs');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { Readable } = require('node:stream');

const plan = require('./plan.js');
const engine = require('./engine.cjs');

// The window's language on this side too, so a picker's title and a question
// the main side asks say the same language as the page. The window tells it
// the language as it starts; until then it is English.
const { language } = require('./kit/lang.cjs');
const { offerMenuEntry } = require('./kit/desktop.cjs');
const { family } = require('./kit/family.cjs');
// Your turn in a flow (CONTRACT.md section 13): the belt opens this window with files handed in.
const { create: createTurn } = require('./kit/turn.cjs');
const words = language({
  ipcMain, shell,
  strings: require('./renderer/strings.js'),
  issues: 'https://github.com/ponder-dev/just-mp3/issues',
  tool: 'Just MP3',
});
// plan and the engine say things through the same words, so the problems,
// refusals and errors that reach the window arrive in its language (the
// command line never hands words over, and stays English). ffmpeg's own lines
// are passed on as they are.
plan.useWords(words);
// A sibling's page on ponderdev.com, by id only.
family({ ipcMain, shell });

let win = null;
// The flow the window was opened for, if any (set in registerHandlers, before the first window).
let beltTurn = null;
let licenceWindow = null;

// The tool's own version, from its package.json, for the start screen. Not
// app.getVersion(): run by a test or a harness, Electron reports its own.
const APP_VERSION = (() => {
  try { return require(path.join(__dirname, '..', 'package.json')).version; } catch (e) { return app.getVersion(); }
})();

// Windows starts an Open window in Downloads, which is usually empty and
// filtered to nothing, so every Open window here starts in the folder of the
// last thing chosen (from a dialog or a drop), else Music.
let lastOpenDir = null;

/*
 * What is in the window. Kept here so changing the format or the quality
 * re-plans in an instant instead of asking ffprobe about every file again:
 * the entries the engine scanned and probed, plus the programs and what they
 * can write.
 */
let looked = null;     // { paths, entries, bins, caps }
let running = null;    // the one run that can be going: its engine control

/** Tell main which window to send progress to. The app's own window is set in
 *  createWindow; a test builds its own and says so here. */
function attach(window) { win = window; }

/** Send to the page, if there is still a page. */
function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

/* --- serving the files to the page ------------------------------------- */

/*
 * The page is loaded from disk and has to be able to show what the person
 * using the app picked, so something has to bridge the two. The tempting
 * shortcut is webSecurity: false, which lets any page read any file and is not
 * a shortcut, it is turning the wall off. Instead there is one scheme, and it
 * serves exactly the files that were chosen in the file dialog or dropped on
 * the window.
 *
 * The allowlist is the whole point. A protocol handler that will stream any
 * absolute path is a file read primitive dressed up as a convenience, so this
 * one resolves symlinks at both ends and refuses anything it was not handed.
 */
const MEDIA_SCHEME = 'justmp3-media';
const allowed = new Set();

// Registered before the app is ready, which is the only time this can happen.
// standard so relative URLs and origins behave, secure so the page is not
// downgraded to mixed content, supportFetchAPI and stream so a <video> or an
// <audio> can ask for byte ranges and seek.
protocol.registerSchemesAsPrivileged([{
  scheme: MEDIA_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
}]);

// Just MP3 shows names, not pictures or players, so the page never asks the
// scheme for a file. It stays registered and refusing, as in the other tools,
// because the window test watches it refuse anything that was not chosen.
const MEDIA_TYPES = {
  '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.ogg': 'audio/ogg', '.flac': 'audio/flac',
};

/** Add picked files to the set the media scheme will serve. */
function allowMedia(paths) {
  for (const p of paths) {
    try {
      allowed.add(fs.realpathSync(path.resolve(p)));
    } catch (err) {
      // A file that cannot be resolved cannot be served either, so there is
      // nothing to record and nothing to report here.
    }
  }
  return paths;
}

/** Throws unless every path came out of the file dialog or a drop. */
function requireAllowed(paths) {
  for (const p of paths) {
    let real;
    try {
      real = fs.realpathSync(path.resolve(p));
    } catch (err) {
      throw new Error(words.t('Cannot read {name}', { name: path.basename(String(p)) }));
    }
    if (!allowed.has(real)) throw new Error(words.t('That file was not one you chose, so it will not be opened'));
  }
}

function mediaUrl(file) {
  // Kept in the query rather than the path because a standard scheme
  // normalises its path, and a Windows path or one containing ".." must
  // survive the round trip byte for byte.
  return `${MEDIA_SCHEME}://file/?p=${encodeURIComponent(file)}`;
}

/**
 * Answers the media scheme, with byte ranges, so a long file can be scrubbed.
 * Called once the app is ready. Exported so the window test registers the
 * same handler the app uses rather than a stand-in written to pass.
 */
function serveMedia() {
  // Nothing in this app wants a camera, a microphone, a notification or a
  // location, so no request for one can be genuine.
  session.defaultSession.setPermissionRequestHandler((_wc, perm, done) => done(perm === 'clipboard-sanitized-write'));   // only Copy skill's clipboard write; every other permission refused

  protocol.handle(MEDIA_SCHEME, async (request) => {
    const asked = new URL(request.url).searchParams.get('p');
    if (!asked) return new Response('No file asked for', { status: 400 });

    let file;
    try {
      file = fs.realpathSync(path.resolve(asked));
    } catch (err) {
      return new Response('Not found', { status: 404 });
    }
    if (!allowed.has(file)) return new Response('Not yours to read', { status: 403 });

    const stat = await fsp.stat(file);
    const type = MEDIA_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';

    // Chromium asks for ranges as soon as anyone drags a playhead, and a
    // handler that answers 200 with the whole file every time makes scrubbing
    // a long file feel broken.
    let start = 0;
    let end = stat.size - 1;
    let status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(request.headers.get('range') || '').trim());
    if (range && (range[1] || range[2])) {
      if (range[1]) {
        start = Number(range[1]);
        if (range[2]) end = Math.min(end, Number(range[2]));
      } else {
        start = Math.max(0, stat.size - Number(range[2]));
      }
      if (start > end || start >= stat.size) {
        return new Response('Range not satisfiable', {
          status: 416,
          headers: { 'Content-Range': `bytes */${stat.size}` },
        });
      }
      status = 206;
    }

    const headers = {
      'Content-Type': type,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
      // Local files only, so there is nowhere for this to be cached to.
      'Cache-Control': 'no-store',
    };
    if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;

    return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), { status, headers });
  });
}

/* --- wiring ------------------------------------------------------------ */

// The window options live out here so the window test can build its window
// from the same object the app does. A test that writes its own options is
// testing its own options.
const WINDOW_OPTIONS = {
  width: 1100,
  height: 800,
  minWidth: 900,
  minHeight: 640,
  // The kit's frame: the title bar, and backgroundColor (the kit's --bg, so
  // nothing flashes while the page loads). The window test compares them.
  ...frame(),
  webPreferences: {
    preload: path.join(__dirname, 'preload.cjs'),
    contextIsolation: true,
    nodeIntegration: false,
    // The version, for the start screen. A sandboxed preload cannot read
    // package.json, so it arrives on the window's argv and the preload hands
    // it over as bridge.version.
    additionalArguments: ['--app-version=' + APP_VERSION],
  },
};

// A laptop at 1366x768 has about 728 pixels of height left for a window once
// the taskbar (or the menu bar and Dock) is taken off, so the window, and its
// minimum, are fitted to the work area of the screen it opens on.
function fitToScreen(opts) {
  const area = screen.getPrimaryDisplay().workAreaSize;
  const fit = { ...opts };
  for (const [key, side] of [['width', 'width'], ['height', 'height'], ['minWidth', 'width'], ['minHeight', 'height']]) {
    if (typeof fit[key] === 'number') fit[key] = Math.min(fit[key], area[side]);
  }
  return fit;
}

/* --- ffmpeg ------------------------------------------------------------ */

// The packed app carries the family's pinned ffmpeg and never falls back to
// whatever is on the machine: someone who installed this app is owed the build
// it was tested with. Only a developer, by naming the variable, may use PATH.
function findBinaries() {
  return engine.findBinaries({ allowPath: !app.isPackaged && process.env.JUSTMP3_FFMPEG_ON_PATH === '1' });
}

/* --- what the window is told ------------------------------------------- */

/** A few names, then "and more", for a line that must stay short. */
function some(names, n = 3) {
  const shown = names.slice(0, n).join(', ');
  return names.length > n ? words.t('{names} and more', { names: shown }) : shown;
}

/** One line for the files left alone for one reason: how many, and which. */
function skippedLine(reason, n, names) {
  switch (reason) {
    case 'output-exists':
      return words.tn(n, '{n} file done before, so left as it is: {names}.', '{n} files done before, so left as they are: {names}.', { names });
    case 'unreadable':
      return words.tn(n, '{n} file could not be read: {names}.', '{n} files could not be read: {names}.', { names });
    case 'no-sound':
      return words.tn(n, '{n} file has no sound in it: {names}.', '{n} files have no sound in them: {names}.', { names });
    case 'protected':
      return words.tn(n, '{n} file is copy protected: {names}.', '{n} files are copy protected: {names}.', { names });
    case 'unsupported-format':
      return words.tn(n, '{n} file cannot be written by this copy of ffmpeg: {names}.', '{n} files cannot be written by this copy of ffmpeg: {names}.', { names });
    default:
      return words.tn(n, '{n} file left as it is: {names}.', '{n} files left as they are: {names}.', { names });
  }
}

/** What each quality means, in the window's language: its name, and its line under the choice. */
function qualityWords(q) {
  // atBitrate is the line when a bitrate is chosen too: then only mono or stereo is the preset's to say.
  const stereo = words.t('Keeps stereo, at the chosen bitrate.');
  switch (q) {
    case 'voice': return { label: words.t('Voice'), hint: words.t('Voice: small and mono, 64 kbps.'), atBitrate: words.t('Small and mono, at the chosen bitrate.') };
    case 'music': return { label: words.t('Music'), hint: words.t('Music: keeps stereo, about 160 to 192 kbps.'), atBitrate: stereo };
    default: return { label: words.t('Best'), hint: words.t('Best: keeps stereo, 256 to 320 kbps.'), atBitrate: stereo };
  }
}

/**
 * The plan, as the window needs it: counts, the estimate sentence, what is
 * skipped and why (grouped, with a few names), and what was passed over. No
 * list of every file: a folder of 20,000 recordings is not sent through the
 * bridge to be thrown away.
 */
function describePlan(planned) {
  const groups = new Map();
  for (const item of planned.items) {
    if (item.action !== 'skip' || item.reason === 'not-audio') continue;
    if (!groups.has(item.reason)) groups.set(item.reason, []);
    groups.get(item.reason).push(item);
  }
  const skipped = [...groups].map(([reason, items]) => ({
    reason,
    count: items.length,
    // One whole sentence per reason. Why, for the ones that differ from file
    // to file (unreadable and the like), is the file's own message.
    text: items.length === 1 && items[0].message
      ? items[0].message
      : skippedLine(reason, items.length, some(items.map((i) => path.basename(i.input)))),
  }));
  const o = planned.options;
  return {
    mode: 'plan',
    options: o,
    counts: planned.counts,
    summaryText: planned.summaryText,
    totalDurationSec: planned.totalDurationSec,
    skipped,
    passedOver: Object.entries(planned.passedOverByExt || {})
      .sort((a, b) => b[1] - a[1])
      .map(([ext, count]) => ({ ext, count })),
    // Where it will go, in words the page can show: the folder names, or
    // nothing when each file goes beside its own original.
    folders: o.beside ? [] : planned.outputRoots.map((r) => path.basename(r)),
    formats: looked ? looked.caps : {},
    toConvert: planned.counts.convert,
    // The words the settings need, so the page keeps no copy of the presets.
    presets: Object.fromEntries(plan.QUALITY_NAMES.map((q) => [q, qualityWords(q)])),
    formatInfo: Object.fromEntries(plan.FORMAT_NAMES.map((f) => [f, { label: plan.FORMATS[f].label, lossless: plan.FORMATS[f].lossless }])),
  };
}

function planFor(options) {
  if (!looked) throw new Error(words.t('Nothing has been chosen yet.'));
  // In a flow every file goes into the flow's folder, never beside its original and never anywhere else.
  const inTheFlow = beltTurn && beltTurn.workDir;
  const chosen = inTheFlow ? { ...options, beside: false, output: inTheFlow, looseFiles: 'folder' } : { ...options };
  // The window keeps a chosen bitrate while FLAC or WAV is picked, which have none.
  if (plan.FORMATS[chosen.to] && plan.FORMATS[chosen.to].lossless) chosen.bitrate = null;
  return engine.nativePaths(plan.buildPlan(looked.entries, plan.normaliseOptions(chosen), {
    exists: (p) => fs.existsSync(p),
    dirExists: (p) => fs.existsSync(p),
    caps: looked.caps,
  }));
}

/** The finished run, in the words and numbers the done card uses. */
function describeSummary(summary) {
  return {
    stopped: !!summary.stopped,
    ok: summary.ok,
    text: summary.text,
    converted: summary.converted,
    alreadyTarget: summary.alreadyTarget,
    outputExists: summary.outputExists,
    passedOver: summary.passedOver,
    failed: summary.failed,
    bytesIn: summary.bytesIn,
    bytesOut: summary.bytesOut,
    outputRoots: summary.outputRoots || [],
    datesNote: summary.datesNote || '',
    exit: summary.exit,
    failures: (summary.failures || []).slice(0, 50).map((f) => ({
      name: path.basename(String(f.input)), message: f.message,
    })),
    moreFailures: Math.max(0, (summary.failures || []).length - 50),
  };
}

/*
 * Exported so test/window.test.cjs can register the same handlers against its
 * own window. Without that the test would be checking a renderer that has
 * nothing to talk to, and would miss a handler going missing here.
 */
function registerHandlers({ argv = process.argv } = {}) {
  // Read before the first window is made. Files handed in go through the door a dropped file
  // takes, and once the person says Done or Skip the window closes itself (a test keeps it open).
  beltTurn = createTurn({
    app, ipcMain, tool: 'justmp3', argv,
    admit: (paths) => {
      const list = paths.filter((p) => typeof p === 'string');
      allowMedia(list);
      return list.filter((p) => { try { return allowed.has(fs.realpathSync(path.resolve(p))); } catch (err) { return false; } });
    },
    getWindow: () => win,
    afterAnswer: () => { if (process.env.JUST_TEST_NO_WINDOW !== '1') setTimeout(() => app.quit(), 1500); },
  });
  // Nothing in this app navigates and nothing opens a second window of its
  // own, so both are refused rather than filtered. There is no allowlist to
  // get wrong if there is no allowlist.
  app.on('web-contents-created', (_e, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (e) => e.preventDefault());
  });

  // Dropping a file is the same act of choosing as picking one, so it grants
  // the same permission. The paths can only have come from webUtils in the
  // preload, and allowMedia drops anything that does not resolve on disk.
  ipcMain.handle('admit-dropped', async (_e, paths) => {
    const list = (Array.isArray(paths) ? paths : [paths]).filter((p) => typeof p === 'string');
    allowMedia(list);
    const admitted = list.filter((p) => {
      try { return allowed.has(fs.realpathSync(path.resolve(p))); } catch (err) { return false; }
    });
    if (admitted.length) lastOpenDir = path.dirname(admitted[0]);
    return admitted;
  });

  ipcMain.handle('reveal', (_e, file) => shell.showItemInFolder(path.resolve(String(file))));

  // Takes no argument on purpose. A handler that accepts a URL and passes it
  // to the operating system hands the page whatever the OS will open, which
  // is a great deal more than a web address. There is one destination and it
  // is written here.
  ipcMain.handle('open-site', () => shell.openExternal('https://ponderdev.com'));

  // The start screen's "What's this?": one fixed page, no argument.
  ipcMain.handle('open-how-it-works', () => shell.openExternal('https://ponderdev.com/tools/just-mp3/how-it-works'));

  // The skill that ships with the app, for the start screen's Copy skill.
  ipcMain.handle('skill-text', () => fsp.readFile(path.join(__dirname, '..', 'agents', 'skills', 'justmp3', 'SKILL.md'), 'utf8'));

  // The GPL wants its notices readable by whoever has the app, not just by
  // whoever finds the repo, so they open in a local window of their own. Also
  // a local file, also no network.
  ipcMain.handle('open-licences', () => {
    if (licenceWindow && !licenceWindow.isDestroyed()) return licenceWindow.focus();
    licenceWindow = new BrowserWindow({
      width: 720,
      height: 680,
      title: words.t('Licences and credits'),
      ...frame(),
      webPreferences: { contextIsolation: true, nodeIntegration: false },
    });
    dress(licenceWindow);
    licenceWindow.setMenuBarVisibility(false);
    licenceWindow.loadFile(path.join(__dirname, 'renderer', 'licenses.html'));
  });

  /* --- Just MP3's own handlers ---------------------------------------- */

  /*
   * Every channel here takes paths that came from the file dialog or from a
   * drop and nothing else. requireAllowed() is the check, and it resolves
   * symlinks at both ends. Only the roots are checked, because only the roots
   * were chosen: everything under a folder somebody picked is theirs by the
   * act of picking the folder, and the engine does not follow links out of it.
   */

  const soundTypes = [...plan.AUDIO_EXT, ...plan.VIDEO_EXT];

  ipcMain.handle('pick-files', async () => {
    const chosen = await dialog.showOpenDialog(win, {
      title: words.t('Which sound files to convert (several at once is fine)'),
      buttonLabel: words.t('Add'),
      defaultPath: lastOpenDir || app.getPath('music'),
      // On Windows and Linux one Open window cannot pick files and folders at
      // once: asked for both, it shows a folder picker. There it picks files
      // (folders have their own button); a Mac's picker does both.
      properties: process.platform === 'darwin'
        ? ['openFile', 'openDirectory', 'multiSelections']
        : ['openFile', 'multiSelections'],
      filters: [{ name: words.t('Sound and video'), extensions: soundTypes }, { name: words.t('Everything'), extensions: ['*'] }],
    });
    if (chosen.canceled || !chosen.filePaths.length) return [];
    lastOpenDir = path.dirname(chosen.filePaths[0]);
    return allowMedia(chosen.filePaths);
  });

  ipcMain.handle('pick-folder', async () => {
    const chosen = await dialog.showOpenDialog(win, {
      title: words.t('Which folder to convert (the folders inside it come too)'),
      buttonLabel: words.t('Add'),
      defaultPath: lastOpenDir || app.getPath('music'),
      properties: ['openDirectory', 'multiSelections'],
    });
    if (chosen.canceled || !chosen.filePaths.length) return [];
    lastOpenDir = path.dirname(chosen.filePaths[0]);
    return allowMedia(chosen.filePaths);
  });

  /*
   * What was chosen: walk it, ask ffprobe about each sound file, and plan it
   * with the default options. The scan can take a while on a big folder, so
   * it reports ('scanning') and can be stopped with Cancel like a run.
   */
  ipcMain.handle('look-at', async (_e, paths) => {
    const list = (Array.isArray(paths) ? paths : []).map(String);
    requireAllowed(list);
    if (!list.length) return { mode: 'nothing', message: words.t('Nothing was chosen.') };

    const bins = findBinaries();
    const caps = await engine.capabilities(bins);
    running = engine.makeControl();
    try {
      const scanned = await engine.scan(list, { ctl: running });
      const entries = await engine.inspect(bins, scanned.entries, { ctl: running }, (ev) => {
        if (ev.type === 'inspect') send('scanning', { done: ev.done, total: ev.total });
      });
      if (running.stopped) { looked = null; return { mode: 'cancelled' }; }

      looked = { paths: list, entries, bins, caps };
      const planned = planFor({});
      const described = describePlan(planned);
      const sounds = planned.counts.total - planned.counts.passedOver;
      if (!sounds) {
        looked = null;
        return { mode: 'nothing', message: planned.summaryText };
      }
      return {
        ...described,
        names: list.map((p) => path.basename(p)),
        missing: (scanned.missing || []).map((m) => m.message),
        sounds,
      };
    } finally {
      running = null;
    }
  });

  // Instant: the entries are already probed, so a change of format, quality
  // or place is only the planner run again.
  ipcMain.handle('replan', (_e, options) => describePlan(planFor(options || {})));

  ipcMain.handle('convert', async (_e, options) => {
    const planned = planFor(options || {});
    if (!planned.counts.convert) throw new Error(words.t('There is nothing to convert.'));

    running = engine.makeControl();
    let first = null;
    const written = [];
    try {
      const summary = await engine.convert(looked.bins, planned, running, (ev) => {
        if (ev.type === 'file-done') { written.push(ev.output); if (!first) first = ev.output; }
        // In a flow the next step gets every file this one was given: a file already in the wanted
        // format is copied in as it is, and a copy a stopped run made earlier counts again.
        if (ev.type === 'file-skipped' && beltTurn && beltTurn.workDir) {
          const item = planned.items[ev.index];
          try {
            if (ev.reason === 'already-target' && item) {
              const ext = path.extname(item.input);
              const stem = path.basename(item.input, ext);
              let to = path.join(beltTurn.workDir, stem + ext);
              for (let n = 2; fs.existsSync(to); n++) to = path.join(beltTurn.workDir, `${stem} ${n}${ext}`);
              fs.copyFileSync(item.input, to);
              written.push(to);
            } else if (ev.reason === 'output-exists' && item && typeof item.output === 'string' && !written.includes(item.output)) {
              written.push(item.output);
            }
          } catch (err) { /* the copy is left out; the step still hands on the rest */ }
        }
        if (ev.type === 'file-start') {
          send('progress', {
            type: 'file-start', ordinal: ev.ordinal, total: ev.total,
            name: path.basename(String(ev.input)), overallPercent: 0,
          });
        } else if (ev.type === 'progress') {
          const item = planned.items[ev.index];
          send('progress', {
            type: 'progress', filePercent: ev.filePercent, overallPercent: ev.overallPercent,
            name: item ? path.basename(item.input) : '',
          });
        }
      });
      const described = describeSummary(summary);
      // What the reveal button shows: the folder made, or, beside the
      // originals, the first file written.
      const target = described.outputRoots[0] || first;
      if (target) allowMedia([target]);
      return { ...described, reveal: target || null, besideOriginals: !planned.outputRoots.length, outputs: written.filter((f) => typeof f === 'string') };
    } finally {
      running = null;
    }
  });

  // Takes no argument. There is one thing running at a time and this stops it,
  // so there is nothing for the page to name and nothing to get wrong.
  ipcMain.handle('cancel', () => {
    if (running) running.stop();
    return true;
  });

  // Forget what was chosen, when the person starts again.
  ipcMain.handle('forget', () => { looked = null; return true; });
}

function createWindow() {
  win = new BrowserWindow({
    ...fitToScreen(WINDOW_OPTIONS),
  });
  dress(win);
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // A Linux AppImage asks once to be in the applications menu. After the page
  // has told main its language, so the question is in it.
  win.webContents.once('did-finish-load', () => {
    setTimeout(() => { offerMenuEntry({ app, dialog, win, words }).catch(() => {}); }, 1500);
  });
}

// A test sets JUST_TEST_NO_WINDOW so requiring this file registers the
// handlers without also opening a window. require.main is not this file when
// Electron 43 runs from source (npm start), so it cannot be the guard.
if (process.env.JUST_TEST_NO_WINDOW !== '1') {
  registerHandlers();
  app.whenReady().then(() => {
    serveMedia();
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}

module.exports = {
  attach, registerHandlers, serveMedia, allowMedia, requireAllowed, mediaUrl,
  WINDOW_OPTIONS, MEDIA_SCHEME,
  turn: () => beltTurn,
};
