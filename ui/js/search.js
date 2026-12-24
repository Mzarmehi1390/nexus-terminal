(() => {
  'use strict';

  const N = window.Nexus;
  const { $ } = N.util;
  const bar = $('#findbar');
  const input = $('#find-input');
  const count = $('#find-count');
  let s = null; // the session being searched

  // The search decorations follow the app's own colours, so a match is visible without stealing focus.
  const OPTS = {
    decorations: {
      matchBackground: '#3a4a63',
      activeMatchBackground: '#8ab4ff',
      matchOverviewRuler: '#8ab4ff',
      activeMatchColorOverviewRuler: '#8ab4ff',
    },
  };

  // Find works on exited sessions too: their scrollback is still there and is
  // exactly what people search when a command failed.
  function open() {
    const t = N.store.active;
    if (!t) return;
    if (N.store.view !== 'term') N.view.setView('term');
    s = t;
    bar.hidden = false;
    input.value = '';
    count.textContent = '';
    input.focus();
    input.select();
  }

  function close() {
    if (s) {
      try {
        s.search.clearDecorations();
      } catch {
        // The addon was already disposed with the terminal.
      }
    }
    bar.hidden = true;
    s = null;
    count.textContent = '';
  }

  function find(back) {
    if (!s) return;
    if (!input.value) {
      count.textContent = '';
      try {
        s.search.clearDecorations();
      } catch {
        // Terminal disposed.
      }
      return;
    }
    // The buffer holds shaped visual text when the Persian fix is on, so the
    // query is shaped the same way; otherwise a Persian search would never match.
    const q = N.rtl ? N.rtl.searchQuery(input.value) : input.value;
    if (!q) return;
    try {
      if (back) s.search.findPrevious(q, OPTS);
      else s.search.findNext(q, OPTS);
    } catch {
      // A regular expression that does not compile is simply not searched.
    }
  }

  // Called by the search addon through sessions.js (the old code referenced an
  // undefined `$` here, so the match counter never worked).
  function onResults(id, r) {
    if (!s || s.id !== id) return;
    count.textContent = r.resultCount > 0 ? `${r.resultIndex + 1}/${r.resultCount}` : 'No matches';
  }

  input.addEventListener('input', () => find(false));

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      find(e.shiftKey);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      const t = s;
      close();
      if (t) t.term.focus();
    }
  });

  $('#find-next').addEventListener('click', () => find(false));
  $('#find-prev').addEventListener('click', () => find(true));
  $('#find-close').addEventListener('click', () => {
    const t = s;
    close();
    if (t) t.term.focus();
  });

  N.find = { open, close, current: () => s, onResults, options: OPTS };
})();
