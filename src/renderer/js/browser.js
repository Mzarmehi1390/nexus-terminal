(() => {
  'use strict';

  // The browser is its own window, run by the main process. This module only opens,
  // focuses and hears about it, and keeps the sidebar button honest.
  const N = window.Nexus;
  const { $ } = N.util;
  const toggleBtn = $('#toggle-browser');

  function paint(open) {
    toggleBtn.classList.toggle('active', open);
    toggleBtn.title = open ? 'Close the browser' : 'Open the browser';
  }

  toggleBtn.addEventListener('click', async () => {
    try {
      paint((await N.bridge.toggleBrowser()) === 'open');
    } catch {
      // The bridge is unavailable; there is nothing to show.
    }
  });

  if (N.bridge.onBrowserClosed) N.bridge.onBrowserClosed(() => paint(false));

  N.browser = { toggle: () => toggleBtn.click() };
})();
