const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const src = readFileSync(path.join(__dirname, '../ui/js/collab-core.js'), 'utf8');

function loadCore() {
  const window = { Nexus: {} };
  vm.runInNewContext(src, { window });
  return window.Nexus.collabCore;
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

const agents = [
  { id: 'a1', name: 'Claude Code 1', checked: true },
  { id: 'a2', name: 'Claude', checked: true },
  { id: 'b1', name: 'Codex 1', checked: false },
  { id: 'c1', name: 'Tester', checked: true, exited: true },
];

test('mentions match multiple agents and prefer the longest name', () => {
  const core = loadCore();
  const matches = core.parseMentions('@Claude Code 1 please check with @Codex 1 and @Claude', agents);
  assert.equal(matches.length, 3);
  assert.equal(matches[0].name, 'Claude Code 1');
  assert.equal(matches[1].name, 'Codex 1');
  assert.equal(matches[2].name, 'Claude');
  const quoted = core.parseMentions('Ask @"Claude Code 1" and @[Codex 1]', agents);
  assert.equal(quoted.length, 2);
  assert.equal(quoted[0].name, 'Claude Code 1');
  assert.equal(quoted[1].name, 'Codex 1');
  const unique = core.uniqueMentionedSessions(
    core.parseMentions('@Codex 1 and @Codex 1 again', agents),
  );
  assert.equal(unique.length, 1);
  assert.equal(unique[0].id, 'b1');
  assert.deepEqual(plain(core.parseMentions('email me at a@Claude', agents)), []);
});

test('mention completion replaces the typed query and keeps surrounding text', () => {
  const core = loadCore();
  const text = 'Please ask @Cla today';
  const caret = text.indexOf(' today');
  const trailing = core.trailingMention(text, caret, agents);
  assert.ok(trailing);
  assert.equal(trailing.start, text.indexOf('@'));
  assert.equal(trailing.sessions[0].name, 'Claude Code 1');
  const applied = core.applyMention(text, caret, 'Claude Code 1');
  assert.equal(applied.text, 'Please ask @Claude Code 1 today');
  assert.equal(applied.caret, 'Please ask @Claude Code 1 '.length);
});

test('group messages only go to selected live agents even when mentioning others', () => {
  const core = loadCore();
  const text = '@Codex 1 please sync with @Claude';
  const group = core.resolveRecipients({ mode: 'group', sessions: agents, text });
  assert.deepEqual(plain(group.map((s) => s.id)), ['a1', 'a2']);
  const direct = core.resolveRecipients({ mode: 'direct', sessions: agents, text, directId: 'b1' });
  assert.deepEqual(plain(direct.map((s) => s.id)), ['b1']);
  const exited = core.resolveRecipients({ mode: 'direct', sessions: agents, text, directId: 'c1' });
  assert.equal(exited.length, 0);
});

test('thread replies go to all mentioned live agents, otherwise the assignee', () => {
  const core = loadCore();
  const task = { assigneeId: 'a1', assigneeName: 'Claude Code 1' };
  const mentioned = core.resolveRecipients({
    mode: 'thread',
    sessions: agents,
    text: 'Both @Claude Code 1 and @Codex 1 please review',
    task,
  });
  assert.deepEqual(plain(mentioned.map((s) => s.id)), ['a1', 'b1']);
  const fallback = core.resolveRecipients({ mode: 'thread', sessions: agents, text: 'Status?', task });
  assert.deepEqual(plain(fallback.map((s) => s.id)), ['a1']);
  const exitedMention = core.resolveRecipients({
    mode: 'thread',
    sessions: agents,
    text: '@Tester please check',
    task,
  });
  assert.equal(exitedMention.length, 0);
  const noAssignee = core.resolveRecipients({ mode: 'thread', sessions: agents, text: 'Hello' });
  assert.equal(noAssignee.length, 0);
});

test('agents get sensible default profiles and exact or estimated status labels', () => {
  const core = loadCore();
  const claude = core.defaultProfile({ name: 'Claude Code 1', profile: 'claude' });
  assert.equal(claude.role, 'AI coding agent');
  assert.equal(claude.scope, 'Unassigned');
  const shell = core.defaultProfile({ name: 'PowerShell 1', profile: 'powershell' });
  assert.equal(shell.role, 'Shell');
  for (const profile of ['terminal', 'bash', 'zsh']) {
    assert.equal(core.defaultProfile({ name: profile + ' 1', profile }).role, 'Shell');
  }
  const worktree = core.defaultProfile({ name: 'fix-auth', profile: { command: 'codex' }, cwd: 'C:/repo-worktrees/fix-auth' });
  assert.equal(worktree.role, 'Worktree agent');
  assert.equal(worktree.scope, 'fix-auth');
  assert.equal(core.statusBasis({ exact: 'working' }), 'exact');
  assert.equal(core.statusBasis({ exited: true }), 'exact');
  assert.equal(core.statusBasis({ prev: 'working', exact: null }), 'estimated');
  const normalized = core.normalizeProfile({ role: '  Reviewer ', scope: '', currentTask: ' Check PR ' }, claude);
  assert.deepEqual(plain(normalized), { role: 'Reviewer', scope: 'Unassigned', currentTask: 'Check PR' });
});

test('inbox filters by kind, status and agent and counts open items', () => {
  const core = loadCore();
  const items = [
    { id: '1', kind: 'decision', sessionName: 'Claude Code 1', sessionId: 'a1', resolved: false, at: 1, message: 'Allow?' },
    { id: '2', kind: 'error', sessionName: 'Claude Code 1', sessionId: 'a1', resolved: false, at: 2, message: 'failed' },
    { id: '3', kind: 'error', sessionName: 'Codex 1', sessionId: 'b1', resolved: true, at: 3, message: 'boom' },
  ];
  assert.equal(core.openInboxCount(items), 2);
  assert.deepEqual(plain(core.filterInbox(items, { kind: 'all', status: 'open', agent: 'all' }).map((i) => i.id)), ['1', '2']);
  assert.deepEqual(plain(core.filterInbox(items, { kind: 'decision', status: 'all', agent: 'all' }).map((i) => i.id)), ['1']);
  assert.deepEqual(plain(core.filterInbox(items, { kind: 'error', status: 'open', agent: 'Claude Code 1' }).map((i) => i.id)), ['2']);
  assert.deepEqual(plain(core.filterInbox(items, { kind: 'all', status: 'resolved', agent: 'all' }).map((i) => i.id)), ['3']);
  assert.equal(core.filterInbox(items, { kind: 'all', status: 'all', agent: 'nobody' }).length, 0);
});

test('task normalization, handoff prompts and file parsing are bounded and complete', () => {
  const core = loadCore();
  const task = core.makeTask({
    title: '  Fix login  ',
    desc: 'Only the auth flow.',
    status: 'in_progress',
    assigneeId: 'a1',
    assigneeName: 'Claude Code 1',
    files: ['src/auth.js', 'src/auth.js', ' tests/login.js '],
    messages: [
      { kind: 'user', text: 'Start please', mentions: ['Claude Code 1'] },
      { kind: 'handoff', summary: 'Auth fixed', files: ['src/auth.js'], fromAgent: 'Claude', toAgent: 'Codex 1' },
      { kind: 'bogus', text: '' },
    ],
  });
  assert.equal(task.title, 'Fix login');
  assert.equal(task.status, 'in_progress');
  assert.deepEqual(plain(task.files), ['src/auth.js', 'tests/login.js']);
  assert.equal(task.messages.length, 2);
  assert.equal(task.messages[1].kind, 'handoff');
  assert.equal(task.messages[1].summary, 'Auth fixed');

  const prompt = core.buildHandoffPrompt(task, {
    summary: 'Login API fixed; UI still needs a test.',
    files: ['src/auth.js', 'tests/login.test.js'],
    fromName: 'Claude Code 1',
  });
  assert.match(prompt, /Handoff for task: Fix login/);
  assert.match(prompt, /taking over this task from Claude Code 1/);
  assert.match(prompt, /Summary of work so far:\nLogin API fixed; UI still needs a test\./);
  assert.match(prompt, /- src\/auth\.js/);
  assert.match(prompt, /- tests\/login\.test\.js/);
  assert.match(prompt, /Only the auth flow\./);

  assert.deepEqual(plain(core.parseFilesText('a.js, b.js\nc.js\n\n a.js ')), ['a.js', 'b.js', 'c.js']);
});

test('room data normalization drops invalid records and caps storage', () => {
  const core = loadCore();
  const data = core.normalizeRoomData({
    profiles: {
      'agent:claude code 1': { role: 'Backend', scope: 'API', currentTask: '' },
      broken: null,
    },
    tasks: [
      { id: 't1', title: 'Valid', status: 'weird', messages: [{ kind: 'user', text: 'hi' }] },
      { id: 't2', title: '   ' },
    ],
    inbox: [
      { id: 'i1', kind: 'decision', sessionName: 'Claude Code 1', message: 'Choose one?' },
      { id: 'i2', kind: 'error', message: '' },
    ],
    activeTaskId: 'missing',
  });
  assert.equal(data.tasks.length, 1);
  assert.equal(data.tasks[0].status, 'open');
  assert.equal(data.inbox.length, 1);
  assert.equal(data.inbox[0].kind, 'decision');
  assert.deepEqual(plain(data.profiles['agent:claude code 1']), { role: 'Backend', scope: 'API', currentTask: '' });
  assert.equal(data.activeTaskId, '');
});

test('error lines and changed files are extracted from agent output and git patches', () => {
  const core = loadCore();
  assert.equal(core.detectErrorLine('all done\nerror[E0308]: mismatched types\nmore'), 'error[E0308]: mismatched types');
  assert.equal(core.detectErrorLine('Build failed because of missing module'), 'Build failed because of missing module');
  assert.equal(core.detectErrorLine('0 errors, 0 warnings\nworking on tests'), '');
  const patch = [
    'diff --git a/src/a.ts b/src/a.ts',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1 +1 @@',
    '-old',
    '+new',
    'diff --git a/src/new file.ts b/src/new file.ts',
    '--- /dev/null',
    '+++ b/src/new file.ts',
  ].join('\n');
  assert.deepEqual(plain(core.filesFromGitDiff(patch)), ['src/a.ts', 'src/new file.ts']);
});
