const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const coreSrc = readFileSync(path.join(__dirname, '../ui/js/collab-core.js'), 'utf8');
const collabSrc = readFileSync(path.join(__dirname, '../ui/js/collab.js'), 'utf8');

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function launch() {
  const storage = new Map();
  const sent = [];
  const sessions = [
    { id: 's1', name: 'Claude Code 1', checked: true, sent: 0 },
    { id: 's2', name: 'Codex 1', checked: false, sent: 0 },
  ];
  const window = {
    Nexus: {},
    addEventListener() {},
  };
  const localStorage = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
  };
  const N = window.Nexus;
  N.bridge = {
    async invoke(cmd, args) {
      if (cmd === 'git_diff') return 'diff --git a/src/app.js b/src/app.js\n';
      return null;
    },
  };
  N.store = { sessions };
  N.sessions = {
    send(session, text) {
      if (!session || session.exited) return false;
      sent.push({ id: session.id, name: session.name, text });
      session.sent += 1;
      return true;
    },
    find(id) {
      return sessions.find((session) => session.id === id) || null;
    },
  };
  const setTimeoutImmediate = (fn) => {
    fn();
    return 0;
  };
  vm.runInNewContext(coreSrc, { window });
  vm.runInNewContext(collabSrc, {
    window,
    localStorage,
    setTimeout: setTimeoutImmediate,
    clearTimeout() {},
  });
  return { N, sessions, sent, storage };
}

test('input states create decision inbox items and reply routes to the exact session', () => {
  const { N, sessions, sent } = launch();
  const collab = N.collab;
  const claude = sessions[0];
  collab.onState(claude, 'input', 'idle');
  const items = collab.getData().inbox;
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'decision');
  assert.equal(items[0].sessionId, 's1');
  assert.equal(items[0].sessionName, 'Claude Code 1');
  assert.ok(claude.lastEvent && claude.lastEvent.kind === 'input');

  collab.replyInbox(items[0].id, 'Yes, continue');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].id, 's1');
  assert.equal(sent[0].text, 'Yes, continue');
  assert.equal(items[0].resolved, true);
  assert.equal(items[0].response, 'Yes, continue');

  // A persisted item whose old id is gone still routes by exact unique name.
  const old = collab.addInboxItem({
    kind: 'decision',
    sessionId: 'old-id',
    sessionName: 'Codex 1',
    message: 'Allow edits?',
  });
  collab.replyInbox(old.id, 'Allow once');
  assert.equal(sent.length, 2);
  assert.equal(sent[1].id, 's2');
});

test('working state resolves a decision answered in the terminal and errors are collected', () => {
  const { N, sessions } = launch();
  const collab = N.collab;
  const claude = sessions[0];
  collab.onState(claude, 'input', 'idle');
  const decision = collab.getData().inbox[0];
  collab.onState(claude, 'working', 'input');
  assert.equal(decision.resolved, true);
  assert.equal(decision.source, 'terminal');

  collab.onOutput(claude, 'normal line\nfatal: build failed hard\n');
  let errors = collab.inboxList({ kind: 'error', status: 'open', agent: 'Claude Code 1' });
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /fatal: build failed/);
  collab.onOutput(claude, 'fatal: build failed hard\n');
  errors = collab.inboxList({ kind: 'error', status: 'open', agent: 'Claude Code 1' });
  assert.equal(errors.length, 1, 'same error line does not duplicate the open item');

  const broken = { id: 's3', name: 'Broken', startError: 'Command not found', exited: true };
  sessions.push(broken);
  collab.onState(broken, 'exited', 'idle');
  const startErrors = collab.inboxList({ kind: 'error', status: 'open', agent: 'Broken' });
  assert.equal(startErrors.length, 1);
  assert.equal(startErrors[0].message, 'Command not found');
});

test('task threads track messages, files and handoff to the next agent', async () => {
  const { N, sessions, sent } = launch();
  const collab = N.collab;
  const claude = sessions[0];
  const codex = sessions[1];
  const task = collab.createTask({
    title: 'Fix login',
    desc: 'Only auth files.',
    assigneeId: claude.id,
    assigneeName: claude.name,
    files: ['src/login.js'],
  });
  assert.ok(task);
  assert.equal(collab.getData().activeTaskId, task.id);
  assert.equal(collab.activeTaskFor(claude).id, task.id);
  assert.equal(collab.activeTaskFor(codex), null);

  collab.addMessage(task.id, { kind: 'user', text: 'Please start on this', mentions: [claude.name] });
  assert.equal(collab.activeTaskFor(claude).messages.length, 1);

  const result = await collab.handoffTask(task.id, {
    agentId: codex.id,
    agentName: codex.name,
    summary: 'Login endpoint fixed; UI test is pending.',
    files: ['src/login.js', 'tests/login.test.js'],
  });
  assert.equal(result.to, 'Codex 1');
  assert.match(result.prompt, /Summary of work so far:\nLogin endpoint fixed; UI test is pending\./);
  assert.match(result.prompt, /- tests\/login\.test\.js/);
  assert.match(result.prompt, /taking over this task from Claude Code 1/);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].id, 's2');
  assert.equal(task.assigneeName, 'Codex 1');
  assert.equal(task.assigneeId, 's2');
  assert.equal(task.status, 'in_progress');
  assert.equal(task.summary, 'Login endpoint fixed; UI test is pending.');
  assert.deepEqual(plain(task.files), ['src/login.js', 'tests/login.test.js']);
  const handoff = task.messages[task.messages.length - 1];
  assert.equal(handoff.kind, 'handoff');
  assert.equal(handoff.fromAgent, 'Claude Code 1');
  assert.equal(handoff.toAgent, 'Codex 1');
  assert.match(codex.lastEvent.text, /Received handoff for "Fix login"/);
  assert.match(claude.lastEvent.text, /Handed off "Fix login" to Codex 1/);
});

test('agent profiles persist and changed worktree files can be collected', async () => {
  const { N, sessions, storage } = launch();
  const collab = N.collab;
  sessions[0].cwd = 'C:/repo-worktrees/agent1';
  collab.saveProfile(sessions[0], {
    role: 'Reviewer',
    scope: 'src/auth and tests',
    currentTask: 'Review login',
  });
  const profile = collab.profileFor(sessions[0]);
  assert.equal(profile.role, 'Reviewer');
  assert.equal(profile.scope, 'src/auth and tests');
  const saved = JSON.parse(storage.get('nexus.room.v1'));
  assert.equal(saved.profiles['agent:claude code 1'].role, 'Reviewer');
  const files = await collab.collectChangedFiles(sessions[0]);
  assert.deepEqual(plain(files), ['src/app.js']);
});
