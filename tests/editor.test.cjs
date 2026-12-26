// Fast static checks for the editor interface: parse every UI script, verify
// every ID and local asset it reaches exists, and make sure the vendored
// CodeMirror files are all present in the repository.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, existsSync, readdirSync } = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ui = path.join(__dirname, '../ui');
const html = readFileSync(path.join(ui, 'index.html'), 'utf8');
const coreSrc = readFileSync(path.join(ui, 'js/core.js'), 'utf8');
const editorSrc = readFileSync(path.join(ui, 'js/editor.js'), 'utf8');

test('interface scripts parse as valid JavaScript', () => {
  const files = [
    'core.js', 'resource-core.js', 'resources.js', 'sessions.js', 'agents.js', 'collab-core.js', 'collab.js',
    'changes-core.js', 'changes.js', 'run-core.js', 'runs.js', 'review-core.js',
    'room.js', 'runner.js', 'reviewer.js', 'rtl-core.js', 'rtl.js',
    'editor-core.js', 'lsp.js', 'editor.js', 'view.js', 'app.js', 'keys.js', 'board.js', 'plan.js',
  ];
  for (const name of files) {
    const source = readFileSync(path.join(ui, 'js', name), 'utf8');
    assert.doesNotThrow(() => new vm.Script(source, { filename: name }), name + ' should parse');
  }
});

test('every local script and stylesheet referenced by index.html exists', () => {
  const refs = [];
  const re = /(?:src|href)="([^"]+)"/g;
  let match;
  while ((match = re.exec(html))) {
    const value = match[1];
    if (/^(https?:|data:|#|mailto:)/.test(value)) continue;
    refs.push(value);
  }
  assert.ok(refs.length > 10);
  for (const ref of refs) {
    assert.ok(existsSync(path.join(ui, ref)), 'missing asset: ' + ref);
  }
  assert.ok(existsSync(path.join(ui, 'js/editor.js')));
  assert.ok(existsSync(path.join(ui, 'js/editor-core.js')));
  assert.ok(existsSync(path.join(ui, 'editor.css')));
  assert.ok(existsSync(path.join(ui, 'room.css')));
  assert.ok(existsSync(path.join(ui, 'runner.css')));
  assert.ok(existsSync(path.join(ui, 'reviewer.css')));
  assert.ok(existsSync(path.join(ui, 'resources.css')));
});

