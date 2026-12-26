const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const coreSrc = readFileSync(path.join(__dirname, '../ui/js/rtl-core.js'), 'utf8');
const rtlSrc = readFileSync(path.join(__dirname, '../ui/js/rtl.js'), 'utf8');

function loadCore() {
  const window = { Nexus: {} };
  vm.runInNewContext(coreSrc, { window });
  return window.Nexus.rtlCore;
}

function cps(str) {
  return Array.from(str).map((ch) => ch.codePointAt(0));
}

// Applies the terminal output our transformer returns (raw text, CUP and SGR)
// to a plain character grid so the test checks what the user actually sees.
function createView(rows, cols) {
  const grid = Array.from({ length: rows }, () => new Array(cols).fill(' '));
  let row = 0;
  let col = 0;

  function feed(out) {
    let i = 0;
    while (i < out.length) {
      const ch = out[i];
      if (ch === '\x1b') {
        let j = i + 1;
        if (out[j] === '[') {
          j++;
          while (j < out.length && out[j] < '@') j++;
          const final = out[j] || '';
          if (final === 'H' || final === 'f') {
            const body = out.slice(i + 2, j);
            const parts = body.split(';').map((p) => parseInt(p, 10) || 1);
            row = Math.max(0, Math.min(rows - 1, (parts[0] || 1) - 1));
            col = Math.max(0, Math.min(cols - 1, (parts[1] || 1) - 1));
          }
          i = Math.min(out.length, j + 1);
        } else {
          i = Math.min(out.length, i + 2);
        }
        continue;
      }
      if (ch === '\r') { col = 0; i++; continue; }
      if (ch === '\n') { row = Math.min(rows - 1, row + 1); i++; continue; }
      if (ch === '\b') { col = Math.max(0, col - 1); i++; continue; }
      if (ch === '\t') { col = Math.min(cols - 1, (Math.floor(col / 8) + 1) * 8); i++; continue; }
      if (ch < ' ') { i++; continue; }
      const cp = out.codePointAt(i);
      const glyph = String.fromCodePoint(cp);
      i += glyph.length;
      grid[row][col] = glyph;
      if (col + 1 < cols) col++;
      else { col = 0; row = Math.min(rows - 1, row + 1); }
    }
  }

  return {
    feed,
    cells(r, from, len) { return grid[r].slice(from, from + len).join(''); },
    rowText(r) { return grid[r].join('').replace(/\s+$/, ''); },
    cursor() { return { row, col }; },
  };
}

test('interface scripts parse as valid JavaScript', () => {
  assert.doesNotThrow(() => new vm.Script(coreSrc, { filename: 'rtl-core.js' }));
  assert.doesNotThrow(() => new vm.Script(rtlSrc, { filename: 'rtl.js' }));
});

test('shaping keeps one cell per letter and joins Persian forms in visual order', () => {
  const core = loadCore();
  const visual = core.textToVisual('سلام');
  assert.equal(Array.from(visual).length, Array.from('سلام').length);
  assert.deepEqual(cps(visual), [0xFEE1, 0xFE8E, 0xFEE0, 0xFEB3]);
});

test('copied shaped text maps back to the logical Persian phrase', () => {
  const core = loadCore();
  const phrase = 'سلام دنیا';
  const visual = core.textToVisual(phrase);
  assert.equal(core.copyToLogical(visual), phrase);
  const zwnj = 'می\u200cروم';
  const shaped = core.textToVisual(zwnj);
  assert.equal(Array.from(shaped).length, Array.from(zwnj).length);
  assert.equal(core.copyToLogical(shaped), zwnj);
});

test('typing Persian letter by letter updates the joined word live', () => {
  const core = loadCore();
  const screen = core.createScreen(24, 80);
  const view = createView(24, 80);
  const word = 'سلام';
  let typed = '';
  for (const ch of word) {
    typed += ch;
    view.feed(core.transformChunk(screen, ch, true));
    const len = Array.from(typed).length;
    assert.equal(view.cells(0, 0, len), core.textToVisual(typed));
    assert.equal(view.cursor().col, len);
  }
  assert.equal(view.rowText(0), core.textToVisual(word));
});

test('typing after a shell prompt keeps the prompt and joins live', () => {
  const core = loadCore();
  const screen = core.createScreen(24, 80);
  const view = createView(24, 80);
  view.feed(core.transformChunk(screen, 'PS> ', true));
  let typed = '';
  for (const ch of 'سلام') {
    typed += ch;
    view.feed(core.transformChunk(screen, ch, true));
    const len = Array.from(typed).length;
    assert.equal(view.cells(0, 0, 4), 'PS> ');
    assert.equal(view.cells(0, 4, len), core.textToVisual(typed));
    assert.equal(view.cursor().col, 4 + len);
  }
});

test('backspace removes the last letter and rejoins the rest', () => {
  const core = loadCore();
  const screen = core.createScreen(24, 80);
  const view = createView(24, 80);
  view.feed(core.transformChunk(screen, 'سلام', true));
  view.feed(core.transformChunk(screen, '\b \b', true));
  assert.equal(view.cells(0, 0, 3), core.textToVisual('سلا'));
  assert.equal(view.cursor().col, 3);
  view.feed(core.transformChunk(screen, 'ی', true));
  assert.equal(view.cells(0, 0, 4), core.textToVisual('سلای'));
  assert.equal(view.cursor().col, 4);
});

test('TUI cell-by-cell draws with cursor moves join and reorder live', () => {
  const core = loadCore();
  const screen = core.createScreen(24, 80);
  const view = createView(24, 80);
  view.feed(core.transformChunk(screen, '\x1b[5;10H' + 'س', true));
  view.feed(core.transformChunk(screen, '\x1b[5;11H' + 'ل', true));
  assert.equal(view.cells(4, 9, 2), core.textToVisual('سل'));
  assert.equal(view.cursor().row, 4);
  assert.equal(view.cursor().col, 11);
});

test('plain Latin output is untouched and turning shaping on reshapes the screen', () => {
  const core = loadCore();
  const latin = core.createScreen(24, 80);
  assert.equal(core.transformChunk(latin, 'hello', true), 'hello');

  const screen = core.createScreen(24, 80);
  const view = createView(24, 80);
  view.feed(core.transformChunk(screen, 'سلام', false));
  assert.equal(view.rowText(0), 'سلام');
  view.feed(core.renderAll(screen));
  assert.equal(view.rowText(0), core.textToVisual('سلام'));
});
