(() => {
  'use strict';

  const N = window.Nexus;
  const { $ } = N.util;
  const dialog = $('#editor-dialog');
  const path = $('#ed-path');
  const area = $('#ed-area');
  const status = $('#ed-status');
  let current = ''; // the file the editor has open, empty until one is opened

  $('#go-editor').addEventListener('click', () => {
    dialog.showModal();
    $('#go-editor').classList.add('active');
    path.focus();
  });

  // The sidebar keeps showing that the editor is open behind the dialog.
  // Closing empties the text first: a dialog holding megabytes repaints slowly otherwise.
  function closeDialog() {
    dialog.close();
  }

  dialog.addEventListener('close', () => {
    $('#go-editor').classList.remove('active');
    area.value = '';
    current = '';
    status.textContent = 'Enter a path and press Open. Only plain text up to 2 MB.';
  });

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
  $('#ed-close').addEventListener('click', closeDialog);
  dialog.addEventListener('cancel', closeDialog);

  path.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      load();
    }
  });
})();