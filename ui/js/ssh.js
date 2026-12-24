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

  const safeHost = /^[A-Za-z0-9._:\-\[\]]+$/;
  const safeUser = /^[A-Za-z0-9._\-]+$/;

  // The command ssh.exe runs, exactly like any other CLI: options first, then
  // user@host. Every field is validated so a saved connection can never smuggle
  // extra shell text into the command line.
  function command(c) {
    const parts = ['ssh'];
    const port = Number(c.port) || 22;
    if (port !== 22 && port >= 1 && port <= 65535) parts.push(`-p ${port}`);
    if (c.key) {
      const key = String(c.key).replace(/"/g, '').trim();
      if (key) parts.push(`-i "${key}"`);
    }
    const host = safeHost.test(c.host) ? c.host : '';
    if (!host) return '';
    const user = c.user && safeUser.test(c.user) ? `${c.user}@` : '';
    parts.push(`${user}${host}`);
    return parts.join(' ');
  }

  function label(c) {
    return c.name || c.host;
  }

  function render() {
    list.replaceChildren(...conns.map((c, i) => {
      const start = h('button', 'side-btn cli-name', label(c));
      start.type = 'button';
      start.title = command(c);
      start.addEventListener('click', () => {
        const cmd = command(c);
        if (cmd) N.sessions.create({ name: label(c), command: cmd });
      });

      const remove = iconButton('x', 'Remove', () => {
        conns.splice(i, 1);
        save();
        render();
      });

      const row = h('div', 'cli-row ssh-row');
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

  $('#ssh-cancel').addEventListener('click', () => dialog.close());

  // A real submit handler instead of method="dialog", so Enter adds the
  // connection instead of triggering the first (Cancel) button.
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const host = $('#ssh-host').value.trim();
    if (!host || !safeHost.test(host)) {
      $('#ssh-host').focus();
      return;
    }
    const user = $('#ssh-user').value.trim();
    if (user && !safeUser.test(user)) {
      $('#ssh-user').focus();
      return;
    }
    const port = Math.min(65535, Math.max(1, Math.round(Number($('#ssh-port').value) || 22)));
    conns.push({
      name: $('#ssh-name').value.trim(),
      host,
      user,
      port: String(port),
      key: $('#ssh-key').value.trim(),
    });
    save();
    render();
    dialog.close();
  });

  render();
})();
