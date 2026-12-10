(() => {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));

  const el = {
    tabs: $('#tabs'),
    empty: $('#empty'),
    terminals: $('#terminals'),
    browser: $('#browser'),
    frame: $('#frame'),
    url: $('#url'),
    external: $('#external'),
    status: $('#status'),
    settings: $('#settings'),
    serverInput: $('#server-input'),
    tokenInput: $('#token-input'),
    keys: $('#keys'),
  };

  const DEFAULT_SERVER = 'http://localhost:7681';

  const config = {
    get server() { return localStorage.getItem('nexus.server') || DEFAULT_SERVER; },
    get token() { return localStorage.getItem('nexus.token') || ''; },
    save(server, token) {
      localStorage.setItem('nexus.server', server.trim().replace(/\/+$/, ''));
      localStorage.setItem('nexus.token', token.trim());
    },
  };

  const THEME = {
    background: '#0c0e12',
    foreground: '#d7dce4',
    cursor: '#8ab4ff',
    selectionBackground: '#2b3648',
  };

  const KEYS = {
    Esc: '\x1b', Tab: '\t', Enter: '\r', 'Ctrl-C': '\x03', 'Ctrl-D': '\x04', 'Ctrl-L': '\x0c',
    Up: '\x1b[A', Down: '\x1b[B', Right: '\x1b[C', Left: '\x1b[D',
  };

  const tabs = [];
  let active = null;
  let counter = 0;

  /* Terminal tabs */

  function newTab(profile) {
    if (!config.token) { openSettings(); return; }

    const n = ++counter;
    const label = profile === 'claude' ? 'Claude' : 'Shell';

    const pane = document.createElement('div');
    pane.className = 'pane';
    el.terminals.appendChild(pane);

    const term = new Terminal({
      cursorBlink: true,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      fontSize: 13,
      scrollback: 5000,
      theme: THEME,
    });
    const fit = new FitAddon.FitAddon();
    term.loadAddon(fit);
    term.open(pane);

    const tab = { n, label, profile, term, fit, pane, ws: null, opened: false };
    tabs.push(tab);

    term.attachCustomKeyEventHandler((e) => {
      if (e.type === 'keydown' && e.ctrlKey && e.shiftKey) {
        const k = e.key.toUpperCase();
        if (k === 'T') { newTab('shell'); return false; }
        if (k === 'W') { closeTab(tab); return false; }
        if (k === 'B') { toggleBrowser(); return false; }
      }
      return true;
    });
    term.onData((d) => send(tab, { t: 'i', d }));

    connect(tab);
    activate(tab);
    return tab;
  }

  function connect(tab) {
    const url = new URL(config.server);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.pathname = '/term';
    url.search = new URLSearchParams({ token: config.token, profile: tab.profile }).toString();

    const ws = new WebSocket(url.toString());
    tab.ws = ws;
    ws.onopen = () => { tab.opened = true; sendResize(tab); };
    ws.onmessage = (e) => tab.term.write(e.data);
    ws.onclose = () => {
      tab.term.write(tab.opened
        ? '\r\n\x1b[90m[disconnected]\x1b[0m\r\n'
        : '\r\n\x1b[31mCould not connect. Check the server address and token in Settings.\x1b[0m\r\n');
    };
  }

  function send(tab, msg) {
    if (tab.ws && tab.ws.readyState === WebSocket.OPEN) tab.ws.send(JSON.stringify(msg));
  }

  function sendResize(tab) {
    send(tab, { t: 'r', c: tab.term.cols, r: tab.term.rows });
  }

  function fitActive() {
    if (!active) return;
    active.fit.fit();
    sendResize(active);
  }

  function activate(tab) {
    active = tab;
    for (const t of tabs) t.pane.classList.toggle('active', t === tab);
    el.empty.hidden = true;
    renderTabs();
    requestAnimationFrame(() => {
      fitActive();
      tab.term.focus();
    });
  }

  function closeTab(tab) {
    const i = tabs.indexOf(tab);
    if (i < 0) return;
    tabs.splice(i, 1);
    if (tab.ws) {
      tab.ws.onclose = null;
      tab.ws.close();
    }
    tab.term.dispose();
    tab.pane.remove();
    if (active === tab) {
      active = null;
      if (tabs.length) activate(tabs[Math.min(i, tabs.length - 1)]);
    }
    el.empty.hidden = tabs.length > 0;
    renderTabs();
  }

  function renderTabs() {
    el.tabs.replaceChildren(...tabs.map((t) => {
      const b = document.createElement('div');
      b.className = 'tab' + (t === active ? ' active' : '');

      const name = document.createElement('span');
      name.textContent = `${t.label} ${t.n}`;

      const x = document.createElement('button');
      x.className = 'x';
      x.title = 'Close';
      x.textContent = '×';
      x.onclick = (e) => { e.stopPropagation(); closeTab(t); };

      b.append(name, x);
      b.onclick = () => activate(t);
      return b;
    }));
  }

  /* Built-in browser */

  function toggleBrowser() {
    el.browser.hidden = !el.browser.hidden;
    if (!el.browser.hidden) el.url.focus();
    requestAnimationFrame(fitActive);
  }

  function navigate(input) {
    const q = input.trim();
    if (!q) return;
    let target;
    if (/^https?:\/\//i.test(q)) target = q;
    else if (/^localhost(:\d+)?(\/|$)/i.test(q)) target = 'http://' + q;
    else if (!/\s/.test(q) && /\.[a-z]{2,}(\/|$|:)/i.test(q)) target = 'https://' + q;
    else target = 'https://www.google.com/search?q=' + encodeURIComponent(q);

    el.url.value = target;
    el.external.href = target;
    el.frame.src = target;
  }

  /* System status */

  const fmtGB = (n) => (n / 1024 ** 3).toFixed(1) + ' GB';

  function fmtUptime(s) {
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    return (d ? d + 'd ' : '') + h + 'h ' + m + 'm';
  }

  function meter(label, pct, text) {
    return `<div class="meter">
      <div class="row"><span>${esc(label)}</span><span>${esc(text)}</span></div>
      <div class="bar"><i style="width:${Math.min(100, pct)}%"></i></div>
    </div>`;
  }

  function renderStatus(s) {
    if (!s) {
      el.status.innerHTML = '<p class="muted">Offline</p>';
      return;
    }
    const mem = Math.round((s.memUsed / s.memTotal) * 100);
    el.status.innerHTML = `
      <p class="host">${esc(s.host)}</p>
      <p class="muted">${esc(s.platform)}</p>
      ${meter('CPU', s.cpu, s.cpu + '%')}
      ${meter('Memory', mem, fmtGB(s.memUsed) + ' / ' + fmtGB(s.memTotal))}
      <p class="muted" style="margin-top:12px">Uptime ${fmtUptime(s.uptime)} · ${s.sessions} open</p>`;
  }

  async function pollStatus() {
    if (!config.token) { renderStatus(null); return; }
    try {
      const r = await fetch(config.server + '/api/status', {
        headers: { Authorization: 'Bearer ' + config.token },
      });
      renderStatus(r.ok ? await r.json() : null);
    } catch {
      renderStatus(null);
    }
  }

  /* Settings */

  function openSettings() {
    el.serverInput.value = config.server;
    el.tokenInput.value = config.token;
    el.settings.showModal();
  }

  el.settings.addEventListener('close', () => {
    if (el.settings.returnValue !== 'ok') return;
    config.save(el.serverInput.value || DEFAULT_SERVER, el.tokenInput.value);
    pollStatus();
  });

  /* Wiring */

  document.querySelectorAll('[data-new]').forEach((b) => {
    b.addEventListener('click', () => newTab(b.dataset.new));
  });

  $('#toggle-browser').addEventListener('click', toggleBrowser);
  $('#open-settings').addEventListener('click', openSettings);

  $('#url').closest('form').addEventListener('submit', (e) => {
    e.preventDefault();
    navigate(el.url.value);
  });

  // Keep focus in the terminal when a quick key is tapped.
  el.keys.addEventListener('mousedown', (e) => e.preventDefault());
  el.keys.addEventListener('click', (e) => {
    const b = e.target.closest('[data-k]');
    if (!b || !active) return;
    send(active, { t: 'i', d: KEYS[b.dataset.k] });
    active.term.focus();
  });

  new ResizeObserver(() => fitActive()).observe(el.terminals);

  pollStatus();
  setInterval(pollStatus, 3000);
})();
