(() => {
  'use strict';

  const N = window.Nexus;
  const { $ } = N.util;
  const dialog = $('#diff-dialog');
  const pre = $('#diff-pre');
  const title = $('#diff-title');

  // The patch of a worktree agent against its last commit, as git writes it.
  async function open(s) {
    if (!s || !s.cwd) return;
    title.textContent = `Changes in ${s.name}`;
    pre.textContent = 'Loading…';
    dialog.showModal();
    try {
      pre.textContent = (await N.bridge.diff(s.cwd)) || 'No changes against the last commit.';
    } catch (err) {
      pre.textContent = `Cannot read changes: ${err.message}`;
    }
  }

  // Close is native now (a form with method="dialog"); the patch is cleared when it goes.
  dialog.addEventListener('close', () => {
    pre.textContent = '';
  });

  $('#diff-copy').addEventListener('click', async () => {
    try {
      await N.bridge.writeClipboard(pre.textContent);
    } catch {
      // The clipboard is unavailable; the text can still be selected by hand.
    }
  });

  N.diff = { open };
})();