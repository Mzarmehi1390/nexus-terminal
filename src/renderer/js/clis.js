(() => {
  'use strict';

  const N = window.Nexus;
  const { $, h, iconButton } = N.util;
  const KEY = 'nexus.clis';
  const list = $('#clis');
  const dialog = $('#cli-dialog');
  const form = $('#cli-form');
  const name = $('#cli-name');
  const command = $('#cli-command');

  function load() {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) || '[]');
      return Array.isArray(saved)
        ? saved.filter((c) => c && typeof c.name === 'string' && typeof c.command === 'string')
        : [];
    } catch {
      return [];
    }
  }

  let clis = load();

  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(clis));
    } catch {
      // Storage is unavailable; the list lasts until the app closes.
    }
  }

  function render() {
    list.replaceChildren(...clis.map((c, i) => {
      const start = h('button', 'side-btn cli-name', c.name);
      start.title = c.command;
      start.addEventListener('click', () => N.sessions.create({ name: c.name, command: c.command }));

      const remove = iconButton('×', 'Remove', () => {
        clis.splice(i, 1);
        save();
        render();
      });

      const row = h('div', 'cli-row');
      row.append(start, remove);
      return row;
    }));
  }

  $('#add-cli').addEventListener('click', () => {
    form.reset();
    dialog.showModal();
    name.focus();
  });

  dialog.addEventListener('close', () => {
    if (dialog.returnValue !== 'ok') return;
    clis.push({ name: name.value.trim(), command: command.value.trim() });
    save();
    render();
  });

  render();
})();
