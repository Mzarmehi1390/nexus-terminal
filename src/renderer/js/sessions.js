(() => {
  'use strict';

  const N = window.Nexus;
  const { h } = N.util;
  const { store, config } = N;
  let seq = 0;

  const find = (id) => store.sessions.find((s) => s.id === id) || null;

  // Names stay dense: after one closes, the next of the same kind takes the freed number,
  // so two open sessions are always "… 1" and "… 2". Only names that follow that
  // pattern are touched — a worktree agent or an SSH label the user chose stays as it is.
  function renumber() {
    const next = new Map();
    for (const x of store.sessions) {
      const m = x.name.match(/^(.*\S)\s\d+$/);
      if (!m) continue;
      const base = m[1];
      const n = (next.get(base) || 0) + 1;
      next.set(base, n);
      const name = base + ' ' + n;
      if (name !== x.name) {
        x.name = name;
        if (x.tabLabel) x.tabLabel.textContent = name;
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
    N.bridge.resize(s.id, s.term.cols, s.term.rows);
  }

  // spec is a built-in profile name, or { name, command } for a CLI the user added.
  // name keeps a session's name when the layout is restored; it is optional otherwise.
  async function create(spec, name, options) {
    const n = ++seq;
    const base = typeof spec === 'string' ? config.LABEL[spec] : spec.name;
    const pane = h('div', 'pane');
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: 'Cascadia Code, Cascadia Mono, Consolas, Tahoma, monospace',
      fontSize: 13,
      lineHeight: 1.25,
      letterSpacing: 0,
      scrollback: 10000,
      theme: N.theme ? N.theme.terminalTheme() : config.THEME,
    });
    const fitAddon = new FitAddon.FitAddon();
    term.loadAddon(fitAddon);
    const searchAddon = new SearchAddon.SearchAddon();
    term.loadAddon(searchAddon);
    searchAddon.onDidChangeResults((r) => {
      // The counter belongs to whichever session the find bar was opened for.
      if (N.find && N.find.current() && N.find.current().id === s.id) {
        $('#find-count').textContent = r.resultCount > 0 ? `${r.resultIndex + 1}/${r.resultCount}` : 'No matches';
      }
    });

    const s = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2),
      name: name || `${base} ${n}`,
      profile: spec,
      cwd: typeof spec === 'object' ? spec.cwd || null : null,
      diff: '',
      term,
      fit: fitAddon,
      search: searchAddon,
      pane,
      lastOutput: 0,
      exited: false,
      checked: true,
      sent: 0,
      prev: 'idle',
      exact: null, // the state a Claude Code hook reported, when hooks are on
      exactAt: 0,
      tab: null,
      tabDot: null,
      card: null,
      resizeObserver: null,
    };

    store.sessions.push(s);
    store.active = s;
    store.view = 'term';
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
    N.view.render();
    if (N.persistence) N.persistence.save();

    term.open(pane);
    term.attachCustomKeyEventHandler((e) => N.keys.terminalKey(s, e));
    term.onData((d) => N.bridge.write(s.id, d));
    s.resizeObserver = new ResizeObserver(() => fit(s));
    s.resizeObserver.observe(pane);

    try {
      await N.bridge.create(s.id, spec, term.cols, term.rows, options);
    } catch (err) {
      s.exited = true;
      term.write(`\r\n\x1b[31m${err.message}\x1b[0m\r\n`);
    }
    N.agents.tick();
    return s;
  }

  function close(s) {
    if (N.find && N.find.current() === s) N.find.close();
    if (N.rtl) N.rtl.dispose(s);
    N.bridge.kill(s.id);
    s.resizeObserver.disconnect();
    s.term.dispose();
    s.pane.remove();
    s.tab.remove();
    store.sessions.splice(store.sessions.indexOf(s), 1);
    // Remove its leaf from the split tree. The node that held it becomes the child that
    // survives — the tree must never keep two references to the same subtree, which broke
    // rendering and froze the interface before.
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
      // A layout we cannot walk: start over with this session alone.
    }
    store.layout = layout || { type: 'leaf', id: null };
    if (store.active === s) store.active = store.sessions[store.sessions.length - 1] || null;
    if (store.focused === s) store.focused = null;
    renumber();
    N.view.render();
    if (N.persistence) N.persistence.save();
  }

  function select(s) {
    store.active = s;
    N.view.setView('term');
  }

  function cycle(dir) {
    if (!store.sessions.length) return;
    const i = store.sessions.indexOf(store.active);
    select(store.sessions[(i + dir + store.sessions.length) % store.sessions.length]);
  }

  function copy(s) {
    const text = s.term.getSelection();
    if (text) N.bridge.writeClipboard(text);
  }

  // Sends text the way the broadcast bar does: bracketed paste, then Enter in a second write,
  // which TUIs such as Claude Code and Codex use to submit a multi-line prompt.
  function send(s, text) {
    if (!s || s.exited || typeof text !== 'string' || !text.trim()) return;
    N.bridge.write(s.id, '\x1b[200~' + text + '\x1b[201~');
    setTimeout(() => N.bridge.write(s.id, '\r'), 120);
    s.sent++;
    N.agents.tick();
  }

  N.sessions = { create, find, fit, close, select, cycle, copy, send };
})();
