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

  // Closing empties the patch first: a dialog holding a large diff repaints slowly otherwise.
  function closeDialog() {
    dialog.close();
  }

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

  $('#diff-close').addEventListener('click', closeDialog);
  dialog.addEventListener('cancel', closeDialog);

  N.diff = { open };
})();