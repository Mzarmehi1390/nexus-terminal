const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const src = readFileSync(path.join(__dirname, '../ui/js/changes-core.js'), 'utf8');

function loadCore() {
  const window = { Nexus: {} };
  vm.runInNewContext(src, { window });
  return window.Nexus.changesCore;
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

const NOW = 1700000000000;

function baseContext() {
  return {
    projectRoot: 'C:/repo',
    now: NOW,
    manualWrites: [],
    activeBoardTaskId: '',
    sessions: [
      { id: 'sa', name: 'Claude A', cwd: 'C:/worktrees/a', exited: false },
      { id: 'sb', name: 'Shared agent', cwd: 'C:/repo', exited: false },
      { id: 'sc', name: 'Old agent', cwd: 'C:/worktrees/c', exited: true },
      { id: 'sx', name: 'Extra agent', cwd: 'C:/worktrees/dual', exited: false },
      { id: 'sy', name: 'Second dual agent', cwd: 'C:/worktrees/dual', exited: false },
    ],
    boardTasks: [
      {
        id: 'bt1', title: 'Fix login', worktree: 'C:/worktrees/board1', active: true,
        sessionId: 'bs1', assigneeName: 'Board Claude',
      },
      {
        id: 'bt2', title: 'Old board task', worktree: 'C:/worktrees/board2', active: false,
        sessionId: '', assigneeName: 'Board Codex',
      },
      {
        id: 'bts', title: 'Shared board task', worktree: '', active: true,
        sessionId: 'bs2', assigneeName: 'Shared Board Agent',
      },
    ],
  };
}

function change(root, rel) {
  return { root, rel, path: root + '/' + rel, kind: 'modified', at: NOW, before: 'old', after: 'new' };
}

test('watch payloads are normalized with safe bounds and text', () => {
  const core = loadCore();
  const changes = core.normalizeWatchPayload({
    root: 'C:\\repo',
    at: NOW,
    changes: [
      { rel: 'src/app.js', path: 'C:\\repo\\src\\app.js', kind: 'created', before: '', after: 'hello' },
      { rel: 'src/old.js', kind: 'deleted', before: 'bye', after: '' },
      { rel: '   ', path: '   ' },
      { rel: 'weird.js', kind: 'renamed', before: 'a', after: 'b' },
    ],
  });
  assert.equal(changes.length, 3);
  assert.equal(changes[0].kind, 'created');
  assert.equal(changes[1].rel, 'src/old.js');
  assert.equal(changes[1].kind, 'deleted');
  assert.equal(changes[2].kind, 'modified');
  assert.equal(changes[2].root, 'C:\\repo');
  assert.ok(changes.every((item) => item.at === NOW));
  assert.deepEqual(plain(core.normalizeWatchPayload(null)), []);
  assert.equal(core.samePath('C:\\Repo\\Src\\A.js', 'c:/repo/src/a.js'), true);
  assert.equal(core.relTo('C:/repo', 'C:/repo/src/a.js'), 'src/a.js');
  assert.equal(core.relTo('/home/user/app', '/home/user/app/src/a.js'), 'src/a.js');
  assert.equal(core.baseName('C:/repo/src/a.js'), 'a.js');
});

test('only exclusive live worktrees are attributed to an agent', () => {
  const core = loadCore();
  const ctx = baseContext();

  const roomChange = core.attributeEvent(change('C:/worktrees/a', 'src/a.js'), ctx);
  assert.equal(roomChange.origin, 'agent');
  assert.equal(roomChange.sessionId, 'sa');
  assert.equal(roomChange.sessionName, 'Claude A');
  assert.equal(roomChange.boardTaskId, '');

  const shared = core.attributeEvent(change('C:/repo', 'src/shared.js'), ctx);
  assert.equal(shared.origin, 'unknown');
  assert.equal(shared.sessionId, '');
  assert.equal(shared.boardTaskId, '');

  const exited = core.attributeEvent(change('C:/worktrees/c', 'src/c.js'), ctx);
  assert.equal(exited.origin, 'unknown');
  assert.equal(exited.sessionId, 'sc');
  assert.equal(exited.sessionName, '');

  const dual = core.attributeEvent(change('C:/worktrees/dual', 'src/d.js'), ctx);
  assert.equal(dual.origin, 'unknown');
  assert.equal(dual.sessionId, '');

  const someoneElse = core.attributeEvent(change('C:/elsewhere', 'x.js'), ctx);
  assert.equal(someoneElse.origin, 'unknown');
  assert.equal(someoneElse.sessionId, '');

  const board = core.attributeEvent(change('C:/worktrees/board1', 'src/b.js'), ctx);
  assert.equal(board.origin, 'agent');
  assert.equal(board.sessionId, 'bs1');
  assert.equal(board.sessionName, 'Board Claude');
  assert.equal(board.boardTaskId, 'bt1');
  assert.equal(board.boardTaskTitle, 'Fix login');

  const inactiveBoard = core.attributeEvent(change('C:/worktrees/board2', 'src/o.js'), ctx);
  assert.equal(inactiveBoard.origin, 'unknown');
  assert.equal(inactiveBoard.boardTaskId, 'bt2');
  assert.equal(inactiveBoard.sessionName, '');

  const sharedBoardCtx = Object.assign({}, ctx, { activeBoardTaskId: 'bts' });
  const sharedBoard = core.attributeEvent(change('C:/repo', 'src/s.js'), sharedBoardCtx);
  assert.equal(sharedBoard.origin, 'unknown');
  assert.equal(sharedBoard.boardTaskId, 'bts');
  assert.equal(sharedBoard.boardTaskTitle, 'Shared board task');
  assert.equal(sharedBoard.sessionId, '');
});

test('recent editor saves are manual edits and never blamed on the agent', () => {
  const core = loadCore();
  const ctx = baseContext();
  const manual = Object.assign({}, ctx, {
    manualWrites: [{ path: 'C:\\worktrees\\a\\src\\a.js', at: NOW - 2000 }],
  });
  const event = core.attributeEvent(change('C:/worktrees/a', 'src/a.js'), manual);
  assert.equal(event.origin, 'manual');
  assert.equal(event.sessionName, '');
  assert.equal(event.sessionId, 'sa', 'the worktree stays linked to its session for task files');
  assert.equal(core.originLabel(event), 'Manual edit');

  const boardManual = Object.assign({}, ctx, {
    manualWrites: [{ path: 'C:/worktrees/board2/src/o.js', at: NOW - 500 }],
  });
  const boardEvent = core.attributeEvent(change('C:/worktrees/board2', 'src/o.js'), boardManual);
  assert.equal(boardEvent.origin, 'manual');
  assert.equal(boardEvent.boardTaskId, 'bt2');

  const stale = Object.assign({}, ctx, {
    manualWrites: [{ path: 'C:/worktrees/a/src/a.js', at: NOW - 60000 }],
  });
  assert.equal(core.attributeEvent(change('C:/worktrees/a', 'src/a.js'), stale).origin, 'agent');
  assert.equal(core.originLabel(core.attributeEvent(change('C:/repo', 'a.js'), ctx)), 'Unknown origin');
  assert.equal(core.originLabel({ origin: 'agent', sessionName: 'Claude A' }), 'Claude A');
});

test('changed files are grouped per task and keep the newest event per file', () => {
  const core = loadCore();
  const events = [
    { id: 'e1', rel: 'src/a.js', path: 'C:/w/a/src/a.js', at: 10, boardTaskId: 'bt1', collabTaskId: 'ct1', origin: 'agent' },
    { id: 'e2', rel: 'src/a.js', path: 'C:/w/a/src/a.js', at: 30, boardTaskId: 'bt1', collabTaskId: 'ct1', origin: 'agent' },
    { id: 'e3', rel: 'src/b.js', path: 'C:/w/a/src/b.js', at: 20, boardTaskId: 'bt1', collabTaskId: 'ct1', origin: 'manual' },
    { id: 'e4', rel: 'src/c.js', path: 'C:/w/b/src/c.js', at: 40, boardTaskId: 'bt2', collabTaskId: 'ct2', origin: 'unknown' },
  ];
  const board = core.filesForBoardTask(events, 'bt1');
  assert.deepEqual(plain(board.map((item) => item.id)), ['e2', 'e3']);
  const collab = core.filesForCollabTask(events, 'ct2');
  assert.deepEqual(plain(collab.map((item) => item.id)), ['e4']);
  assert.deepEqual(plain(core.filesForBoardTask(events, 'missing')), []);
});

test('selected diff lines produce line feedback prompts for the fix request', () => {
  const core = loadCore();
  const ops = [
    { type: 'same', text: 'one', oldLine: 1, newLine: 1 },
    { type: 'del', text: 'old', oldLine: 2, newLine: null },
    { type: 'add', text: 'new', oldLine: null, newLine: 2 },
    { type: 'add', text: 'second', oldLine: null, newLine: 3 },
    { type: 'same', text: 'end', oldLine: 3, newLine: 4 },
  ];
  const after = core.selectedRange(ops, new Set([2, 3]));
  assert.equal(after.startLine, 2);
  assert.equal(after.endLine, 3);
  assert.equal(after.side, 'after');
  assert.equal(after.lines, 'new\nsecond');

  const before = core.selectedRange(ops, [1]);
  assert.equal(before.side, 'before');
  assert.equal(before.startLine, 2);
  assert.equal(before.lines, 'old');
  assert.equal(core.selectedRange(ops, new Set([0])), null);

  const prompt = core.buildFixPrompt({
    rel: 'src/app.js',
    startLine: after.startLine,
    endLine: after.endLine,
    lines: after.lines,
    feedback: 'Keep the null check.',
  });
  assert.match(prompt, /Feedback on src\/app\.js \(lines 2\u20133\) from the user:/);
  assert.match(prompt, /```\nnew\nsecond\n```/);
  assert.match(prompt, /Keep the null check\./);
  assert.match(prompt, /Requested fix: change only the selected lines in src\/app\.js/);
  assert.match(prompt, /keep the rest of the file unchanged/);

  const defaulted = core.buildFixPrompt({ rel: 'a.js', startLine: 4, lines: 'x' });
  assert.match(defaulted, /\(line 4\)/);
  assert.match(defaulted, /Please review and fix the selected lines\./);
});
