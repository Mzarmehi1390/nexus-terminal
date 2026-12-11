(() => {
  'use strict';

  const N = window.Nexus;
  const { $ } = N.util;
  const panel = $('#browser');
  const form = $('#url-form');
  const url = $('#url');
  const web = $('#web');
  const progress = $('#br-progress');
  const errorBox = $('#br-error');
  const errorText = $('#br-error-text');
  const back = $('#br-back');
  const forward = $('#br-fwd');
  const reload = $('#br-reload');
  const toggleBtn = $('#toggle-browser');

  // The home page the app serves itself: a search box with quick links.
  const HOME = 'nexus://home';
  const KEY = 'nexus.browser.url';

  function remember() {
    try {
      const u = web.getURL();
      if (u && u !== 'about:blank') localStorage.setItem(KEY, u);
    } catch {
      // Storage is unavailable; the page is not remembered.
    }
  }

  // The address bar shows nothing on the home page.
  function paintUrl() {
    const u = web.getURL();
    url.value = u === HOME ? '' : u;
  }

  // A full address opens as it is, a bare host gets https, and anything else is a search.
  function target(input) {
    const q = input.trim();
    if (!q) return '';
    if (/^https?:\/\//i.test(q)) return q;
    if (/^localhost(:\d+)?(\/|$)/i.test(q)) return 'http://' + q;
    if (!/\s/.test(q) && /\.[a-z]{2,}(\/|:|$)/i.test(q)) return 'https://' + q;
    return N.config.SEARCH + encodeURIComponent(q);
  }

  function loading(on) {
    progress.hidden = !on;
  }

  function failed(err) {
    // Aborted loads are a new navigation starting, not a broken page.
    if (err && (err.errorCode === -3 || err.errorDescription === 'ERR_ABORTED')) return;
    errorBox.hidden = false;
    errorText.textContent = err ? `${err.errorDescription || ''} (${err.errorCode})`.trim() : '';
  }

  function hidButtons() {
    try {
      back.disabled = !web.canGoBack();
      forward.disabled = !web.canGoForward();
    } catch {
      // The webview is still attaching.
    }
  }

  function toggle() {
    panel.hidden = !panel.hidden;
    toggleBtn.classList.toggle('active', !panel.hidden);
    if (!panel.hidden) {
      if (!web.getURL() || web.getURL() === 'about:blank') {
        let saved = '';
        try {
          saved = localStorage.getItem(KEY) || '';
        } catch {
          // Storage is unavailable; the home page opens.
        }
        web.src = target(saved) || HOME;
      }
      url.focus();
    }
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const t = target(url.value);
    if (t) {
      errorBox.hidden = true;
      web.src = t;
    }
  });

  back.addEventListener('click', () => web.goBack());
  forward.addEventListener('click', () => web.goForward());
  reload.addEventListener('click', () => {
    errorBox.hidden = true;
    web.reload();
  });
  $('#br-close').addEventListener('click', toggle);
  $('#br-retry').addEventListener('click', () => {
    errorBox.hidden = true;
    web.reload();
  });

  ['did-start-loading', 'did-navigate', 'did-navigate-in-page'].forEach((ev) =>
    web.addEventListener(ev, () => {
      errorBox.hidden = true;
      loading(true);
      paintUrl();
      hidButtons();
      remember();
    }));

  ['did-stop-loading'].forEach((ev) =>
    web.addEventListener(ev, () => {
      loading(false);
      hidButtons();
    }));

  web.addEventListener('did-fail-load', failed);

  $('#toggle-browser').addEventListener('click', toggle);

  N.browser = { toggle, };
})();