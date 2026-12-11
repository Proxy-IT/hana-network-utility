// ── Theme preference ──────────────────────────────────────────────────────────
//
// Three modes: 'system' (the default), 'dark', 'light'. Electron's nativeTheme
// already resolves 'system' against the OS and tells us when the OS flips, so
// the resolution is not reimplemented here — themeSource is set and
// shouldUseDarkColors is read back.
//
// Defaulting to the OS setting rather than a buried preference matches how the
// rest of the app behaves: it should be right without being configured.
//
// A failure to persist is not a failure to switch. If userData is not writable
// the theme still applies for the session; only the memory of it is lost.

const fs   = require('fs');
const path = require('path');
const { app, nativeTheme } = require('electron');

const MODES = ['system', 'dark', 'light'];
const DEFAULT_MODE = 'system';

function prefsPath() {
  return path.join(app.getPath('userData'), 'theme-prefs.json');
}

function readMode() {
  try {
    const { mode } = JSON.parse(fs.readFileSync(prefsPath(), 'utf8'));
    return MODES.includes(mode) ? mode : DEFAULT_MODE;
  } catch {
    return DEFAULT_MODE;
  }
}

function writeMode(mode) {
  try {
    fs.writeFileSync(prefsPath(), JSON.stringify({ mode }, null, 2));
  } catch { /* not writable — applies for this session only */ }
}

/** The mode the user chose, plus what that currently resolves to. */
function getState() {
  const mode = MODES.includes(nativeTheme.themeSource) ? nativeTheme.themeSource : DEFAULT_MODE;
  return { mode, effective: nativeTheme.shouldUseDarkColors ? 'dark' : 'light' };
}

function setMode(requested) {
  const mode = MODES.includes(requested) ? requested : DEFAULT_MODE;
  nativeTheme.themeSource = mode;
  writeMode(mode);
  return getState();
}

/** Applies the stored preference. Call once, before the window is shown. */
function init() {
  nativeTheme.themeSource = readMode();
}

/**
 * Notifies the renderer when the resolved theme changes. This fires for an OS
 * switch while in 'system' mode, which is the case a stored preference alone
 * cannot cover.
 */
function onChange(send) {
  nativeTheme.on('updated', () => send(getState()));
}

module.exports = { init, getState, setMode, onChange, MODES, DEFAULT_MODE };
