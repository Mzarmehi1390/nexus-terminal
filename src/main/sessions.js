'use strict';

const fs = require('node:fs');
const os = require('node:os');
const pty = require('node-pty');
const { resolve } = require('./profiles');

const ptys = new Map(); // session id -> node-pty process

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, Number(n) || lo));

// A session starts in its worktree when the request names one that still exists; otherwise in the home folder.
function workingFolder(spec) {
  const dir = typeof spec === 'object' && typeof spec?.cwd === 'string' ? spec.cwd : '';
  return dir && fs.existsSync(dir) ? dir : os.homedir();
}

// Starts a terminal process for a session and streams its output to the window that asked.
function create(sender, id, spec, cols, rows) {
  if (ptys.has(id)) throw new Error(`Session already running: ${id}`);

  const profile = resolve(spec);
  const proc = pty.spawn(profile.file, profile.args, {
    name: 'xterm-256color',
    cols: clamp(cols, 2, 500),
    rows: clamp(rows, 2, 200),
    cwd: workingFolder(spec),
    env: process.env,
  });
  ptys.set(id, proc);

  proc.onData((data) => {
    if (!sender.isDestroyed()) sender.send('pty:data', id, data);
  });
  proc.onExit(({ exitCode }) => {
    if (ptys.get(id) === proc) ptys.delete(id);
    if (!sender.isDestroyed()) sender.send('pty:exit', id, exitCode);
  });
}

function write(id, data) {
  try {
    ptys.get(id)?.write(data);
  } catch {
    // The process has already exited.
  }
}

function resize(id, cols, rows) {
  try {
    ptys.get(id)?.resize(clamp(cols, 2, 500), clamp(rows, 2, 200));
  } catch {
    // The process has already exited.
  }
}

function kill(id) {
  const proc = ptys.get(id);
  if (!proc) return;
  ptys.delete(id);
  try {
    proc.kill();
  } catch {
    // Already gone.
  }
}

function killAll() {
  for (const id of [...ptys.keys()]) kill(id);
}

function count() {
  return ptys.size;
}

module.exports = { create, write, resize, kill, killAll, count };
