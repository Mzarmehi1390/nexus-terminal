(() => {
  'use strict';

  const N = window.Nexus;
  const { store } = N;
  const KEY = 'nexus.layout';
  const BUILT_IN = new Set(['claude', 'powershell', 'cmd', 'wsl', 'terminal', 'bash', 'zsh', 'sh']);

  // The layout is stored by session position, not by id: ids change on every start.
  // i:-2 marks a split placeholder waiting to be filled; i:-1 is any other empty leaf.
  function encode(node, index) {
    if (!node) return null;
    if (node.type === 'leaf') {
      if (node.id !== null && node.id !== undefined) return { t: 'l', i: index.get(node.id) ?? -1 };
      return { t: 'l', i: node.pending ? -2 : -1 };
    }
    return {
      t: 'n',
      d: node.dir,
      s: typeof node.share === 'number' ? node.share : 50,
      a: encode(node.a, index),
      b: encode(node.b, index),
    };
  }

  function decode(node, ids, depth) {
    // A depth limit keeps a corrupted saved layout from hanging or crashing the start.
    if (!node || typeof node.t !== 'string' || depth > 64) return { type: 'leaf', id: null };
    if (node.t === 'l') {
      if (node.i === -2) return { type: 'leaf', id: null, pending: true };
      if (typeof node.i !== 'number' || node.i < 0) return { type: 'leaf', id: null };
      return { type: 'leaf', id: ids[node.i] ?? null };
    }
    // Shares are clamped: a corrupted negative or huge value would make a pane
    // disappear off-screen.
    const share = typeof node.s === 'number' && isFinite(node.s) ? Math.min(85, Math.max(15, node.s)) : 50;
    return {
      type: 'node',
      dir: node.d === 'col' ? 'col' : 'row',
      share,
      a: decode(node.a, ids, depth + 1),
      b: decode(node.b, ids, depth + 1),
    };
  }

  let busy = false; // while restoring, nothing is written back

  function save() {
    if (busy) return;
    try {
      const index = new Map(store.sessions.map((s, i) => [s.id, i]));
      localStorage.setItem(KEY, JSON.stringify({
        sessions: store.sessions.map((s) => ({ profile: s.profile, name: s.name, auto: !!s.autoName })),
        layout: encode(store.layout, index),
      }));
    } catch {
      // Storage is full or unavailable; nothing is restored next time.
    }
  }

  // Restores the sessions and the pane layout of the last run. The terminals
  // themselves start again, so a fresh shell prompt is expected. Anything that
  // fails leaves the window with a fresh empty layout instead of a broken one.
  async function restore() {
    let data;
    try {
      data = JSON.parse(localStorage.getItem(KEY) || 'null');
    } catch {
      return;
    }
    if (!data || !Array.isArray(data.sessions) || !data.sessions.length) return;

    // Only restore profiles we can actually start: built-in names, or a user-defined command.
    const good = data.sessions.filter((item) => {
      if (!item) return false;
      if (typeof item.profile === 'string') return BUILT_IN.has(item.profile);
      return item.profile && typeof item.profile === 'object' && typeof item.profile.command === 'string'
        && item.profile.command.length <= 1000;
    });
    if (!good.length) return;

    busy = true;
    let created = 0;
    try {
      const ids = [];
      for (const item of good) {
        const savedName = typeof item.name === 'string' ? item.name : undefined;
        // Quiet: no render per session, the whole layout is rendered once at the end.
        const s = await N.sessions.create(item.profile, savedName, { quiet: true });
        if (!s) continue;
        created += 1;
        // Auto-named sessions are renumbered; user-chosen names stay untouched.
        if (savedName && item.auto === false) {
          s.autoName = false;
          s.name = savedName;
          if (s.tabLabel) s.tabLabel.textContent = savedName;
        } else if (savedName) {
          s.autoName = true;
          s.autoBase = savedName.replace(/\s\d+$/, '');
        }
        ids.push(s.id);
      }
      if (!ids.length) return;

      const known = new Set(ids);
      let tree;
      try {
        tree = decode(data.layout, ids, 0);
        (function fix(node, depth) {
          if (!node || depth > 64) return;
          if (node.type === 'leaf') {
            if (node.id && !known.has(node.id)) node.id = null;
            return;
          }
          fix(node.a, depth + 1);
          fix(node.b, depth + 1);
        })(tree, 0);
      } catch (err) {
        // A saved layout we cannot rebuild: the sessions come back as one stacked group.
        tree = null;
      }

      store.layout = tree || { type: 'leaf', id: null };
      store.active = store.sessions[store.sessions.length - 1] || null;
      // A board can be open while ordinary sessions are restored in the background.
      N.sessions.renumber();
    } finally {
      busy = false;
      if (created > 0) {
        N.view.render();
        save();
      }
    }
  }

  window.addEventListener('beforeunload', save);

  N.persistence = { save, restore };
})();
