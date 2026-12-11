(() => {
  'use strict';

  const N = window.Nexus;
  const { $ } = N.util;
  const REPO_KEY = 'nexus.repo';
  const dialog = $('#wt-dialog');
  const form = $('#wt-form');
  const repo = $('#wt-repo');
  const name = $('#wt-name');
  const error = $('#wt-error');

  $('#add-wt').addEventListener('click', () => {
    form.reset();
    repo.value = localStorage.getItem(REPO_KEY) || '';
    // The first AI CLI found on this machine is the sensible default for a new agent.
    $('#wt-cli').value = N.detected && N.detected.length ? N.detected[0].command : '';
    error.textContent = '';
    dialog.showModal();
    (repo.value ? ($('#wt-cli').value ? name : $('#wt-cli')) : repo).focus();
  });

  $('#wt-cancel').addEventListener('click', () => dialog.close());

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    const folder = repo.value.trim();
    const agent = name.value.trim();
    const command = $('#wt-cli').value.trim();
    try {
      const cwd = await N.bridge.worktree(folder, agent);
      try {
        localStorage.setItem(REPO_KEY, folder);
      } catch {
        // Storage is unavailable; the folder is simply not remembered.
      }
      dialog.close();
      N.sessions.create({ name: agent, command, cwd });
    } catch (err) {
      error.textContent = err.message;
    }
  });

  // Every few seconds, each agent in a worktree shows its changes against its last commit.
  async function refresh() {
    for (const s of N.store.sessions) {
      if (!s.cwd || s.exited) continue;
      try {
        s.diff = await N.bridge.changes(s.cwd);
      } catch {
        s.diff = 'changes unavailable';
      }
    }
    N.room.update();
  }

  setInterval(refresh, 5000);
})();
