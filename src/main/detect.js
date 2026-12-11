'use strict';

const { execFile } = require('node:child_process');

// AI coding CLIs Nexus knows by name. Only the ones found on PATH are offered, so the sidebar
// shows what this machine can actually run instead of one hard-coded product.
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

const WHERE = process.platform === 'win32' ? 'where' : 'which';

function found(command) {
  return new Promise((resolve) => {
    execFile(WHERE, [command], { windowsHide: true, timeout: 4000 }, (err, stdout) => {
      resolve(!err && String(stdout).trim().length > 0);
    });
  });
}

// The known CLIs that are installed, with the command that starts each.
async function list() {
  const out = [];
  for (const cli of KNOWN) {
    if (await found(cli.command)) out.push(cli);
  }
  return out;
}

module.exports = { list };