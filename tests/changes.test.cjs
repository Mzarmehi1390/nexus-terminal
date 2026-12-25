const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const coreSrc = readFileSync(path.join(__dirname, '../ui/js/changes-core.js'), 'utf8');
const changesSrc = readFileSync(path.join(__dirname, '../ui/js/changes.js'), 'utf8');

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function launch() {
  const watchCalls = [];
  const listeners = {};
  const sent = [];
  const boardSent = [];
  const collabMessages = [];
  const opened = [];
  const refreshes = { board: 0, room: 0 };
  let view = 'project';
  let boardContext = {
    path: 'C:/repo',
    isGit: false,
    activeTaskId: 'bts',
    tasks: [
      {
        id: 'bt1', title: 'Fix login', worktree: 'C:/worktrees/board1', active: true,
        sessionId: 'bs1', assigneeName: 'Board Claude',
      },
      {
        id: 'bts', title: 'Shared task', worktree: '', active: true,
        sessionId: 'bs2', assigneeName: 'Shared Board Agent',
      },
    ],
  };
  const collabTask = { id: 'ct1', title: 'Room task', assigneeId: 'sa' };
  const sessions = [
    { id: 'sa', name: 'Room Claude', cwd: 'C:/worktrees/a', exited: false, checked: true },
    { id: 'sb', name: 'Shared room', cwd: 'C:/repo', exited: false, checked: true },
    { id: 'se', name: 'Exited room', cwd: 'C:/worktrees/e', exited: true, checked: true },
    { id: 'bs1', name: 'Fix login', cwd: 'C:/worktrees/board1', exited: false, owner: 'board' },
  ];
  const window = { Nexus: {} };
  const N = window.Nexus;
  N.store = { sessions };
  N.bridge = {
    async invoke(cmd, args) {
      if (cmd === 'watch_set') {
        watchCalls.push(plain(args.roots || []));
        return args.roots || [];
      }
      return null;
    },
    listen(event, cb) {
      listeners[event] = cb;
      return Promise.resolve(() => {});
    },
  };
  N.sessions = {
    find(id) {
      return sessions.find((session) => session.id === id) || null;
    },
    send(session, text) {
      if (!session || session.exited) return false;
      sent.push({ id: session.id, text });
      return true;
    },
  };
  N.board = {
    changesContext: () => boardContext,
    refreshChanges: () => { refreshes.board += 1; },
    sendTaskFeedback: async (taskId, text) => {
      boardSent.push({ taskId, text });
      return 'Board Claude';
    },
  };
  N.collab = {
    activeTaskFor(session) {
      return session && session.id === collabTask.assigneeId ? collabTask : null;
    },
    taskById(id) {
      return id === collabTask.id ? collabTask : null;
    },
    addMessage(taskId, message) {
      collabMessages.push({ taskId, message });
      return message;
    },
  };
  N.editor = {
    root: () => 'C:/edited',
    openChange(id, opts) {
      opened.push({ id, opts });
      return true;
    },
  };
  N.view = {
    setView(next) {
      view = next;
    },
  };
  N.room = {
    refreshChanges: () => { refreshes.room += 1; },
  };
  vm.runInNewContext(coreSrc, { window });
  vm.runInNewContext(changesSrc, {
    window,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
  });
  return {
    N,
    sessions,
    watchCalls,
    listeners,
    sent,
    boardSent,
    collabMessages,
    opened,
    refreshes,
    getView: () => view,
    setBoardContext: (next) => { boardContext = next; },
  };
}

test('watching registers the project, agent worktrees and the editor folder once', async () => {
  const app = launch();
  await app.N.changes.refreshRoots();
  assert.ok(app.watchCalls.length >= 1);
  const roots = app.watchCalls[app.watchCalls.length - 1];
  assert.ok(roots.includes('C:/edited'));
  assert.ok(roots.includes('C:/repo'));
  assert.ok(roots.includes('C:/worktrees/a'));
  assert.ok(roots.includes('C:/worktrees/board1'));
  assert.ok(!roots.includes('C:/worktrees/e'), 'exited sessions are not watched');
  assert.equal(new Set(roots.map((item) => item.toLowerCase())).size, roots.length);
  const count = app.watchCalls.length;
  await app.N.changes.refreshRoots();
  assert.equal(app.watchCalls.length, count, 'unchanged roots are not resent');
});

