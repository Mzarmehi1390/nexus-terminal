'use strict';

const nexus = window.nexus;

const LABEL = { claude: 'Claude Code', powershell: 'PowerShell', cmd: 'Command Prompt' };
const STATE = { working: 'Working', input: 'Needs input', idle: 'Idle', exited: 'Exited' };
const THEME = {
  background: '#0c0e12',
  foreground: '#d7dce4',
  cursor: '#8ab4ff',
  selectionBackground: '#2b3648',
};
const SEARCH = 'https://www.google.com/search?q=';
const WORKING_MS = 2500;
const HISTORY_KEY = 'nexus.history';
const HISTORY_MAX = 50;
// Last lines of a terminal that show an agent waiting for an answer, such as a permission prompt.
const NEEDS_INPUT = /do you want|\(y\/n\)|\[y\/n\]|press enter|allow once|allow always|\?\s*$/i;

const $ = (sel) => document.querySelector(sel);

function h(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function iconButton(text, title, onClick) {
  const b = h('button', 'icon', text);
  b.title = title;
  b.addEventListener('click', onClick);
  return b;
}

function ago(t) {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return s + 's ago';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  return Math.floor(s / 3600) + 'h ago';
}

const el = {
  tabs: $('#tabs'),
  empty: $('#empty'),
  termHost: $('#term-host'),
  room: $('#room'),
  grid: $('#room-grid'),
  stats: $('#room-stats'),
  btnBack: $('#btn-back'),
  btnSelect: $('#btn-select'),
  btnStop: $('#btn-stop'),
  target: $('#target'),
  prompt: $('#prompt'),
  send: $('#send'),
  broadcast: $('#broadcast'),
  store: $('#pane-store'),
  segTerm: $('#seg-term'),
  segRoom: $('#seg-room'),
  browser: $('#browser'),
  web: $('#web'),
  url: $('#url'),
  status: $('#status'),
};

let history = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
const sessions = [];
let active = null;
let view = 'term'; // 'term' or 'room'
let focused = null; // the one agent shown full size in the room
let seq = 0;
let historyIdx = -1;

const find = (id) => sessions.find((s) => s.id === id);

/* Agent state: output in the last few seconds means working; a prompt waiting for an answer means input */

function tail(s, n = 4) {
  const b = s.term.buffer.active;
  const lines = [];
  for (let y = b.length - 1; y >= 0 && lines.length < n; y--) {
    const text = b.getLine(y)?.translateToString(true).trim();
    if (text) lines.unshift(text);
  }
  return lines.join('\n');
}

function state(s) {
  if (s.exited) return 'exited';
  if (Date.now() - s.lastOutput < WORKING_MS) return 'working';
  return NEEDS_INPUT.test(tail(s)) ? 'input' : 'idle';
}

// Desktop notification when an agent needs you or ends, while the window is in the background.
function notify(s, st) {
  if (document.hasFocus()) return;
  if (st === 'input') new Notification(s.name, { body: 'Waiting for your input' });
  if (st === 'exited') new Notification(s.name, { body: 'Session ended' });
}

/* Sessions */

async function newSession(profile) {
  const n = ++seq;
  const pane = h('div', 'pane');
  const term = new Terminal({
    cursorBlink: true,
    fontFamily: 'Cascadia Mono, Consolas, Tahoma, monospace',
    fontSize: 13,
    scrollback: 10000,
    theme: THEME,
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);

  const s = {
    id: 'p' + n,
    name: `${LABEL[profile]} ${n}`,
    profile,
    term,
    fit,
    pane,
    lastOutput: 0,
    exited: false,
    checked: true,
    sent: 0,
    prev: 'idle',
  };
  sessions.push(s);
  active = s;
  render();

  term.open(pane);
  term.attachCustomKeyEventHandler((e) => terminalKey(s, e));
  term.onData((d) => nexus.write(s.id, d));
  new ResizeObserver(() => fitSession(s)).observe(pane);

  try {
    await nexus.create(s.id, profile, term.cols, term.rows);
  } catch (err) {
    s.exited = true;
    term.write(`\r\n\x1b[31m${err.message}\x1b[0m\r\n`);
  }
  tick();
}

function fitSession(s) {
  if (!s.pane.isConnected || s.pane.offsetWidth === 0) return;
  try {
    s.fit.fit();
  } catch {
    return;
  }
  nexus.resize(s.id, s.term.cols, s.term.rows);
}

function closeSession(s) {
  nexus.kill(s.id);
  s.term.dispose();
  s.pane.remove();
  sessions.splice(sessions.indexOf(s), 1);
  if (active === s) active = sessions[sessions.length - 1] || null;
  if (focused === s) focused = null;
  render();
}

function select(s) {
  active = s;
  view = 'term';
  render();
}

function setView(v) {
  view = v;
  render();
}

function focusCard(s) {
  focused = focused === s ? null : s;
  render();
}

function cycle(dir) {
  if (!sessions.length) return;
  const i = sessions.indexOf(active);
  select(sessions[(i + dir + sessions.length) % sessions.length]);
}

function copy(s) {
  const text = s.term.getSelection();
  if (text) nexus.writeClipboard(text);
}

// Ctrl+C copies when text is selected, otherwise it reaches the shell.
// Shortcuts that belong to the app are left to the document listener below.
function terminalKey(s, e) {
  if (e.type !== 'keydown' || !e.ctrlKey) return true;
  const k = e.key.toLowerCase();
  if (e.shiftKey && k === 'c') { copy(s); return false; }
  if (!e.shiftKey && k === 'c' && s.term.hasSelection()) { copy(s); return false; }
  if (k === 'tab' || k === 'v' || (e.shiftKey && ['t', 'w', 'b', 'a'].includes(k))) return false;
  return true;
}

document.addEventListener('keydown', (e) => {
  if (!e.ctrlKey) return;
  const k = e.key.toLowerCase();
  if (k === 'tab') cycle(e.shiftKey ? -1 : 1);
  else if (e.shiftKey && k === 't') newSession('powershell');
  else if (e.shiftKey && k === 'w') { if (active) closeSession(active); }
  else if (e.shiftKey && k === 'b') toggleBrowser();
  else if (e.shiftKey && k === 'a') setView(view === 'room' ? 'term' : 'room');
  else return;
  e.preventDefault();
});

/* Rendering: each session's terminal pane is moved between the terminal view and its Room card */

function render() {
  for (const s of sessions) el.store.appendChild(s.pane);
  el.termHost.replaceChildren();
  el.grid.replaceChildren();

  const term = view === 'term';
  el.termHost.hidden = !term;
  el.room.hidden = term;
  el.empty.hidden = !term || sessions.length > 0;
  el.segTerm.classList.toggle('on', term);
  el.segRoom.classList.toggle('on', !term);
  el.btnBack.hidden = !focused;

  if (term) {
    if (active) el.termHost.appendChild(active.pane);
  } else {
    if (!sessions.length) {
      el.grid.append(h('p', 'room-empty muted', 'No agents yet. Start Claude Code or a shell from the sidebar; each one appears here.'));
    }
    for (const s of focused ? [focused] : sessions) el.grid.appendChild(card(s));
    el.grid.classList.toggle('focus', !!focused);
  }

  renderTabs();
  tick();
  requestAnimationFrame(() => {
    const visible = term ? (active ? [active] : []) : (focused ? [focused] : sessions);
    for (const s of visible) fitSession(s);
    if (term && active) active.term.focus();
  });
}

function renderTabs() {
  el.tabs.replaceChildren(...sessions.map((s) => {
    const t = h('div', 'tab' + (s === active ? ' active' : ''));
    s.tabDotEl = h('span', 'dot');
    const x = iconButton('×', 'Close', (e) => {
      e.stopPropagation();
      closeSession(s);
    });
    t.append(s.tabDotEl, h('span', '', s.name), x);
    t.addEventListener('click', () => select(s));
    return t;
  }));
}

function card(s) {
  const head = h('div', 'card-head');

  const check = h('input');
  check.type = 'checkbox';
  check.checked = s.checked;
  check.title = 'Include in broadcast';
  check.addEventListener('change', () => {
    s.checked = check.checked;
    tick();
  });

  s.dotEl = h('span', 'dot');
  const name = h('button', 'card-name', s.name);
  name.title = focused === s ? 'Back to all agents' : 'Expand';
  name.addEventListener('click', () => focusCard(s));
  s.stateEl = h('span', 'state');

  const stop = iconButton('■', 'Stop (Ctrl+C)', () => {
    if (!s.exited) nexus.write(s.id, '\x03');
  });
  const expand = iconButton(focused === s ? '⤡' : '⤢', focused === s ? 'Back to all agents' : 'Expand', () => focusCard(s));
  const close = iconButton('×', 'Close', () => closeSession(s));

  head.append(check, s.dotEl, name, s.stateEl, stop, expand, close);

  const body = h('div', 'card-body');
  body.append(s.pane);

  s.footEl = h('div', 'card-foot');
  s.cardEl = h('div', 'card');
  s.cardEl.append(head, body, s.footEl);
  return s.cardEl;
}

// Refreshes every status label once a second and notifies on the moments that need you.
function tick() {
  for (const s of sessions) {
    const st = state(s);
    if (st !== s.prev) {
      notify(s, st);
      s.prev = st;
    }
    if (s.tabDotEl) s.tabDotEl.className = 'dot ' + st;
    if (s.dotEl) s.dotEl.className = 'dot ' + st;
    if (s.stateEl) {
      s.stateEl.className = 'state ' + st;
      s.stateEl.textContent = STATE[st];
    }
    if (s.cardEl) s.cardEl.className = 'card ' + st;
    if (s.footEl) {
      s.footEl.textContent = `${s.sent} sent · ${s.lastOutput ? 'output ' + ago(s.lastOutput) : 'no output yet'}`;
    }
  }
  updateRoom();
}

function updateRoom() {
  const count = { working: 0, input: 0, idle: 0, exited: 0 };
  for (const s of sessions) count[s.prev]++;

  const parts = [];
  if (count.input) parts.push(`${count.input} need input`);
  if (count.working) parts.push(`${count.working} working`);
  if (count.idle) parts.push(`${count.idle} idle`);
  if (count.exited) parts.push(`${count.exited} exited`);
  el.stats.textContent = parts.join(' · ') || 'No agents';

  const targets = sessions.filter((s) => s.checked && !s.exited).length;
  el.target.textContent = targets
    ? `Sending to ${targets} agent${targets === 1 ? '' : 's'}`
    : 'No agents selected';
  el.send.disabled = targets === 0;

  const allChecked = sessions.length > 0 && sessions.every((s) => s.checked);
  el.btnSelect.textContent = allChecked ? 'Clear selection' : 'Select all';
  el.btnSelect.disabled = sessions.length === 0;
  el.btnStop.disabled = targets === 0;
}

/* Agent Room broadcast: one prompt to every checked, running agent */

function remember(text) {
  history = [text, ...history.filter((t) => t !== text)].slice(0, HISTORY_MAX);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
}

function broadcast(text) {
  const targets = sessions.filter((s) => s.checked && !s.exited);
  if (!targets.length || !text.trim()) return;
  for (const s of targets) {
    // Bracketed paste keeps a multi-line prompt in one piece; the Enter after it submits it.
    nexus.write(s.id, '\x1b[200~' + text + '\x1b[201~');
    setTimeout(() => nexus.write(s.id, '\r'), 120);
    s.sent++;
  }
  remember(text);
  historyIdx = -1;
  el.prompt.value = '';
  autosize();
  tick();
}

function autosize() {
  el.prompt.style.height = 'auto';
  el.prompt.style.height = Math.min(el.prompt.scrollHeight, 160) + 'px';
}

el.broadcast.addEventListener('submit', (e) => {
  e.preventDefault();
  broadcast(el.prompt.value);
});

el.prompt.addEventListener('input', () => {
  historyIdx = -1;
  autosize();
});

el.prompt.addEventListener('keydown', (e) => {
  // While an IME (such as the Persian keyboard) is composing, Enter confirms the text instead of sending.
  if (e.isComposing) return;
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    broadcast(el.prompt.value);
  } else if (e.key === 'ArrowUp' && (el.prompt.value === '' || historyIdx >= 0) && history.length) {
    e.preventDefault();
    historyIdx = Math.min(historyIdx + 1, history.length - 1);
    el.prompt.value = history[historyIdx];
  } else if (e.key === 'ArrowDown' && historyIdx >= 0) {
    e.preventDefault();
    historyIdx--;
    el.prompt.value = historyIdx >= 0 ? history[historyIdx] : '';
  }
});

el.btnSelect.addEventListener('click', () => {
  const all = sessions.every((s) => s.checked);
  for (const s of sessions) s.checked = !all;
  render();
});

el.btnStop.addEventListener('click', () => {
  for (const s of sessions) {
    if (s.checked && !s.exited) nexus.write(s.id, '\x03');
  }
});

el.btnBack.addEventListener('click', () => {
  focused = null;
  render();
});

/* Built-in browser */

function toggleBrowser() {
  el.browser.hidden = !el.browser.hidden;
  if (!el.browser.hidden) el.url.focus();
}

function navigate(input) {
  const q = input.trim();
  if (!q) return;
  let target;
  if (/^https?:\/\//i.test(q)) target = q;
  else if (/^localhost(:\d+)?(\/|$)/i.test(q)) target = 'http://' + q;
  else if (!/\s/.test(q) && /\.[a-z]{2,}(\/|:|$)/i.test(q)) target = 'https://' + q;
  else target = SEARCH + encodeURIComponent(q);
  el.web.src = target;
}

el.web.addEventListener('did-navigate', (e) => { el.url.value = e.url; });

/* System status */

const gb = (n) => (n / 1024 ** 3).toFixed(1) + ' GB';

function uptime(sec) {
  const d = Math.floor(sec / 86400);
  const hr = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return (d ? d + 'd ' : '') + hr + 'h ' + m + 'm';
}

function meter(label, pct, text) {
  const m = h('div', 'meter');
  const row = h('div', 'row');
  row.append(h('span', '', label), h('span', '', text));
  const bar = h('div', 'bar');
  const fill = h('i');
  fill.style.width = Math.min(100, pct) + '%';
  bar.append(fill);
  m.append(row, bar);
  return m;
}

function renderStatus(s) {
  el.status.replaceChildren();
  if (!s) return;
  const mem = Math.round((s.memUsed / s.memTotal) * 100);
  el.status.append(
    h('div', 'host', s.host),
    h('div', '', s.platform),
    meter('CPU', s.cpu, s.cpu + '%'),
    meter('Memory', mem, `${gb(s.memUsed)} / ${gb(s.memTotal)}`),
    h('div', 'uptime', `Uptime ${uptime(s.uptime)} · ${s.sessions} open`),
  );
}

async function pollStatus() {
  try {
    renderStatus(await nexus.status());
  } catch {
    // Keep the last reading.
  }
}

/* Wiring */

nexus.onData((id, data) => {
  const s = find(id);
  if (!s) return;
  s.lastOutput = Date.now();
  s.term.write(data);
});

nexus.onExit((id, code) => {
  const s = find(id);
  if (!s) return;
  s.exited = true;
  s.term.write(`\r\n\x1b[90m[process exited with code ${code}]\x1b[0m\r\n`);
  tick();
});

document.querySelectorAll('[data-new]').forEach((b) => {
  b.addEventListener('click', () => newSession(b.dataset.new));
});

$('#seg-term').addEventListener('click', () => setView('term'));
$('#seg-room').addEventListener('click', () => setView('room'));
$('#go-room').addEventListener('click', () => setView('room'));
$('#toggle-browser').addEventListener('click', toggleBrowser);

$('#url-form').addEventListener('submit', (e) => {
  e.preventDefault();
  navigate(el.url.value);
});

setInterval(tick, 1000);
pollStatus();
setInterval(pollStatus, 2000);
render();
