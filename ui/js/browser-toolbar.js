(() => {
  'use strict';

  // The browser window's toolbar page. The page itself lives in a second webview
  // below this bar; this page only sends actions and shows the current address.
  const N = window.Nexus;
  const { $, icon } = N.util;
  const input = $('#url');
  const back = $('#back');
  const fwd = $('#fwd');

  const ICONS = { back: 'arrow-left', fwd: 'arrow-right', reload: 'rotate', home: 'home', close: 'x' };
  for (const [id, name] of Object.entries(ICONS)) {
    const el = document.getElementById(id);
    if (el && !el.querySelector('svg')) el.appendChild(icon(name));
  }

  // A full address opens as it is, a bare host gets https (localhost gets http),
  // anything else is a search.
  function target(raw) {
    const q = raw.trim();
    if (!q) return '';
    if (/^https?:\/\//i.test(q)) return q;
    if (/^localhost(:\d+)?(\/|$)/i.test(q)) return 'http://' + q;
    if (/^127\.0\.0\.1(:\d+)?(\/|$)/i.test(q)) return 'http://' + q;
    if (!/\s/.test(q) && /\.[a-z]{2,}(:|\/|$)/i.test(q)) return 'https://' + q;
    return 'https://www.google.com/search?q=' + encodeURIComponent(q);
  }

  // Called from Rust (webview.eval) on every navigation.
  window.__browserState = (s) => {
    if (!s) return;
    if (document.activeElement !== input) input.value = s.url || '';
    back.disabled = !s.canBack;
    fwd.disabled = !s.canFwd;
  };

  window.__browserTheme = (mode) => {
    document.documentElement.dataset.theme = mode;
    document.documentElement.style.colorScheme = mode;
  };

  const act = (action, arg) => N.bridge.invoke('browser_action', { action, arg }).catch(() => {});

  back.addEventListener('click', () => act('back'));
  fwd.addEventListener('click', () => act('forward'));
  document.getElementById('reload').addEventListener('click', () => act('reload'));
  document.getElementById('home').addEventListener('click', () => act('home'));
  document.getElementById('close').addEventListener('click', () => act('close'));

  document.getElementById('f').addEventListener('submit', (e) => {
    e.preventDefault();
    const t = target(input.value);
    if (t) {
      act('navigate', t);
      input.blur();
    }
  });

  input.addEventListener('focus', () => input.select());

  N.bridge.invoke('browser_state').then(window.__browserState).catch(() => {});
  N.bridge.invoke('theme_get').then((dark) => window.__browserTheme(dark ? 'dark' : 'light')).catch(() => {});
})();
