const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const src = readFileSync(path.join(__dirname, '../ui/js/editor-core.js'), 'utf8');
function loadCore() {
  const window = { Nexus: {} };
  vm.runInNewContext(src, { window });
  return window.Nexus.editorCore;
}

// Values built inside the VM have that context's prototypes, which strict deep
// equality treats as different from the host's arrays and objects.
function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

test('language detection maps common file types and leaves unknown text plain', () => {
  const core = loadCore();
  assert.equal(core.mimeForPath('src/app.ts'), 'text/typescript');
  assert.equal(core.languageName('src/app.ts'), 'TypeScript');
  assert.equal(core.mimeForPath('src/main.rs'), 'text/rust');
  assert.equal(core.languageName('src/main.rs'), 'Rust');
  assert.equal(core.mimeForPath('README.md'), 'text/x-markdown');
  assert.equal(core.mimeForPath('Dockerfile'), 'text/x-dockerfile');
  assert.equal(core.mimeForPath('.bashrc'), 'text/x-sh');
  assert.equal(core.mimeForPath('notes.unknown'), 'text/plain');
  assert.equal(core.languageName('notes.unknown'), 'Plain text');
  assert.equal(core.fenceLang('src/app.js'), 'js');
  assert.equal(core.fenceLang('notes.txt'), '');
});

test('direction keeps code left-to-right and Persian prose right-to-left', () => {
  const core = loadCore();
  const persian = 'این یک متن فارسی برای آزمایش جهت نوشتار است.';
  assert.equal(core.autoDirection('src/app.js', 'const x = 1; // ' + persian), 'ltr');
  assert.equal(core.autoDirection('notes.txt', persian), 'rtl');
  assert.equal(core.autoDirection('README.md', '# Title\n\n' + persian + '\n' + persian), 'rtl');
  assert.equal(core.autoDirection('README.md', '# Title\n\nEnglish paragraph only.'), 'ltr');
  assert.equal(core.resolveDirection('auto', 'src/app.js', persian), 'ltr');
  assert.equal(core.resolveDirection('rtl', 'src/app.js', 'const x = 1;'), 'rtl');
  assert.equal(core.normalizeDirectionPref('weird'), 'auto');
});

test('path helpers normalize separators and relative paths', () => {
  const core = loadCore();
  assert.equal(core.baseName('C:\\Projects\\app\\src\\main.rs'), 'main.rs');
  assert.equal(core.joinPath('C:\\Projects\\app', 'src/main.rs'), 'C:\\Projects\\app\\src\\main.rs');
  assert.equal(core.joinPath('/home/user/app/', 'src/main.rs'), '/home/user/app/src/main.rs');
  assert.equal(core.relativeTo('C:\\Projects\\app', 'C:\\Projects\\app\\src\\a.js'), 'src/a.js');
  assert.equal(core.pathKey('C:\\Projects\\App\\Src\\A.js'), core.pathKey('c:/projects/app/src/a.js'));
  assert.equal(core.pathKey('/home/User/A.js') === core.pathKey('/home/user/a.js'), false);
});

test('quick open filters and ranks by file name before path', () => {
  const core = loadCore();
  const files = [
    'src/components/Button.tsx',
    'src/utils/button-helpers.js',
    'README.md',
    'tests/ui.test.cjs',
  ];
  const found = core.quickFilter(files, 'butt', 5);
  assert.equal(found[0], 'src/components/Button.tsx');
  assert.ok(found.includes('src/utils/button-helpers.js'));
  assert.ok(!found.includes('README.md'));
  assert.deepEqual(plain(core.quickFilter(files, 'zzz', 5)), []);
  assert.deepEqual(plain(core.quickFilter(files, '', 2)), plain(files.slice(0, 2)));
});

test('line diff reports unchanged, added and removed lines with line numbers', () => {
  const core = loadCore();
  const ops = core.diffLines('one\ntwo\nthree\nfour\n', 'one\nTWO\nthree\nfour\nfive\n');
  const types = ops.map((op) => op.type);
  assert.ok(types.includes('del'));
  assert.ok(types.includes('add'));
  assert.ok(types.includes('same'));
  const del = ops.find((op) => op.type === 'del');
  assert.equal(del.text, 'two');
  assert.equal(del.oldLine, 2);
  const add = ops.find((op) => op.type === 'add' && op.text === 'TWO');
  assert.equal(add.newLine, 2);
  const addedTail = ops.find((op) => op.type === 'add' && op.text === 'five');
  assert.equal(addedTail.newLine, 5);
  const sameFour = ops.find((op) => op.type === 'same' && op.text === 'four');
  assert.equal(sameFour.oldLine, 4);
  assert.equal(sameFour.newLine, 4);
  assert.deepEqual(plain(core.diffLines('same\n', 'same\n')), [{ type: 'same', text: 'same', oldLine: 1, newLine: 1 }]);
  assert.deepEqual(plain(core.diffLines('', '')), []);
});

test('task references include path, line range, snippet and respect the description limit', () => {
  const core = loadCore();
  const ref = {
    file: 'C:\\proj\\src\\app.js',
    rel: 'src/app.js',
    startLine: 12,
    endLine: 14,
    text: 'const x = 1;\nconst y = 2;\n// سلام',
  };
  const snippet = core.taskReference(ref);
  assert.match(snippet, /Editor reference: src\/app\.js \(lines 12–14\)/);
  assert.match(snippet, /```js/);
  assert.match(snippet, /const x = 1;/);
  assert.match(snippet, /سلام/);

  const appended = core.appendTaskReference('Fix the bug', ref, 4000);
  assert.ok(appended.startsWith('Fix the bug\n\nEditor reference:'));
  assert.ok(appended.length <= 4000);

  const hugeRef = { ...ref, text: 'x'.repeat(9000) };
  const capped = core.appendTaskReference('Existing notes', hugeRef, 4000);
  assert.ok(capped.length <= 4000);
  assert.ok(capped.startsWith('Existing notes\n\n'));
  const onlyCapped = core.taskReference(hugeRef, 4000);
  assert.ok(onlyCapped.length <= 4000);
  assert.match(onlyCapped, /Editor reference: src\/app\.js/);
});
