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
  async function create(spec) {
    const n = ++seq;
    const base = typeof spec === 'string' ? config.LABEL[spec] : spec.name;
    const pane = h('div', 'pane');
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: 'Cascadia Mono, Consolas, Tahoma, monospace',
      fontSize: 13,
      scrollback: 10000,
      theme: config.THEME,
    });
    const fitAddon = new FitAddon.FitAddon();
    term.loadAddon(fitAddon);

    const s = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2),
      name: `${base} ${n}`,
      profile: spec,
      cwd: typeof spec === 'object' ? spec.cwd || null : null,
      diff: '',
      term,
      fit: fitAddon,
      pane,
      lastOutput: 0,
      exited: false,
      checked: true,
      sent: 0,
      prev: 'idle',
      tab: null,
      tabDot: null,
      card: null,
      resizeObserver: null,
    };

    store.sessions.push(s);
    store.active = s;
    store.view = 'term';
    N.view.addTab(s);
    N.view.render();

    term.open(pane);
    term.attachCustomKeyEventHandler((e) => N.keys.terminalKey(s, e));
    term.onData((d) => N.bridge.write(s.id, d));
    s.resizeObserver = new ResizeObserver(() => fit(s));
    s.resizeObserver.observe(pane);

    try {
      await N.bridge.create(s.id, spec, term.cols, term.rows);
    } catch (err) {
      s.exited = true;
      term.write(`\r\n\x1b[31m${err.message}\x1b[0m\r\n`);
    }
    N.agents.tick();
  }

  function close(s) {
    N.bridge.kill(s.id);
    s.resizeObserver.disconnect();
    s.term.dispose();
    s.pane.remove();
    s.tab.remove();
    store.sessions.splice(store.sessions.indexOf(s), 1);
    if (store.active === s) store.active = store.sessions[store.sessions.length - 1] || null;
    if (store.focused === s) store.focused = null;
    N.view.render();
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

  N.sessions = { create, find, fit, close, select, cycle, copy };
})();
