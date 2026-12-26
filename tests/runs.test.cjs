const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const coreSrc = readFileSync(path.join(__dirname, '../ui/js/run-core.js'), 'utf8');
const runsSrc = readFileSync(path.join(__dirname, '../ui/js/runs.js'), 'utf8');
const flush = () => new Promise((resolve) => setImmediate(resolve));

async function settle() {
  for (let i = 0; i < 8; i++) await flush();
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function launch() {
  const listeners = {};
  const invoked = [];
  const sentToBoard = [];
  const sentToSessions = [];
  const opened = [];
  const recorded = [];
  const storage = new Map();
  let view = 'run';
  let debugSocket = null;

  class FakeSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      this.closed = false;
      debugSocket = this;
    }
    send(data) {
      this.sent.push(JSON.parse(data));
    }
    close() {
      this.closed = true;
      this.readyState = 3;
    }
  }

  const window = { Nexus: {} };
  const N = window.Nexus;
  const sessions = [
    { id: 's1', name: 'Room Claude', cwd: 'C:/repo', exited: false },
    { id: 's2', name: 'Old agent', cwd: 'C:/repo', exited: true },
  ];
  const tasks = [
    { id: 't1', title: 'Fix login', status: 'running', worktree: 'C:/trees/t1', active: true, assigneeName: 'Board Claude', selected: true },
  ];
  let lastRunByTask = {};
  N.store = { sessions };
  N.bridge = {
    async invoke(cmd, args) {
      invoked.push({ cmd, args: plain(args || {}) });
      if (cmd === 'run_start') return null;
      if (cmd === 'run_stop') return null;
      if (cmd === 'browser_open_url') return null;
      return null;
    },
    listen(event, cb) {
      listeners[event] = cb;
      return Promise.resolve(() => {});
    },
  };
  N.board = {
    activeProject: () => ({ path: 'C:/repo', name: 'repo', is_git: true }),
    runTasks: () => tasks,
    recordRun: (taskId, report) => {
      recorded.push({ taskId, report });
      lastRunByTask[taskId] = report;
      return report;
    },
    lastRunFor: (taskId) => lastRunByTask[taskId] || null,
    sendTaskFeedback: async (taskId, text) => {
      sentToBoard.push({ taskId, text });
      return 'Board Claude';
    },
  };
  N.sessions = {
    find: (id) => sessions.find((session) => session.id === id) || null,
    send: (session, text) => {
      if (!session || session.exited) return false;
      sentToSessions.push({ id: session.id, text });
      return true;
    },
  };
  N.view = { setView: (next) => { view = next; } };
  N.runner = { showTaskReport: (taskId) => { opened.push(taskId); } };
  N.editor = { root: () => 'C:/repo' };

  vm.runInNewContext(coreSrc, { window });
  vm.runInNewContext(runsSrc, {
    window,
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
    WebSocket: FakeSocket,
  });
  return {
    N,
    listeners,
    invoked,
    sentToBoard,
    sentToSessions,
    opened,
    recorded,
    storage,
    getView: () => view,
    lastSocket: () => debugSocket,
  };
}

test('a run attaches its result and errors to the related task and stops on request', async () => {
  const app = launch();
  const run = await app.N.runs.startRun('test', {
    command: 'npm test',
    cwd: 'C:/repo',
    taskId: 't1',
    root: 'C:/repo',
  });
  assert.equal(run.status, 'running');
  const startCall = app.invoked.find((item) => item.cmd === 'run_start');
  assert.equal(startCall.args.id, run.id);
  assert.equal(startCall.args.command, 'npm test');
  assert.equal(startCall.args.cwd, 'C:/repo');
  assert.equal(app.recorded.at(-1).report.status, 'running');
  assert.equal(app.recorded.at(-1).taskId, 't1');

  app.listeners['run:output']({
    id: run.id,
    data: '  Local:   http://localhost:5173/\n',
  });
  assert.equal(app.N.runs.active().serviceUrl, 'http://localhost:5173');
  assert.ok(app.invoked.some((item) => item.cmd === 'browser_open_url' && item.args.url === 'http://localhost:5173'));

  app.listeners['run:output']({
    id: run.id,
    data: 'src/app.js:12:5: error: boom\n',
  });
  app.listeners['run:exit']({ id: run.id, code: 1, stopped: false });
  const report = app.N.runs.active();
  assert.equal(report.status, 'failed');
  assert.equal(report.exitCode, 1);
  assert.equal(report.errors.length, 1);
  assert.equal(report.errors[0].rel, 'src/app.js');
  assert.equal(report.errors[0].line, 12);
  assert.equal(app.recorded.at(-1).report.status, 'failed');
  assert.equal(app.N.runs.reportForTask('t1').errors.length, 1);

  const second = await app.N.runs.startRun('build', {
    command: 'npm run build', cwd: 'C:/repo', taskId: '', root: 'C:/repo',
  });
  await app.N.runs.stopRun();
  assert.ok(app.invoked.some((item) => item.cmd === 'run_stop' && item.args.id === second.id));
  app.listeners['run:exit']({ id: second.id, code: 1, stopped: true });
  assert.equal(app.N.runs.active().status, 'stopped');
});

