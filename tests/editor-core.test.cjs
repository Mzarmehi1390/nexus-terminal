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
  assert.equal(core.relativeTo('/home/user/app', '/home/user/app/src/main.rs'), 'src/main.rs');
  assert.equal(core.relativeTo('/home/user/app', '/home/user/App/src/main.rs'), '/home/user/App/src/main.rs');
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

test('LSP language selection covers Rust and JavaScript/TypeScript', () => {
  const core = loadCore();
  assert.equal(core.lspLanguageForPath('src/main.rs'), 'rust');
  assert.equal(core.lspLanguageForPath('src/app.ts'), 'typescript');
  assert.equal(core.lspLanguageForPath('src/app.tsx'), 'typescript');
  assert.equal(core.lspLanguageForPath('src/app.mjs'), 'typescript');
  assert.equal(core.lspLanguageForPath('src/app.py'), null);
  assert.equal(core.lspLanguageIdForPath('src/main.rs'), 'rust');
  assert.equal(core.lspLanguageIdForPath('src/app.ts'), 'typescript');
  assert.equal(core.lspLanguageIdForPath('src/view.tsx'), 'typescriptreact');
  assert.equal(core.lspLanguageIdForPath('src/view.jsx'), 'javascriptreact');
  assert.equal(core.lspLanguageIdForPath('src/util.js'), 'javascript');
  assert.equal(core.lspServerName('rust'), 'rust-analyzer');
  assert.equal(core.lspServerName('typescript'), 'typescript-language-server');
});

test('LSP URIs and locations normalize to editor paths', () => {
  const core = loadCore();
  assert.equal(core.uriToPath('file:///C:/My%20Project/a%23b.rs'), 'C:/My Project/a#b.rs');
  assert.equal(core.uriToPath('file:///home/user/app.js'), '/home/user/app.js');
  assert.equal(core.uriToPath('file://server/share/a.rs'), '//server/share/a.rs');
  assert.equal(core.uriToPath('untitled:Untitled-1'), 'untitled:Untitled-1');
  const single = core.normalizeLocations({
    uri: 'file:///C:/proj/src/main.rs',
    range: { start: { line: 4, character: 2 }, end: { line: 4, character: 9 } },
  });
  assert.equal(single.length, 1);
  assert.equal(single[0].path, 'C:/proj/src/main.rs');
  assert.equal(single[0].line, 4);
  assert.equal(single[0].character, 2);
  const list = plain(core.normalizeLocations([
    { uri: 'file:///C:/proj/a.rs', range: { start: { line: 1, character: 0 } } },
    { uri: 'file:///C:/proj/a.rs', range: { start: { line: 1, character: 0 } } },
    { targetUri: 'file:///C:/proj/b.rs', targetSelectionRange: { start: { line: 7, character: 3 } }, targetRange: { start: { line: 7, character: 0 } } },
    { location: { uri: 'file:///C:/proj/c.rs', range: { start: { line: 2, character: 1 } } } },
  ]));
  assert.equal(list.length, 3);
  assert.equal(list[1].path, 'C:/proj/b.rs');
  assert.equal(list[1].line, 7);
  assert.equal(list[1].character, 3);
  assert.equal(list[2].path, 'C:/proj/c.rs');
});

