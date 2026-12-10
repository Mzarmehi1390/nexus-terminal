(() => {
  'use strict';

  const N = window.Nexus;
  const { $ } = N.util;
  const panel = $('#browser');
  const form = $('#url-form');
  const url = $('#url');
  const web = $('#web');

  function toggle() {
    panel.hidden = !panel.hidden;
    if (!panel.hidden) url.focus();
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

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const t = target(url.value);
    if (t) web.src = t;
  });

  web.addEventListener('did-navigate', (e) => {
    url.value = e.url;
  });

  $('#toggle-browser').addEventListener('click', toggle);

  N.browser = { toggle };
})();
