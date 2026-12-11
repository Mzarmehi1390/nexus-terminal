'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// AI coding CLIs Nexus knows by name. Only the ones this machine can start are offered,
// so the sidebar shows what is actually installed instead of one hard-coded product.
const KNOWN = [
  { id: 'claude', name: 'Claude Code', command: 'claude' },
  { id: 'codex', name: 'Codex', command: 'codex' },
  { id: 'gemini', name: 'Gemini CLI', command: 'gemini' },
  { id: 'qwen', name: 'Qwen Code', command: 'qwen' },
  { id: 'opencode', name: 'OpenCode', command: 'opencode' },
  { id: 'crush', name: 'Crush', command: 'crush' },
  { id: 'aider', name: 'Aider', command: 'aider' },
  { id: 'goose', name: 'Goose', command: 'goose' },
  { id: 'amp', name: 'Amp', command: 'amp' },
  { id: 'copilot', name: 'Copilot CLI', command: 'copilot' },
  { id: 'cursor-agent', name: 'Cursor Agent', command: 'cursor-agent' },
];

// Where installers put CLIs that a freshly updated PATH may not have reached the running
// app yet: the Claude Code native installer uses ~/.local/bin, npm uses %APPDATA%\npm.
function candidateDirs() {
  const home = os.homedir();
  return [
    path.join(home, '.local', 'bin'),
    process.env.APPDATA ? path.join(process.env.APPDATA, 'npm') : '',
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs') : '',
  ].filter(Boolean);
}

const WHERE = process.platform === 'win32' ? 'where' : 'which';

function found(command) {
  return new Promise((resolve) => {
    execFile(WHERE, [command], { windowsHide: true, timeout: 4000 }, (err, stdout) => {
      resolve(!err && String(stdout).trim().length > 0);
    });
  });
}

// A CLI that `where` misses is looked up by name in the folders installers use. The
// command then becomes the full path, so it starts no matter what PATH says.
function onDisk(command) {
  for (const dir of candidateDirs()) {
    for (const ext of ['.exe', '.cmd']) {
      const full = path.join(dir, command + ext);
      try {
        if (fs.statSync(full).isFile()) return `"${full}"`;
      } catch {
        // Not here; try the next folder.
      }
    }
  }
  return null;
}

// The known CLIs that are installed, with the command that starts each.
async function list() {
  const out = [];
  for (const cli of KNOWN) {
    if (await found(cli.command)) out.push(cli);
    else {
      const full = onDisk(cli.command);
      if (full) out.push({ ...cli, command: full });
    }
  }
  return out;
}

module.exports = { list };
