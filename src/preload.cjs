'use strict';

/*
 * The only surface the page gets.
 * No node, no filesystem, no network,
 * and no function here takes a URL: openSite goes to one hardcoded address
 * decided in main, openLicences opens a local window, openSibling takes only
 * the id of another tool in the family and translationMistake opens this
 * tool's own issue page. The person's browser is all any of them reach.
 *
 * Keep this file free of require() calls for anything but 'electron'. A
 * sandboxed preload cannot require a local file, and when it tries it dies
 * silently: no error in the terminal, no bridge on the page, and a renderer
 * that looks like it simply stopped working. test/window.test.cjs catches it.
 */
const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Kept in step with MEDIA_SCHEME in main.cjs by hand rather than by import,
// because a preload is sandboxed and can only require Electron's own modules.
// It is one short string, and main refuses anything the person using the app
// did not pick, so a mismatch fails loudly instead of quietly widening.
const MEDIA_SCHEME = 'justmp3-media';

// The tool's version, put on argv by main, for the start screen.
const version = (process.argv.find((a) => a.startsWith('--app-version=')) || '').slice('--app-version='.length);

contextBridge.exposeInMainWorld('justmp3', {

  version,

  /* --- the standard five, in every tool -------------------------------- */

  openSite: () => ipcRenderer.invoke('open-site'),
  openLicences: () => ipcRenderer.invoke('open-licences'),
  revealFile: (file) => ipcRenderer.invoke('reveal', file),

  /* Dropped files never went through the picker, so main has not been told it
     may read them. Electron 32 removed File.path, so the old trick of reading
     it off the File object returns undefined rather than failing, and the drop
     quietly does nothing. webUtils.getPathForFile is the replacement, and the
     same call registers the path with main, which is why this is one function
     and not two: the page can only ever hand over a File it was actually
     given, never a path it made up. */
  admitDropped: async (files) => {
    const paths = [];
    for (const f of files || []) {
      try {
        const p = webUtils.getPathForFile(f);
        if (p) paths.push(p);
      } catch (err) {
        // Not a real dropped file. Nothing to admit, nothing to say.
      }
    }
    if (!paths.length) return [];
    return ipcRenderer.invoke('admit-dropped', paths);
  },

  // A URL for the page to put in a <video>, an <audio> or an <img>.
  // Synchronous because it is only string building: main decides whether it
  // will actually serve the file, and refuses anything that was not chosen.
  fileUrl: (file) => `${MEDIA_SCHEME}://file/?p=${encodeURIComponent(file)}`,

  // Your turn in a flow (the kit's, kit/turn.cjs): the flow this window was opened for, and the answer.
  turn: {
    current: () => ipcRenderer.invoke('kit:turn-current'),
    answer: (a) => ipcRenderer.invoke('kit:turn-answer', a),
    onTurn: (cb) => {
      const handler = (_e, info) => cb(info);
      ipcRenderer.on('kit:turn', handler);
      return () => ipcRenderer.removeListener('kit:turn', handler);
    },
  },

  /* The window's language (the kit's, kit/lang.cjs): telling main which one
     the page is in, so its pickers and messages follow, and opening the
     tool's own issue page for a wrong translation. Neither takes a URL: main
     builds the one address it opens. */
  language: (code) => ipcRenderer.invoke('kit:language', code),
  translationMistake: (code) => ipcRenderer.invoke('kit:translation-mistake', code),
  // Picking a language reloads the window, and a page cannot do that for itself
  // where every navigation is refused: main reloads the window that asked.
  reloadWindow: () => ipcRenderer.invoke('kit:reload'),
  // A sibling tool's page, by its id only: main opens ponderdev.com/<id> for a family id, nothing else.
  openSibling: (id) => ipcRenderer.invoke('kit:open-sibling', id),

  /* --- Just MP3's own ---------------------------------------------------

     Not one of these takes a URL, a command, or anything the operating system
     will interpret. They take paths and plain options, and main checks every
     path against the set that was actually picked or dropped before it will
     read a byte. */

  pickFiles: () => ipcRenderer.invoke('pick-files'),
  // Folders alone, where the file picker cannot take them (Windows, Linux).
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  folderButton: process.platform !== 'darwin',

  // What was chosen: walked, probed and planned with the default options.
  lookAt: (paths) => ipcRenderer.invoke('look-at', paths),
  // The same files planned again for other options. Instant.
  replan: (options) => ipcRenderer.invoke('replan', options),
  forget: () => ipcRenderer.invoke('forget'),

  convert: (options) => ipcRenderer.invoke('convert', options),
  cancel: () => ipcRenderer.invoke('cancel'),

  // The start screen's skill line: the shipped SKILL.md, and the page that
  // says what it is.
  skillText: () => ipcRenderer.invoke('skill-text'),
  openHowItWorks: () => ipcRenderer.invoke('open-how-it-works'),

  // Each returns its own unsubscribe, so a view that is built twice does not
  // end up with two listeners quietly doubling every update.
  onProgress: (callback) => {
    const handler = (_event, progress) => callback(progress);
    ipcRenderer.on('progress', handler);
    return () => ipcRenderer.removeListener('progress', handler);
  },
  onScanning: (callback) => {
    const handler = (_event, scanning) => callback(scanning);
    ipcRenderer.on('scanning', handler);
    return () => ipcRenderer.removeListener('scanning', handler);
  },

});
