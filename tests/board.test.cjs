// Run with node --test tests/board.test.cjs. Exercise the real board handlers
// with an in-memory DOM and PTY boundary, without launching any installed CLI.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { webcrypto } = require('node:crypto');
const vm = require('node:vm');
const path = require('node:path');
const src = readFileSync(path.join(__dirname, '../ui/js/board.js'), 'utf8');
const planSrc = readFileSync(path.join(__dirname, '../ui/js/plan.js'), 'utf8');
const coreSrc = readFileSync(path.join(__dirname, '../ui/js/editor-core.js'), 'utf8');
const html = readFileSync(path.join(__dirname, '../ui/index.html'), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
async function settle() {
  for (let i = 0; i < 10; i++) await flush();
}

function walk(node, visit) {
  if (!node) return;
  visit(node);
  for (const child of node.children || []) walk(child, visit);
}

class Element extends EventTarget {
  constructor(tag, className, text) {
    super();
    Object.assign(this, { tag, className, textContent: text || '', children: [], value: '',
      dataset: {}, classList: { toggle() {} }, style: { setProperty() {} } });
  }
  append(...nodes) { this.children.push(...nodes); }
  appendChild(node) { this.append(node); }
  replaceChildren(...nodes) { this.children = nodes; }
  get lastElementChild() { return this.children.at(-1); }
  querySelector(tag) { return this.children.find(n => n.tag === tag); }
  control(cls) {
    if (this.className?.split(' ').includes(cls)) return this;
    return this.children.map(n => n.control(cls)).find(Boolean);
  }
  trigger(type) { this.dispatchEvent(new Event(type)); }
  close() { this.open = false; this.trigger('close'); }
  showModal() { this.open = true; }
  focus() {}
  select() {}
  scrollIntoView() {}
  setAttribute() {}
  removeAttribute() {}
}

function launch(storage, git = false, extra = {}) {
  const nodes = new Map();
  const $ = selector => {
    if (selector.startsWith('#')) assert.ok(html.includes(`id="${selector.slice(1).split(' ')[0]}"`), selector);
    if (!nodes.has(selector)) nodes.set(selector, new Element('div'));
    return nodes.get(selector);
  };
  const $$ = (selector, root) => {
    const out = [];
    walk(root, node => {
      if (selector === 'input[data-command]' && node.tag === 'input' && node.dataset.command) out.push(node);
    });
    return out;
  };
  const sessions = [];
  const deliveries = [];
  const window = new EventTarget();
  window.confirm = () => true;
  const N = window.Nexus = {
    util: { $, $$, h: (...args) => new Element(...args), icon: () => new Element('svg'),
      iconButton: () => new Element('button'), ago: () => 'now' },
    config: { NEEDS_INPUT: /\?$/ },
    store: { boardSessions: sessions },
    detected: [{ name: 'Agent', command: 'agent', id: 'agent' }],
    view: { render: () => N.board.show() },
    bridge: { async invoke(cmd, args) {
      if (cmd === 'project_inspect') return { path: args.folder, is_git: git, git_root: git ? 'C:/repo' : null };
      if (cmd === 'project_files') return ['src/a.js', 'src/b.js', 'src/c.js'];
      if (cmd === 'planner_prepare_file') return args.root + '/.nexus-terminal/plans/' + args.id + '.json';
      if (cmd === 'planner_cleanup_file') return null;
      if (cmd === 'file_read') {
        if (!extra.planText) throw new Error('missing plan file');
        return { content: typeof extra.planText === 'function' ? extra.planText(args) : extra.planText };
      }
      assert.equal(cmd, 'git_worktree_ensure');
      assert.equal(args.repo, 'C:/repo/src');
      return 'C:/trees/' + args.name + '/src';
    } },
    agents: { state: s => s.exact },
    sessions: {
      async create(spec, name, callbacks) {
        const session = { spec, name, callbacks, exact: 'idle', pane: new Element('div') };
        if (extra.failTask && spec.name === extra.failTask) {
          session.startError = 'boom';
          session.exited = true;
        }
        sessions.push(session);
        return session;
      },
      close(s) { const i = sessions.indexOf(s); if (i >= 0) sessions.splice(i, 1); },
      async deliver(s, text) { deliveries.push([s.name, text]); },
      fit() {},
    },
  };
  const localStorage = { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) };
  vm.runInNewContext(planSrc, { window });
  vm.runInNewContext(coreSrc, { window });
  vm.runInNewContext(src, { window, localStorage, crypto: webcrypto, setTimeout, requestAnimationFrame: f => f() });
  N.board.show();
  const card = i => $('#task-list').children[i];
  const tasks = () => JSON.parse(storage.get('nexus.boards.v1')).boards[storage.get('nexus.project.v1')].tasks;
  async function open(folder) {
    $('#project-change').trigger('click');
    $('#project-path-input').value = folder;
    $('#project-form').trigger('submit');
    await flush();
  }
  function add(title) {
    $('#add-task').trigger('click');
    $('#task-title').value = title;
    $('#task-acceptance').value = 'Works offline';
    $('#task-assignee').value = 'agent';
    $('#task-form').trigger('submit');
  }
  async function click(i, cls) { card(i).control(cls).trigger('click'); await settle(); }
  return { $, open, add, click, tasks, sessions, deliveries, tick: N.board.tick, board: N.board };
}

