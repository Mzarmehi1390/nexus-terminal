'use strict';

const { ipcMain, clipboard, nativeTheme } = require('electron');
const sessions = require('./sessions');
const system = require('./system');
const git = require('./git');
const hooks = require('./hooks');
const files = require('./files');
const detect = require('./detect');
const browser = require('./browser-window');
const { applyOverlay: windowOverlay } = require('./window');

// The only channels the interface can use. Anything malformed is ignored, never passed on.
function register() {
  const isText = (v) => typeof v === 'string';

  ipcMain.handle('pty:create', (event, id, spec, cols, rows, options) => {
    if (!isText(id)) throw new Error('Invalid session request');
    sessions.create(event.sender, id, spec, cols, rows, options);
  });

  ipcMain.on('pty:write', (_e, id, data) => {
    if (isText(id) && isText(data)) sessions.write(id, data);
  });

  ipcMain.on('pty:resize', (_e, id, cols, rows) => {
    if (isText(id)) sessions.resize(id, cols, rows);
  });

  ipcMain.on('pty:kill', (_e, id) => {
    if (isText(id)) sessions.kill(id);
  });

  ipcMain.handle('git:worktree', (_e, repo, name) => git.createWorktree(repo, name));
  ipcMain.handle('git:changes', (_e, cwd) => {
    if (!isText(cwd)) throw new Error('Invalid folder');
    return git.changes(cwd);
  });
  ipcMain.handle('git:diff', (_e, cwd) => {
    if (!isText(cwd)) throw new Error('Invalid folder');
    return git.diff(cwd);
  });
  ipcMain.handle('file:read', (_e, p) => files.readFile(p));
  ipcMain.handle('file:write', (_e, p, text) => files.writeFile(p, text));
  ipcMain.handle('hooks:read', (_e, id) => {
    if (!isText(id)) throw new Error('Invalid session');
    return hooks.read(id);
  });
  ipcMain.handle('clis:detect', () => detect.list());

  ipcMain.handle('sys:status', () => system.snapshot(sessions.count()));
  ipcMain.handle('theme:isDark', () => nativeTheme.shouldUseDarkColors);
  // The built-in browser is its own window; the renderer only opens, focuses and hears about it.
  ipcMain.handle('browser:toggle', () => browser.toggle());
  ipcMain.handle('browser:action', (_e, kind, arg) => {
    if (typeof kind !== 'string' || kind.length > 20) return;
    if (kind === 'navigate' && typeof arg === 'string' && /^https?:\/\//i.test(arg) && arg.length <= 2000) {
      browser.action('navigate', arg);
      return;
    }
    if (['back', 'forward', 'reload', 'home', 'close'].includes(kind)) browser.action(kind);
  });
  ipcMain.on('win:overlay', (_e, dark) => {
    if (typeof dark === 'boolean') windowOverlay(dark);
  });
  ipcMain.handle('clip:read', () => clipboard.readText());
  ipcMain.handle('clip:write', (_e, text) => clipboard.writeText(String(text)));
}

module.exports = { register };
