(() => {
  'use strict';

  const N = window.Nexus;
  const { h } = N.util;
  const { store, config } = N;
  let seq = 0;

  const find = (id) => store.sessions.find((s) => s.id === id) || null;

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
    (function place(candidate) {
      if (placed) return;
      if (candidate.type === 'leaf') {
        if (!candidate.id || !store.sessions.some((x) => x.id === candidate.id && x !== s)) {
          candidate.id = s.id;
          delete candidate.pending;
          placed = true;
        }
      } else {
        place(candidate.a);
        place(candidate.b);
      }
    })(store.layout);
    N.view.addTab(s);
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
    // Remove its leaf from the split tree. No empty space stays behind: a node
    // collapses to its surviving child, and the root goes back to one empty leaf.
    function drop(node, parent, side) {
      if (node.type === 'leaf') {
        if (node.id !== s.id) return;
        if (!parent) store.layout = { type: 'leaf', id: null };
        else parent[side] = parent[side === 'a' ? 'b' : 'a'];
        return;
      }
      drop(node.a, node, 'a');
      drop(node.b, node, 'b');
      if (!node.a || !node.b) {
        const child = node.a || node.b;
        if (child) {
          if (!parent) store.layout = child;
          else parent[side] = child;
        }
      }
    }
    drop(store.layout, null, null);
    if (store.active === s) store.active = store.sessions[store.sessions.length - 1] || null;
    if (store.focused === s) store.focused = null;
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
