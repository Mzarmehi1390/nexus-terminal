const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const src = readFileSync(path.join(__dirname, '../ui/js/resource-core.js'), 'utf8');

function loadCore() {
  const window = { Nexus: {} };
  vm.runInNewContext(src, { window });
  return window.Nexus.resourceCore;
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

test('resource readings are formatted for humans', () => {
  const core = loadCore();
  assert.equal(core.formatBytes(0), '0 MB');
  assert.equal(core.formatBytes(-10), '0 MB');
  assert.equal(core.formatBytes(1024), '1 KB');
  assert.equal(core.formatBytes(1024 * 1024), '1.0 MB');
  assert.equal(core.formatBytes(2.5 * 1024 * 1024 * 1024), '2.5 GB');
  assert.equal(core.formatCpu(0), '0%');
  assert.equal(core.formatCpu(-4), '0%');
  assert.equal(core.formatCpu(5.24), '5.2%');
  assert.equal(core.formatCpu(42.6), '43%');
});

test('settings and effective limits clamp and honor low-resource mode', () => {
  const core = loadCore();
  assert.deepEqual(plain(core.normalizeSettings(null)), { lowPower: false, maxRuns: 2 });
  assert.deepEqual(plain(core.normalizeSettings({ lowPower: 1, maxRuns: 99 })), { lowPower: true, maxRuns: 8 });
  assert.equal(core.normalizeSettings({ maxRuns: 0 }).maxRuns, 1);
  assert.equal(core.effectiveTaskLimit(4, { lowPower: false }), 4);
  assert.equal(core.effectiveTaskLimit(4, { lowPower: true }), 1);
  assert.equal(core.effectiveTaskLimit(99, {}), 8);
  assert.equal(core.effectiveTaskLimit(0, {}), 1);
  assert.equal(core.effectiveRunLimit({ maxRuns: 3 }), 3);
  assert.equal(core.effectiveRunLimit({ maxRuns: 3, lowPower: true }), 1);
});

test('project paths map to their project across folders and worktrees', () => {
  const core = loadCore();
  const projects = [
    {
      key: 'p1',
      path: 'C:\\repo',
      git_root: 'C:\\repo',
      tasks: [{ worktree: 'C:\\repo-worktrees\\nexus-task-1' }],
    },
    { key: 'p2', path: 'D:/other', git_root: 'D:/other', tasks: [] },
  ];
  assert.equal(core.normalizePath('C:\\repo\\src\\'), 'C:/repo/src');
  assert.equal(core.projectKeyForPath(projects, 'C:/repo'), 'p1');
  assert.equal(core.projectKeyForPath(projects, 'C:/repo/src/app.js'), 'p1');
  assert.equal(core.projectKeyForPath(projects, 'C:/repo-worktrees/nexus-task-1/src'), 'p1');
  assert.equal(core.projectKeyForPath(projects, 'C:/repo2'), '');
  assert.equal(core.projectKeyForPath(projects, 'D:/other/x'), 'p2');
  assert.equal(core.projectKeyForPath(projects, ''), '');
});

test('Linux paths compare case-sensitively while Windows paths do not', () => {
  const core = loadCore();
  const linux = [{ key: 'l1', path: '/home/user/Repo', git_root: '/home/user/Repo', tasks: [] }];
  assert.equal(core.projectKeyForPath(linux, '/home/user/Repo/src/a.js'), 'l1');
  assert.equal(core.projectKeyForPath(linux, '/home/user/repo/src/a.js'), '');
  assert.equal(core.projectKeyForPath(linux, '/home/user/Repo2/a.js'), '');
  assert.equal(core.comparablePath('C:\\Repo\\Src'), 'c:/repo/src');
  assert.equal(core.comparablePath('/home/User/Src'), '/home/User/Src');
});

test('usage is aggregated per project from measured process trees', () => {
  const core = loadCore();
  const projects = [
    { key: 'p1', path: 'C:/repo', git_root: 'C:/repo', tasks: [{ worktree: 'C:/repo-worktrees/t1' }] },
    { key: 'p2', path: 'D:/other', tasks: [] },
  ];
  const agg = plain(core.aggregateUsage(projects, [
    { cwd: 'C:/repo', processes: 3, cpu: 12.34, memory: 1000 },
    { cwd: 'C:/repo/src', processes: 2, cpu: 0.04, memory: 500 },
    { cwd: 'C:/repo-worktrees/t1', processes: 1, cpu: 4, memory: 250 },
    { cwd: 'D:/other', processes: 4, cpu: 1.5, memory: 800 },
    { cwd: 'E:/unmanaged', processes: 9, cpu: 99, memory: 9999 },
    null,
  ]));
  assert.deepEqual(agg.p1, { processes: 6, cpu: 16.4, memory: 1750, roots: 3 });
  assert.deepEqual(agg.p2, { processes: 4, cpu: 1.5, memory: 800, roots: 1 });
  assert.equal(Object.keys(agg).length, 2);
  assert.deepEqual(plain(core.aggregateUsage(projects, [])), {});
});

test('long output is trimmed by characters and lines while keeping the end', () => {
  const core = loadCore();
  assert.equal(core.limitOutput('a'.repeat(50) + '\n' + 'b'.repeat(50), 60, 100), 'b'.repeat(50));
  assert.equal(core.limitOutput('one\ntwo\nthree', 1000, 2), 'two\nthree');
  assert.equal(core.limitOutput('one\ntwo\nthree', 7, 10), 'three');
  assert.equal(core.limitOutput('abc', 0, 0), 'abc');
  assert.equal(core.limitOutput('', 10, 2), '');
  assert.deepEqual(plain(core.outputLines('')), []);
  assert.deepEqual(plain(core.outputLines('a\r\nb\n')), ['a', 'b']);
  const many = Array.from({ length: 5005 }, (_, i) => 'line ' + (i + 1)).join('\n');
  const lines = core.outputLines(many);
  assert.equal(lines.length, 5000);
  assert.equal(lines[0], 'line 6');
  assert.equal(lines[4999], 'line 5005');
});

test('virtual windows cover the visible rows plus overscan', () => {
  const core = loadCore();
  assert.deepEqual(plain(core.virtualWindow(0, 0, 18, 200, 4)), { start: 0, end: 0, top: 0, height: 0 });
  const top = plain(core.virtualWindow(1000, 0, 18, 180, 2));
  assert.equal(top.start, 0);
  assert.equal(top.end, 12);
  assert.equal(top.top, 0);
  assert.equal(top.height, 18000);
  const middle = plain(core.virtualWindow(1000, 1800, 18, 180, 2));
  assert.equal(middle.start, 98);
  assert.equal(middle.end, 112);
  assert.equal(middle.top, 1764);
  const past = plain(core.virtualWindow(5, 100000, 18, 180, 6));
  assert.equal(past.start, 5);
  assert.equal(past.end, 5);
  assert.equal(past.height, 90);
});
