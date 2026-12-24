(() => {
  'use strict';

  // The editor is a side panel like the browser, not a modal: it opens and closes
  // from its own toolbar, so it can stay open next to a terminal while an agent
  // works. It tracks unsaved changes and saves with Ctrl+S as well as the button.
  const N = window.Nexus;
  const { $ } = N.util;
  const panel = $('#editor');
  const path = $('#ed-path');
  const area = $('#ed-area');
  const status = $('#ed-status');
  const goBtn = $('#go-editor');
  const DEFAULT = 'Enter a path and press Open. Only plain text up to 2 MB.';
  let current = ''; // the file the editor has open, empty until one is opened
  let dirty = false;

  function paint(active) {
    goBtn.classList.toggle('active', active);
  }

  function setStatus(text, isDirty) {
    status.textContent = text;
    status.classList.toggle('dirty', !!isDirty);
  }

  function open() {
    panel.hidden = false;
    paint(true);
    path.focus();
    path.select();
  }

  function close() {
    panel.hidden = true;
    paint(false);
    area.value = '';
    current = '';
    dirty = false;
    setStatus(DEFAULT, false);
  }

  goBtn.addEventListener('click', () => {
    if (panel.hidden) open();
    else close();
  });

  $('#ed-close').addEventListener('click', close);

  async function load() {
    const p = path.value.trim();
    if (!p) return;
    setStatus('Opening…', false);
    try {
      const r = await N.bridge.invoke('file_read', { path: p });
      current = p;
      area.value = r.content;
      dirty = false;
      setStatus(`${(r.size / 1024).toFixed(1)} KB · ${p}`, false);
    } catch (err) {
      current = '';
      dirty = false;
      setStatus(err && err.message ? err.message : String(err), true);
    }
  }

  async function save() {
    if (!current) {
      setStatus('Open a file first', true);
      return;
    }
    try {
      await N.bridge.invoke('file_write', { path: current, text: area.value });
      dirty = false;
      setStatus(`Saved · ${current}`, false);
    } catch (err) {
      setStatus(`Cannot save: ${err && err.message ? err.message : String(err)}`, true);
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

  area.addEventListener('input', () => {
    if (current && !dirty) {
      dirty = true;
      setStatus(`Modified — Ctrl+S to save · ${current}`, true);
    }
  });

  area.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      save();
    }
  });
})();
