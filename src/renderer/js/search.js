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

  function open() {
    const t = N.store.active;
    if (!t || t.exited) return;
    s = t;
    bar.hidden = false;
    input.value = '';
    count.textContent = '';
    input.focus();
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
  }

  function find(back) {
    if (!s) return;
    const q = input.value;
    if (!q) {
      count.textContent = '';
      return;
    }
    try {
      if (back) s.search.findPrevious(q, OPTS);
      else s.search.findNext(q, OPTS);
    } catch {
      // A regular expression that does not compile is simply not searched.
    }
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

  N.find = { open, close, current: () => s, options: OPTS };
})();