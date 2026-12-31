(() => {
  'use strict';

  const N = window.Nexus;
  const { h } = N.util;
  const { store, config } = N;
  const invoke = N.bridge.invoke;
  let seq = 0;

  const find = (id) =>
    store.sessions.find((s) => s.id === id) ||
    store.boardSessions.find((s) => s.id === id) ||
    null;
  const all = () => store.sessions.concat(store.boardSessions);

  // Names stay dense: after one closes, the next of the same kind takes the freed
  // number, so two open sessions are always "… 1" and "… 2". Only auto-generated
  // names are touched — a worktree agent or an SSH label the user chose stays as
  // it is, even when it ends in a number ("server 2").
  function renumber() {
    const next = new Map();
    for (const x of store.sessions) {
      if (!x.autoName) continue;
      const base = x.autoBase || x.name;
      const n = (next.get(base) || 0) + 1;
      next.set(base, n);
      const name = base + ' ' + n;
      if (name !== x.name) {
        x.name = name;
        if (x.tabLabel) x.tabLabel.textContent = name;
        if (x.leafName) x.leafName.textContent = name;
        if (x.cardName) x.cardName.textContent = name;
      }
    }
  }

  // Refits a terminal to its pane and tells the main process the new size.
  function fit(s) {
    if (!s.pane.isConnected || s.pane.offsetWidth === 0) return;
    try {
      s.fit.fit();
    } catch {
      return;
    }
    invoke('pty_resize', { id: s.id, cols: s.term.cols, rows: s.term.rows }).catch(() => {});
  }

  // spec is a built-in profile name, or { name, command, cwd } for a CLI the user
  // added or a worktree agent. name keeps a session's name when the layout is
  // restored; it is optional otherwise.
  async function create(spec, name, options = {}) {
    const n = ++seq;
    const owner = options.owner === 'board' || options.owner === 'planner' ? options.owner : null;
    const base = typeof spec === 'string' ? (config.LABEL[spec] || spec) : (spec.name || 'Session');
    const pane = h('div', 'pane');
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: '"Cascadia Code", "Cascadia Mono", Consolas, "DejaVu Sans Mono", "Liberation Mono", "Noto Sans Mono", Tahoma, monospace',
      fontSize: 13,
      lineHeight: 1.25,
      letterSpacing: 0,
      scrollback: owner ? 6000 : 10000,
      theme: N.theme ? N.theme.terminalTheme() : config.THEME,
    });
    const fitAddon = new FitAddon.FitAddon();
    term.loadAddon(fitAddon);
    const searchAddon = new SearchAddon.SearchAddon();
    term.loadAddon(searchAddon);

    const s = {
      id: 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
      name: name || `${base} ${n}`,
      owner,
      autoName: owner ? false : !name,
      autoBase: base,
      profile: spec,
      cwd: spec && typeof spec === 'object' ? spec.cwd || null : null,
      diff: '',
      term,
      fit: fitAddon,
      search: searchAddon,
      pane,
      lastOutput: 0,
      exited: false,
      startError: null,
      onOutput: typeof options.onOutput === 'function' ? options.onOutput : null,
      onExit: typeof options.onExit === 'function' ? options.onExit : null,
      checked: true,
      sent: 0,
      prev: 'idle',
      exact: null,
      tab: null,
      tabDot: null,
      card: null,
      queue: Promise.resolve(),
      resizeObserver: null,
      rtlState: null,
    };

    searchAddon.onDidChangeResults((r) => {
      if (N.find) N.find.onResults(s.id, r);
    });

    if (owner) {
      // Task and planner terminals belong to the workspace. They are never put
      // in the split layout or saved with the regular terminal sessions.
      store.boardSessions.push(s);
    } else {
      store.sessions.push(s);
      store.active = s;
      if (!options.quiet) store.view = 'term';
      // Put the new terminal where the active leaf was, or at the root when there was none.
      let placed = false;
      try {
        (function place(candidate, depth) {
          if (placed || !candidate || depth > 64) return;
          if (candidate.type === 'leaf') {
            if (!candidate.id || !store.sessions.some((x) => x.id === candidate.id && x !== s)) {
              candidate.id = s.id;
              delete candidate.pending;
              placed = true;
            }
          } else {
            place(candidate.a, depth + 1);
            place(candidate.b, depth + 1);
          }
        })(store.layout, 0);
      } catch (err) {
        // A layout we cannot walk: this session simply takes the whole stage.
        store.layout = { type: 'leaf', id: s.id };
      }
      N.view.addTab(s);
      renumber();
      if (!options.quiet) {
        N.view.render();
        if (N.persistence) N.persistence.save();
      }
    }

    term.open(pane);
    term.attachCustomKeyEventHandler((e) => N.keys.terminalKey(s, e));
    term.onData((d) => invoke('pty_write', { id: s.id, data: d }).catch(() => {}));
    // Mouse reports in the legacy X10 encoding arrive as raw bytes (onBinary),
    // while SGR reports use onData. Both must reach the running program so TUI
    // buttons and menus can be clicked.
    term.onBinary((d) => {
      const bytes = new Array(d.length);
      for (let i = 0; i < d.length; i += 1) bytes[i] = d.charCodeAt(i) & 0xff;
      invoke('pty_write_bytes', { id: s.id, data: bytes }).catch(() => {});
    });
    s.resizeObserver = new ResizeObserver(() => fit(s));
    s.resizeObserver.observe(pane);

    try {
      await invoke('pty_create', {
        id: s.id,
        spec,
        cols: term.cols,
        rows: term.rows,
        hooks: options.hooks !== false && !config.hooksOff(),
      });
    } catch (err) {
      s.exited = true;
      s.startError = err && err.message ? err.message : String(err);
      term.write(`\r\n\x1b[31m${s.startError}\x1b[0m\r\n`);
    }
    N.agents.tick();
    if (N.changes && typeof N.changes.refreshRoots === 'function') N.changes.refreshRoots().catch(() => {});
    return s;
  }

  function close(s) {
    const list = s.owner ? store.boardSessions : store.sessions;
    const idx = list.indexOf(s);
    if (idx < 0) return;
    if (N.find && N.find.current() === s) N.find.close();
    if (N.rtl) N.rtl.dispose(s);
    if (!s.exited) invoke('pty_kill', { id: s.id }).catch(() => {});
    if (s.resizeObserver) s.resizeObserver.disconnect();
    try {
      s.term.dispose();
    } catch {
      // Already disposed.
    }
    s.pane.remove();
    if (s.tab) s.tab.remove();
    list.splice(idx, 1);
    if (N.changes && typeof N.changes.refreshRoots === 'function') N.changes.refreshRoots().catch(() => {});

    if (s.owner) {
      if (s.card) s.card = null;
      return;
    }

    // Remove its leaf from the split tree. The node that held it becomes the child
    // that survives — the tree must never keep two references to the same subtree.
    function cut(node) {
      if (node.type === 'leaf') return node.id === s.id ? null : node;
      const a = cut(node.a);
      const b = cut(node.b);
      if (a && b) {
        if (a === b) return a;
        node.a = a;
        node.b = b;
        return node;
      }
      return a || b;
    }
    let layout = null;
    try {
      layout = cut(store.layout);
    } catch (err) {
      // A layout we cannot walk: start over with an empty stage.
    }
    store.layout = layout || { type: 'leaf', id: null };
    if (store.active === s) {
      store.active = store.sessions[Math.min(idx, store.sessions.length - 1)] || null;
    }
    if (store.focused === s) store.focused = null;
    renumber();
    N.view.render();
    if (N.persistence) N.persistence.save();
  }

  function select(s) {
    if (!s) return;
    if (store.active === s && store.view === 'term') {
      s.term.focus();
      return;
    }
    store.active = s;
    N.view.setView('term');
  }

  function cycle(dir) {
    const count = store.sessions.length;
    if (!count) return;
    const i = store.sessions.indexOf(store.active);
    const next = i < 0 ? (dir > 0 ? 0 : count - 1) : (i + dir + count) % count;
    select(store.sessions[next]);
  }

  function copy(s) {
    const text = s.term.getSelection();
    if (!text) return;
    const logical = N.rtl ? N.rtl.copyToLogical(text) : text;
    invoke('clip_write', { text: logical }).catch(() => {});
  }

  // Pastes the clipboard into the session through the terminal input.
  function paste(s) {
    if (!s || s.exited) return;
    invoke('clip_read').then((text) => {
      if (text) invoke('pty_write', { id: s.id, data: text }).catch(() => {});
    }).catch(() => {});
  }

  // Per-session write queue: the paste and the Enter that submits it can never
  // interleave with the next prompt sent to the same agent.
  function queue(s, task) {
    s.queue = s.queue.catch(() => {}).then(task).catch(() => {});
    return s.queue;
  }

  // Sends text the way the broadcast bar does: bracketed paste, then Enter in a
  // separate write, which TUIs such as Claude Code and Codex use to submit a
  // multi-line prompt.
  function send(s, text) {
    if (!s || s.exited || typeof text !== 'string' || !text.trim()) return false;
    queue(s, () => submit(s, text));
    s.sent++;
    N.agents.tick();
    return true;
  }

  // Plain text for card previews: escape sequences are removed, while Unicode
  // text is kept as it is. The xterm buffer remains the exact terminal view.
  const ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x9b[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)|\x1b[()][0-9A-Za-z]|\x1b[@-Z\\-_]/g;

  function plain(data) {
    return String(data)
      .replace(ANSI_RE, '')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
  }

  function feed(s, data) {
    if (!s || !data) return;
    const text = plain(data);
    if (s.onOutput) {
      try {
        s.onOutput(text);
      } catch {
        // A card that has been rebuilt must not stop terminal output.
      }
    }
    if (N.collab && typeof N.collab.onOutput === 'function') {
      try {
        N.collab.onOutput(s, text);
      } catch {
        // Collaboration bookkeeping must never stop terminal output.
      }
    }
  }

  // One exit path for a regular or board session. Board tasks use onExit to move
  // to "needs review"; they are never marked done from here.
  function markExited(s, code) {
    if (!s || s._exitMarked) return;
    s._exitMarked = true;
    s.exited = true;
    s.exact = null;
    s.term.write(`\r\n\x1b[90m[process exited with code ${code}]\x1b[0m\r\n`);
    if (N.collab && typeof N.collab.onExit === 'function') {
      try {
        N.collab.onExit(s, code);
      } catch {
        // Collaboration bookkeeping is best effort.
      }
    }
    if (s.onExit) {
      try {
        s.onExit(code);
      } catch {
        // A disposed runtime is ignored.
      }
    }
  }

  async function submit(s, text) {
    const write = (data) => {
      if (s.exited || !find(s.id)) throw new Error('The agent exited before submission.');
      return invoke('pty_write', { id: s.id, data });
    };
    // Non-TUI line readers cannot accept literal bracket markers or embedded Enters.
    const data = s.owner && s.term.modes && !s.term.modes.bracketedPasteMode
      ? text.replace(/[\r\n]+/g, ' ')
      : '\x1b[200~' + text + '\x1b[201~';
    await write(data);
    await new Promise((resolve) => setTimeout(resolve, config.SEND_ENTER_DELAY));
    await write('\r');
  }

  // Board callers wait for both writes before reporting delivery or clearing input.
  function deliver(s, text) {
    const next = s.queue.then(() => submit(s, text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')));
    s.queue = next.catch(() => {});
    return next;
  }

  N.sessions = {
    create, find, all, fit, close, select, cycle, copy, paste, send, queue, deliver,
    renumber, feed, markExited,
  };
})();
