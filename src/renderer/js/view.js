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

  // Shows the active terminal, or the room. Every terminal pane is moved to the place its view needs;
  // the panes themselves are never recreated, so each keeps its scrollback.
  function render() {
    const { sessions, active, focused } = store;
    const term = store.view === 'term';

    for (const s of sessions) els.parked.appendChild(s.pane);
    els.termHost.replaceChildren();
    els.termHost.hidden = !term;
    els.room.hidden = term;
    els.empty.hidden = !term || sessions.length > 0;
    els.segTerm.classList.toggle('on', term);
    els.segRoom.classList.toggle('on', !term);
    els.btnBack.hidden = !focused;
    for (const s of sessions) s.tab.classList.toggle('active', s === active);

    if (term) {
      if (active) els.termHost.appendChild(active.pane);
    } else {
      N.room.build();
    }
    N.agents.tick();

    requestAnimationFrame(() => {
      const shown = term ? (active ? [active] : []) : (focused ? [focused] : sessions);
      for (const s of shown) N.sessions.fit(s);
      if (term && active) active.term.focus();
    });
  }

  function setView(v) {
    store.view = v;
    render();
  }

  els.segTerm.addEventListener('click', () => setView('term'));
  els.segRoom.addEventListener('click', () => setView('room'));

  N.view = { addTab, render, setView };
})();
