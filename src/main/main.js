'use strict';

const { app, BrowserWindow, ipcMain, clipboard, shell, Menu } = require('electron');
const os = require('node:os');
const path = require('node:path');
const pty = require('node-pty');

const procs = new Map(); // session id -> pty process

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, Number(n) || lo));
}

// Windows consoles default to a legacy code page. Switching to UTF-8 (65001) keeps
// Persian and other Unicode text intact in both directions. Claude Code runs the
// claude CLI and keeps the shell open after it exits.
function command(profile) {
  if (profile === 'claude') return { file: 'cmd.exe', args: ['/d', '/k', 'chcp 65001>nul & claude'] };
  if (profile === 'cmd') return { file: 'cmd.exe', args: ['/d', '/k', 'chcp 65001>nul'] };
  return {
    file: 'powershell.exe',
    args: ['-NoLogo', '-NoExit', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8'],
  };
}

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const c of os.cpus()) {
    for (const v of Object.values(c.times)) total += v;
    idle += c.times.idle;
  }
  return { idle, total };
}

let lastCpu = cpuTimes();

function systemStatus() {
  const now = cpuTimes();
  const dt = now.total - lastCpu.total;
  const di = now.idle - lastCpu.idle;
  lastCpu = now;
  const memTotal = os.totalmem();
  return {
    host: os.hostname(),
    platform: `${os.type()} ${os.release()} · ${os.arch()}`,
    uptime: Math.round(os.uptime()),
    cpu: dt > 0 ? Math.round((1 - di / dt) * 100) : 0,
    memTotal,
    memUsed: memTotal - os.freemem(),
    sessions: procs.size,
  };
}

ipcMain.handle('pty:create', (event, id, profile, cols, rows) => {
  const cmd = command(profile);
  const proc = pty.spawn(cmd.file, cmd.args, {
    name: 'xterm-256color',
    cols: clamp(cols, 2, 500),
    rows: clamp(rows, 2, 200),
    cwd: os.homedir(),
    env: process.env,
  });
  procs.set(id, proc);

  const sender = event.sender;
  proc.onData((data) => {
    if (!sender.isDestroyed()) sender.send('pty:data', id, data);
  });
  proc.onExit(({ exitCode }) => {
    procs.delete(id);
    if (!sender.isDestroyed()) sender.send('pty:exit', id, exitCode);
  });
});

ipcMain.on('pty:write', (_e, id, data) => {
  procs.get(id)?.write(data);
});

ipcMain.on('pty:resize', (_e, id, cols, rows) => {
  try {
    procs.get(id)?.resize(clamp(cols, 2, 500), clamp(rows, 2, 200));
  } catch {
    // The process has already exited.
  }
});

ipcMain.on('pty:kill', (_e, id) => {
  const proc = procs.get(id);
  if (!proc) return;
  procs.delete(id);
  try {
    proc.kill();
  } catch {
    // Already gone.
  }
});

ipcMain.handle('sys:status', () => systemStatus());
ipcMain.handle('clip:read', () => clipboard.readText());
ipcMain.handle('clip:write', (_e, text) => clipboard.writeText(String(text)));

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 560,
    title: 'Nexus Terminal',
    backgroundColor: '#0c0e12',
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0c0e12', symbolColor: '#d7dce4', height: 40 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
    },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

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

  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', () => {
  for (const proc of procs.values()) {
    try {
      proc.kill();
    } catch {
      // Already gone.
    }
  }
  procs.clear();
});
