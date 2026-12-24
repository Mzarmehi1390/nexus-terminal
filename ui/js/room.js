(() => {
  'use strict';

  const N = window.Nexus;
  const { $, h, iconButton, ago } = N.util;
  const { store, config } = N;
  const invoke = N.bridge.invoke;

  const els = {
    grid: $('#room-grid'),
    stats: $('#room-stats'),
    back: $('#btn-back'),
    selectAll: $('#btn-select'),
    stopSelected: $('#btn-stop'),
    target: $('#target'),
    form: $('#broadcast'),
    prompt: $('#prompt'),
    send: $('#send'),
  };

  function loadHistory() {
    try {
      const list = JSON.parse(localStorage.getItem(config.HISTORY_KEY) || '[]');
      return Array.isArray(list) ? list.filter((t) => typeof t === 'string') : [];
    } catch {
      return [];
    }
  }

  let history = loadHistory();
  let historyIdx = -1;

  const targets = () => store.sessions.filter((s) => s.checked && !s.exited);

  function focus(s) {
    store.focused = store.focused === s ? null : s;
    N.view.render();
  }

  // One agent card: its checkbox, status, live terminal and footer.
  function card(s) {
    const expanded = store.focused === s;

    const check = h('input');
    check.type = 'checkbox';
    check.checked = s.checked;
    check.title = 'Include in broadcast';
    check.setAttribute('aria-label', 'Include in broadcast');
    check.addEventListener('change', () => {
      s.checked = check.checked;
      update();
    });

    const dot = h('span', 'dot ' + s.prev);
    const name = h('button', 'card-name', s.name);
    name.type = 'button';
    name.title = expanded ? 'Back to all agents' : 'Expand';
    name.addEventListener('click', () => focus(s));
    const stateEl = h('span', 'state ' + s.prev);
    stateEl.title = s.exact ? 'Reported by Claude Code hooks' : 'Guessed from the terminal text';

    const stop = iconButton('square', 'Stop (Ctrl+C)', () => {
      if (!s.exited) invoke('pty_write', { id: s.id, data: '\x03' }).catch(() => {});
    });
    const expand = iconButton(expanded ? 'shrink' : 'expand', expanded ? 'Back to all agents' : 'Expand', () => focus(s));
    const close = iconButton('x', 'Close', () => N.sessions.close(s));

    const head = h('div', 'card-head');
    head.append(check, dot, name, stateEl);
    if (s.cwd) {
      head.append(iconButton('compare', 'Show changes against the last commit', () => N.diff.open(s)));
    }
    head.append(stop, expand, close);

    const body = h('div', 'card-body');
    body.append(s.pane);

    const foot = h('div', 'card-foot');
    const root = h('div', 'card ' + s.prev);
    root.append(head, body, foot);

    s.card = { root, dot, stateEl, foot };
    s.cardName = name;
    return root;
  }

  // Rebuilds the grid: every agent, or only the expanded one.
  function build() {
    els.grid.replaceChildren();
    if (!store.sessions.length) {
      els.grid.append(h('p', 'room-empty muted', 'No agents yet. Start Claude Code or a shell from the sidebar; each one appears here.'));
    }
    for (const s of store.focused ? [store.focused] : store.sessions) els.grid.appendChild(card(s));
    els.grid.classList.toggle('focus', !!store.focused);
  }

  // Runs every second with the agent states: counts, card labels and the broadcast bar.
  function update() {
    const inRoom = document.body.dataset.view === 'room';
    const count = { working: 0, input: 0, idle: 0, exited: 0 };
    for (const s of store.sessions) {
      if (count[s.prev] !== undefined) count[s.prev]++;
      const c = s.card;
      if (!c) continue;
      c.root.className = 'card ' + s.prev;
      c.dot.className = 'dot ' + s.prev;
      c.stateEl.className = 'state ' + s.prev;
      c.stateEl.textContent = config.STATE[s.prev] || '';
      const diff = s.diff ? ` · ${s.diff}` : '';
      c.foot.textContent = `${s.sent} sent · ${s.lastOutput ? 'output ' + ago(s.lastOutput) : 'no output yet'}${diff}`;
    }
    if (!inRoom) return;

    const parts = [];
    if (count.input) parts.push(['stat-input', `${count.input} need input`]);
    if (count.working) parts.push(['stat-working', `${count.working} working`]);
    if (count.idle) parts.push(['stat-idle', `${count.idle} idle`]);
    if (count.exited) parts.push(['stat-exited', `${count.exited} exited`]);
    els.stats.replaceChildren();
    if (!parts.length) els.stats.textContent = 'No agents';
    for (const [cls, text] of parts) {
      if (els.stats.childNodes.length) els.stats.append(document.createTextNode(' · '));
      els.stats.append(h('span', cls, text));
    }

    const n = targets().length;
    els.target.textContent = n ? `Sending to ${n} agent${n === 1 ? '' : 's'}` : 'No agents selected';
    els.send.disabled = n === 0;
    els.stopSelected.disabled = n === 0;

    const all = store.sessions.length > 0 && store.sessions.every((s) => s.checked);
    els.selectAll.textContent = all ? 'Clear selection' : 'Select all';
    els.selectAll.disabled = store.sessions.length === 0;
  }

  function remember(text) {
    history = [text, ...history.filter((t) => t !== text)].slice(0, config.HISTORY_MAX);
    try {
      localStorage.setItem(config.HISTORY_KEY, JSON.stringify(history));
    } catch {
      // Storage is full or unavailable; the history lasts for this session.
    }
  }

  // One prompt to every checked, running agent. Each session has its own write
  // queue (paste, short pause, Enter), so prompts never interleave.
  function broadcast(text) {
    const list = targets();
    if (!list.length || !text.trim()) return;
    let sent = false;
    for (const s of list) {
      if (N.sessions.send(s, text)) sent = true;
    }
    if (!sent) return;
    remember(text);
    historyIdx = -1;
    els.prompt.value = '';
    autosize();
    update();
  }

  function autosize() {
    els.prompt.style.height = 'auto';
    els.prompt.style.height = Math.min(els.prompt.scrollHeight, 160) + 'px';
  }

  els.form.addEventListener('submit', (e) => {
    e.preventDefault();
    broadcast(els.prompt.value);
  });

  els.prompt.addEventListener('input', () => {
    historyIdx = -1;
    autosize();
  });

  els.prompt.addEventListener('keydown', (e) => {
    // While an IME (such as the Persian keyboard) is composing, Enter confirms the text instead of sending.
    if (e.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      broadcast(els.prompt.value);
    } else if (e.key === 'ArrowUp' && (els.prompt.value === '' || historyIdx >= 0) && history.length) {
      e.preventDefault();
      historyIdx = Math.min(historyIdx + 1, history.length - 1);
      els.prompt.value = history[historyIdx];
      autosize();
    } else if (e.key === 'ArrowDown' && historyIdx >= 0) {
      e.preventDefault();
      historyIdx--;
      els.prompt.value = historyIdx >= 0 ? history[historyIdx] : '';
      autosize();
    }
  });

  els.selectAll.addEventListener('click', () => {
    const all = store.sessions.length > 0 && store.sessions.every((s) => s.checked);
    for (const s of store.sessions) s.checked = !all;
    N.view.render();
  });

  els.stopSelected.addEventListener('click', () => {
    for (const s of targets()) invoke('pty_write', { id: s.id, data: '\x03' }).catch(() => {});
  });

  els.back.addEventListener('click', () => {
    store.focused = null;
    N.view.render();
  });

  N.room = { build, update };
})();
