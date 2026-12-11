'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = path.join(os.tmpdir(), 'nexus-terminal-hooks');

// Claude Code hook events, grouped by the state Nexus Terminal shows for them. They are
// written by Claude Code itself, so the status is exact where the text guess can misfire.
const EVENTS = {
  working: ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PostToolBatch',
    'SubagentStart', 'TaskCreated', 'PreCompact', 'MessageDisplay'],
  idle: ['SessionStart', 'Stop', 'Interrupt', 'SubagentStop', 'TeammateIdle', 'PostCompact',
    'InstructionsLoaded', 'TaskCompleted'],
  input: ['Notification', 'PermissionRequest', 'PermissionDenied', 'Elicitation'],
  exited: ['SessionEnd'],
};

const ID = /^[A-Za-z0-9-]{4,64}$/;
const STATES = ['working', 'idle', 'input', 'exited'];

// The handler every hook runs: append one line to the state file Claude Code gave it.
// node is an executable, so the hook needs no shell and no quoting of its own.
function command(state) {
  return {
    type: 'command',
    command: 'node',
    args: ['-e', `require('fs').appendFileSync(process.env.NEXUS_HOOK_FILE,'${state}\\n')`],
  };
}

// Writes a settings file for one session, or returns null when the command is not Claude Code.
// The file is passed to claude with --settings, so nothing in the user's own settings changes.
function prepare(id, spec) {
  if (!ID.test(id)) return null;
  const isClaude = spec === 'claude'
    || (spec && typeof spec === 'object' && typeof spec.command === 'string'
        && /^\s*claude(\s|$)/.test(spec.command));
  if (!isClaude) return null;

  const hooks = {};
  for (const [st, list] of Object.entries(EVENTS)) {
    for (const ev of list) (hooks[ev] = hooks[ev] || []).push({ hooks: [command(st)] });
  }

  fs.mkdirSync(dir, { recursive: true });
  const settings = path.join(dir, `${id}.settings.json`);
  const state = path.join(dir, `${id}.state`);
  fs.writeFileSync(settings, JSON.stringify({ hooks }));
  return { settings, state };
}

// The last state a hook wrote, or null when there is none yet or the file is gone.
function read(id) {
  if (!ID.test(id)) return null;
  try {
    const lines = fs.readFileSync(path.join(dir, `${id}.state`), 'utf8').trim().split(/\r?\n/);
    const last = lines[lines.length - 1];
    return STATES.includes(last) ? last : null;
  } catch {
    return null;
  }
}

function clear(id) {
  if (!ID.test(id)) return;
  for (const f of [`${id}.state`, `${id}.settings.json`]) {
    try {
      fs.unlinkSync(path.join(dir, f));
    } catch {
      // The session never started or was already cleaned up.
    }
  }
}

module.exports = { prepare, read, clear };