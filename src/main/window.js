'use strict';

const { BrowserWindow, nativeImage, nativeTheme, shell } = require('electron');
const path = require('node:path');

// The window chrome follows the Windows theme, the same way the interface inside does.
const LIGHT = { background: '#f4f5f8', symbol: '#1c1f26' };
const DARK = { background: '#0b0c0f', symbol: '#e7e9ef' };

let mainWin = null;

// The caption buttons (minimize, maximize, close) follow the app's own theme, not only
// the Windows one: the interface calls this whenever the user forces a theme.
function applyOverlay(dark) {
  if (!mainWin || mainWin.isDestroyed() || !mainWin.setTitleBarOverlay) return;
  try {
    mainWin.setTitleBarOverlay(dark ? DARK : LIGHT);
  } catch {
    // Overlay controls are unavailable on this platform.
  }
}

// The app icon drawn by scripts/make-icon.js, shown on the window in development;
// the packaged exe carries it in its own resources.
function appIcon() {
  try {
    const img = nativeImage.createFromPath(path.join(__dirname, '..', '..', 'build', 'icon.png'));
    return img.isEmpty() ? undefined : img;
  } catch {
    return undefined;
  }
}

function colors() {
  return nativeTheme.shouldUseDarkColors ? DARK : LIGHT;
}

function overlay() {
  const c = colors();
  return { color: c.background, symbolColor: c.symbol, height: 40 };
}

function createWindow() {
  const win = new BrowserWindow({    width: 1320,
    height: 840,
    minWidth: 820,
    minHeight: 520,
    title: 'Nexus Terminal',
    backgroundColor: colors().background,
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: overlay(),
    icon: appIcon(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // The webview tag (the built-in browser) cannot run in a sandboxed renderer,
      // so the window itself is not sandboxed; the pages inside the webview are.
      sandbox: false,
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
  mainWin = win;
  return win;
}

// The main window is where the interface lives; the browser window reports to it.
function mainWindow() {
  return mainWin && !mainWin.isDestroyed() ? mainWin : null;
}

module.exports = { createWindow, applyOverlay, mainWindow };
