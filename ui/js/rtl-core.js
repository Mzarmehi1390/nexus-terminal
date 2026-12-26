(() => {
  'use strict';

  // Pure Persian/Arabic shaping, bidi reordering and a lightweight terminal
  // screen model. The interface keeps one screen per session and feeds every
  // output chunk through transformChunk(); when Persian text is written into a
  // terminal cell grid, the affected rows are laid out again in visual order
  // and overlaid with correct joining, even when the program writes one
  // character at a time (a shell echoing a key or a TUI repainting one cell).

  const N = window.Nexus;

  // ------------------------------------------------------------------
  // Character classes
  // ------------------------------------------------------------------

  const RTL_RE = /[\u0590-\u05FF\u0600-\u065F\u066E-\u06D3\u06D5-\u06EF\u06FA-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFBFF\uFE70-\uFEFC]/;
  const LTR_RE = /[0-9A-Za-z\u00C0-\u024F\u0370-\u04FF\u0660-\u0669\u06F0-\u06F9\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF]/;
  const DIGIT_RE = /^[0-9\u0660-\u0669\u06F0-\u06F9]$/;
  const LATIN_RE = /^[A-Za-z\u00C0-\u024F\u0370-\u04FF]$/;

  function isMark(cp) {
    return (cp >= 0x64B && cp <= 0x65F) || cp === 0x670 || (cp >= 0x6D6 && cp <= 0x6ED);
  }

  // ------------------------------------------------------------------
  // Arabic shaping (Unicode presentation forms, forms-B and the Persian block)
  // ------------------------------------------------------------------

  // base letter -> [type, isolated, final, initial, medial]
  // type d joins on both sides, r only to the previous letter, n never, t is the tatweel.
  const T = {
    0x621: ['n', 0xFE80],
    0x622: ['r', 0xFE81, 0xFE82],
    0x623: ['r', 0xFE83, 0xFE84],
    0x624: ['r', 0xFE85, 0xFE86],
    0x625: ['r', 0xFE87, 0xFE88],
    0x626: ['d', 0xFE89, 0xFE8A, 0xFE8B, 0xFE8C],
    0x627: ['r', 0xFE8D, 0xFE8E],
    0x628: ['d', 0xFE8F, 0xFE90, 0xFE91, 0xFE92],
    0x629: ['r', 0xFE93, 0xFE94],
    0x62A: ['d', 0xFE95, 0xFE96, 0xFE97, 0xFE98],
    0x62B: ['d', 0xFE99, 0xFE9A, 0xFE9B, 0xFE9C],
    0x62C: ['d', 0xFE9D, 0xFE9E, 0xFE9F, 0xFEA0],
    0x62D: ['d', 0xFEA1, 0xFEA2, 0xFEA3, 0xFEA4],
    0x62E: ['d', 0xFEA5, 0xFEA6, 0xFEA7, 0xFEA8],
    0x62F: ['r', 0xFEA9, 0xFEAA],
    0x630: ['r', 0xFEAB, 0xFEAC],
    0x631: ['r', 0xFEAD, 0xFEAE],
    0x632: ['r', 0xFEAF, 0xFEB0],
    0x633: ['d', 0xFEB1, 0xFEB2, 0xFEB3, 0xFEB4],
    0x634: ['d', 0xFEB5, 0xFEB6, 0xFEB7, 0xFEB8],
    0x635: ['d', 0xFEB9, 0xFEBA, 0xFEBB, 0xFEBC],
    0x636: ['d', 0xFEBD, 0xFEBE, 0xFEBF, 0xFEC0],
    0x637: ['d', 0xFEC1, 0xFEC2, 0xFEC3, 0xFEC4],
    0x638: ['d', 0xFEC5, 0xFEC6, 0xFEC7, 0xFEC8],
    0x639: ['d', 0xFEC9, 0xFECA, 0xFECB, 0xFECC],
    0x63A: ['d', 0xFECD, 0xFECE, 0xFECF, 0xFED0],
    0x640: ['t'],
    0x641: ['d', 0xFED1, 0xFED2, 0xFED3, 0xFED4],
    0x642: ['d', 0xFED5, 0xFED6, 0xFED7, 0xFED8],
    0x643: ['d', 0xFED9, 0xFEDA, 0xFEDB, 0xFEDC],
    0x644: ['d', 0xFEDD, 0xFEDE, 0xFEDF, 0xFEE0],
    0x645: ['d', 0xFEE1, 0xFEE2, 0xFEE3, 0xFEE4],
    0x646: ['d', 0xFEE5, 0xFEE6, 0xFEE7, 0xFEE8],
    0x647: ['d', 0xFEE9, 0xFEEA, 0xFEEB, 0xFEEC],
    0x648: ['r', 0xFEED, 0xFEEE],
    0x649: ['r', 0xFEEF, 0xFEF0],
    0x64A: ['d', 0xFEF1, 0xFEF2, 0xFEF3, 0xFEF4],
    0x679: ['d', 0xFB66, 0xFB67, 0xFB68, 0xFB69],
    0x67E: ['d', 0xFB56, 0xFB57, 0xFB58, 0xFB59],
    0x686: ['d', 0xFB7A, 0xFB7B, 0xFB7C, 0xFB7D],
    0x687: ['d', 0xFB7E, 0xFB7F, 0xFB80, 0xFB81],
    0x688: ['r', 0xFB88, 0xFB89],
    0x691: ['r', 0xFB8C, 0xFB8D],
    0x698: ['r', 0xFB8A, 0xFB8B],
    0x6A9: ['d', 0xFB8E, 0xFB8F, 0xFB90, 0xFB91],
    0x6AF: ['d', 0xFB92, 0xFB93, 0xFB94, 0xFB95],
    0x6BA: ['r', 0xFB9E, 0xFB9F],
    0x6BE: ['d', 0xFBA3, 0xFBA4, 0xFBA5, 0xFBA6],
    0x6C1: ['d', 0xFBA7, 0xFBA8, 0xFBA9, 0xFBAA],
    0x6CC: ['d', 0xFBFC, 0xFBFD, 0xFBFE, 0xFBFF],
    0x6D2: ['r', 0xFBAE, 0xFBAF],
    0x6D3: ['r', 0xFBB0, 0xFBB1],
  };

  // lam + alef ligatures are kept in the reverse map so text copied from an
  // older session or another terminal copies back to two letters.
  const LIG = {
    0x622: [0xFEF5, 0xFEF6],
    0x623: [0xFEF7, 0xFEF8],
    0x625: [0xFEF9, 0xFEFA],
    0x627: [0xFEFB, 0xFEFC],
  };

  const UN = new Map();
  for (const [key, forms] of Object.entries(T)) {
    const base = Number(key);
    for (let k = 1; k < forms.length; k++) {
      if (forms[k]) UN.set(forms[k], base);
    }
  }
  const LIG_UN = new Map();
  for (const [alef, forms] of Object.entries(LIG)) {
    for (const form of forms) {
      LIG_UN.set(form, '\u0644' + String.fromCodePoint(Number(alef)));
    }
  }

  function joinable(cp) {
    const f = T[cp];
    return !!f && f[0] !== 'n';
  }

  function clusters(str) {
    const out = [];
    for (const ch of Array.from(str)) {
      const cp = ch.codePointAt(0);
      if (isMark(cp) && out.length) out[out.length - 1] += ch;
      else out.push(ch);
    }
    return out;
  }

  function reverseClusters(str) {
    return clusters(str).reverse().join('');
  }

  const RTL_CLASS = '\\u0590-\\u05FF\\u0600-\\u065F\\u066E-\\u06D3\\u06D5-\\u06EF\\u06FA-\\u06FF\\u0750-\\u077F\\u08A0-\\u08FF\\uFB50-\\uFBFF\\uFE70-\\uFEFC';
  const TOKEN_RE = new RegExp(
    '[' + RTL_CLASS + ']+' +
    '|[0-9\\u0660-\\u0669\\u06F0-\\u06F9]+(?:[.,:/\\-][0-9\\u0660-\\u0669\\u06F0-\\u06F9]+)*' +
    '|[A-Za-z\\u00C0-\\u024F\\u0370-\\u04FF]+' +
    '|[\\s\\S]',
    'gu'
  );

  function nextJoinCp(src, i) {
    while (i < src.length) {
      const cp = src[i].codePointAt(0);
      if (!isMark(cp)) return cp;
      i++;
    }
    return 0;
  }

  // Shapes one run of RTL text in logical order. Every letter maps to exactly
  // one presentation form, so the number of cells never changes.
  function shape(t) {
    const src = Array.from(t);
    let out = '';
    let prev = false;
    for (let i = 0; i < src.length; i++) {
      const cp = src[i].codePointAt(0);
      if (isMark(cp)) { out += src[i]; continue; }
      const f = T[cp];
      if (!f) { out += src[i]; prev = false; continue; }
      if (f[0] === 't') {
        out += src[i];
        prev = prev && joinable(nextJoinCp(src, i + 1));
        continue;
      }
      const nextCp = nextJoinCp(src, i + 1);
      const canNext = f[0] === 'd' && joinable(nextCp);
      if (f[0] === 'n') out += String.fromCodePoint(f[1]);
      else if (f[0] === 'r') out += String.fromCodePoint(f[prev ? 2 : 1]);
      else if (prev && canNext) out += String.fromCodePoint(f[4]);
      else if (prev) out += String.fromCodePoint(f[2]);
      else if (canNext) out += String.fromCodePoint(f[3]);
      else out += String.fromCodePoint(f[1]);
      prev = f[0] === 'd' && canNext;
    }
    return out;
  }

  // ------------------------------------------------------------------
  // Reordering a line (or a row of cells) into visual order
  // ------------------------------------------------------------------

  function toVisual(t) {
    const chars = Array.from(t);
    const dir = new Array(chars.length);
    let hasR = false;
    for (let i = 0; i < chars.length; i++) {
      const cp = chars[i].codePointAt(0);
      const ch = String.fromCodePoint(cp);
      dir[i] = RTL_RE.test(ch) ? 'R' : LTR_RE.test(ch) ? 'L' : 'N';
      if (dir[i] === 'R') hasR = true;
    }
    if (!hasR) return null;

    let firstStrong = null;
    let firstStrongAt = 0;
    for (let i = 0; i < dir.length; i++) {
      if (dir[i] !== 'N') { firstStrong = dir[i]; firstStrongAt = i; break; }
    }
    const base = firstStrong === 'R' && firstStrongAt === 0 ? 'R' : 'L';

    const eff = dir.slice();
    let last = 'L';
    for (let i = 0; i < eff.length; i++) {
      if (eff[i] !== 'N') { last = eff[i]; continue; }
      let next = base;
      for (let j = i + 1; j < eff.length; j++) {
        if (eff[j] !== 'N') { next = eff[j]; break; }
      }
      eff[i] = last === next ? last : base === 'R' ? 'N' : 'L';
    }

    const runs = [];
    for (let i = 0; i < chars.length; i++) {
      if (runs.length && runs[runs.length - 1].d === eff[i]) runs[runs.length - 1].t += chars[i];
      else runs.push({ d: eff[i], t: chars[i] });
    }
    if (base === 'R') {
      runs.reverse();
      for (const r of runs) {
        if (r.d === 'N') r.t = Array.from(r.t).reverse().join('');
      }
    }

    let out = '';
    for (const r of runs) {
      if (r.d !== 'R') { out += r.t; continue; }
      const tokens = r.t.match(TOKEN_RE) || Array.from(r.t);
      out += tokens
        .reverse()
        .map((tok) => (RTL_RE.test(tok) ? reverseClusters(shape(tok)) : tok))
        .join('');
    }
    return out;
  }

  function processText(t) {
    if (!RTL_RE.test(t)) return t;
    return t.split('\n').map((line) => (RTL_RE.test(line) ? (toVisual(line) ?? line) : line)).join('\n');
  }

  function unshape(text) {
    let out = '';
    for (const ch of Array.from(text)) {
      const cp = ch.codePointAt(0);
      if (UN.has(cp)) out += String.fromCodePoint(UN.get(cp));
      else if (LIG_UN.has(cp)) out += LIG_UN.get(cp);
      else out += ch;
    }
    return out;
  }

  function copyToLogical(text) {
    if (!RTL_RE.test(text)) return text;
    return text.split('\n').map((line) => {
      if (!RTL_RE.test(line)) return line;
      let rtl = 0;
      let ltr = 0;
      for (const ch of Array.from(line)) {
        if (RTL_RE.test(ch)) rtl++;
        else if (LTR_RE.test(ch)) ltr++;
      }
      const tokens = line.match(TOKEN_RE) || Array.from(line);
      const rtlDominant = rtl >= ltr && rtl > 0;
      const ordered = rtlDominant ? tokens.slice().reverse() : tokens;
      return ordered
        .map((tok) => {
          if (!RTL_RE.test(tok)) return tok;
          return unshape(reverseClusters(tok));
        })
        .join('');
    }).join('\n');
  }

  // ------------------------------------------------------------------
  // Cell-level layout (same rules, but each unit keeps its terminal cell)
  // ------------------------------------------------------------------

  function baseChar(ch) {
    for (const c of Array.from(ch || '')) return c;
    return '';
  }

  function unitDir(u) {
    const ch = baseChar(u.ch);
    if (!ch) return 'N';
    return RTL_RE.test(ch) ? 'R' : LTR_RE.test(ch) ? 'L' : 'N';
  }

  function tokenizeUnits(units) {
    const tokens = [];
    let i = 0;
    while (i < units.length) {
      const ch = baseChar(units[i].ch);
      let j = i + 1;
      if (RTL_RE.test(ch)) {
        while (j < units.length && RTL_RE.test(baseChar(units[j].ch))) j++;
      } else if (DIGIT_RE.test(ch)) {
        while (j < units.length) {
          const c = baseChar(units[j].ch);
          if (DIGIT_RE.test(c)) { j++; continue; }
          if (/^[.,:/\-]$/.test(c) && j + 1 < units.length && DIGIT_RE.test(baseChar(units[j + 1].ch))) {
            j += 2;
            continue;
          }
          break;
        }
      } else if (LATIN_RE.test(ch)) {
        while (j < units.length && LATIN_RE.test(baseChar(units[j].ch))) j++;
      }
      tokens.push(units.slice(i, j));
      i = j;
    }
    return tokens;
  }

  function tailBreaks(tail) {
    return typeof tail === 'string' && tail.indexOf('\u200c') !== -1;
  }

  function splitUnit(u) {
    const chars = Array.from(u.ch || '');
    if (!chars.length) return { cp: 0, tail: '' };
    const cp = chars[0].codePointAt(0);
    return { cp, tail: chars.slice(1).join('') };
  }

  function shapeUnits(units) {
    const n = units.length;
    const out = new Array(n);
    let prev = false;
    for (let i = 0; i < n; i++) {
      const u = units[i];
      const { cp, tail } = splitUnit(u);
      const f = T[cp];
      if (!f) {
        out[i] = u;
        prev = false;
        continue;
      }
      const breaks = tailBreaks(tail);
      if (f[0] === 't') {
        out[i] = u;
        const nextCp = i + 1 < n ? splitUnit(units[i + 1]).cp : 0;
        prev = prev && joinable(nextCp) && !breaks;
        continue;
      }
      let shaped;
      if (f[0] === 'n') {
        shaped = String.fromCodePoint(f[1]);
        prev = false;
      } else {
        const nextCp = i + 1 < n ? splitUnit(units[i + 1]).cp : 0;
        const canNext = f[0] === 'd' && joinable(nextCp) && !breaks;
        if (f[0] === 'r') shaped = String.fromCodePoint(f[prev ? 2 : 1]);
        else if (prev && canNext) shaped = String.fromCodePoint(f[4]);
        else if (prev) shaped = String.fromCodePoint(f[2]);
        else if (canNext) shaped = String.fromCodePoint(f[3]);
        else shaped = String.fromCodePoint(f[1]);
        prev = f[0] === 'd' && canNext;
      }
      out[i] = { ch: shaped + tail, style: u.style, width: u.width || 1 };
    }
    return out;
  }

  function layoutUnits(units) {
    const n = units.length;
    if (!n) return units;
    const dir = new Array(n);
    let hasR = false;
    for (let i = 0; i < n; i++) {
      dir[i] = unitDir(units[i]);
      if (dir[i] === 'R') hasR = true;
    }
    if (!hasR) return units.slice();

    let firstStrong = null;
    let firstStrongAt = 0;
    for (let i = 0; i < n; i++) {
      if (dir[i] !== 'N') { firstStrong = dir[i]; firstStrongAt = i; break; }
    }
    const base = firstStrong === 'R' && firstStrongAt === 0 ? 'R' : 'L';

    const eff = dir.slice();
    let last = 'L';
    for (let i = 0; i < n; i++) {
      if (eff[i] !== 'N') { last = eff[i]; continue; }
      let next = base;
      for (let j = i + 1; j < n; j++) {
        if (eff[j] !== 'N') { next = eff[j]; break; }
      }
      eff[i] = last === next ? last : base === 'R' ? 'N' : 'L';
    }

    const runs = [];
    for (let i = 0; i < n; i++) {
      if (runs.length && runs[runs.length - 1].d === eff[i]) runs[runs.length - 1].u.push(units[i]);
      else runs.push({ d: eff[i], u: [units[i]] });
    }
    if (base === 'R') {
      runs.reverse();
      for (const run of runs) {
        if (run.d === 'N') run.u.reverse();
      }
    }

    const out = [];
    for (const run of runs) {
      if (run.d !== 'R') {
        for (const u of run.u) out.push(u);
        continue;
      }
      const tokens = tokenizeUnits(run.u);
      tokens.reverse();
      for (const tok of tokens) {
        if (tok.some((u) => RTL_RE.test(baseChar(u.ch)))) {
          const shaped = shapeUnits(tok);
          shaped.reverse();
          for (const u of shaped) out.push(u);
        } else {
          for (const u of tok) out.push(u);
        }
      }
    }
    return out;
  }

  // ------------------------------------------------------------------
  // Character width and screen model
  // ------------------------------------------------------------------

  function charWidth(cp) {
    if (!cp) return 0;
    if (isMark(cp)) return 0;
    if (cp === 0x200b || cp === 0x200c || cp === 0x200d || cp === 0xfeff) return 0;
    if (cp >= 0xfe00 && cp <= 0xfe0f) return 0;
    if (cp === 0x00ad) return 1;
    if (
      (cp >= 0x1100 && cp <= 0x115f) ||
      cp === 0x2329 || cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe19) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1faff) ||
      (cp >= 0x20000 && cp <= 0x3fffd)
    ) return 2;
    return 1;
  }

  const DEC_GRAPHIC = {
    '`': '◆', a: '▒', b: '␉', c: '␌', d: '␍', e: '␊', f: '°', g: '±',
    h: '␤', i: '␋', j: '┘', k: '┐', l: '┌', m: '└', n: '┼', o: '⎺',
    p: '⎻', q: '─', r: '⎼', s: '⎽', t: '├', u: '┤', v: '┴', w: '┬',
    x: '│', y: '≤', z: '≥', '{': 'π', '|': '≠', '}': '£', '~': '·',
  };

  function newRow(cols) {
    return new Array(cols).fill(null);
  }

  function blankLines(rows, cols) {
    const lines = new Array(rows);
    for (let r = 0; r < rows; r++) lines[r] = newRow(cols);
    return lines;
  }

  function createScreen(rows, cols) {
    rows = Math.max(2, Math.min(300, Math.round(Number(rows) || 24)));
    cols = Math.max(20, Math.min(500, Math.round(Number(cols) || 80)));
    return {
      rows,
      cols,
      lines: blankLines(rows, cols),
      row: 0,
      col: 0,
      pendingWrap: false,
      style: '',
      scrollTop: 0,
      scrollBottom: rows - 1,
      saved: null,
      autowrap: true,
      origin: false,
      charset0: 'ascii',
      charset1: 'ascii',
      shiftOut: false,
      insertMode: false,
      newlineMode: false,
      dirty: new Set(),
      main: null,
      alt: false,
      pendingMarks: '',
    };
  }

  function resizeScreen(screen, rows, cols) {
    rows = Math.max(2, Math.min(300, Math.round(Number(rows) || screen.rows)));
    cols = Math.max(20, Math.min(500, Math.round(Number(cols) || screen.cols)));
    if (rows === screen.rows && cols === screen.cols) return screen;
    const old = screen.lines;
    const lines = blankLines(rows, cols);
    const copyRows = Math.min(rows, old.length);
    for (let r = 0; r < copyRows; r++) {
      const oldRow = old[r];
      const row = lines[r];
      const copyCols = Math.min(cols, oldRow.length);
      for (let c = 0; c < copyCols; c++) row[c] = oldRow[c];
    }
    screen.rows = rows;
    screen.cols = cols;
    screen.lines = lines;
    screen.row = Math.min(screen.row, rows - 1);
    screen.col = Math.min(screen.col, cols - 1);
    screen.scrollTop = 0;
    screen.scrollBottom = rows - 1;
    screen.pendingWrap = false;
    screen.dirty.clear();
    if (screen.main) screen.main = null;
    screen.alt = false;
    return screen;
  }

  function resetScreen(screen) {
    screen.lines = blankLines(screen.rows, screen.cols);
    screen.row = 0;
    screen.col = 0;
    screen.pendingWrap = false;
    screen.style = '';
    screen.scrollTop = 0;
    screen.scrollBottom = screen.rows - 1;
    screen.saved = null;
    screen.autowrap = true;
    screen.origin = false;
    screen.charset0 = 'ascii';
    screen.charset1 = 'ascii';
    screen.shiftOut = false;
    screen.insertMode = false;
    screen.newlineMode = false;
    screen.dirty.clear();
    screen.main = null;
    screen.alt = false;
    screen.pendingMarks = '';
  }

  function markDirty(screen, rowArr) {
    if (rowArr) screen.dirty.add(rowArr);
  }

  function clearCellAt(rowArr, c) {
    const cell = rowArr[c];
    if (!cell) return false;
    if (cell.cont) {
      if (c > 0 && rowArr[c - 1] && rowArr[c - 1].width === 2) rowArr[c - 1] = null;
    } else if (cell.width === 2 && c + 1 < rowArr.length && rowArr[c + 1] && rowArr[c + 1].cont) {
      rowArr[c + 1] = null;
    }
    rowArr[c] = null;
    return true;
  }

  function clearRowRange(screen, rowArr, from, to) {
    const a = Math.max(0, from);
    const b = Math.min(screen.cols - 1, to);
    if (a > b) return false;
    let changed = false;
    for (let c = a; c <= b; c++) {
      if (clearCellAt(rowArr, c)) changed = true;
    }
    if (changed) markDirty(screen, rowArr);
    return changed;
  }

  function clearWholeRow(screen, r) {
    const rowArr = screen.lines[r];
    if (!rowArr) return;
    for (let c = 0; c < screen.cols; c++) {
      if (rowArr[c]) { rowArr[c] = null; }
    }
    // A blank row holds no RTL, so it needs no visual overlay.
    screen.dirty.delete(rowArr);
  }

  function scrollUp(screen, top, bottom, n) {
    const height = bottom - top + 1;
    if (height <= 0) return;
    const count = Math.max(0, Math.min(n, height));
    for (let k = 0; k < count; k++) {
      const removed = screen.lines.splice(top, 1)[0];
      if (removed) screen.dirty.delete(removed);
      screen.lines.splice(bottom, 0, newRow(screen.cols));
    }
  }

  function scrollDown(screen, top, bottom, n) {
    const height = bottom - top + 1;
    if (height <= 0) return;
    const count = Math.max(0, Math.min(n, height));
    for (let k = 0; k < count; k++) {
      const removed = screen.lines.splice(bottom, 1)[0];
      if (removed) screen.dirty.delete(removed);
      screen.lines.splice(top, 0, newRow(screen.cols));
    }
  }

  function lineFeed(screen) {
    if (screen.row === screen.scrollBottom) {
      scrollUp(screen, screen.scrollTop, screen.scrollBottom, 1);
    } else if (screen.row < screen.rows - 1) {
      screen.row += 1;
    }
    screen.pendingWrap = false;
  }

  function reverseIndex(screen) {
    if (screen.row === screen.scrollTop) {
      scrollDown(screen, screen.scrollTop, screen.scrollBottom, 1);
    } else if (screen.row > 0) {
      screen.row -= 1;
    }
    screen.pendingWrap = false;
  }

  function appendZeroWidth(screen, ch) {
    const rowArr = screen.lines[screen.row];
    let c = screen.pendingWrap ? screen.col : screen.col - 1;
    while (c >= 0 && rowArr[c] && rowArr[c].cont) c--;
    if (c >= 0 && rowArr[c]) {
      rowArr[c].ch += ch;
      markDirty(screen, rowArr);
    } else {
      screen.pendingMarks += ch;
    }
  }

  function writeChar(screen, cp, ch, styleOverride) {
    const w = charWidth(cp);
    if (w === 0) {
      appendZeroWidth(screen, ch);
      return;
    }
    const text = screen.pendingMarks ? screen.pendingMarks + ch : ch;
    screen.pendingMarks = '';
    const style = styleOverride === undefined ? screen.style : styleOverride;
    if (screen.pendingWrap) {
      screen.pendingWrap = false;
      screen.col = 0;
      lineFeed(screen);
    }
    if (w === 2 && screen.col >= screen.cols - 1) {
      if (screen.autowrap) {
        screen.col = 0;
        lineFeed(screen);
      } else {
        screen.col = screen.cols - 2;
      }
    }
    const rowArr = screen.lines[screen.row];
    const c = Math.max(0, Math.min(screen.col, screen.cols - 1));
    if (screen.insertMode) {
      for (let k = screen.cols - 1; k >= c + w; k--) rowArr[k] = rowArr[k - w];
      for (let k = c; k < c + w && k < screen.cols; k++) rowArr[k] = null;
    } else {
      if (rowArr[c]) clearCellAt(rowArr, c);
      if (w === 2 && c + 1 < screen.cols && rowArr[c + 1]) clearCellAt(rowArr, c + 1);
    }
    if (w === 2 && c + 1 < screen.cols) {
      rowArr[c] = { ch: text, style, width: 2 };
      rowArr[c + 1] = { ch: '', style, cont: true };
    } else {
      rowArr[c] = { ch: text, style };
    }
    markDirty(screen, rowArr);
    const next = c + (w === 2 && c + 1 < screen.cols ? 2 : 1);
    if (next >= screen.cols) {
      if (screen.autowrap) {
        screen.col = screen.cols - 1;
        screen.pendingWrap = true;
      } else {
        screen.col = screen.cols - 1;
      }
    } else {
      screen.col = next;
    }
  }

  // ------------------------------------------------------------------
  // Escape sequence and control handling
  // ------------------------------------------------------------------

  function escapeEnd(str, i) {
    const n = str[i + 1];
    if (n === '[') {
      let j = i + 2;
      while (j < str.length && str[j] < '@') j++;
      return Math.min(j + 1, str.length);
    }
    if (n === ']') {
      let j = i + 2;
      while (j < str.length) {
        if (str[j] === '\x07') return j + 1;
        if (str[j] === '\x1b' && str[j + 1] === '\\') return j + 2;
        j++;
      }
      return str.length;
    }
    if (n === 'P' || n === 'X' || n === '^' || n === '_') {
      let j = i + 2;
      while (j < str.length) {
        if (str[j] === '\x1b' && str[j + 1] === '\\') return j + 2;
        j++;
      }
      return str.length;
    }
    if (n === '(' || n === ')' || n === '*' || n === '+' || n === '#' || n === '%') {
      return Math.min(i + 3, str.length);
    }
    return Math.min(i + 2, str.length);
  }

  function parseCsi(seq) {
    let i = 2;
    let privatePrefix = '';
    if (seq[i] === '?' || seq[i] === '>' || seq[i] === '=' || seq[i] === '<') {
      privatePrefix = seq[i];
      i++;
    }
    let paramsStr = '';
    while (i < seq.length) {
      const code = seq.charCodeAt(i);
      if (code >= 0x30 && code <= 0x3f) { paramsStr += seq[i]; i++; }
      else break;
    }
    let inter = '';
    while (i < seq.length) {
      const code = seq.charCodeAt(i);
      if (code >= 0x20 && code <= 0x2f) { inter += seq[i]; i++; }
      else break;
    }
    const final = i < seq.length ? seq[i] : '';
    const nums = paramsStr === '' ? [] : paramsStr.split(';').map((p) => {
      const n = parseInt(p.split(':')[0], 10);
      return Number.isFinite(n) ? n : 0;
    });
    return { privatePrefix, paramsStr, inter, final, nums };
  }

  function sgrResets(paramsStr) {
    if (!paramsStr) return true;
    const parts = paramsStr.split(';');
    for (let i = 0; i < parts.length; i++) {
      const raw = parts[i];
      const value = raw.split(':')[0];
      const n = value === '' ? 0 : parseInt(value, 10);
      if (!Number.isFinite(n) || n === 0) return true;
      if (n === 38 || n === 48 || n === 58) {
        if (raw.indexOf(':') !== -1) continue;
        const mode = i + 1 < parts.length ? parseInt(parts[i + 1].split(':')[0], 10) : 0;
        if (mode === 5) i += 2;
        else if (mode === 2) i += 4;
        else i += 1;
      }
    }
    return false;
  }

  function updateStyle(screen, seq, info) {
    if (info.privatePrefix || info.inter) {
      screen.style += seq;
      return;
    }
    if (sgrResets(info.paramsStr)) {
      screen.style = (seq === '\x1b[0m' || seq === '\x1b[m') ? '' : seq;
    } else {
      screen.style += seq;
    }
  }

  function clampCursor(screen) {
    if (screen.origin) {
      screen.row = Math.max(screen.scrollTop, Math.min(screen.scrollBottom, screen.row));
    } else {
      screen.row = Math.max(0, Math.min(screen.rows - 1, screen.row));
    }
    screen.col = Math.max(0, Math.min(screen.cols - 1, screen.col));
    screen.pendingWrap = false;
  }

  function setCursor(screen, row, col) {
    screen.row = row;
    screen.col = col;
    clampCursor(screen);
  }

  function saveCursor(screen) {
    screen.saved = { row: screen.row, col: screen.col, pendingWrap: screen.pendingWrap };
  }

  function restoreCursor(screen) {
    if (!screen.saved) return;
    setCursor(screen, screen.saved.row, screen.saved.col);
  }

  function eraseDisplay(screen, mode) {
    const r = screen.row;
    const c = screen.col;
    if (mode === 0) {
      clearRowRange(screen, screen.lines[r], c, screen.cols - 1);
      for (let y = r + 1; y < screen.rows; y++) clearWholeRow(screen, y);
    } else if (mode === 1) {
      for (let y = 0; y < r; y++) clearWholeRow(screen, y);
      clearRowRange(screen, screen.lines[r], 0, c);
    } else {
      for (let y = 0; y < screen.rows; y++) clearWholeRow(screen, y);
    }
  }

  function eraseLine(screen, mode) {
    const rowArr = screen.lines[screen.row];
    if (mode === 0) clearRowRange(screen, rowArr, screen.col, screen.cols - 1);
    else if (mode === 1) clearRowRange(screen, rowArr, 0, screen.col);
    else clearRowRange(screen, rowArr, 0, screen.cols - 1);
  }

  function eraseChars(screen, n) {
    clearRowRange(screen, screen.lines[screen.row], screen.col, screen.col + n - 1);
  }

  function insertChars(screen, n) {
    const rowArr = screen.lines[screen.row];
    const c0 = screen.col;
    const count = Math.max(1, Math.min(n, screen.cols - c0));
    for (let c = screen.cols - 1; c >= c0 + count; c--) {
      rowArr[c] = rowArr[c - count];
    }
    for (let c = c0; c < c0 + count; c++) rowArr[c] = null;
    markDirty(screen, rowArr);
  }

  function deleteChars(screen, n) {
    const rowArr = screen.lines[screen.row];
    const c0 = screen.col;
    const count = Math.max(1, Math.min(n, screen.cols - c0));
    for (let c = c0; c < screen.cols - count; c++) rowArr[c] = rowArr[c + count];
    for (let c = screen.cols - count; c < screen.cols; c++) rowArr[c] = null;
    markDirty(screen, rowArr);
  }

  function insertLines(screen, n) {
    if (screen.row < screen.scrollTop || screen.row > screen.scrollBottom) return;
    const count = Math.max(1, Math.min(n, screen.scrollBottom - screen.row + 1));
    for (let k = 0; k < count; k++) {
      const removed = screen.lines.splice(screen.scrollBottom, 1)[0];
      if (removed) screen.dirty.delete(removed);
      screen.lines.splice(screen.row, 0, newRow(screen.cols));
    }
    screen.col = 0;
    screen.pendingWrap = false;
  }

  function deleteLines(screen, n) {
    if (screen.row < screen.scrollTop || screen.row > screen.scrollBottom) return;
    const count = Math.max(1, Math.min(n, screen.scrollBottom - screen.row + 1));
    for (let k = 0; k < count; k++) {
      const removed = screen.lines.splice(screen.row, 1)[0];
      if (removed) screen.dirty.delete(removed);
      screen.lines.splice(screen.scrollBottom, 0, newRow(screen.cols));
    }
    screen.col = 0;
    screen.pendingWrap = false;
  }

  function setScrollRegion(screen, p) {
    let top = p.length && p[0] > 0 ? p[0] - 1 : 0;
    let bottom = p.length > 1 && p[1] > 0 ? p[1] - 1 : screen.rows - 1;
    top = Math.max(0, Math.min(screen.rows - 1, top));
    bottom = Math.max(0, Math.min(screen.rows - 1, bottom));
    if (bottom > top) {
      screen.scrollTop = top;
      screen.scrollBottom = bottom;
    }
    screen.row = screen.origin ? screen.scrollTop : 0;
    screen.col = 0;
    screen.pendingWrap = false;
  }

  function enterAlt(screen) {
    if (screen.alt) return;
    screen.main = {
      lines: screen.lines,
      row: screen.row,
      col: screen.col,
      pendingWrap: screen.pendingWrap,
      scrollTop: screen.scrollTop,
      scrollBottom: screen.scrollBottom,
      autowrap: screen.autowrap,
      origin: screen.origin,
      saved: screen.saved,
    };
    screen.alt = true;
    screen.lines = blankLines(screen.rows, screen.cols);
    // xterm's alternate buffer starts at the normal cursor position.
    screen.pendingWrap = false;
    screen.scrollTop = 0;
    screen.scrollBottom = screen.rows - 1;
    screen.dirty.clear();
  }

  function leaveAlt(screen) {
    if (!screen.alt || !screen.main) return;
    const m = screen.main;
    screen.main = null;
    screen.alt = false;
    screen.lines = m.lines;
    screen.row = m.row;
    screen.col = m.col;
    screen.pendingWrap = m.pendingWrap;
    screen.scrollTop = m.scrollTop;
    screen.scrollBottom = m.scrollBottom;
    screen.autowrap = m.autowrap;
    screen.origin = m.origin;
    screen.saved = m.saved;
    screen.dirty.clear();
  }

  function applyPrivateMode(screen, mode, on) {
    if (mode === 7) {
      screen.autowrap = on;
      if (!on) screen.pendingWrap = false;
    } else if (mode === 6) {
      screen.origin = on;
      screen.row = on ? screen.scrollTop : 0;
      screen.col = 0;
      screen.pendingWrap = false;
    } else if (mode === 47 || mode === 1047 || mode === 1049) {
      if (on) enterAlt(screen);
      else leaveAlt(screen);
    } else if (mode === 1048) {
      if (on) saveCursor(screen);
      else restoreCursor(screen);
    }
  }

  function applyCsi(screen, seq) {
    const info = parseCsi(seq);
    const f = info.final;
    const p = info.nums;
    if (!f) return;
    if (!info.privatePrefix && f === 'm') {
      updateStyle(screen, seq, info);
      return;
    }
    if (info.privatePrefix === '?') {
      if (f === 'h' || f === 'l') {
        const on = f === 'h';
        for (const mode of p) applyPrivateMode(screen, mode, on);
      }
      return;
    }
    if (info.privatePrefix) return;

    if (f === 'h' || f === 'l') {
      const on = f === 'h';
      for (const mode of p) {
        if (mode === 4) screen.insertMode = on;
        else if (mode === 20) screen.newlineMode = on;
      }
      return;
    }

    const n0 = p.length && p[0] > 0 ? p[0] : 1;
    switch (f) {
      case 'H':
      case 'f': {
        const rr = (p.length && p[0] > 0 ? p[0] : 1) - 1;
        const cc = (p.length > 1 && p[1] > 0 ? p[1] : 1) - 1;
        setCursor(screen, screen.origin ? screen.scrollTop + rr : rr, cc);
        break;
      }
      case 'G':
        setCursor(screen, screen.row, (p[0] > 0 ? p[0] : 1) - 1);
        break;
      case 'd':
        setCursor(screen, screen.origin ? screen.scrollTop + ((p[0] > 0 ? p[0] : 1) - 1) : (p[0] > 0 ? p[0] : 1) - 1, screen.col);
        break;
      case 'A':
        setCursor(screen, screen.row - n0, screen.col);
        break;
      case 'B':
        setCursor(screen, screen.row + n0, screen.col);
        break;
      case 'C':
        setCursor(screen, screen.row, screen.col + n0);
        break;
      case 'D':
        setCursor(screen, screen.row, screen.col - n0);
        break;
      case 'a':
        setCursor(screen, screen.row, screen.col + n0);
        break;
      case 'e':
        setCursor(screen, screen.row + n0, screen.col);
        break;
      case '`':
        setCursor(screen, screen.row, (p[0] > 0 ? p[0] : 1) - 1);
        break;
      case 'Z':
        setCursor(screen, screen.row, screen.col - n0 * 8);
        break;
      case 'b': {
        const rowArr = screen.lines[screen.row];
        let cprev = (screen.pendingWrap ? screen.col : screen.col - 1);
        while (cprev >= 0 && rowArr[cprev] && rowArr[cprev].cont) cprev--;
        const prev = cprev >= 0 ? rowArr[cprev] : null;
        if (prev && prev.ch) {
          const cp = prev.ch.codePointAt(0);
          for (let k = 0; k < n0; k++) writeChar(screen, cp, prev.ch, prev.style);
        }
        break;
      }
      case 'E':
        setCursor(screen, screen.row + n0, 0);
        break;
      case 'F':
        setCursor(screen, screen.row - n0, 0);
        break;
      case 'J':
        eraseDisplay(screen, p.length ? p[0] : 0);
        break;
      case 'K':
        eraseLine(screen, p.length ? p[0] : 0);
        break;
      case 'X':
        eraseChars(screen, n0);
        break;
      case '@':
        insertChars(screen, n0);
        break;
      case 'P':
        deleteChars(screen, n0);
        break;
      case 'L':
        insertLines(screen, n0);
        break;
      case 'M':
        deleteLines(screen, n0);
        break;
      case 'S':
        scrollUp(screen, screen.scrollTop, screen.scrollBottom, n0);
        break;
      case 'T':
        scrollDown(screen, screen.scrollTop, screen.scrollBottom, n0);
        break;
      case 'r':
        setScrollRegion(screen, p);
        break;
      case 's':
        saveCursor(screen);
        break;
      case 'u':
        restoreCursor(screen);
        break;
      default:
        break;
    }
  }

  function applyEscape(screen, seq) {
    if (seq.length < 2) return;
    const kind = seq[1];
    if (kind === '[') {
      applyCsi(screen, seq);
      return;
    }
    if (kind === ']' || kind === 'P' || kind === 'X' || kind === '^' || kind === '_') return;
    if (kind === '(') {
      screen.charset0 = seq[2] === '0' ? 'dec' : 'ascii';
      return;
    }
    if (kind === ')') {
      screen.charset1 = seq[2] === '0' ? 'dec' : 'ascii';
      return;
    }
    if (seq === '\x1b7') { saveCursor(screen); return; }
    if (seq === '\x1b8') { restoreCursor(screen); return; }
    if (seq === '\x1bD') { lineFeed(screen); return; }
    if (seq === '\x1bE') { screen.col = 0; lineFeed(screen); return; }
    if (seq === '\x1bM') { reverseIndex(screen); return; }
    if (seq === '\x1bc') { resetScreen(screen); return; }
  }

  function feed(screen, data) {
    let i = 0;
    while (i < data.length) {
      const ch = data[i];
      if (ch === '\x1b') {
        const end = escapeEnd(data, i);
        applyEscape(screen, data.slice(i, end));
        i = end;
        continue;
      }
      if (ch === '\r') {
        screen.col = 0;
        screen.pendingWrap = false;
        i++;
        continue;
      }
      if (ch === '\n') {
        if (screen.newlineMode) screen.col = 0;
        lineFeed(screen);
        i++;
        continue;
      }
      if (ch === '\b') {
        screen.col = Math.max(0, screen.col - 1);
        screen.pendingWrap = false;
        i++;
        continue;
      }
      if (ch === '\t') {
        screen.col = Math.min(screen.cols - 1, (Math.floor(screen.col / 8) + 1) * 8);
        screen.pendingWrap = false;
        i++;
        continue;
      }
      if (ch === '\x0e') { screen.shiftOut = true; i++; continue; }
      if (ch === '\x0f') { screen.shiftOut = false; i++; continue; }
      if (ch === '\x07') { i++; continue; }
      if (ch.charCodeAt(0) < 0x20 || ch === '\x7f') { i++; continue; }

      let j = i;
      while (j < data.length) {
        const code = data.charCodeAt(j);
        if (code < 0x20 || code === 0x7f) break;
        const cp = data.codePointAt(j);
        const len = cp > 0xffff ? 2 : 1;
        let glyph = data.slice(j, j + len);
        const charset = screen.shiftOut ? screen.charset1 : screen.charset0;
        if (charset === 'dec' && glyph.length === 1 && cp >= 0x60 && cp <= 0x7e) {
          glyph = DEC_GRAPHIC[glyph] || glyph;
        }
        writeChar(screen, cp, glyph);
        j += len;
      }
      i = j;
    }
  }

  // ------------------------------------------------------------------
  // Rendering RTL phrases back over the raw output
  // ------------------------------------------------------------------

  function rowUnits(rowArr, cols) {
    const units = [];
    for (let c = 0; c < cols; c++) {
      const cell = rowArr[c];
      if (!cell || cell.cont) continue;
      if (!cell.ch) continue;
      units.push({ col: c, ch: cell.ch, style: cell.style || '', width: cell.width || 1 });
    }
    return units;
  }

  function isSpaceUnit(u) {
    const ch = baseChar(u.ch);
    return ch === ' ' || ch === '\u00a0';
  }

  function strongClass(u) {
    return unitDir(u);
  }

  function phraseSpans(units) {
    // A row can hold several columns (prompts, borders, side panels). Split at
    // runs of two or more spaces so separate areas never reorder into each other.
    const groups = [];
    let current = [];
    let spaces = 0;
    for (let i = 0; i < units.length; i++) {
      const u = units[i];
      const contiguous = current.length === 0 ||
        u.col === current[current.length - 1].col + (current[current.length - 1].width || 1);
      if (!contiguous) {
        if (current.length) groups.push(current);
        current = [];
        spaces = 0;
      }
      if (isSpaceUnit(u)) {
        spaces++;
        if (spaces >= 2) {
          if (current.length) groups.push(current);
          current = [];
          // The two spaces stay as they are in the raw output.
          if (spaces === 2) { /* drop both from groups */ }
          continue;
        }
      } else {
        spaces = 0;
      }
      current.push(u);
    }
    if (current.length) groups.push(current);

    const spans = [];
    for (const group of groups) {
      let firstR = -1;
      let lastStrong = -1;
      for (let i = 0; i < group.length; i++) {
        const cls = strongClass(group[i]);
        if (cls === 'R' && firstR < 0) firstR = i;
        if (cls === 'R' || cls === 'L') lastStrong = i;
      }
      if (firstR < 0 || lastStrong < firstR) continue;
      let end = lastStrong;
      while (end + 1 < group.length) {
        const next = group[end + 1];
        if (strongClass(next) !== 'N' || isSpaceUnit(next)) break;
        end++;
      }
      spans.push(group.slice(firstR, end + 1));
    }
    return spans;
  }

  function renderStylePrefix(style) {
    return '\x1b[0m' + (style || '');
  }

  function renderUnits(units) {
    let out = '';
    let current = null;
    for (const u of units) {
      const style = u.style || '';
      if (style !== current) {
        out += renderStylePrefix(style);
        current = style;
      }
      out += u.ch;
    }
    return out;
  }

  function cursorSequence(screen) {
    let r = screen.row;
    if (screen.origin) r = screen.row - screen.scrollTop;
    r = Math.max(0, Math.min(screen.rows - 1, r));
    const c = Math.max(0, Math.min(screen.cols - 1, screen.col));
    return '\x1b[' + (r + 1) + ';' + (c + 1) + 'H';
  }

  function renderRow(screen, rowArr, rowIndex) {
    const units = rowUnits(rowArr, screen.cols);
    if (!units.length) return '';
    const spans = phraseSpans(units);
    let out = '';
    for (const span of spans) {
      const visual = layoutUnits(span);
      const start = span[0].col;
      out += '\x1b[' + (rowIndex + 1) + ';' + (start + 1) + 'H';
      out += renderUnits(visual);
    }
    return out;
  }

  function restoreTail(screen) {
    const out = '\x1b[0m' + (screen.style || '') + cursorSequence(screen);
    screen.pendingWrap = false;
    return out;
  }

  function transformChunk(screen, data, overlayEnabled) {
    if (typeof data !== 'string' || !data) return '';
    feed(screen, data);
    if (!overlayEnabled) {
      screen.dirty.clear();
      return data;
    }
    let overlays = '';
    for (const rowArr of Array.from(screen.dirty)) {
      const r = screen.lines.indexOf(rowArr);
      if (r < 0) continue;
      overlays += renderRow(screen, rowArr, r);
    }
    screen.dirty.clear();
    if (!overlays) return data;
    return data + overlays + restoreTail(screen);
  }

  function renderAll(screen) {
    let out = '';
    for (let r = 0; r < screen.lines.length; r++) {
      out += renderRow(screen, screen.lines[r], r);
    }
    if (!out) return '';
    return out + restoreTail(screen);
  }

  N.rtlCore = {
    createScreen,
    resizeScreen,
    resetScreen,
    transformChunk,
    renderAll,
    layoutUnits,
    phraseSpans,
    textToVisual: (text) => processText(text),
    processText,
    copyToLogical,
    shape,
  };
})();
