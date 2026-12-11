'use strict';

const path = require('node:path');
const { app, BrowserWindow, Menu, shell } = require('electron');
const ipc = require('./ipc');
const sessions = require('./sessions');
const { createWindow } = require('./window');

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