test('watch events are attributed, linked to tasks and announced to views', () => {
  const app = launch();
  assert.equal(typeof app.listeners['fs:changes'], 'function');
  const payload = {
    root: 'C:/worktrees/a',
    at: 1700000000000,
    changes: [
      {
        rel: 'src/app.js',
        path: 'C:/worktrees/a/src/app.js',
        kind: 'modified',
        before: 'old',
        after: 'new',
      },
    ],
  };
  app.listeners['fs:changes'](payload);
  let events = app.N.changes.all();
  assert.equal(events.length, 1);
  assert.equal(events[0].origin, 'agent');
  assert.equal(events[0].sessionId, 'sa');
  assert.equal(events[0].sessionName, 'Room Claude');
  assert.equal(events[0].collabTaskId, 'ct1');
  assert.equal(app.N.changes.filesForCollabTask('ct1')[0].rel, 'src/app.js');
  assert.equal(app.refreshes.board, 1);
  assert.equal(app.refreshes.room, 1);

  app.listeners['fs:changes']({
    root: 'C:/repo',
    at: 1700000001000,
    changes: [{ rel: 'src/shared.js', path: 'C:/repo/src/shared.js', kind: 'modified', before: 'a', after: 'b' }],
  });
  events = app.N.changes.all();
  assert.equal(events.length, 2);
  assert.equal(events[0].origin, 'unknown');
  assert.equal(events[0].sessionId, '');
  assert.equal(events[0].boardTaskId, 'bts');
  assert.equal(events[0].boardTaskTitle, 'Shared task');
  assert.equal(app.N.changes.filesForBoardTask('bts').length, 1);

  app.N.changes.noteManualWrite('C:/worktrees/a/src/app.js');
  app.listeners['fs:changes']({
    root: 'C:/worktrees/a',
    at: 1700000002000,
    changes: [{ rel: 'src/app.js', path: 'C:/worktrees/a/src/app.js', kind: 'modified', before: 'new', after: 'newer' }],
  });
  events = app.N.changes.all();
  assert.equal(events[0].origin, 'manual');
  assert.equal(events[0].sessionId, 'sa');
  const files = app.N.changes.filesForCollabTask('ct1');
  assert.equal(files.length, 1);
  assert.equal(files[0].id, events[0].id, 'the newest event per file wins');
  assert.equal(app.N.changes.originLabel(files[0]), 'Manual edit');
});

test('line feedback goes to the live session or board task and is recorded in the room task', async () => {
  const app = launch();
  app.listeners['fs:changes']({
    root: 'C:/worktrees/a',
    at: 1700000000000,
    changes: [{ rel: 'src/app.js', path: 'C:/worktrees/a/src/app.js', kind: 'modified', before: 'a', after: 'b' }],
  });
  const roomEvent = app.N.changes.all()[0];
  const result = await app.N.changes.requestFix(roomEvent.id, {
    startLine: 2, endLine: 3, lines: 'const x = 1;',
  }, 'Add the missing null check.');
  assert.equal(result.to, 'Room Claude');
  assert.equal(app.sent.length, 1);
  assert.equal(app.sent[0].id, 'sa');
  assert.match(app.sent[0].text, /Feedback on src\/app\.js \(lines 2\u20133\)/);
  assert.match(app.sent[0].text, /Add the missing null check\./);
  assert.match(app.sent[0].text, /Requested fix:/);
  assert.equal(app.collabMessages.length, 1);
  assert.equal(app.collabMessages[0].taskId, 'ct1');
  assert.match(app.collabMessages[0].message.text, /Feedback on src\/app\.js/);

  app.listeners['fs:changes']({
    root: 'C:/worktrees/board1',
    at: 1700000000100,
    changes: [{ rel: 'src/login.js', path: 'C:/worktrees/board1/src/login.js', kind: 'modified', before: 'a', after: 'b' }],
  });
  const boardEvent = app.N.changes.all()[0];
  assert.equal(boardEvent.origin, 'agent');
  assert.equal(boardEvent.boardTaskId, 'bt1');
  const boardResult = await app.N.changes.requestFix(boardEvent.id, {
    startLine: 1, endLine: 1, lines: 'value',
  }, 'Fix this line.');
  assert.equal(boardResult.to, 'Board Claude');
  assert.equal(app.boardSent.length, 1);
  assert.equal(app.boardSent[0].taskId, 'bt1');

  app.setBoardContext({
    path: 'C:/repo', isGit: false, activeTaskId: '',
    tasks: [{ id: 'bt1', title: 'Fix login', worktree: 'C:/worktrees/board1', active: false, sessionId: '', assigneeName: 'Board Claude' }],
  });
  const stale = app.N.changes.all()[0];
  await assert.rejects(
    () => app.N.changes.requestFix(stale.id, { startLine: 1, endLine: 1, lines: 'x' }, 'again'),
    /No agent is running for this change/,
  );
  assert.equal(app.N.changes.describeTarget(stale).available, false);
});

test('opening a change reveals the editor only when asked', () => {
  const app = launch();
  app.listeners['fs:changes']({
    root: 'C:/worktrees/a',
    at: 1700000000000,
    changes: [{ rel: 'src/app.js', path: 'C:/worktrees/a/src/app.js', kind: 'created', before: '', after: 'x' }],
  });
  const event = app.N.changes.all()[0];
  assert.equal(app.N.changes.openEvent(event.id, { reveal: true }), true);
  assert.equal(app.getView(), 'editor');
  assert.equal(app.opened.length, 1);
  assert.equal(app.opened[0].id, event.id);
  assert.equal(app.opened[0].opts.focus, false);
  assert.equal(app.N.changes.latest().id, event.id);
  assert.equal(app.N.changes.findEvent('missing'), null);
});
