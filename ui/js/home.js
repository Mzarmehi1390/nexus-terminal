(() => {
  'use strict';

  // The home page's search box: a full address opens as it is, a bare host gets
  // https (localhost gets http, which is what local dev servers speak), and
  // anything else is a Google search.
  const input = document.getElementById('q');
  const form = document.getElementById('f');

  function target(raw) {
    const value = raw.trim();
    if (!value) return '';
    if (/^https?:\/\//i.test(value)) return value;
    if (/^localhost(:\d+)?(\/|$)/i.test(value)) return 'http://' + value;
    if (/^127\.0\.0\.1(:\d+)?(\/|$)/i.test(value)) return 'http://' + value;
    if (!/\s/.test(value) && /\.[a-z]{2,}(:|\/|$)/i.test(value)) return 'https://' + value;
    return 'https://www.google.com/search?q=' + encodeURIComponent(value);
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const url = target(input.value);
    if (url) window.location.href = url;
  });
})();