test('shared writer, live input, explicit approval and restart without dispatch', async () => {
  const storage = new Map();
  const b = launch(storage);
  await b.open('C:/plain');
  b.$('#board-goal').value = 'هدف';
  b.$('#board-goal').trigger('input');
  b.add('First'); b.add('Second');
  await b.click(0, 'task-run');
  await b.click(1, 'task-run');
  assert.equal(b.sessions.length, 1);
  assert.equal(b.sessions[0].spec.cwd, 'C:/plain');
  assert.match(b.deliveries[0][1], /هدف[\s\S]*First[\s\S]*Works offline/);
  b.tick();
  assert.deepEqual(b.tasks().map(t => t.status), ['running', 'queued']);
  const first = b.sessions[0];
  first.callbacks.onOutput('Continue?');
  first.exact = 'input'; b.tick();
  assert.equal(b.tasks()[0].status, 'waiting_input');
  first.exited = true; first.callbacks.onExit(0);
  await flush();
  assert.deepEqual(b.tasks().map(t => t.status), ['review', 'running']);
  await b.click(0, 'task-close');
  b.$('#review-dialog').close();
  assert.equal(b.tasks()[0].status, 'review');
  await b.click(0, 'task-close');
  b.$('#review-dialog').returnValue = 'approve';
  b.$('#review-dialog').close();
  const restored = launch(storage);
  assert.deepEqual(restored.tasks().map(t => t.status), ['done', 'interrupted']);
  assert.equal(restored.sessions.length, 0);
  await restored.open('C:/another');
  assert.equal(restored.tasks().length, 0);
});

test('parallel tasks use different Git folders; retry preserves its own folder', async () => {
  const b = launch(new Map(), true);
  await b.open('C:/repo/src');
  b.add('A'); b.add('B');
  await b.click(0, 'task-run'); await b.click(1, 'task-run');
  const [a, other] = b.sessions;
  assert.notEqual(a.spec.cwd, other.spec.cwd);
  assert.equal(a.spec.strict_cwd, true);
  await b.click(0, 'task-stop');
  assert.equal(b.tasks()[0].status, 'stopped');
  await b.click(0, 'task-run');
  a.callbacks.onExit(0);
  assert.equal(b.sessions[1].spec.cwd, a.spec.cwd);
  assert.equal(b.tasks()[0].status, 'running');
});

async function generatePlan(b, text) {
  b.$('#plan-open').trigger('click');
  b.$('#plan-goal').value = b.$('#board-goal').value || 'Build feature';
  b.$('#plan-constraints').value = 'Keep it small';
  b.$('#plan-generate').trigger('click');
  await settle();
}

test('plan stays a draft, edits are kept, and dependents wait for approval of the root', async () => {
  const planText = JSON.stringify({
    summary: 'A plan',
    subtasks: [
      { id: 'a', title: 'First', acceptance: 'works', relatedFiles: ['src/a.js'], suggestedAgent: 'agent' },
      { id: 'b', title: 'Second', acceptance: 'works too', relatedFiles: ['src/b.js'], suggestedAgent: 'agent', dependsOn: ['a'] },
    ],
  });
  const b = launch(new Map(), false, { planText });
  await b.open('C:/plan');
  b.$('#board-goal').value = 'Build feature';
  b.$('#board-goal').trigger('input');
  await generatePlan(b);
  assert.equal(b.$('#plan-draft').hidden, false);
  assert.equal(b.tasks().length, 0, 'no task is created before approval');
  const cards = b.$('#plan-draft-list').children;
  assert.equal(cards.length, 2);
  const titleInput = cards[0].children[1].children[1];
  titleInput.value = 'Edited first';
  titleInput.trigger('input');
  assert.equal(b.$('#plan-approve').disabled, false);
  b.$('#plan-approve').trigger('click');
  await settle();
  let tasks = b.tasks();
  assert.equal(tasks.length, 2);
  assert.equal(tasks[0].title, 'Edited first');
  assert.deepEqual(tasks[1].deps, [tasks[0].id]);
  assert.deepEqual(tasks[0].relatedFiles, ['src/a.js']);
  assert.equal(tasks[0].status, 'running');
  assert.equal(tasks[1].status, 'queued');
  assert.equal(b.sessions.length, 1);
  assert.match(b.deliveries.at(-1)[1], /Edited first/);
  const first = b.sessions[0];
  first.exited = true;
  first.callbacks.onExit(0);
  await settle();
  tasks = b.tasks();
  assert.equal(tasks[0].status, 'review');
  assert.equal(tasks[1].status, 'queued', 'process exit alone does not release a dependent');
  await b.click(0, 'task-close');
  b.$('#review-dialog').returnValue = 'approve';
  b.$('#review-dialog').close();
  await settle();
  tasks = b.tasks();
  assert.equal(tasks[0].status, 'done');
  assert.equal(tasks[1].status, 'running');
  assert.equal(b.sessions.length, 1);
  assert.equal(b.sessions[0].spec.name, 'Second');
  assert.match(b.deliveries.at(-1)[1], /Prerequisite tasks already completed:[\s\S]*Edited first/);
});