test('LSP hover and completion payloads are sanitized and bounded', () => {
  const core = loadCore();
  const hover = core.normalizeHover({
    contents: {
      kind: 'markdown',
      value: '**fn** `main`\n```rust\nfn main() {}\n```\n<img src=x onerror=alert(1)>',
    },
  });
  assert.ok(hover);
  assert.match(hover.html, /<strong>fn<\/strong>/);
  assert.match(hover.html, /<pre class="lsp-code"[^>]*><code>fn main\(\) \{\}<\/code><\/pre>/);
  assert.ok(hover.html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!hover.html.includes('<img'));
  const plainHover = core.normalizeHover({
    contents: [{ language: 'rust', value: 'let x: i32' }, { kind: 'plaintext', value: 'docs' }],
  });
  assert.match(plainHover.html, /let x: i32/);
  assert.match(plainHover.html, /<pre class="lsp-plain">docs<\/pre>/);
  assert.equal(core.normalizeHover(null), null);

  const completions = plain(core.normalizeCompletions({
    isIncomplete: false,
    items: [
      { label: 'println', kind: 3, detail: 'macro', documentation: { kind: 'markdown', value: 'Print' }, sortText: 'b' },
      {
        label: 'print',
        kind: 3,
        sortText: 'a',
        insertTextFormat: 2,
        textEdit: {
          range: { start: { line: 2, character: 4 }, end: { line: 2, character: 9 } },
          newText: 'print(${1:value})',
        },
      },
      { label: 'print_docs', insertText: 'print_docs(${1:arg})' },
    ],
  }));
  assert.equal(completions.length, 3);
  assert.equal(completions[0].label, 'print');
  assert.equal(completions[0].insertText, 'print(value)');
  assert.equal(completions[0].edit.range.start.line, 2);
  assert.equal(completions[0].edit.newText, 'print(value)');
  assert.equal(completions[1].documentation, 'Print');
  assert.equal(completions[2].insertText, 'print_docs(arg)');
  assert.equal(core.snippetToText('${1:name}(${2|a,b|})$3'), 'name(a)');
  assert.equal(core.completionKindLabel(3), 'Function');
});

test('LSP diagnostics, workspace edits and text edit application', () => {
  const core = loadCore();
  const diagnostics = plain(core.normalizeDiagnostics({
    uri: 'file:///C:/proj/src/main.rs',
    diagnostics: [
      { range: { start: { line: 3, character: 4 }, end: { line: 3, character: 9 } }, message: 'mismatched types', severity: 1, source: 'rustc', code: 'E0308' },
      { range: { start: { line: 5, character: 0 }, end: { line: 5, character: 1 } }, message: 'unused' },
    ],
  }));
  assert.equal(diagnostics.path, 'C:/proj/src/main.rs');
  assert.equal(diagnostics.diagnostics.length, 2);
  assert.equal(diagnostics.diagnostics[0].line, 3);
  assert.equal(diagnostics.diagnostics[0].message, 'mismatched types');
  assert.equal(diagnostics.diagnostics[1].severity, 1);

  const fromChanges = plain(core.workspaceEdits({
    changes: {
      'file:///C:/proj/src/a.rs': [
        { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: 'new' },
      ],
    },
  }));
  assert.equal(fromChanges.length, 1);
  assert.equal(fromChanges[0].path, 'C:/proj/src/a.rs');
  const fromDocuments = plain(core.workspaceEdits({
    documentChanges: [
      {
        textDocument: { uri: 'file:///C:/proj/src/b.ts', version: 2 },
        edits: [
          { range: { start: { line: 1, character: 2 }, end: { line: 1, character: 5 } }, newText: 'bar' },
        ],
      },
      { kind: 'create', uri: 'file:///C:/proj/src/new.ts' },
    ],
  }));
  assert.equal(fromDocuments.length, 1);
  assert.equal(fromDocuments[0].path, 'C:/proj/src/b.ts');

  const crlf = 'const x = 1;\r\n你好 foo\r\n';
  const updated = core.applyTextEdits(crlf, [
    { range: { start: { line: 1, character: 3 }, end: { line: 1, character: 6 } }, newText: 'bar' },
  ]);
  assert.equal(updated, 'const x = 1;\r\n你好 bar\r\n');
  const multi = core.applyTextEdits('abc def ghi', [
    { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, newText: 'X' },
    { range: { start: { line: 0, character: 8 }, end: { line: 0, character: 11 } }, newText: 'Z' },
  ]);
  assert.equal(multi, 'X def Z');
});
