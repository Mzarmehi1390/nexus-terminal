'use strict';

const { BrowserWindow, nativeTheme, shell } = require('electron');
const path = require('node:path');

// The window chrome follows the Windows theme, the same way the interface inside does.
const LIGHT = { background: '#f4f5f8', symbol: '#1c1f26' };
const DARK = { background: '#0b0c0f', symbol: '#e7e9ef' };

function colors() {
  return nativeTheme.shouldUseDarkColors ? DARK : LIGHT;
}

function overlay() {
  const c = colors();
  return { color: c.background, symbolColor: c.symbol, height: 40 };
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 820,
    minHeight: 520,
    title: 'Nexus Terminal',
    backgroundColor: colors().background,
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: overlay(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
    },
  });

  // Pages in the built-in browser never get the preload bridge or Node access, whatever the tag asks for.
  win.webContents.on('will-attach-webview', (_e, webPreferences) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
  });

  // A link that wants its own window opens in the normal browser instead of a second embedded one.
  win.webContents.on('did-attach-webview', (_e, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
  });

  // Windows can switch theme while the app is open: repaint the caption buttons and tell the interface.
  const push = () => {
    if (win.isDestroyed()) return;
    win.setTitleBarOverlay(overlay());
    win.webContents.send('theme:native', nativeTheme.shouldUseDarkColors);
  };
  nativeTheme.on('updated', push);
  win.on('closed', () => nativeTheme.removeListener('updated', push));

  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  return win;
}

module.exports = { createWindow };
