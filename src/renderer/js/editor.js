(() => {
  'use strict';

  // The editor is a side panel like the browser, not a modal: it opens and closes from its
  // own toolbar, so it can stay open next to a terminal while the agent works.
  const N = window.Nexus;
  const { $ } = N.util;
  const panel = $('#editor');
  const path = $('#ed-path');
  const area = $('#ed-area');
  const status = $('#ed-status');
  const goBtn = $('#go-editor');
  let current = ''; // the file the editor has open, empty until one is opened

  function paint(active) {
    goBtn.classList.toggle('active', active);
  }

  function open() {
    panel.hidden = false;
    paint(true);
    path.focus();
  }

  function close() {
    panel.hidden = true;
    paint(false);
    area.value = '';
    current = '';
    status.textContent = 'Enter a path and press Open. Only plain text up to 2 MB.';
  }

  goBtn.addEventListener('click', () => {
    if (panel.hidden) open();
    else close();
  });

  $('#ed-close').addEventListener('click', close);

  async function load() {
    const p = path.value.trim();
    if (!p) return;
    status.textContent = 'Opening…';
    try {
      const r = await N.bridge.readFile(p);
      current = p;
      area.value = r.content;
      status.textContent = `${(r.size / 1024).toFixed(1)} KB · ${p}`;
    } catch (err) {
      current = '';
      status.textContent = err.message;
    }
  }

  async function save() {
    if (!current) {
      status.textContent = 'Open a file first';
      return;
    }
    try {
      await N.bridge.writeFile(current, area.value);
      status.textContent = `Saved · ${current}`;
    } catch (err) {
      status.textContent = `Cannot save: ${err.message}`;
    }
  }

  $('#ed-open').addEventListener('click', load);
  $('#ed-save').addEventListener('click', save);

  path.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      load();
    }
  });
})();
