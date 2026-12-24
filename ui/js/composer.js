(() => {
  'use strict';

  const N = window.Nexus;
  const { $ } = N.util;
  const form = $('#composer');
  const input = $('#composer-input');
  const sendBtn = $('#composer-send');
  const KEY = N.config.COMPOSER_KEY;

  let history = [];
  let idx = -1;

  const visible = () => document.body.dataset.composer !== 'off';

  function paintToggle() {
    const btn = $('#toggle-composer');
    if (!btn) return;
    const on = visible();
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.title = on ? 'Hide the input bar' : 'Show the input bar';
  }

  // The switch lives in Settings and in the top bar; both call this.
  function setVisible(on) {
    document.body.dataset.composer = on ? 'on' : 'off';
    try {
      localStorage.setItem(KEY, on ? 'on' : 'off');
    } catch {
      // Storage is unavailable; the choice lasts until the app closes.
    }
    paintToggle();
    if (N.settings) N.settings.paint();
    // No full re-render: only the stage height changed. Refit the terminals.
    requestAnimationFrame(() => {
      for (const s of N.store.sessions) N.sessions.fit(s);
    });
  }

  // The bar always names the session it sends to, so a prompt never lands somewhere unexpected.
  function sync() {
    const s = N.store.active;
    const ok = !!s && !s.exited;
    sendBtn.disabled = !ok;
    input.disabled = !ok;
    input.placeholder = ok
      ? `Send to ${s.name} — Enter sends, Shift+Enter adds a line`
      : 'Start a session to type here';
  }

  function autosize() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 120) + 'px';
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const s = N.store.active;
    if (!s || s.exited) return;
    const text = input.value;
    if (!text.trim()) return;
    if (!N.sessions.send(s, text)) return;
    history = [text, ...history.filter((t) => t !== text)].slice(0, 50);
    idx = -1;
    input.value = '';
    autosize();
    sync();
  });

  input.addEventListener('input', autosize);

  input.addEventListener('keydown', (e) => {
    // While an IME (the Persian keyboard, for instance) is composing, Enter confirms the text.
    if (e.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      form.requestSubmit();
    } else if (e.key === 'ArrowUp' && (input.value === '' || idx >= 0) && history.length) {
      e.preventDefault();
      idx = Math.min(idx + 1, history.length - 1);
      input.value = history[idx];
      autosize();
    } else if (e.key === 'ArrowDown' && idx >= 0) {
      e.preventDefault();
      idx--;
      input.value = idx >= 0 ? history[idx] : '';
      autosize();
    }
  });

  $('#toggle-composer').addEventListener('click', () => setVisible(!visible()));

  let stored = 'on';
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'on' || v === 'off') stored = v;
  } catch {
    // Start with the bar visible.
  }
  setVisible(stored === 'on');
  sync();

  N.composer = { sync, setVisible, visible, toggle: () => setVisible(!visible()) };
})();
