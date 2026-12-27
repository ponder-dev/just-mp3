'use strict';

/*
 * The interface, and nothing that decides anything.
 *
 * Every judgement this app makes (what is sound, where it goes, what is left
 * alone and why) is made in src/plan.js and reached through main, so the
 * sentence the window shows about a file and the decision the engine takes
 * about it are the same code, not two copies kept in step.
 *
 * The start screen, the file row, the drag veil, the run part and the footer
 * come from the kit (kit/kit.js); this file fills them with Just MP3's own
 * words and adds its one settings block.
 *
 * The bridge is window.justmp3, exposed by src/preload.cjs. There is no node
 * here, no require, no fetch. If window.justmp3 is missing, the preload failed:
 * run the window test, which reports it as a preload error rather than leaving
 * a page that looks like it just stopped.
 */

const api = window.justmp3;

const el = (id) => document.getElementById(id);

// "1 files" is the sort of line that tells a person the tool was written in a
// hurry, so counting and grammar go together everywhere a number is shown:
// tn picks the language's own plural, and numbers go through Kit.num.
const { t, tn } = Kit;
const percent = (fraction) => Kit.num(Math.round(fraction * 100) / 100, { style: 'percent' });

function humanSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1000) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1000;
  let i = 0;
  while (value >= 1000 && i < units.length - 1) { value /= 1000; i++; }
  return `${value >= 100 || i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

/* --- state -------------------------------------------------------------- */

let seen = null;        // what main said about what was chosen (the last plan)
let finished = null;    // what main said about the run that just ended
let busy = false;       // a scan or a run is going
let stopped = false;    // Cancel was pressed, so what comes back is ours
let asked = 0;          // a counter, so a slow answer never overwrites a newer one

// The bitrates offered; '' leaves it to the quality. The command line takes any from 32 to 320.
const BITRATES = ['', '96', '128', '192', '256', '320'];
const choice = { to: 'mp3', quality: 'music', bitrate: '', beside: false, again: false };
let chosen = null;      // the paths behind what is on screen, to put it back after a language switch
const carried = Kit.store('justmp3', { carry: {} });   // across a language switch, once

/* --- the parts ---------------------------------------------------------- */

// The language: main follows it, a wrong translation goes to this tool's own
// issue page, and a switch is not offered mid-run. A page cannot reload itself
// here (every navigation is refused), so main reloads the window; keep is told
// just before it does, so what is on screen (the files, the settings and above
// all a finished result) is put back in the new language.
Kit.languages({ tell: api.language, mistake: api.translationMistake, busy: () => busy, reload: api.reloadWindow, keep: () => keepForSwitch() });

const lookAtPicked = async (picking) => lookAt(await picking());

const start = Kit.start(el('start'), {
  name: 'Just MP3',
  version: api.version,
  line: t('Turn old audio nothing will open into MP3 or another common format, keeping names, folders, dates and tags.'),
  icon: 'audio',
  say: t('Drop sound files or a folder here'),
  choose: t('Choose files'),
  takes: t('Voice memos, call recordings, WAV, M4A, AMR, WMA, FLAC and the sound from video, one at a time or a whole folder. They are only ever read; the copies are new files.'),
  onChoose: () => { if (!busy) lookAtPicked(api.pickFiles); },
  also: api.folderButton ? { label: t('Choose a folder'), onClick: () => { if (!busy) lookAtPicked(api.pickFolder); } } : null,
  // Copy skill puts the app's own SKILL.md on the clipboard; What's this?
  // says what a skill is, with How it works opening the page through main.
  skill: {
    copy: () => api.skillText(),
    about: () => api.openHowItWorks(),
  },
  // No onDrop here: the veil takes a drop anywhere in the window, the drop
  // zone included, so a drop on the zone is not taken twice.
});
start.buttons.choose.id = 'choose-files';
start.buttons.change.id = 'change';
if (start.buttons.also) start.buttons.also.id = 'choose-folder';

const run = Kit.run(el('run'), {
  onCancel: () => cancel(),
  onReveal: () => { if (finished && finished.reveal) api.revealFile(finished.reveal); },
  onAgain: () => again(),
  onRetry: () => convert(),
  onState: () => notes(),
});
run.buttons.cancel.id = 'cancel';
run.buttons.reveal.id = 'reveal';
run.buttons.again.id = 'again-run';
run.buttons.retry.id = 'retry';
// Opened by a flow for one step: files handed in take the dropped-file path, a bar says where
// this is, and Done and Skip answer (the kit's turn part). Outside a flow it does nothing.
const belt = Kit.turn({ bridge: api.turn, onFiles: (paths) => lookAt(paths) });

const veil = Kit.veil({
  say: t('Drop sound files or a folder'),
  icon: 'audio',
  when: () => !busy,
  onDrop: async (files) => {
    try {
      await lookAt(await api.admitDropped([...files]));
    } catch (err) {
      start.error(plainError(err) || t('Something went wrong.'));
    }
  },
});
// Without a handler of its own, a drop outside the page's own targets would
// have the window navigate to the file. Main refuses the navigation as well,
// so this is the polite half of a belt and braces.
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => e.preventDefault());

Kit.footer(document.querySelector('footer'), {
  onSite: () => api.openSite(),
  onLicences: () => api.openLicences(),
});

const runState = () => el('run').dataset.state;

// ipcRenderer.invoke wraps a handler's error as "Error invoking remote method
// 'x': Error: <message>"; only the message is ours to show.
function plainError(err) {
  const text = String((err && err.message) || err || '');
  return text.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '');
}

// At a short window the run part sits below the fold, and a button that goes
// grey looks the same as nothing happening, so whatever the person is now
// waiting on, or has just got, is brought into view.
function inView() {
  el('run').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

/** A list of short lines with an icon, built rather than concatenated. */
function fillNotes(list, lines, icon = 'info') {
  list.replaceChildren();
  for (const line of lines.filter(Boolean)) {
    const item = document.createElement('li');
    item.append(Kit.icon(icon), line);
    list.append(item);
  }
  return list.children.length;
}

/** Start again: back to the drop zone. */
function again() {
  if (busy) return;
  seen = null;
  finished = null;
  chosen = null;
  stopped = false;
  asked++;
  api.forget();
  el('ready').hidden = true;
  start.error('');
  run.reset();
  start.reset();
  fillNotes(el('plan-notes'), []);
  fillNotes(el('done-notes'), []);
}

/* --- choosing ----------------------------------------------------------- */

/*
 * Everything arrives here: the pickers and a drop. One route, so what happens
 * to a choice is decided in one place and the ways of choosing cannot behave
 * differently.
 */
async function lookAt(paths) {
  if (busy || !paths || !paths.length) return;
  busy = true;
  stopped = false;
  stoppedNote = '';
  el('ready').hidden = true;
  fillNotes(el('done-notes'), []);
  run.reset();
  veil.say(t('Wait for this one to finish'));

  const names = paths.map((p) => p.split(/[\\/]/).filter(Boolean).pop() || p);
  start.error('');
  start.landed({
    name: names.length === 1 ? names[0] : tn(names.length, '{n} thing', '{n} things'),
    icon: names.length === 1 ? 'audio' : 'file',
    facts: t('Looking at what is there…'),
  });
  run.working({ what: t('Looking at the files'), unknown: true });
  const stopScanning = api.onScanning(({ done, total }) => {
    run.working({ what: t('Looking at the files'), count: t('{done} of {total}', { done: Kit.num(done), total: Kit.num(total) }), fraction: total ? done / total : null });
  });

  try {
    const result = await api.lookAt(paths);
    busy = false;
    if (result.mode === 'cancelled' || stopped) { stopped = false; return again(); }
    if (result.mode === 'nothing') {
      // Back to the start, so the previous choice is not left beside a
      // sentence about another; the reason goes under the drop zone.
      again();
      start.error(result.message);
      return;
    }
    chosen = paths.slice();
    show(result, result.names);
  } catch (err) {
    busy = false;
    again();
    start.error(plainError(err) || t('Something went wrong.'));
  } finally {
    busy = false;
    stopScanning();
    veil.say(t('Drop sound files or a folder'));
  }
}

/* --- the settings ------------------------------------------------------- */

const FORMAT_HINTS = {
  mp3: t('Plays on everything.'),
  m4a: t('Smaller than MP3 for the same quality. Plays on Apple and Android, and most players.'),
  flac: t('Keeps every bit of the sound, so the files are large.'),
  wav: t('Uncompressed and large. Plays anywhere, but holds few tags.'),
  ogg: t('An open format. Not every phone or car stereo plays it.'),
};

// The settings in two tabs, so none sits below a scroll: what to make, and
// where it goes. The open tab is kept across a language switch.
const SIDE_TABS = [['format', t('Convert to')], ['place', t('Where they go')]];
let sideTab = 'format';
// On a short window the finished card has to fit under the main button too, without scrolling, so its
// room is kept from the start: the settings are tabs before the run as well as after it. 140 px is a
// usual card there; a taller one, once it shows, counts as it is.
function settingsFit() {
  if (!Kit.fitsInWindow(el('side-tabs'))) return false;
  if (window.innerHeight > 700) return true;
  const app = el('app');
  const under = el('go').getBoundingClientRect().bottom + app.scrollTop;
  return under + 8 + Math.max(140, el('run').offsetHeight) <= app.getBoundingClientRect().bottom;
}
const sideTabs = Kit.tabs(el('side-tabs'), SIDE_TABS, {
  value: sideTab,
  fits: settingsFit,
  onChange: (v) => { sideTab = v; },
  panels: { format: el('panel-format'), place: el('panel-place') },
});

let formatPick = null;
let qualityPick = null;
let placePick = null;

function buildSettings(info) {
  const formats = Object.keys(info.formatInfo).map((f) => [f, info.formatInfo[f].label]);
  formatPick = Kit.segmented(el('format'), formats, {
    value: choice.to,
    onChange: (v) => { choice.to = v; replan(); },
  });
  // A format this copy of ffmpeg cannot write can be seen but not chosen.
  for (const button of el('format').children) {
    const can = info.formats[button.dataset.value] !== false;
    button.disabled = !can;
    if (!can) button.title = t('This copy of ffmpeg cannot write it');
    button.id = `to-${button.dataset.value}`;
  }
  qualityPick = Kit.segmented(el('quality'), Object.keys(info.presets).map((q) => [q, info.presets[q].label]), {
    value: choice.quality,
    onChange: (v) => { choice.quality = v; replan(); },
  });
  for (const button of el('quality').children) button.id = `quality-${button.dataset.value}`;
  el('bitrate').replaceChildren(...BITRATES.map((r) => new Option(r ? `${r} kbps` : t('Auto bitrate'), r)));
  placePick = Kit.segmented(el('place'), [['new', t('In a new folder')], ['beside', t('Beside each original')]], {
    value: choice.beside ? 'beside' : 'new',
    onChange: (v) => { choice.beside = v === 'beside'; replan(); },
  });
  for (const button of el('place').children) button.id = `place-${button.dataset.value}`;
}

el('bitrate').addEventListener('change', () => { choice.bitrate = el('bitrate').value; replan(); });
el('again').addEventListener('change', () => { choice.again = el('again').checked; replan(); });

/** What the settings say, from the last plan main sent. */
function paint(info) {
  seen = info;
  const o = info.options;
  const label = info.formatInfo[o.to].label;
  formatPick.set(o.to);
  qualityPick.set(o.quality);
  el('format-hint').textContent = FORMAT_HINTS[o.to] || '';

  const lossless = info.formatInfo[o.to].lossless;
  el('quality-field').hidden = lossless;
  el('bitrate').value = choice.bitrate;
  el('quality-hint').textContent = choice.bitrate ? info.presets[o.quality].atBitrate : info.presets[o.quality].hint;

  placePick.set(o.beside ? 'beside' : 'new');
  el('place-hint').textContent = o.beside || (info.counts.convert && !info.folders.length)
    ? t('Each copy goes in the same folder as the file it came from. Nothing is overwritten.')
    : (info.folders.length
      ? t('Into a new folder beside what you chose: {folders}. The folders inside are kept as they are.', { folders: info.folders.join(', ') })
      : t('Into a new folder beside what you chose.'));
  el('again-label').textContent = t('Convert the ones that are already {format} too', { format: label });

  const lines = [];
  for (const group of info.skipped) {
    lines.push(group.text);
  }
  if (info.passedOver.length) {
    const total = info.passedOver.reduce((n, p) => n + p.count, 0);
    const kinds = info.passedOver.slice(0, 4).map((p) => (p.ext && p.ext !== '(no extension)' ? `${Kit.num(p.count)} .${p.ext}` : t('{n} with no ending', { n: Kit.num(p.count) }))).join(', ');
    lines.push(tn(total, '{n} other file passed over, not sound: {kinds}.', '{n} other files passed over, not sound: {kinds}.', {
      kinds: info.passedOver.length > 4 ? t('{kinds} and more', { kinds }) : kinds,
    }));
  }
  if (info.missing && info.missing.length) lines.push(...info.missing);
  fillNotes(el('plan-notes'), lines);

  el('go').disabled = busy || !info.counts.convert;
  notes();
}

function show(info, names) {
  finished = null;
  el('again').checked = choice.again;
  buildSettings(info);
  start.landed({
    name: names.length === 1 ? names[0] : tn(names.length, '{n} thing', '{n} things'),
    icon: names.length === 1 && info.sounds === 1 ? 'audio' : 'folder',
    facts: info.totalDurationSec
      ? tn(info.sounds, '{n} sound file, {time} to convert', '{n} sound files, {time} to convert', { time: duration(info.totalDurationSec) })
      : tn(info.sounds, '{n} sound file', '{n} sound files'),
  });
  run.reset();
  el('ready').hidden = false;
  paint(info);
}

function duration(sec) {
  const s = Math.round(sec);
  if (s < 90) return tn(s, '{n} second', '{n} seconds');
  const m = Math.round(s / 60);
  if (m < 90) return tn(m, '{n} minute', '{n} minutes');
  const h = s / 3600;
  return h < 10
    ? t('{hours} hours', { hours: Kit.num(h, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })
    : tn(Math.round(h), '{n} hour', '{n} hours');
}

// keep: the plan made again because of a stop, whose line stays. A change of settings brings back the estimate.
async function replan(keep) {
  if (busy) return;
  if (!keep) stoppedNote = '';
  const mine = ++asked;
  try {
    const info = await api.replan({ ...choice });
    if (mine === asked) paint(info);
  } catch (err) {
    if (mine === asked) fillNotes(el('plan-notes'), [plainError(err)], 'warning');
  }
}

// The line above the main button is for before a run; once the button is
// pressed the run part says what is happening instead.
let stoppedNote = '';
function notes() {
  const idle = runState() === 'idle';
  el('note').textContent = idle && seen ? (stoppedNote || seen.summaryText) : '';
  if (runState() !== 'done') fillNotes(el('done-notes'), []);
}

/* --- converting --------------------------------------------------------- */

let stopWatching = null;
let current = null;       // the file being converted, from the last file-start

function begin() {
  busy = true;
  stopped = false;
  stoppedNote = '';
  el('go').disabled = true;
  for (const id of ['format', 'quality', 'place']) for (const b of el(id).children) b.disabled = true;
  el('bitrate').disabled = true;
  el('again').disabled = true;
  veil.say(t('Wait for this one to finish'));
  run.working({ what: t('Converting'), count: percent(0), fraction: 0 });
  inView();

  if (stopWatching) stopWatching();
  stopWatching = api.onProgress((p) => {
    if (p.type === 'file-start') {
      current = { ordinal: p.ordinal, total: p.total, name: p.name };
    }
    const overall = Math.max(0, Math.min(100, p.overallPercent || 0));
    run.working({
      what: current ? t('Converting {n} of {total}', { n: Kit.num(current.ordinal), total: Kit.num(current.total) }) : t('Converting'),
      count: percent(overall / 100),
      fraction: overall / 100,
      file: p.name || (current && current.name) || '',
    });
  });
}

function end() {
  busy = false;
  current = null;
  for (const b of el('format').children) b.disabled = !(seen && seen.formats[b.dataset.value] !== false);
  for (const id of ['quality', 'place']) for (const b of el(id).children) b.disabled = false;
  el('bitrate').disabled = false;
  el('again').disabled = false;
  el('go').disabled = !(seen && seen.counts.convert);
  veil.say(t('Drop sound files or a folder'));
  if (stopWatching) { stopWatching(); stopWatching = null; }
}

async function convert() {
  if (!seen || busy) return;
  begin();
  try {
    finished = await api.convert({ ...choice });
    end();
    if (finished.stopped) { belt.made(finished.outputs || []); return stop(); }
    done(finished);
  } catch (err) {
    end();
    stopped ? stop() : run.failed(plainError(err) || t('Something went wrong.'));
    inView();
  }
}
el('go').addEventListener('click', convert);

async function cancel() {
  stopped = true;
  await api.cancel();
}

// Stopped: the settings are as they were, ready to go again. What was
// finished before the stop is kept, and the line says so.
function stop() {
  stopped = false;
  stoppedNote = finished && finished.converted
    ? tn(finished.converted, 'Stopped. The {n} file finished before that is kept. Nothing half made was left behind.', 'Stopped. The {n} files finished before that are kept. Nothing half made was left behind.')
    : t('Stopped. Nothing half made was left behind.');
  run.reset();
  // The folder may now hold finished copies, so the plan is made again.
  replan(true);
}

/* --- done --------------------------------------------------------------- */

// On a short window the done card drops the line that says where the files went: the button under it
// shows the folder, and Linux fonts run a few pixels taller than a Mac's, so the card keeps real slack.
const shortWindow = window.matchMedia('(max-height: 720px)');
shortWindow.addEventListener('change', () => { if (finished && !finished.stopped && runState() === 'done') done(finished); });

function done(f) {
  belt.made(f.outputs || []);   // in a flow, what was written into the flow's folder wakes Done up
  const nothing = !f.converted;
  const partly = f.converted && f.failed;
  const title = nothing
    ? t('Nothing was converted')
    : (partly
      ? tn(f.converted, 'Partly done: {n} file converted', 'Partly done: {n} files converted')
      : tn(f.converted, '{n} file converted', '{n} files converted'));
  const sizes = f.converted ? t('Size went from {from} to {to}.', { from: humanSize(f.bytesIn), to: humanSize(f.bytesOut) }) : '';
  const where = f.besideOriginals
    ? t('Written beside the originals.')
    : (f.outputRoots.length ? t('Written to {folders}', { folders: f.outputRoots.join(', ') }) : '');
  run.done({
    title,
    detail: [f.text, sizes].filter(Boolean).join(' '),
    where: shortWindow.matches ? '' : where,
    reveal: !!f.reveal,
    revealLabel: f.besideOriginals ? t('Show me the first file') : t('Show me the folder'),
    tone: nothing || partly ? 'over' : '',
  });

  const lines = [];
  if (f.converted && f.datesNote) lines.push(f.datesNote);
  lines.push(...(f.notes || []));
  for (const failure of f.failures) lines.push(`${failure.name}: ${failure.message}`);
  if (f.moreFailures) lines.push(t('And {n} more that could not be converted.', { n: Kit.num(f.moreFailures) }));
  fillNotes(el('done-notes'), lines);
  inView();
}

/* --- across a language switch -------------------------------------------- */

/*
 * Picking another language reloads the window, which would drop what is on
 * screen. Told just before, this keeps what was chosen, the settings and,
 * above all, the result of a finished run (where the copies went and what
 * could not be converted), once, for the page that loads next to put back in
 * the new language. The files come back through lookAt, the way a drop does:
 * main looks at them again and only reads what it was told it may.
 */
function keepForSwitch() {
  if (!seen || !chosen) return;
  carried.set('carry', {
    paths: chosen,
    choice: { ...choice },
    tab: sideTab,
    result: finished && !finished.stopped ? finished : null,
  });
}

async function restore() {
  const carry = carried.get('carry');
  carried.set('carry', {});
  if (!carry || !Array.isArray(carry.paths) || !carry.paths.length) return;
  try {
    const c = carry.choice || {};
    if (typeof c.to === 'string') choice.to = c.to;
    if (typeof c.quality === 'string') choice.quality = c.quality;
    if (BITRATES.includes(c.bitrate)) choice.bitrate = c.bitrate;
    choice.beside = c.beside === true;
    choice.again = c.again === true;
    sideTab = carry.tab === 'place' ? 'place' : 'format';
    sideTabs.set(sideTab);
    await lookAt(carry.paths.map(String));
    if (!seen) return;
    await replan();
    if (carry.result && !busy) {
      finished = carry.result;
      done(finished);
    }
  } catch (err) { /* nothing to put back; the start screen is there */ }
}
restore();
