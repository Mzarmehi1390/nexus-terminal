(() => {
  'use strict';

  // Persian and Arabic inside a terminal: xterm.js draws one character per grid
  // cell, so text in logical order comes out unshaped and backwards. This module
  // rewrites the output stream before it reaches the terminal: Arabic letters
  // become their shaped presentation forms and RTL runs are laid out in visual
  // order. Escape sequences pass through untouched, so colours and cursor moves
  // survive. The toggle in the top bar turns it off for full-screen programs that
  // draw their own frames.
  //
  // Improvements over the original implementation:
  // - more letters (Urdu and Persian variants) shape correctly;
  // - copy/search map between shaped visual text and logical text;
  // - a held escape sequence is retried once and then passed through instead of
  //   looping a timer forever.

  const N = window.Nexus;

  // ------------------------------------------------------------------
  // Character classes
  // ------------------------------------------------------------------

  // RTL letters and signs, without the digit ranges (digits stay in place).
  const RTL_RE = /[\u0590-\u05FF\u0600-\u065F\u066E-\u06D3\u06D5-\u06EF\u06FA-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFBFF\uFE70-\uFEFC]/;
  // Strong left-to-right: Latin, digits, Greek, Cyrillic, CJK and the Persian digits.
  const LTR_RE = /[0-9A-Za-z\u00C0-\u024F\u0370-\u04FF\u0660-\u0669\u06F0-\u06F9\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF]/;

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

  // lam + alef becomes one ligature; [isolated, final]
  const LIG = {
    0x622: [0xFEF5, 0xFEF6],
    0x623: [0xFEF7, 0xFEF8],
    0x625: [0xFEF9, 0xFEFA],
    0x627: [0xFEFB, 0xFEFC],
  };

  // Reverse maps for copy: presentation form -> base letter(s).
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

  // Splits a shaped string into clusters: each base glyph keeps the combining
  // marks that follow it, so reversing a run for visual order never separates a
  // letter from its harakat.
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

  // Tokenizes a line into maximal RTL-letter sequences, whole numbers (with
  // their decimal separators), Latin/Cyrillic words and single other characters
  // (spaces, punctuation), reusing the same ranges as RTL_RE. Words and numbers
  // stay whole tokens so laying a paragraph out right to left never reverses
  // "hello" into "olleh" or "2.5" into "5.2".
  const RTL_CLASS = '\\u0590-\\u05FF\\u0600-\\u065F\\u066E-\\u06D3\\u06D5-\\u06EF\\u06FA-\\u06FF\\u0750-\\u077F\\u08A0-\\u08FF\\uFB50-\\uFBFF\\uFE70-\\uFEFC';
  const TOKEN_RE = new RegExp(
    '[' + RTL_CLASS + ']+' +
    '|[0-9\\u0660-\\u0669\\u06F0-\\u06F9]+(?:[.,:/\\-][0-9\\u0660-\\u0669\\u06F0-\\u06F9]+)*' +
    '|[A-Za-z\\u00C0-\\u024F\\u0370-\\u04FF]+' +
    '|[\\s\\S]',
    'gu'
  );

  // The next code point from i that takes part in joining, skipping marks.
  function nextJoinCp(src, i) {
    while (i < src.length) {
      const cp = src[i].codePointAt(0);
      if (!isMark(cp)) return cp;
      i++;
    }
    return 0;
  }

  // Shapes one run of RTL text (logical order).
  function shape(t) {
    const src = Array.from(t);
    let out = '';
    let prev = false; // the previous letter can still connect to the right
    for (let i = 0; i < src.length; i++) {
      const cp = src[i].codePointAt(0);
      if (isMark(cp)) { out += src[i]; continue; }
      if (cp === 0x644 && LIG[nextJoinCp(src, i + 1)]) {
        out += String.fromCodePoint(LIG[nextJoinCp(src, i + 1)][prev ? 1 : 0]);
        prev = false;
        i++;
        continue;
      }
      const f = T[cp];
      if (!f) { out += src[i]; prev = false; continue; }
      if (f[0] === 't') { // tatweel keeps the chain going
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
  // Reordering a line into visual order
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

    // Paragraph direction. A terminal line reads left to right, so only a line
    // that begins straight with a strong RTL character is laid out right to left.
    // A line that starts with marks (the ❯ of a TUI prompt, say) keeps those
    // marks on the left; only the Persian after them is reordered.
    let firstStrong = null;
    let firstStrongAt = 0;
    for (let i = 0; i < dir.length; i++) {
      if (dir[i] !== 'N') { firstStrong = dir[i]; firstStrongAt = i; break; }
    }
    const base = firstStrong === 'R' && firstStrongAt === 0 ? 'R' : 'L';

    // Marks between two strong characters take the side both agree on; everything
    // else — the start of the line, the end of the line, a disagreement — stays
    // left to right, the direction the terminal grid itself has.
    const eff = dir.slice();
    let last = 'L'; // the start of the line behaves as LTR
    for (let i = 0; i < eff.length; i++) {
      if (eff[i] !== 'N') { last = eff[i]; continue; }
      let next = base; // the end of the line behaves like the paragraph direction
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
      // Neutral runs (spaces and punctuation between an RTL word and a number
      // or Latin word) mirror along with the paragraph, so "نتیجه: 42" keeps
      // the colon next to the word it belongs to.
      for (const r of runs) {
        if (r.d === 'N') r.t = Array.from(r.t).reverse().join('');
      }
    }

    let out = '';
    for (const r of runs) {
      if (r.d !== 'R') { out += r.t; continue; }
      // Shape every word in logical order first (joining depends on the logical
      // neighbours: right-joining letters such as alef and dal only connect to
      // the letter before them), then lay the shaped tokens out right to left.
      // Shaping the already-reversed text — as the first version did — joined the
      // wrong letters: "سلام" came out with meem joined to alef and seen detached.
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

  // ------------------------------------------------------------------
  // The stream: split off escape sequences, transform only the text
  // ------------------------------------------------------------------

  // Index just past the escape sequence that starts at i.
  function escapeEnd(str, i) {
    const n = str[i + 1];
    if (n === '[') { // CSI: parameter and intermediate bytes, then a final byte
      let j = i + 2;
      while (j < str.length && str[j] < '@') j++;
      return Math.min(j + 1, str.length);
    }
    if (n === ']') { // OSC: up to BEL or ESC \
      let j = i + 2;
      while (j < str.length) {
        if (str[j] === '\x07') return j + 1;
        if (str[j] === '\x1b' && str[j + 1] === '\\') return j + 2;
        j++;
      }
      return str.length;
    }
    if (n === 'P' || n === 'X' || n === '^' || n === '_') { // DCS and friends: up to ESC \
      let j = i + 2;
      while (j < str.length) {
        if (str[j] === '\x1b' && str[j + 1] === '\\') return j + 2;
        j++;
      }
      return str.length;
    }
    // ESC ( B and other two- and three-character escapes
    if (n === '(' || n === ')' || n === '*' || n === '+' || n === '#' || n === '%') {
      return Math.min(i + 3, str.length);
    }
    return Math.min(i + 2, str.length);
  }

  function process(buf) {
    let out = '';
    let text = '';
    let i = 0;
    while (i < buf.length) {
      if (buf[i] === '\x1b') {
        if (text) { out += processText(text); text = ''; }
        const j = escapeEnd(buf, i);
        out += buf.slice(i, j);
        i = j;
      } else {
        text += buf[i];
        i++;
      }
    }
    if (text) out += processText(text);
    return out;
  }

  // ------------------------------------------------------------------
  // Copy and search: map between shaped visual text and logical text
  // ------------------------------------------------------------------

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

  // Turns terminal text the user copied (visual order, presentation forms) back
  // into ordinary logical-order Persian/Arabic. This is the exact inverse of
  // toVisual for pure RTL and pure LTR paragraphs; the dominant script decides
  // the paragraph direction for mixed lines.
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
          // Reverse the glyph clusters back to logical order, then map the
          // presentation forms to their base letters.
          return unshape(reverseClusters(tok));
        })
        .join('');
    }).join('\n');
  }

  function searchQuery(text) {
    if (!enabled()) return text;
    return processText(text);
  }

  // ------------------------------------------------------------------
  // Per-session buffering and the toggle
  // ------------------------------------------------------------------

  const KEY = 'nexus.rtl';

  function enabled() {
    try {
      return localStorage.getItem(KEY) !== 'off';
    } catch {
      return true;
    }
  }

  function flush(s, force) {
    const st = s.rtlState;
    if (!st) return;
    if (st.timer) { clearTimeout(st.timer); st.timer = 0; }
    const buf = st.buf;
    if (!buf) return;
    // A write can end inside an escape sequence; keep that part for the next
    // round so the sequence is never cut in two. If the rest does not arrive
    // shortly, the held part is passed through anyway instead of looping.
    const hold = incompleteTail(buf);
    if (hold && !force) {
      const part = buf.slice(0, buf.length - hold);
      st.buf = buf.slice(buf.length - hold);
      if (part) s.term.write(process(part));
      st.timer = setTimeout(() => flush(s, true), 24);
      return;
    }
    st.buf = '';
    s.term.write(enabled() ? process(buf) : buf);
  }

  // How many characters at the end of buf are still inside an escape sequence.
  function incompleteTail(buf) {
    const i = buf.lastIndexOf('\x1b');
    if (i < 0) return 0;
    if (i === buf.length - 1) return 1;
    const n = buf[i + 1];
    if (n === '[') {
      let j = i + 2;
      while (j < buf.length && buf[j] < '@') j++;
      return j >= buf.length ? buf.length - i : 0;
    }
    if (n === ']' || n === 'P' || n === 'X' || n === '^' || n === '_') {
      for (let j = i + 2; j < buf.length; j++) {
        if (buf[j] === '\x07') return 0;
        if (buf[j] === '\x1b' && buf[j + 1] === '\\') return 0;
      }
      return buf.length - i;
    }
    if ('()*+#%'.includes(n)) {
      return buf.length - i < 3 ? buf.length - i : 0;
    }
    return 0;
  }

  function write(s, data) {
    const st = s.rtlState;
    // While something is buffered, keep the order: buffer everything, with or without RTL.
    if (!enabled() || (!RTL_RE.test(data) && (!st || !st.buf))) { s.term.write(data); return; }
    const hold = st || (s.rtlState = { buf: '', timer: 0 });
    hold.buf += data;
    if (!hold.timer) hold.timer = setTimeout(() => flush(s, false), 16);
  }

  function dispose(s) {
    const st = s.rtlState;
    if (st && st.timer) clearTimeout(st.timer);
    s.rtlState = null;
  }

  function paintToggle() {
    const btn = document.getElementById('toggle-rtl');
    if (!btn) return;
    const on = enabled();
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.title = on ? 'Persian text shaping: on' : 'Persian text shaping: off';
  }

  function setEnabled(on) {
    try {
      localStorage.setItem(KEY, on ? 'on' : 'off');
    } catch {
      // Storage is unavailable; the choice lasts until the app closes.
    }
    // Anything still buffered goes out as it came in.
    for (const s of N.store.sessions.concat(N.store.boardSessions || [])) flush(s, true);
    paintToggle();
    if (N.settings) N.settings.paint();
  }

  paintToggle();

  N.rtl = {
    write,
    flush,
    dispose,
    enabled,
    setEnabled,
    toggle: () => setEnabled(!enabled()),
    copyToLogical,
    searchQuery,
    paint: paintToggle,
  };
})();
