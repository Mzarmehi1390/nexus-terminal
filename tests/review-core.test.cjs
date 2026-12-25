const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const src = readFileSync(path.join(__dirname, '../ui/js/review-core.js'), 'utf8');

function loadCore() {
  const window = { Nexus: {} };
  vm.runInNewContext(src, { window });
  return window.Nexus.reviewCore;
}

test('file statuses, patch rows and path overlap follow the review rules', () => {
  const core = loadCore();
  assert.equal(core.statusLabel('added'), 'New file');
  assert.equal(core.statusLabel('deleted'), 'Deleted');
  assert.equal(core.statusLabel('modified'), 'Modified');
  assert.equal(core.statusGlyph('added'), '+');
  assert.equal(core.statusGlyph('deleted'), '\u2212');
  const rows = core.parsePatch([
    'diff --git a/src/app.js b/src/app.js',
    '--- a/src/app.js',
    '+++ b/src/app.js',
    '@@ -1 +1 @@',
    '-old line',
    '+new line',
    ' same line',
  ].join('\n'));
  assert.deepEqual(JSON.parse(JSON.stringify(rows.map((row) => row.type))),
    ['meta', 'meta', 'meta', 'hunk', 'del', 'add', 'same']);
  assert.equal(rows[4].text, '-old line');
  assert.equal(rows[5].text, '+new line');
  assert.equal(core.parsePatch('-a\n-b\n-c', 2).length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(core.parsePatch(''))), []);
  assert.equal(core.pathsOverlap('src/app.js', 'src/app.js'), true);
  assert.equal(core.pathsOverlap('src/', 'src/app.js'), true);
  assert.equal(core.pathsOverlap('src/a.js', 'src/b.js'), false);
  assert.equal(core.pathsOverlap('C:\\repo\\src\\a.js', 'src/a.js'), false);
  assert.deepEqual(JSON.parse(JSON.stringify(core.overlapLocalChanges(['src/app.js', 'README.md'], ['src/app.js', 'docs/a.md']))), ['src/app.js']);
  assert.deepEqual(JSON.parse(JSON.stringify(core.overlapLocalChanges(['src'], ['src/app.js', 'src/deep/b.js', 'other.txt']))), ['src/app.js', 'src/deep/b.js']);
});

test('merge confirmation and default commit messages name the branch and files', () => {
  const core = loadCore();
  const message = core.defaultMergeMessage({ taskTitle: 'Fix login', branch: 'nexus/task-1', target: 'main' });
  assert.equal(message, 'Merge Fix login (nexus/task-1) into main');
  assert.equal(core.defaultMergeMessage({ branch: 'nexus/a', target: 'main' }), 'Merge nexus/a into main');
  const summary = core.confirmSummary({
    branch: 'nexus/task-1',
    target: 'main',
    files: ['src/a.js', 'src/new.js'],
  });
  assert.match(summary, /Merge 2 selected files from nexus\/task-1 into main\?/);
  assert.match(summary, /- src\/a\.js/);
  assert.match(summary, /- src\/new\.js/);
  const overwrite = core.confirmSummary({
    mode: 'overwrite',
    branch: 'nexus/task-1',
    target: 'main',
    files: ['src/a.js'],
    conflicts: ['src/a.js'],
  });
  assert.match(overwrite, /will replace them/);
  assert.match(overwrite, /- src\/a\.js/);
});

test('review fix requests include selected files, conflicts, local changes and feedback', () => {
  const core = loadCore();
  const prompt = core.buildReviewPrompt({
    taskTitle: 'Fix login',
    branch: 'nexus/task-1',
    target: 'main',
    files: ['src/app.js', 'src/new.js'],
    conflicts: ['src/app.js'],
    localChanges: ['README.md'],
    feedback: 'Keep the old API.',
  });
  assert.match(prompt, /Please fix the worktree result before it is merged into main:/);
  assert.match(prompt, /Task: Fix login/);
  assert.match(prompt, /Worktree branch: nexus\/task-1/);
  assert.match(prompt, /Changed files:\n- src\/app\.js\n- src\/new\.js/);
  assert.match(prompt, /Files also changed on main:\n- src\/app\.js/);
  assert.match(prompt, /Local changes on main:\n- README\.md/);
  assert.match(prompt, /Keep the old API\./);
  assert.match(prompt, /Keep the changes in this worktree/);
  const fallback = core.buildReviewPrompt({ branch: 'nexus/a', target: 'main' });
  assert.match(fallback, /Please review these changes and fix any problems\./);
  assert.doesNotMatch(fallback, /Changed files:/);
});
