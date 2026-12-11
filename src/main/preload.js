'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// The only bridge between the interface and the system: terminals, status and clipboard.
contextBridge.exposeInMainWorld('nexus', {
  create: (id, profile, cols, rows, options) => ipcRenderer.invoke('pty:create', id, profile, cols, rows, options),
  write: (id, data) => ipcRenderer.send('pty:write', id, data),
  resize: (id, cols, rows) => ipcRenderer.send('pty:resize', id, cols, rows),
  kill: (id) => ipcRenderer.send('pty:kill', id),
  onData: (cb) => ipcRenderer.on('pty:data', (_e, id, data) => cb(id, data)),
  onExit: (cb) => ipcRenderer.on('pty:exit', (_e, id, code) => cb(id, code)),
  status: () => ipcRenderer.invoke('sys:status'),
  nativeTheme: () => ipcRenderer.invoke('theme:isDark'),
  onNativeTheme: (cb) => ipcRenderer.on('theme:native', (_e, dark) => cb(dark)),
  setOverlay: (dark) => ipcRenderer.send('win:overlay', dark),
  readClipboard: () => ipcRenderer.invoke('clip:read'),
  writeClipboard: (text) => ipcRenderer.invoke('clip:write', text),
  worktree: (repo, name) => ipcRenderer.invoke('git:worktree', repo, name),
  changes: (cwd) => ipcRenderer.invoke('git:changes', cwd),
  diff: (cwd) => ipcRenderer.invoke('git:diff', cwd),
  hookState: (id) => ipcRenderer.invoke('hooks:read', id),
  detectClis: () => ipcRenderer.invoke('clis:detect'),
  toggleBrowser: () => ipcRenderer.invoke('browser:toggle'),
  onBrowserClosed: (cb) => ipcRenderer.on('browser:closed', () => cb()),
  readFile: (p) => ipcRenderer.invoke('file:read', p),
  writeFile: (p, text) => ipcRenderer.invoke('file:write', p, text),
});
