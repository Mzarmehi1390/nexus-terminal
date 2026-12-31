(() => {
  'use strict';

  const N = window.Nexus;
  const { $, h, iconButton } = N.util;
  const { store } = N;

  const els = {
    tabs: $('#tabs'),
    stage: $('#stage'),
    empty: $('#empty'),
    termHost: $('#term-host'),
    room: $('#room'),
    project: $('#project'),
    editor: $('#editor'),
    runner: $('#runner'),
    reviewer: $('#reviewer'),
    parked: $('#pane-store'),
    segTerm: $('#seg-term'),
    segRoom: $('#seg-room'),
    segProject: $('#seg-project'),
    segEditor: $('#seg-editor'),
    segRun: $('#seg-run'),
    segReview: $('#seg-review'),
    btnBack: $('#btn-back'),
    goRoom: $('#go-room'),
    goProject: $('#go-project'),
    goEditor: $('#go-editor'),
    goRun: $('#go-run'),
    goReview: $('#go-review'),
  };

  // The last folder of a worktree path, shown next to the session name.
  function folder(p) {
    const parts = String(p).split(/[\\/]+/).filter(Boolean);
    return parts[parts.length - 1] || p;
  }

  function addTab(s) {
    const dot = h('span', 'dot');
    const x = iconButton('x', 'Close', (e) => {
      e.stopPropagation();
      N.sessions.close(s);
    });
    const tab = h('div', 'tab');
    tab.setAttribute('role', 'tab');
    const label = h('span', '', s.name);
    tab.append(dot, label, x);
    tab.addEventListener('click', () => N.sessions.select(s));
    s.tab = tab;
    s.tabLabel = label;
    s.tabDot = dot;
    els.tabs.appendChild(tab);
  }

  // A pane header like an app toolbar: state, name, folder and the actions for this pane.
  function leafHead(s, node) {
    const head = h('div', 'leaf-head');
    if (!s) {
      const label = h('span', 'leaf-name muted', 'Empty pane');
      const newBtn = h('button', 'leaf-name', N.config.PLATFORM.newTerminalLabel);
      newBtn.type = 'button';
      newBtn.addEventListener('click', () => N.sessions.create(N.config.PLATFORM.defaultShell));
      const remove = iconButton('x', 'Remove this empty pane', () => removeEmpty(node));
      head.append(label, newBtn, remove);
      return head;
    }

    const dot = h('span', 'dot ' + s.prev);
    const name = h('button', 'leaf-name', s.name);
    name.type = 'button';
    name.title = 'Make this the active session';
    name.addEventListener('click', () => N.sessions.select(s));

    const cwd = h('span', 'leaf-cwd', s.cwd ? folder(s.cwd) : '');
    if (s.cwd) cwd.title = s.cwd;

    head.append(
      dot,
      name,
      cwd,
      iconButton('eraser', 'Clear the screen', () => s.term.clear()),
      iconButton('columns', 'Split right', () => split(s, 'row')),
      iconButton('rows', 'Split down', () => split(s, 'col')),
      iconButton('x', 'Close this terminal', () => N.sessions.close(s)),
    );
    s.leafDot = dot;
    s.leafName = name;
    return head;
  }

  // Builds the split tree. Every pane, single or not, gets its header.
  function renderNode(node) {
    if (node.type === 'leaf') {
      const s = store.sessions.find((x) => x.id === node.id);
      const leaf = h('div', 'leaf');
      const host = h('div', 'pane-host');
      if (s) host.append(s.pane);
      leaf.append(leafHead(s, node), host);
      return leaf;
    }

    const nodeEl = h('div', 'split ' + node.dir);
    const divider = h('div', 'divider');
    const aEl = renderNode(node.a);
    const bEl = renderNode(node.b);
    nodeEl.append(aEl, divider, bEl);

    // Dragging the divider resizes the two halves. A 15/85 limit keeps both usable.
    let frac = typeof node.share === 'number' && isFinite(node.share)
      ? Math.min(85, Math.max(15, node.share))
      : 50;
    const applySize = () => {
      aEl.style.flex = '0 0 ' + frac + '%';
      bEl.style.flex = '0 0 ' + (100 - frac) + '%';
    };

    divider.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      divider.setPointerCapture(e.pointerId);
      const rect = nodeEl.getBoundingClientRect();
      const onMove = (ev) => {
        const ratio = node.dir === 'row'
          ? ((ev.clientX - rect.left) / rect.width) * 100
          : ((ev.clientY - rect.top) / rect.height) * 100;
        frac = Math.min(85, Math.max(15, ratio));
        node.share = frac;
        applySize();
        for (const s of store.sessions) N.sessions.fit(s);
      };
      const onUp = () => {
        divider.removeEventListener('pointermove', onMove);
        divider.removeEventListener('pointerup', onUp);
        divider.removeEventListener('pointercancel', onUp);
        if (N.persistence) N.persistence.save();
      };
      divider.addEventListener('pointermove', onMove);
      divider.addEventListener('pointerup', onUp);
      divider.addEventListener('pointercancel', onUp);
    });

    applySize();
    return nodeEl;
  }

  // Splits the pane that holds s. Inside the Agent Room a split switches to the
  // terminal view. The new leaf is marked pending: it stays until a session fills
  // it or the user removes it.
  function split(s, dir) {
    if (!s) return;
    store.view = 'term';
    store.active = s;
    try {
      (function walk(node, depth) {
        if (!node || depth > 64) return;
        if (node.type === 'leaf') {
          if (node.id === s.id) {
            const leaf = { type: 'leaf', id: s.id };
            node.type = 'node';
            node.dir = dir;
            node.share = 50;
            node.a = leaf;
            node.b = { type: 'leaf', id: null, pending: true };
          }
          return;
        }
        walk(node.a, depth + 1);
        walk(node.b, depth + 1);
      })(store.layout, 0);
    } catch (err) {
      store.layout = { type: 'leaf', id: s.id };
    }
    render();
    if (N.persistence) N.persistence.save();
  }

  // Removes one empty pane by its place in the tree (the × on its header).
  function removeEmpty(target) {
    function cut(node) {
      if (node === target) return null;
      if (node.type === 'leaf') return node;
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
    store.layout = cut(store.layout) || { type: 'leaf', id: null };
    render();
    if (N.persistence) N.persistence.save();
  }

  // Empty panes must never pile up. A leaf survives only when it holds a session,
  // or it is a split placeholder waiting to be filled. A depth limit keeps a
  // corrupted layout from ever hanging the interface.
  function prune(node) {
    const live = new Set(store.sessions.map((x) => x.id));
    const seen = new Set();
    function cut(n, depth) {
      if (!n || typeof n !== 'object' || depth > 64) return null;
      if (n.type === 'leaf') {
        if (n.id) {
          if (!live.has(n.id) || seen.has(n.id)) return null;
          seen.add(n.id);
          return n;
        }
        return n.pending ? n : null;
      }
      const a = cut(n.a, depth + 1);
      const b = cut(n.b, depth + 1);
      if (a && b) {
        if (a === b) return a;
        n.a = a;
        n.b = b;
        return n;
      }
      return a || b;
    }
    return cut(node, 0) || { type: 'leaf', id: null };
  }

  // Every session that is not in the tree gets a leaf, so no terminal is hidden
  // without a way back.
  function placeOrphans() {
    const assigned = new Set();
    (function collect(node) {
      if (node.type === 'leaf') {
        if (node.id) assigned.add(node.id);
      } else {
        collect(node.a);
        collect(node.b);
      }
    })(store.layout);

    const orphans = store.sessions.filter((s) => !assigned.has(s.id));
    if (!orphans.length) return;

    (function fill(node) {
      if (node.type === 'leaf') {
        if (!node.id && orphans.length) {
          node.id = orphans.shift().id;
          delete node.pending;
        }
      } else {
        fill(node.a);
        fill(node.b);
      }
    })(store.layout);

    if (orphans.length) {
      let root = store.layout;
      for (const s of orphans) {
        root = { type: 'node', dir: 'row', a: root, b: { type: 'leaf', id: s.id }, share: 70 };
      }
      store.layout = root;
    }
  }

  // Shows the active terminal, or the room. Panes are moved, never recreated, so
  // each keeps its scrollback; the view buttons and the composer follow whatever
  // is on screen. The find bar is left alone here: it belongs to its own open/close.
  function render() {
    const { sessions, focused } = store;
    const term = store.view === 'term';
    const room = store.view === 'room';
    const project = store.view === 'project';
    const editor = store.view === 'editor';
    const run = store.view === 'run';
    const review = store.view === 'review';

    for (const s of sessions) els.parked.appendChild(s.pane);
    els.termHost.replaceChildren();
    els.stage.hidden = editor || run || review;
    els.editor.hidden = !editor;
    els.runner.hidden = !run;
    els.reviewer.hidden = !review;
    els.termHost.hidden = !term;
    els.room.hidden = !room;
    els.project.hidden = !project;
    els.empty.hidden = !term || sessions.length > 0;
    els.segTerm.classList.toggle('on', term);
    els.segRoom.classList.toggle('on', room);
    els.segProject.classList.toggle('on', project);
    els.segEditor.classList.toggle('on', editor);
    els.segRun.classList.toggle('on', run);
    els.segReview.classList.toggle('on', review);
    els.btnBack.hidden = !focused;
    document.body.dataset.view = store.view;
    if (els.goRoom) els.goRoom.classList.toggle('active', room);
    if (els.goProject) els.goProject.classList.toggle('active', project);
    if (els.goEditor) els.goEditor.classList.toggle('active', editor);
    if (els.goRun) els.goRun.classList.toggle('active', run);
    if (els.goReview) els.goReview.classList.toggle('active', review);
    for (const s of sessions) {
      if (s.tab) s.tab.classList.toggle('active', s === store.active);
    }

    if (term) {
      try {
        store.layout = prune(store.layout);
        if (sessions.length) {
          placeOrphans();
          els.termHost.appendChild(renderNode(store.layout));
        }
      } catch (err) {
        // A layout we cannot render must never blank the window: fall back to one pane.
        store.layout = { type: 'leaf', id: store.active ? store.active.id : null };
        els.termHost.appendChild(renderNode(store.layout));
      }
    } else if (room) {
      N.room.build();
    } else if (project && N.board) {
      N.board.show();
    } else if (editor && N.editor) {
      N.editor.show();
    } else if (run && N.runner) {
      N.runner.show();
    } else if (review && N.reviewer) {
      N.reviewer.show();
    }
    N.agents.tick();
    if (N.composer) N.composer.sync();
    if (N.find && store.view !== 'term') N.find.close();

    requestAnimationFrame(() => {
      const shown = term ? sessions : (focused ? [focused] : sessions);
      for (const s of shown) N.sessions.fit(s);
      const modal = document.querySelector('dialog[open]');
      const active = document.activeElement;
      const editing = active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable);
      if (term && store.active && !modal && !editing) store.active.term.focus();
      if (project && N.board) N.board.fitActive();
      if (editor && N.editor) N.editor.fitActive();
    });
  }

  function setView(v) {
    store.view = v;
    render();
  }

  els.segTerm.addEventListener('click', () => setView('term'));
  els.segRoom.addEventListener('click', () => setView('room'));
  els.segProject.addEventListener('click', () => setView('project'));
  els.segEditor.addEventListener('click', () => setView('editor'));
  els.segRun.addEventListener('click', () => setView('run'));
  els.segReview.addEventListener('click', () => setView('review'));

  N.view = { addTab, render, setView, split };
})();
