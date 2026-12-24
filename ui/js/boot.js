(() => {
  'use strict';

  // Paints the stored theme before the first frame, so opening the window never
  // flashes the wrong colour. Runs synchronously from <head>.
  try {
    const pref = localStorage.getItem('nexus.theme') || 'system';
    const dark = pref === 'dark' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  } catch (e) {
    document.documentElement.dataset.theme = 'dark';
  }
})();