test('a failed task blocks only its dependent chain while independent work continues', async () => {
  const planText = JSON.stringify({
    subtasks: [
      { id: 'a', title: 'A', suggestedAgent: 'agent' },
      { id: 'd', title: 'D', suggestedAgent: 'agent' },
      { id: 'b', title: 'B', suggestedAgent: 'agent', dependsOn: ['a'] },
    ],
  });
  const b = launch(new Map(), false, { planText, failTask: 'A' });
  await b.open('C:/cascade');
  await generatePlan(b);
  b.$('#plan-approve').trigger('click');
  await settle();
  const tasks = b.tasks();
  const byTitle = Object.fromEntries(tasks.map(task => [task.title, task]));
  assert.equal(byTitle.A.status, 'failed');
  assert.equal(byTitle.B.status, 'blocked');
  assert.match(byTitle.B.error, /dependency "A" failed/);
  assert.equal(byTitle.D.status, 'running');
  assert.equal(b.sessions.length, 1);
  assert.equal(b.sessions[0].spec.name, 'D');
});

test('approval respects the global limit and per-agent capacity', async () => {
  const planText = JSON.stringify({
    subtasks: [
      { id: 'a', title: 'A', suggestedAgent: 'agent' },
      { id: 'b', title: 'B', suggestedAgent: 'agent' },
      { id: 'c', title: 'C', suggestedAgent: 'agent' },
    ],
  });
  const b = launch(new Map(), true, { planText });
  await b.open('C:/repo/src');
  b.$('#limits-open').trigger('click');
  b.$('#limits-max').value = '3';
  const rows = b.$('#limits-agents').children;
  assert.equal(rows.length, 1);
  const capInput = rows[0].children[1];
  capInput.value = '1';
  b.$('#limits-form').trigger('submit');
  await settle();
  await generatePlan(b);
  b.$('#plan-approve').trigger('click');
  await settle();
  let tasks = b.tasks();
  assert.deepEqual(tasks.map(task => task.status), ['running', 'queued', 'queued']);
  assert.equal(b.sessions.length, 1);
  await b.click(0, 'task-stop');
  tasks = b.tasks();
  assert.deepEqual(tasks.map(task => task.status), ['stopped', 'running', 'queued']);
  assert.equal(b.sessions.length, 1);
  assert.equal(b.sessions[0].spec.name, 'B');
});

test('editor references attach to a new task or an existing task', async () => {
  const b = launch(new Map());
  await b.open('C:/plain');
  const ref = {
    file: 'C:/plain/src/main.js',
    rel: 'src/main.js',
    startLine: 3,
    endLine: 4,
    text: 'const a = 1;\nconsole.log(a);',
  };
  assert.equal(b.board.activeProject().path, 'C:/plain');
  assert.equal(b.board.openTaskFromEditor(ref), true);
  b.$('#task-title').value = 'From editor';
  b.$('#task-form').trigger('submit');
  await settle();
  let tasks = b.tasks();
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].title, 'From editor');
  assert.deepEqual(tasks[0].relatedFiles, ['src/main.js']);
  assert.match(tasks[0].desc, /Editor reference: src\/main\.js \(lines 3–4\)[\s\S]*console\.log\(a\);/);

  const second = {
    file: 'C:/plain/src/other.js',
    rel: 'src/other.js',
    startLine: 9,
    endLine: 9,
    text: 'return 1;',
  };
  assert.equal(b.board.attachToTask(tasks[0].id, second), true);
  b.$('#task-form').trigger('submit');
  await settle();
  tasks = b.tasks();
  assert.deepEqual(tasks[0].relatedFiles, ['src/main.js', 'src/other.js']);
  assert.match(tasks[0].desc, /console\.log\(a\);[\s\S]*return 1;/);

  assert.equal(b.board.attachToTask(tasks[0].id, second), true);
  b.$('#task-form').trigger('submit');
  await settle();
  tasks = b.tasks();
  assert.deepEqual(tasks[0].relatedFiles, ['src/main.js', 'src/other.js']);
  const targets = b.board.attachTargets();
  assert.equal(targets.length, 1);
  assert.equal(targets[0].title, 'From editor');
  assert.equal(targets[0].selected, true);
});
