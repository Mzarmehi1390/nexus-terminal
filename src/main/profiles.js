'use strict';

// The program each built-in session starts. Windows consoles default to a legacy code
// page, so every console switches to UTF-8 (65001): Persian and other Unicode text
// stays intact in both directions.
const UTF8 = '[Console]::InputEncoding=[Text.Encoding]::UTF8;'
  + ' [Console]::OutputEncoding=[Text.Encoding]::UTF8;';

const PROFILES = {
  powershell: {
    file: 'powershell.exe',
    args: ['-NoLogo', '-NoExit', '-Command', UTF8],
  },
  cmd: {
    file: 'cmd.exe',
    args: ['/d', '/k', 'chcp 65001>nul'],
  },
  claude: {
    file: 'powershell.exe',
    args: ['-NoLogo', '-NoExit', '-Command', `${UTF8} claude`],
  },
  wsl: {
    file: 'wsl.exe',
    args: [],
  },
};

// Splits the first token of a command from the rest: a quoted path first,
// then anything up to the next space.
function firstToken(command) {
  const quoted = command.match(/^"([^"]+)"\s*(.*)$/);
  if (quoted) return [quoted[1], quoted[2]];
  const bare = command.match(/^(\S+)\s*([\s\S]*)$/);
  return bare ? [bare[1], bare[2]] : [command, ''];
}

// Turns a session request into the program to start. A built-in profile is a name; a CLI
// is a command. A direct path to a .exe starts on its own; every other command runs
// through PowerShell, which resolves .cmd and .ps1 shims and aliases exactly the way the
// user's own terminal does — the same reason typing the command there works.
function resolve(spec) {
  if (typeof spec === 'string') {
    if (!Object.hasOwn(PROFILES, spec)) throw new Error(`Unknown profile: ${spec}`);
    return PROFILES[spec];
  }
  const command = typeof spec?.command === 'string' ? spec.command.trim() : '';
  if (!command || command.length > 300 || /[\r\n]/.test(command)) throw new Error('Invalid command');

  const [file, rest] = firstToken(command);
  if (/\.exe$/i.test(file)) {
    try {
      const stats = require('node:fs').statSync(file);
      if (stats.isFile()) {
        const args = rest.trim() ? rest.trim().split(/\s+/) : [];
        return { file, args };
      }
    } catch {
      // Not a file on disk; fall through to PowerShell.
    }
  }

  // PowerShell reads a quoted path as a string, so a quoted command needs the call operator.
  const line = command.startsWith('"') ? `& ${command}` : command;
  return {
    file: 'powershell.exe',
    args: ['-NoLogo', '-NoExit', '-Command', `${UTF8} ${line}`],
  };
}

module.exports = { resolve };
