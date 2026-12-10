'use strict';

// The program each built-in session starts. Windows consoles default to a legacy code page, so
// every console switches to UTF-8 (65001): Persian and other Unicode text stays intact in both directions.
const PROFILES = {
  powershell: {
    file: 'powershell.exe',
    args: ['-NoLogo', '-NoExit', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8'],
  },
  cmd: {
    file: 'cmd.exe',
    args: ['/d', '/k', 'chcp 65001>nul'],
  },
  claude: {
    file: 'cmd.exe',
    args: ['/d', '/k', 'chcp 65001>nul & claude'],
  },
  wsl: {
    file: 'wsl.exe',
    args: [],
  },
};

// Turns a session request into the program to start. A built-in profile is a name; a CLI the
// user added is { command }. Custom commands run through cmd.exe so PATH, npm-installed .cmd
// shims (codex, gemini, aider and the like) and the UTF-8 code page all apply.
function resolve(spec) {
  if (typeof spec === 'string') {
    if (!Object.hasOwn(PROFILES, spec)) throw new Error(`Unknown profile: ${spec}`);
    return PROFILES[spec];
  }
  const command = typeof spec?.command === 'string' ? spec.command.trim() : '';
  if (!command || command.length > 300 || /[\r\n]/.test(command)) throw new Error('Invalid command');
  return { file: 'cmd.exe', args: ['/d', '/k', `chcp 65001>nul & ${command}`] };
}

module.exports = { resolve };
