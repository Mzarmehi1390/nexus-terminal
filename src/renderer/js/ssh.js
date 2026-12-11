(() => {
  'use strict';

  const N = window.Nexus;
  const { $, h, iconButton } = N.util;
  const KEY = 'nexus.ssh';
  const list = $('#ssh-list');
  const dialog = $('#ssh-dialog');
  const form = $('#ssh-form');

  function load() {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) || '[]');
      return Array.isArray(saved)
        ? saved.filter((c) => c && typeof c.host === 'string')
        : [];
    } catch {
      return [];
    }
  }

  let conns = load();

  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(conns));
    } catch {
      // Storage is unavailable; the list lasts until the app closes.
    }
  }

  // The command ssh.exe runs, exactly like any other CLI: options first, then user@host.
  function command(c) {
    const parts = ['ssh'];
    if (c.port && String(c.port) !== '22') parts.push(`-p ${Number(c.port) || 22}`);
    if (c.key) parts.push(`-i "${c.key}"`);
    parts.push(c.user ? `${c.user}@${c.host}` : c.host);
    return parts.join(' ');
  }

  function label(c) {
    return c.name || c.host;
  }

  function render() {
    list.replaceChildren(...conns.map((c, i) => {
      const start = h('button', 'side-btn cli-name', label(c));
      start.title = command(c);
      start.addEventListener('click', () => N.sessions.create({ name: label(c), command: command(c) }));

      const remove = iconButton('×', 'Remove', () => {
        conns.splice(i, 1);
        save();
        render();
      });

      const row = h('div', 'cli-row');
      row.append(start, remove);
      return row;
    }));
  }

  $('#add-ssh').addEventListener('click', () => {
    form.reset();
    $('#ssh-port').value = '22';
    dialog.showModal();
    $('#ssh-host').focus();
  });

  dialog.addEventListener('close', () => {
    if (dialog.returnValue !== 'ok') return;
    const host = $('#ssh-host').value.trim();
    if (!host) return;
    conns.push({
      name: $('#ssh-name').value.trim(),
      host,
      user: $('#ssh-user').value.trim(),
      port: $('#ssh-port').value.trim(),
      key: $('#ssh-key').value.trim(),
    });
    save();
    render();
  });

  render();
})();