test('commands and breakpoints persist per project and errors can be sent to an agent', async () => {
  const app = launch();
  app.N.runs.saveConfig('C:/repo', {
    run: 'npm run dev',
    build: 'npm run build',
    test: 'npm test',
    cwd: 'C:/trees/t1',
    debugEntry: 'index.js',
  });
  app.N.runs.saveConfig('C:\\REPO\\', { test: 'npm run test:ci' });
  const cfg = app.N.runs.getConfig('C:/repo');
  assert.equal(cfg.run, 'npm run dev');
  assert.equal(cfg.test, 'npm run test:ci');
  assert.equal(cfg.cwd, 'C:/trees/t1');

  const afterAdd = app.N.runs.addBreakpoint('C:/repo', 'src/app.js', 12);
  assert.deepEqual(plain(afterAdd), [{ file: 'src/app.js', line: 12 }]);
  assert.equal(app.N.runs.breakpointsFor('C:/repo').length, 1);
  const afterRemove = app.N.runs.removeBreakpoint('C:/repo', 'src/app.js', 12);
  assert.deepEqual(plain(afterRemove), []);

  const targets = app.N.runs.errorTargets('t1');
  assert.equal(targets[0].id, 'board:t1');
  assert.ok(targets.some((target) => target.id === 'session:s1'));
  assert.ok(!targets.some((target) => target.id === 'session:s2'));

  const error = { file: 'C:/repo/src/app.js', rel: 'src/app.js', line: 4, column: 2, message: 'boom' };
  const boardResult = await app.N.runs.sendErrorToAgent(error, {
    kind: 'test', command: 'npm test', taskId: 't1', target: 'board:t1',
  });
  assert.equal(boardResult.to, 'Board Claude');
  assert.match(app.sentToBoard[0].text, /Fix this error from the project test run:/);
  assert.match(app.sentToBoard[0].text, /Location: src\/app\.js:4:2/);

  const sessionResult = await app.N.runs.sendErrorToAgent(error, { target: 'session:s1', kind: 'build' });
  assert.equal(sessionResult.to, 'Room Claude');
  assert.equal(app.sentToSessions[0].id, 's1');
  await assert.rejects(() => app.N.runs.sendErrorToAgent(error, { target: 'session:s2' }), /no longer running/);

  app.N.runs.openReport('t1');
  assert.equal(app.getView(), 'run');
  assert.deepEqual(plain(app.opened), ['t1']);
});

test('Node debugging applies breakpoints, pauses with variables and steps', async () => {
  const app = launch();
  app.N.runs.addBreakpoint('C:/repo', 'index.js', 3);
  const run = await app.N.runs.startRun('debug', {
    command: 'node --inspect-brk=127.0.0.1:9229 index.js',
    cwd: 'C:/repo',
    taskId: 't1',
    root: 'C:/repo',
  });
  app.listeners['run:output']({
    id: run.id,
    data: 'Debugger listening on ws://127.0.0.1:9229/abc\n',
  });
  const socket = app.lastSocket();
  assert.ok(socket);
  assert.equal(socket.url, 'ws://127.0.0.1:9229/abc');
  socket.readyState = 1;
  socket.onopen();
  assert.ok(socket.sent.some((message) => message.method === 'Debugger.enable'));
  assert.ok(socket.sent.some((message) => message.method === 'Runtime.enable'));

  socket.onmessage({
    data: JSON.stringify({
      method: 'Debugger.scriptParsed',
      params: { scriptId: '7', url: 'file:///C:/repo/index.js' },
    }),
  });
  await settle();
  assert.ok(socket.sent.some((message) =>
    message.method === 'Debugger.setBreakpoint'
    && message.params.location.scriptId === '7'
    && message.params.location.lineNumber === 2));
  const bpRequest = socket.sent.find((message) => message.method === 'Debugger.setBreakpoint');
  socket.onmessage({ data: JSON.stringify({ id: bpRequest.id, result: { breakpointId: 'bp1' } }) });
  await settle();

  socket.onmessage({
    data: JSON.stringify({
      method: 'Debugger.paused',
      params: {
        reason: 'other',
        callFrames: [{
          functionName: 'run',
          url: 'file:///C:/repo/index.js',
          location: { scriptId: '7', lineNumber: 4, columnNumber: 2 },
          scopeChain: [
            { type: 'local', object: { objectId: 'scope1' } },
            { type: 'global', object: { objectId: 'global1' } },
          ],
          this: { type: 'undefined' },
        }],
      },
    }),
  });
  let debug = app.N.runs.debug.state();
  assert.equal(debug.status, 'paused');
  assert.equal(debug.pausedFrame.functionName, 'run');
  assert.equal(debug.pausedFrame.line, 5);
  assert.equal(debug.frames.length, 1);
  assert.equal(debug.scopes.length, 1);
  assert.equal(debug.scopes[0].name, 'Local');

  const propsRequest = socket.sent.find((message) => message.method === 'Runtime.getProperties');
  assert.equal(propsRequest.params.objectId, 'scope1');
  socket.onmessage({
    data: JSON.stringify({
      id: propsRequest.id,
      result: { result: [{ name: 'count', value: { type: 'number', value: 7 } }] },
    }),
  });
  await settle();
  debug = app.N.runs.debug.state();
  assert.equal(debug.scopes[0].variables[0].name, 'count');
  assert.equal(debug.scopes[0].variables[0].value, '7');

  app.N.runs.debug.stepOver();
  assert.ok(socket.sent.some((message) => message.method === 'Debugger.stepOver'));
  assert.equal(app.N.runs.debug.state().status, 'running');
  socket.onmessage({ data: JSON.stringify({ method: 'Debugger.resumed', params: {} }) });
  await settle();

  app.listeners['run:exit']({ id: run.id, code: 0, stopped: false });
  assert.equal(app.N.runs.active().status, 'passed');
  assert.equal(app.N.runs.debug.state().status, 'stopped');
  assert.equal(socket.closed, true);
});

