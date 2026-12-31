(() => {
  'use strict';

  const N = window.Nexus;

  function isEditable(el) {
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  // Inside a terminal: Ctrl+C copies when text is selected, otherwise it reaches
  // the shell. Ctrl+V and Ctrl+Shift+V paste from the clipboard. App shortcuts
  // are passed on, so the document listener handles them.
  function terminalKey(s, e) {
    if (e.type !== 'keydown' || !e.ctrlKey) return true;
    const k = e.key.toLowerCase();
    if (e.shiftKey && k === 'c') {
      N.sessions.copy(s);
      return false;
    }
    if (!e.shiftKey && k === 'c' && s.term.hasSelection()) {
      N.sessions.copy(s);
      return false;
    }
    if (k === 'v') {
      e.preventDefault();
      N.sessions.paste(s);
      return false;
    }
    if (k === 'tab' || (e.shiftKey && ['t', 'w', 'b', 'a', 'f'].includes(k))) return false;
    if (e.shiftKey && (e.key === 'ArrowRight' || e.key === 'ArrowDown')) return false;
    return true;
  }

  document.addEventListener('keydown', (e) => {
    if (!e.ctrlKey || e.defaultPrevented) return;
    // Shortcuts never fire while a dialog is open or while typing in a form
    // field; the terminal's own helper textarea is not a form field for this.
    if (document.querySelector('dialog[open]')) return;
    if (isEditable(document.activeElement) && !document.activeElement.closest('.xterm')) return;
    // The editor owns its own shortcuts: find, quick open, save and split tabs.
    if (N.store.view === 'editor') return;

    const k = e.key.toLowerCase();
    // Never close or split a hidden regular terminal from a task's PTY.
    if (N.store.view === 'project' && e.shiftKey && ['w', 'f', 'arrowright', 'arrowdown'].includes(k)) {
      e.preventDefault();
      return;
    }
    if (k === 'tab') N.sessions.cycle(e.shiftKey ? -1 : 1);
    else if (e.shiftKey && e.key === 'ArrowRight' && N.store.active) N.view.split(N.store.active, 'row');
    else if (e.shiftKey && e.key === 'ArrowDown' && N.store.active) N.view.split(N.store.active, 'col');
    else if (e.shiftKey && k === 't') N.sessions.create(N.config.PLATFORM.defaultShell);
    else if (e.shiftKey && k === 'w') {
      if (N.store.active) N.sessions.close(N.store.active);
    } else if (e.shiftKey && k === 'b') N.browser.toggle();
    else if (e.shiftKey && k === 'a') N.view.setView(N.store.view === 'room' ? 'term' : 'room');
    else if (e.shiftKey && k === 'f') N.find.open();
    else return;
    e.preventDefault();
  });

  N.keys = { terminalKey };
})();
