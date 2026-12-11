(() => {
  'use strict';

  const N = window.Nexus;

  // Inside a terminal: Ctrl+C copies when text is selected, otherwise it reaches the shell.
  // App shortcuts and paste are passed on, so the document listener and the browser handle them.
  function terminalKey(s, e) {
    if (e.type !== 'keydown' || !e.ctrlKey) return true;
    const k = e.key.toLowerCase();
    if (e.shiftKey && k === 'c') { N.sessions.copy(s); return false; }
    if (!e.shiftKey && k === 'c' && s.term.hasSelection()) { N.sessions.copy(s); return false; }
    if (k === 'tab' || k === 'v' || (e.shiftKey && ['t', 'w', 'b', 'a', 'f'].includes(k))) return false;
    if (e.shiftKey && (e.key === 'ArrowRight' || e.key === 'ArrowDown')) return false;
    return true;
  }

  document.addEventListener('keydown', (e) => {
    if (!e.ctrlKey) return;
    const k = e.key.toLowerCase();
    if (k === 'tab') N.sessions.cycle(e.shiftKey ? -1 : 1);
    else if (e.shiftKey && e.key === 'ArrowRight' && N.store.active) N.view.split(N.store.active, 'row');
    else if (e.shiftKey && e.key === 'ArrowDown' && N.store.active) N.view.split(N.store.active, 'col');
    else if (e.shiftKey && k === 't') N.sessions.create('powershell');
    else if (e.shiftKey && k === 'w') { if (N.store.active) N.sessions.close(N.store.active); }
    else if (e.shiftKey && k === 'b') N.browser.toggle();
    else if (e.shiftKey && k === 'a') N.view.setView(N.store.view === 'room' ? 'term' : 'room');
    else if (e.shiftKey && k === 'f') N.find.open();
    else return;
    e.preventDefault();
  });

  N.keys = { terminalKey };
})();