test('index.html has unique IDs and every editor ID selector exists', () => {
  const ids = new Set();
  const idRe = /\bid="([^"]+)"/g;
  let match;
  while ((match = idRe.exec(html))) {
    assert.ok(!ids.has(match[1]), 'duplicate id: ' + match[1]);
    ids.add(match[1]);
  }
  for (const file of ['editor.js', 'view.js', 'room.js', 'collab.js', 'changes.js', 'runner.js', 'reviewer.js', 'resources.js', 'app.js']) {
    const source = readFileSync(path.join(ui, 'js', file), 'utf8');
    const selRe = /\$\('#([A-Za-z0-9_-]+)'\)/g;
    while ((match = selRe.exec(source))) {
      assert.ok(ids.has(match[1]), file + ' references missing #' + match[1]);
    }
  }
  assert.ok(ids.has('editor'));
  assert.ok(ids.has('conflict-dialog'));
  assert.ok(ids.has('attach-dialog'));
  assert.ok(ids.has('edit-quick'));
  assert.ok(ids.has('task-files'));
  assert.ok(ids.has('edit-bottom-pane'));
  assert.ok(ids.has('edit-hover'));
  assert.ok(ids.has('edit-complete'));
  assert.ok(ids.has('edit-context'));
  assert.ok(ids.has('edit-status-lsp'));
  assert.ok(ids.has('rename-dialog'));
  assert.ok(ids.has('room-collab'));
  assert.ok(ids.has('collab-messages'));
  assert.ok(ids.has('collab-inbox-list'));
  assert.ok(ids.has('handoff-dialog'));
  assert.ok(ids.has('room-task-dialog'));
  assert.ok(ids.has('agent-profile-dialog'));
  assert.ok(ids.has('edit-changes'));
  assert.ok(ids.has('edit-changes-pane'));
  assert.ok(ids.has('edit-changes-list'));
  assert.ok(ids.has('edit-changes-follow'));
  assert.ok(ids.has('edit-change-view'));
  assert.ok(ids.has('edit-change-diff'));
  assert.ok(ids.has('edit-change-file'));
  assert.ok(ids.has('edit-change-kind'));
  assert.ok(ids.has('edit-change-origin'));
  assert.ok(ids.has('edit-change-task'));
  assert.ok(ids.has('edit-change-selection'));
  assert.ok(ids.has('edit-change-message'));
  assert.ok(ids.has('edit-change-target'));
  assert.ok(ids.has('edit-change-send'));
  assert.ok(ids.has('edit-change-error'));
  assert.ok(ids.has('edit-change-close'));
  assert.ok(ids.has('edit-changes-close'));
  assert.ok(ids.has('runner'));
  assert.ok(ids.has('seg-run'));
  assert.ok(ids.has('go-run'));
  assert.ok(ids.has('run-task'));
  assert.ok(ids.has('run-cwd'));
  assert.ok(ids.has('run-cmd-run'));
  assert.ok(ids.has('run-cmd-build'));
  assert.ok(ids.has('run-cmd-test'));
  assert.ok(ids.has('run-start-run'));
  assert.ok(ids.has('run-debug-start'));
  assert.ok(ids.has('run-bp-file'));
  assert.ok(ids.has('run-bp-line'));
  assert.ok(ids.has('run-bp-add'));
  assert.ok(ids.has('run-debug-variables'));
  assert.ok(ids.has('runner-report'));
  assert.ok(ids.has('runner-errors'));
  assert.ok(ids.has('runner-output'));
  assert.ok(ids.has('runner-open-service'));
  assert.ok(ids.has('runner-error-target'));
  assert.ok(ids.has('runner-error-send'));
  assert.ok(ids.has('reviewer'));
  assert.ok(ids.has('seg-review'));
  assert.ok(ids.has('go-review'));
  assert.ok(ids.has('rev-target'));
  assert.ok(ids.has('rev-info'));
  assert.ok(ids.has('rev-tests'));
  assert.ok(ids.has('rev-files'));
  assert.ok(ids.has('rev-preview'));
  assert.ok(ids.has('rev-merge'));
  assert.ok(ids.has('rev-feedback'));
  assert.ok(ids.has('rev-request-fix'));
  assert.ok(ids.has('rev-result'));
  assert.ok(ids.has('rev-stash-merge'));
  assert.ok(ids.has('rev-overwrite-merge'));
  assert.ok(ids.has('rev-remove'));
  assert.ok(ids.has('merge-confirm-dialog'));
  assert.ok(ids.has('merge-confirm-btn'));
  assert.ok(ids.has('merge-confirm-cancel'));
  assert.ok(ids.has('remove-worktree-dialog'));
  assert.ok(ids.has('remove-branch-check'));
  assert.ok(ids.has('remove-worktree-confirm'));
  assert.ok(ids.has('go-resources'));
  assert.ok(ids.has('project-resources'));
  assert.ok(ids.has('project-res-active'));
  assert.ok(ids.has('project-res-queue'));
  assert.ok(ids.has('project-res-cpu'));
  assert.ok(ids.has('project-res-mem'));
  assert.ok(ids.has('project-res-lowpower'));
  assert.ok(ids.has('project-res-open'));
  assert.ok(ids.has('resources-dialog'));
  assert.ok(ids.has('resources-close'));
  assert.ok(ids.has('resources-list'));
  assert.ok(ids.has('resources-global'));
  assert.ok(ids.has('resources-done'));
  assert.ok(ids.has('run-list'));
  assert.ok(ids.has('run-queue-count'));
});

test('icons used by the editor and markup exist in core.js', () => {
  const iconBlock = coreSrc.slice(coreSrc.indexOf('const ICONS = {'), coreSrc.indexOf('const SVG_NS'));
  const iconNames = new Set();
  const keyRe = /^\s{4}(?:'([^']+)'|([A-Za-z][A-Za-z0-9]*)):\s*'/gm;
  let match;
  while ((match = keyRe.exec(iconBlock))) {
    iconNames.add(match[1] || match[2]);
  }
  assert.ok(iconNames.has('search'));
  assert.ok(iconNames.has('replace'));
  assert.ok(iconNames.has('save-all'));
  const attrRe = /data-icon(?:-before)?="([^"]+)"/g;
  while ((match = attrRe.exec(html))) {
    assert.ok(iconNames.has(match[1]), 'missing icon for markup: ' + match[1]);
  }
  for (const file of ['editor.js', 'view.js', 'runner.js', 'reviewer.js']) {
    const source = readFileSync(path.join(ui, 'js', file), 'utf8');
    const callRe = /\bicon\('([^']+)'\)/g;
    while ((match = callRe.exec(source))) {
      assert.ok(iconNames.has(match[1]), file + ' uses missing icon: ' + match[1]);
    }
  }
});

test('vendored CodeMirror files cover the modes used by the editor', () => {
  const vendor = path.join(ui, 'vendor/codemirror');
  assert.ok(existsSync(path.join(vendor, 'codemirror.js')));
  assert.ok(existsSync(path.join(vendor, 'codemirror.css')));
  assert.ok(existsSync(path.join(vendor, 'addon/search/searchcursor.js')));
  assert.ok(existsSync(path.join(vendor, 'addon/fold/foldgutter.js')));
  for (const dir of readdirSync(vendor, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
  }
  const modeDirs = readdirSync(path.join(vendor, 'mode')).filter(name => name !== 'meta.js');
  assert.ok(modeDirs.length >= 15);
  const scriptRe = /<script src="vendor\/codemirror\/([^"]+)"/g;
  let match;
  let count = 0;
  while ((match = scriptRe.exec(html))) {
    count += 1;
    assert.ok(existsSync(path.join(vendor, match[1])), 'missing CodeMirror file: ' + match[1]);
  }
  assert.ok(count >= 20);
});
