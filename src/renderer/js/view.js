(() => {
  'use strict';

  const N = window.Nexus;
  const { $, h, iconButton } = N.util;
  const { store } = N;

  const els = {
    tabs: $('#tabs'),
    empty: $('#empty'),
    termHost: $('#term-host'),
    room: $('#room'),
    parked: $('#pane-store'),
    segTerm: $('#seg-term'),
    segRoom: $('#seg-room'),
    btnBack: $('#btn-back'),
  };

  function addTab(s) {
    const dot = h('span', 'dot');
    const x = iconButton('×', 'Close', (e) => {
      e.stopPropagation();
      N.sessions.close(s);
    });
    const tab = h('div', 'tab');
    tab.append(dot, h('span', '', s.name), x);
    tab.addEventListener('click', () => N.sessions.select(s));
    s.tab = tab;
    s.tabDot = dot;
    els.tabs.appendChild(tab);
  }

  // Puts a pane in a leaf, or parks it if it belongs nowhere. Every pane keeps its terminal.
  function move(sessionId, target) {
    const s = store.sessions.find((x) => x.id === sessionId);
    if (s) target.appendChild(s.pane);
  }

  // Builds the split tree. Each leaf has its own header with split buttons.
  function renderNode(node, parent) {
    if (node.type === 'leaf') {
      const s = store.sessions.find((x) => x.id === node.id);
      const leaf = h('div', 'leaf');

      const head = h('div', 'leaf-head');
      if (s) {
        const name = h('button', 'leaf-name', s.name);
        name.addEventListener('click', () => N.sessions.select(s));
        head.append(name);
      } else {
        head.append(h('span', 'leaf-name muted', 'Empty pane'));
      }
      const host = h('div', 'pane-host');

      if (s) {
        head.append(
          iconButton('⬌', 'Split right', (e) => { e.stopPropagation(); split(s, 'row'); }),
          iconButton('⬍', 'Split down', (e) => { e.stopPropagation(); split(s, 'col'); }),
        );
        move(node.id, host);
      } else {
        const openBtn = h('button', 'leaf-name', 'Open PowerShell here');
        openBtn.addEventListener('click', () => N.sessions.create('powershell'));
        head.replaceChildren(openBtn);
      }
      leaf.append(head, host);
      return leaf;
    }
    const nodeEl = h('div', 'split ' + node.dir);
    const divider = h('div', 'divider');
    const aEl = renderNode(node.a, node);
    const bEl = renderNode(node.b, node);
    nodeEl.append(aEl, divider, bEl);

    // Dragging the divider resizes the two halves. A 15/85 limit keeps both usable.
    let frac = typeof node.share === 'number' ? node.share : 50;
    const applySize = () => {
      aEl.style.flex = '0 0 ' + frac + '%';
      bEl.style.flex = '0 0 ' + (100 - frac) + '%';
    };

    divider.addEventListener('pointerdown', (e) => {
      divider.setPointerCapture(e.pointerId);
      const rect = nodeEl.getBoundingClientRect();
      const onMove = (ev) => {
        const ratio = node.dir === 'row'
          ? ((ev.clientX - rect.left) / rect.width) * 100
          : ((ev.clientY - rect.top) / rect.height) * 100;
        frac = Math.min(85, Math.max(15, ratio));
        node.share = frac;
        applySize();
        // The terminals need to refit their columns and rows after the divider moved.
        for (const s of store.sessions) N.sessions.fit(s);
      };
      const onUp = () => {
        divider.removeEventListener('pointermove', onMove);
        divider.removeEventListener('pointerup', onUp);
      };
      divider.addEventListener('pointermove', onMove);
      divider.addEventListener('pointerup', onUp);
    });

    applySize();
    return nodeEl;
  }

  // Splits the pane that holds s. Inside the Agent Room a split switches to the terminal view.
  function split(s, dir) {
    store.view = 'term';
    store.active = s;
    (function walk(node) {
      if (node.type === 'leaf') {
        if (node.id === s.id) {
          const leaf = { type: 'leaf', id: s.id };
          node.type = 'node';
          node.dir = dir;
          node.a = leaf;
          node.b = { type: 'leaf', id: null };
        }
        return;
      }
      walk(node.a);
      walk(node.b);
    })(store.layout);
    render();
    if (N.persistence) N.persistence.save();
  }

  // Shows the active terminal, or the room. Every terminal pane is moved to the place its view needs;
  // the panes themselves are never recreated, so each keeps its scrollback.
  function render() {
    const { sessions, focused } = store;
    const term = store.view === 'term';

    if (N.find) N.find.close();
    for (const s of sessions) els.parked.appendChild(s.pane);
    els.termHost.replaceChildren();
    els.termHost.hidden = !term;
    els.room.hidden = term;
    els.empty.hidden = !term || sessions.length > 0;
    els.segTerm.classList.toggle('on', term);
    els.segRoom.classList.toggle('on', !term);
    els.btnBack.hidden = !focused;
    for (const s of sessions) s.tab.classList.toggle('active', s === store.active);

    if (term) {
      // Assign any session that lost its leaf to an empty one, so every terminal is visible somewhere.
      const assigned = new Set();
      (function collect(node) {
        if (node.type === 'leaf') {
          if (node.id) assigned.add(node.id);
        } else {
          collect(node.a);
          collect(node.b);
        }
      })(store.layout);
      const orphans = sessions.filter((s) => !assigned.has(s.id));
      if (orphans.length) {
        (function fill(node) {
          if (node.type === 'leaf') {
            if (!node.id && orphans.length) node.id = orphans.shift().id;
          } else {
            fill(node.a);
            fill(node.b);
          }
        })(store.layout);
        if (orphans.length) {
          // No empty leaf left: attach the remaining sessions to the root as new leaves.
          let root = store.layout;
          for (const s of orphans) {
            root = { type: 'node', dir: 'row', a: root, b: { type: 'leaf', id: s.id }, share: 70 };
          }
          store.layout = root;
        }
      }
      els.termHost.appendChild(renderNode(store.layout, null));
    } else {
      N.room.build();
    }
    N.agents.tick();

    requestAnimationFrame(() => {
      const shown = term ? sessions : (focused ? [focused] : sessions);
      for (const s of shown) N.sessions.fit(s);
      if (term && store.active) store.active.term.focus();
    });
  }

  function setView(v) {
    store.view = v;
    render();
  }

  els.segTerm.addEventListener('click', () => setView('term'));
  els.segRoom.addEventListener('click', () => setView('room'));

  N.view = { addTab, render, setView, split };
})();
