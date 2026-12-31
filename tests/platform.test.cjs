// Platform detection in the interface: the shells offered and the default
// terminal follow the user agent, and the Start buttons are prepared for the
// label swap so Windows and Linux wording never mixes.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const src = readFileSync(path.join(__dirname, '../ui/js/core.js'), 'utf8');

function loadCore(userAgent) {
  const window = {};
  vm.runInNewContext(src, { window, navigator: { userAgent } });
  return window.Nexus;
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

test('Windows offers PowerShell, Command Prompt and WSL', () => {
  const N = loadCore('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/131.0');
  const platform = plain(N.config.PLATFORM);
  assert.equal(platform.isWindows, true);
  assert.equal(platform.defaultShell, 'powershell');
  assert.deepEqual(platform.shells.map((item) => item.profile), ['powershell', 'cmd', 'wsl']);
  assert.equal(N.config.LABEL.terminal, 'Terminal');
});

test('Linux offers the login shell, Bash and Zsh', () => {
  const N = loadCore('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)');
  const platform = plain(N.config.PLATFORM);
  assert.equal(platform.isWindows, false);
  assert.equal(platform.defaultShell, 'terminal');
  assert.deepEqual(platform.shells.map((item) => item.profile), ['terminal', 'bash', 'zsh']);
  assert.equal(N.config.LABEL.bash, 'Bash');
  assert.equal(N.config.LABEL.zsh, 'Zsh');
  assert.ok(platform.pathPlaceholder.startsWith('~'));
});

test('Start buttons carry a label span the platform adapter can rename', () => {
  const html = readFileSync(path.join(__dirname, '../ui/index.html'), 'utf8');
  const starts = html.match(/data-start="shell-\d"[^>]*><span>[^<]+<\/span>/g) || [];
  assert.equal(starts.length, 3);
  for (const label of ['PowerShell', 'Command Prompt', 'WSL']) {
    assert.ok(starts.some((line) => line.includes('>' + label + '<')), 'missing start label: ' + label);
  }
});
