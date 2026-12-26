(() => {
  'use strict';

  // Persian and Arabic inside a terminal: xterm.js draws one character per grid
  // cell, so text in logical order comes out unshaped and backwards. This
  // module feeds every output chunk through a small per-session screen model
  // (rtl-core.js) and overlays the rows that hold RTL text with correctly
  // joined, right-to-left cells. Because the overlay is rebuilt from the
  // logical row, typing one character at a time updates the whole word live:
  // letters join as they arrive, instead of waiting for a full redraw.
  //
  // Escape sequences pass through untouched, so colours, cursor moves and
  // full-screen programs keep working. The toggle in the top bar turns the
  // shaping off for programs that want the raw stream; turning it on again
  // reshapes the RTL text already on screen from the logical model.

  const N = window.Nexus;
  const core = N.rtlCore;
  const KEY = 'nexus.rtl';

  function enabled() {
    try {
      return localStorage.getItem(KEY) !== 'off';
    } catch {
      return true;
    }
  }

  function screenFor(s) {
    const st = s.rtlState || (s.rtlState = { buf: '', timer: 0, screen: null });
    const term = s.term;
    const rows = term && Number(term.rows) > 0 ? term.rows : 24;
    const cols = term && Number(term.cols) > 0 ? term.cols : 80;
    if (!st.screen) st.screen = core.createScreen(rows, cols);
    else core.resizeScreen(st.screen, rows, cols);
    return st.screen;
  }

  function viewportAtBottom(s) {
    try {
      const b = s.term && s.term.buffer && s.term.buffer.active;
      return !b || b.viewportY >= b.baseY;
    } catch {
      return true;
    }
  }

  function writePart(s, data) {
    if (!s || !s.term || !data) return;
    const screen = screenFor(s);
    const overlay = enabled() && viewportAtBottom(s);
    s.term.write(core.transformChunk(screen, data, overlay));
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
      if (part) writePart(s, part);
      st.timer = setTimeout(() => flush(s, true), 24);
      return;
    }
    st.buf = '';
    writePart(s, buf);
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
    if (typeof data !== 'string' || !data) return;
    const st = s.rtlState || (s.rtlState = { buf: '', timer: 0, screen: null });
    // Every chunk goes through the screen model, even while the toggle is off,
    // so enabling it later can reshape the text already on screen.
    st.buf += data;
    if (!st.timer) st.timer = setTimeout(() => flush(s, false), 8);
  }

  function dispose(s) {
    const st = s.rtlState;
    if (st && st.timer) clearTimeout(st.timer);
    s.rtlState = null;
  }

  function copyToLogical(text) {
    return core.copyToLogical(text);
  }

  function searchQuery(text) {
    if (!enabled()) return text;
    return core.processText(text);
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
    // Anything still buffered goes out under the new setting.
    for (const s of N.store.sessions.concat(N.store.boardSessions || [])) {
      flush(s, true);
      if (on && s.rtlState && s.rtlState.screen && s.term && viewportAtBottom(s)) {
        const overlay = core.renderAll(s.rtlState.screen);
        if (overlay) s.term.write(overlay);
      }
    }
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
