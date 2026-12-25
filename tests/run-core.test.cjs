const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const src = readFileSync(path.join(__dirname, '../ui/js/run-core.js'), 'utf8');

function loadCore() {
  const window = { Nexus: {} };
  vm.runInNewContext(src, { window });
  return window.Nexus.runCore;
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

test('errors are parsed from compiler, test, linter and runtime output', () => {
  const core = loadCore();
  const output = [
    'error[E0308]: mismatched types',
    '  --> src/main.rs:12:5',
    '  |',
    'note: expected `i32`',
    'src/app.ts(7,15): error TS2322: Type string is not assignable to type number',
    'src/other.ts:9:3 - error TS2304: Cannot find name foo',
    'src/main.c:20:7: error: expected expression',
    'main.go:14:2: undefined: helper',
    'Traceback (most recent call last):',
    '  File "C:\\repo\\test.py", line 8, in <module>',
    'ValueError: bad value',
    'Error: boom',
    '    at run (C:\\repo\\index.js:3:7)',
    '    at node:internal/modules/cjs/loader:123:5',
    'warning: unused variable: `x`',
    '  --> src/lib.rs:4:9',
  ].join('\n');
  const errors = core.parseErrors(output, 'C:\\repo');
  assert.equal(errors.length, 8);
  const find = (rel, line) => errors.find((item) => item.rel === rel && item.line === line);
  assert.ok(find('src/main.rs', 12));
  assert.equal(find('src/main.rs', 12).message, 'mismatched types');
  assert.equal(find('src/main.rs', 12).severity, 'error');
  assert.equal(find('src/app.ts', 7).message, 'Type string is not assignable to type number');
  assert.equal(find('src/other.ts', 9).message, 'Cannot find name foo');
  assert.equal(find('src/main.c', 20).message, 'expected expression');
  assert.equal(find('main.go', 14).message, 'undefined: helper');
  assert.equal(find('test.py', 8).message, 'ValueError: bad value');
  assert.equal(find('index.js', 3).message, 'Error: boom');
  assert.equal(find('src/lib.rs', 4).severity, 'warning');
  assert.deepEqual(plain(core.parseErrors('all done\n0 errors', 'C:\\repo')), []);
  assert.equal(core.parseErrors('[x] done', 'C:\\repo').length, 0);
});

test('duplicate error locations are collapsed and relative paths follow the folder', () => {
  const core = loadCore();
  const output = [
    'src/a.js:2:4: error: same',
    'src/a.js:2:4: error: same',
    'C:\\work\\b.js:5:1: error: other',
  ].join('\n');
  const errors = core.parseErrors(output, 'C:\\work');
  assert.equal(errors.length, 2);
  assert.equal(errors[0].file, 'C:\\work\\src\\a.js');
  assert.equal(errors[0].rel, 'src/a.js');
  assert.equal(errors[1].rel, 'b.js');
  assert.equal(errors[0].column, 4);
});

test('local service addresses and debugger URLs are detected in output', () => {
  const core = loadCore();
  const output = '\x1b[32m  Local:   http://localhost:5173/\x1b[0m\n  Network: http://192.168.1.2:5173/\n';
  assert.equal(core.detectServiceUrl(output), 'http://localhost:5173');
  assert.equal(core.detectServiceUrl('ready on http://0.0.0.0:8080/app.'), 'http://localhost:8080/app');
  assert.equal(core.detectServiceUrl('https://example.com only'), '');
  assert.equal(core.normalizeServiceUrl('http://[::1]:3000/'), 'http://localhost:3000');
  const debug = core.parseDebuggerWs('Debugger listening on ws://127.0.0.1:9229/2f7a-4b\nFor help see ...');
  assert.equal(debug, 'ws://127.0.0.1:9229/2f7a-4b');
  assert.equal(core.parseDebuggerWs('no debugger here'), '');
});

test('commands are detected from package.json, Cargo projects and project files', () => {
  const core = loadCore();
  const pkg = core.parsePackageJson('{"main":"src/server.js","scripts":{"dev":"vite","build":"vite build","test":"node --test"}}');
  assert.ok(pkg);
  const node = core.detectCommands({ packageJson: pkg });
  assert.equal(node.run, 'npm run dev');
  assert.equal(node.build, 'npm run build');
  assert.equal(node.test, 'npm test');
  assert.equal(node.debugEntry, 'src/server.js');
  assert.equal(node.projectType, 'node');
  const noTest = core.detectCommands({ packageJson: { scripts: { start: 'node .', test: 'echo "Error: no test specified" && exit 1' } } });
  assert.equal(noTest.run, 'npm start');
  assert.equal(noTest.test, '');
  const rust = core.detectCommands({ hasCargo: true });
  assert.equal(rust.run, 'cargo run');
  assert.equal(rust.build, 'cargo build');
  assert.equal(rust.test, 'cargo test');
  assert.equal(rust.projectType, 'rust');
  const files = core.detectCommands({ files: ['src/index.js', 'package-lock.json'] });
  assert.equal(files.debugEntry, 'src/index.js');
  assert.equal(core.isNodeProject({ files: ['src/app.js'] }), true);
  assert.equal(core.isNodeProject({ files: ['README.md'] }), false);
  assert.equal(core.parsePackageJson('{broken'), null);
});

test('run reports, breakpoints and error prompts are bounded and complete', () => {
  const core = loadCore();
  const report = core.normalizeRunReport({
    id: 'r1',
    kind: 'test',
    status: 'failed',
    command: 'npm test',
    cwd: 'C:/repo',
    taskId: 't1',
    taskTitle: 'Fix login',
    exitCode: 1,
    errors: [{ file: 'C:/repo/a.js', rel: 'a.js', line: 3, column: 2, message: 'boom' }, { message: '' }],
    output: 'x'.repeat(9000),
    startedAt: 100,
    endedAt: 250,
    durationMs: 150,
  });
  assert.equal(report.status, 'failed');
  assert.equal(report.errors.length, 1);
  assert.equal(report.output.length, core.MAX_REPORT_OUTPUT);
  assert.equal(core.runStatus(0, false), 'passed');
  assert.equal(core.runStatus(1, false), 'failed');
  assert.equal(core.runStatus(0, true), 'stopped');
  assert.equal(core.runKindLabel('build'), 'Build');

  const breakpoints = core.normalizeBreakpoints([
    { file: 'src/a.js', line: 10 },
    { file: 'src/a.js', line: 10 },
    { file: '', line: 2 },
    { file: 'src/a.js', line: 0 },
  ], 'C:/repo');
  assert.equal(breakpoints.length, 1);
  assert.equal(breakpoints[0].fullPath, 'C:/repo/src/a.js');
  assert.equal(core.resolvePath('C:\\repo\\src\\b.js', 'C:/repo'), 'C:\\repo\\src\\b.js');
  assert.equal(core.buildNodeDebugCommand('C:\\Program Files\\nodejs\\node.exe', 'src/index.js', 9229),
    '"C:\\Program Files\\nodejs\\node.exe" --inspect-brk=127.0.0.1:9229 src/index.js');

  const prompt = core.buildErrorPrompt(
    { file: 'C:/repo/src/app.js', rel: 'src/app.js', line: 12, column: 5, message: 'Type mismatch' },
    { kind: 'test', command: 'npm test' },
  );
  assert.match(prompt, /Fix this error from the project test run:/);
  assert.match(prompt, /Command: npm test/);
  assert.match(prompt, /Location: src\/app\.js:12:5/);
  assert.match(prompt, /Error: Type mismatch/);
  assert.match(prompt, /Please fix the cause of this error/);
});

test('debugger frames, remote objects and scopes are formatted for inspection', () => {
  const core = loadCore();
  const frame = core.normalizePausedFrame({
    functionName: 'run',
    url: 'file:///C:/repo/index.js',
    location: { scriptId: '9', lineNumber: 2, columnNumber: 4 },
    scopeChain: [{ type: 'local', object: { objectId: 'o1' } }, { type: 'global', object: { objectId: 'g' } }],
  });
  assert.equal(frame.functionName, 'run');
  assert.equal(frame.file, 'C:/repo/index.js');
  assert.equal(frame.line, 3);
  assert.equal(frame.column, 5);
  assert.equal(core.shouldShowScope(frame.scopeChain[0]), true);
  assert.equal(core.shouldShowScope(frame.scopeChain[1]), false);
  assert.equal(core.scopeLabel('closure'), 'Closure');
  assert.equal(core.formatRemoteValue({ type: 'string', value: 'hello' }), '"hello"');
  assert.equal(core.formatRemoteValue({ type: 'number', value: 42 }), '42');
  assert.equal(core.formatRemoteValue({ type: 'undefined' }), 'undefined');
  assert.equal(core.formatRemoteValue({ type: 'object', subtype: 'null', value: null }), 'null');
  const props = core.normalizeProperties({
    result: [
      { name: 'count', value: { type: 'number', value: 3 } },
      { name: 'items', value: { type: 'object', objectId: 'o2', description: 'Array(2)' } },
      { name: '__proto__', value: { type: 'object' } },
    ],
  });
  assert.deepEqual(plain(props.map((item) => item.name)), ['count', 'items']);
  assert.equal(props[0].value, '3');
  assert.equal(props[1].expandable, true);
  assert.equal(core.remoteIsExpandable({ type: 'object', objectId: 'x' }), true);
  assert.equal(core.remoteIsExpandable({ type: 'string', value: 'x' }), false);
  assert.equal(core.uriToPath('file:///C:/repo/a%20b.js'), 'C:/repo/a b.js');
  assert.equal(core.pathToFileUrl('C:\\repo\\a.js'), 'file:///C:/repo/a.js');
});
