'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, Menu, protocol, session, shell } = require('electron');
const ipc = require('./ipc');
const sessions = require('./sessions');
const { createWindow } = require('./window');

// The built-in browser's home page is served by the app itself, so the first page is
// Nexus' own with a search box, and it never depends on the network.
protocol.registerSchemesAsPrivileged([
  { scheme: 'nexus', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

// One copy of the app at a time: a second launch brings the open window forward.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  // Windows groups and names notifications by this id; it matches the installer's appId.
  app.setAppUserModelId('app.nexus.terminal');

  app.whenReady().then(() => {
    // No default menu: its Ctrl+W (close window) and Ctrl+R (reload) would clash with the terminal.
    Menu.setApplicationMenu(null);

    // nexus://home serves the browser's home page. The handler must be registered on the
    // browser's own session too — the webview runs in the persist:nexus partition.
    const home = path.join(__dirname, '..', 'renderer', 'home.html');
    const serveHome = (prot) => prot.handle('nexus', () => new Response(fs.readFileSync(home), {
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }));
    serveHome(protocol);
    serveHome(session.fromPartition('persist:nexus').protocol);

    // Links opened from the terminal or the built-in browser go to the default browser.
    app.on('web-contents-created', (_e, contents) => {
      contents.setWindowOpenHandler(({ url }) => {
        if (/^https?:\/\//i.test(url)) shell.openExternal(url);
        return { action: 'deny' };
      });
    });

    ipc.register();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('before-quit', () => {
    sessions.killAll();
  });
}
