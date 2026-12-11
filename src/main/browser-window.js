'use strict';

// The built-in browser is its own window: a toolbar page on top and the page itself in a
// WebContentsView below, both driven from the main process. The webview tag proved
// unreliable inside the app window, so nothing here depends on it.

const path = require('node:path');
const fs = require('node:fs');
const { BrowserWindow, WebContentsView, shell } = require('electron');
const { mainWindow } = require('./window');

const BAR = 46;
const HOME_FILE = path.join(__dirname, '..', 'renderer', 'home.html');

let win = null;
let page = null;

function homeUrl() {
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(fs.readFileSync(HOME_FILE, 'utf8'));
}

function pageBounds() {
  const [w, h] = win.getContentSize();
  return { x: 0, y: BAR, width: w, height: Math.max(0, h - BAR) };
}

// The toolbar is told where the page is and what it may do.
function push() {
  if (!win || win.isDestroyed() || !page) return;
  const url = page.webContents.getURL() || '';
  win.webContents.send('browser:state', {
    // The home page is a data URL; the address bar shows nothing for it.
    url: url.startsWith('data:') ? '' : url,
    canBack: page.webContents.navigationHistory.canGoBack(),
    canFwd: page.webContents.navigationHistory.canGoForward(),
  });
}

function create() {
  win = new BrowserWindow({
    width: 1080,
    height: 760,
    minWidth: 620,
    minHeight: 420,
    title: 'Nexus Browser',
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#101216',
    webPreferences: {
      preload: path.join(__dirname, 'browser-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  page = new WebContentsView({
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  page.setBackgroundColor('#ffffff');
  win.contentView.addChildView(page);

  // Links that want their own window go to the system browser.
  page.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  page.webContents.on('did-navigate', push);
  page.webContents.on('did-navigate-in-page', push);

  win.loadFile(path.join(__dirname, '..', 'renderer', 'chrome.html'));
  win.on('resize', () => page.setBounds(pageBounds()));
  win.on('closed', () => {
    win = null;
    page = null;
    const main = mainWindow();
    if (main) main.webContents.send('browser:closed');
  });

  page.webContents.loadURL(homeUrl());
  win.once('ready-to-show', () => {
    page.setBounds(pageBounds());
    win.show();
  });
  push();
}

function toggle() {
  if (!win) {
    create();
    return 'open';
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  return 'open';
}

function action(kind, arg) {
  if (!win || !page) return;
  const wc = page.webContents;
  if (kind === 'back') wc.goBack();
  else if (kind === 'forward') wc.goForward();
  else if (kind === 'reload') wc.reload();
  else if (kind === 'home') wc.loadURL(homeUrl());
  else if (kind === 'navigate' && typeof arg === 'string') wc.loadURL(arg);
  else if (kind === 'close') win.close();
}

module.exports = { toggle, action };
