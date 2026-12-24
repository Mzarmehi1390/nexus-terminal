(() => {
  'use strict';

  // The browser is its own window, run by the main process. This module opens,
  // closes and keeps the sidebar button honest. Clicking the button again closes
  // the browser window, matching its tooltip.
  const N = window.Nexus;
  const { $ } = N.util;
  const toggleBtn = $('#toggle-browser');

  function paint(open) {
    toggleBtn.classList.toggle('active', open);
    toggleBtn.title = open ? 'Close the browser' : 'Open the built-in browser';
  }

  toggleBtn.addEventListener('click', async () => {
    try {
      const result = await N.bridge.invoke('browser_toggle');
      paint(result === 'open');
    } catch {
      paint(false);
    }
  });

  N.bridge.listen('browser:closed', () => paint(false));

  N.browser = { toggle: () => toggleBtn.click() };
})();
