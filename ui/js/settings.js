(() => {
  'use strict';

  // The settings dialog: theme, the terminal text fix and the input bar in one
  // place. The gear button in the top bar opens it; every change applies at once.
  const N = window.Nexus;
  const { $, $$ } = N.util;
  const dialog = $('#settings-dialog');
  const themeButtons = $$('[data-theme-choice]');
  const rtl = $('#set-rtl');
  const composer = $('#set-composer');

  function paintTheme() {
    const pref = N.theme ? N.theme.preference() : 'system';
    for (const b of themeButtons) {
      const on = b.dataset.themeChoice === pref;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  function paint() {
    paintTheme();
    rtl.checked = N.rtl ? N.rtl.enabled() : true;
    composer.checked = document.body.dataset.composer !== 'off';
  }

  for (const b of themeButtons) {
    b.addEventListener('click', () => {
      if (N.theme) N.theme.set(b.dataset.themeChoice);
      paintTheme();
    });
  }

  rtl.addEventListener('change', () => {
    if (N.rtl) N.rtl.setEnabled(rtl.checked);
  });

  composer.addEventListener('change', () => {
    if (N.composer) N.composer.setVisible(composer.checked);
  });

  $('#btn-settings').addEventListener('click', () => {
    paint();
    dialog.showModal();
  });

  $('#settings-close').addEventListener('click', () => dialog.close());

  $('#settings-form').addEventListener('submit', (e) => e.preventDefault());

  paint();

  N.settings = { paint };
})();