test('commands queue at the project capacity without interrupting running work', async () => {
  const app = launch();
  let cap = 2;
  app.N.resources = {
    effectiveRunLimit: () => cap,
    isLowPower: () => cap === 1,
  };
  const first = await app.N.runs.startRun('run', {
    command: 'npm run dev', cwd: 'C:/repo', root: 'C:/repo',
  });
  const second = await app.N.runs.startRun('test', {
    command: 'npm test', cwd: 'C:/repo', root: 'C:/repo',
  });
  assert.equal(first.status, 'running');
  assert.equal(second.status, 'running');
  assert.equal(app.invoked.filter((item) => item.cmd === 'run_start').length, 2);

  cap = 1;
  app.N.runs.resourcesChanged();
  assert.equal(first.status, 'running');
  assert.equal(second.status, 'running');
  const third = await app.N.runs.startRun('build', {
    command: 'npm run build', cwd: 'C:/repo', root: 'C:/repo',
  });
  assert.equal(third.status, 'queued');
  assert.equal(app.invoked.filter((item) => item.cmd === 'run_start').length, 2);
  assert.equal(app.N.runs.activity().filter((item) => item.status === 'queued').length, 1);

  app.listeners['run:exit']({ id: first.id, code: 0, stopped: false });
  await settle();
  assert.equal(second.status, 'running');
  assert.equal(third.status, 'queued');

  app.listeners['run:exit']({ id: second.id, code: 0, stopped: false });
  await settle();
  assert.equal(third.status, 'running');
  const starts = app.invoked.filter((item) => item.cmd === 'run_start');
  assert.equal(starts.length, 3);
  assert.equal(starts[2].args.id, third.id);
  app.listeners['run:exit']({ id: third.id, code: 0, stopped: false });
});

test('breakpoints resolve against the debug run folder while another command runs', async () => {
  const app = launch();
  const debug = await app.N.runs.startRun('debug', {
    command: 'node --inspect-brk=127.0.0.1:9229 index.js',
    cwd: 'C:/trees/dbg',
    root: 'C:/repo',
  });
  const other = await app.N.runs.startRun('build', {
    command: 'npm run build', cwd: 'C:/repo', root: 'C:/repo',
  });
  assert.equal(debug.status, 'running');
  assert.equal(other.status, 'running');
  assert.equal(app.N.runs.active().id, other.id);
  app.N.runs.addBreakpoint('C:/repo', 'src/app.js', 7);
  const resolved = app.N.runs.breakpointsFor('C:/repo');
  assert.equal(resolved.length, 1);
  assert.match(resolved[0].fullPath, /trees\/dbg\/src\/app\.js$/);
  app.N.runs.removeBreakpoint('C:/repo', 'src/app.js', 7);
  assert.equal(app.N.runs.breakpointsFor('C:/repo').length, 0);
});

test('stopping one of several running commands targets that run', async () => {
  const app = launch();
  const first = await app.N.runs.startRun('run', {
    command: 'npm run dev', cwd: 'C:/repo', root: 'C:/repo',
  });
  const second = await app.N.runs.startRun('test', {
    command: 'npm test', cwd: 'C:/repo', root: 'C:/repo',
  });
  assert.equal(first.status, 'running');
  assert.equal(second.status, 'running');
  assert.equal(await app.N.runs.stopRun(first.id), true);
  assert.ok(app.invoked.some((item) => item.cmd === 'run_stop' && item.args.id === first.id));
  assert.equal(app.N.runs.active().id, second.id);
  app.listeners['run:exit']({ id: first.id, code: 1, stopped: true });
  await settle();
  assert.equal(first.status, 'stopped');
  assert.equal(second.status, 'running');
  app.listeners['run:exit']({ id: second.id, code: 0, stopped: false });
});
