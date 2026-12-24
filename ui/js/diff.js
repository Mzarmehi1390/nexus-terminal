(() => {
  'use strict';

  const N = window.Nexus;
  const { $ } = N.util;
  const dialog = $('#diff-dialog');
  const pre = $('#diff-pre');
  const title = $('#diff-title');
  const copy = $('#diff-copy');

  // The patch of a worktree agent against its last commit, as git writes it.
  async function open(s) {
    if (!s || !s.cwd) return;
    title.textContent = `Changes in ${s.name}`;
    pre.textContent = 'Loading…';
    copy.disabled = true;
    dialog.showModal();
    try {
      pre.textContent = (await N.bridge.invoke('git_diff', { cwd: s.cwd })) || 'No changes against the last commit.';
    } catch (err) {
      pre.textContent = `Cannot read changes: ${err && err.message ? err.message : String(err)}`;
    }
    copy.disabled = false;
  }

  // Close is native (a form with method="dialog"); the patch is cleared when it goes.
  dialog.addEventListener('close', () => {
    pre.textContent = '';
    copy.textContent = 'Copy patch';
  });

  copy.addEventListener('click', async () => {
    try {
      await N.bridge.invoke('clip_write', { text: pre.textContent });
      copy.textContent = 'Copied';
      setTimeout(() => {
        copy.textContent = 'Copy patch';
      }, 1500);
    } catch {
      // The clipboard is unavailable; the text can still be selected by hand.
    }
  });

  N.diff = { open };
})();
