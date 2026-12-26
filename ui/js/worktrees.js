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
  const cli = $('#wt-cli');

  $('#add-wt').addEventListener('click', () => {
    form.reset();
    try {
      repo.value = localStorage.getItem(REPO_KEY) || '';
    } catch {
      repo.value = '';
    }
    // The first AI CLI found on this machine is the sensible default for a new agent.
    cli.value = N.detected && N.detected.length ? N.detected[0].command : '';
    error.textContent = '';
    dialog.showModal();
    (repo.value ? (cli.value ? name : cli) : repo).focus();
  });

  $('#wt-cancel').addEventListener('click', () => dialog.close());

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    const folder = repo.value.trim();
    const agent = name.value.trim();
    const command = cli.value.trim();
    try {
      const cwd = await N.bridge.invoke('git_worktree', { repo: folder, name: agent });
      try {
        localStorage.setItem(REPO_KEY, folder);
      } catch {
        // Storage is unavailable; the folder is simply not remembered.
      }
      dialog.close();
      N.sessions.create({ name: agent, command, cwd });
    } catch (err) {
      error.textContent = err && err.message ? err.message : String(err);
    }
  });

  // Every few seconds, each agent in a worktree shows its changes against its last commit.
  // Hidden windows and low-resource mode poll less often; state stays as last read.
  let refreshing = false;
  async function refresh() {
    if (refreshing || document.hidden) return;
    refreshing = true;
    try {
      const targets = N.store.sessions.filter((s) => s.cwd && !s.exited);
      await Promise.all(targets.map(async (s) => {
        try {
          s.diff = await N.bridge.invoke('git_changes', { cwd: s.cwd });
        } catch {
          s.diff = 'changes unavailable';
        }
      }));
      if (document.body.dataset.view === 'room') N.room.update();
    } finally {
      refreshing = false;
    }
  }

  function nextDelay() {
    if (document.hidden) return 10000;
    try {
      if (N.resources && typeof N.resources.anyLowPower === 'function' && N.resources.anyLowPower()) return 10000;
    } catch (err) {
      // Fall back to the normal interval.
    }
    return 5000;
  }

  function schedule() {
    setTimeout(async () => {
      await refresh().catch(() => {});
      schedule();
    }, nextDelay());
  }

  schedule();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh().catch(() => {});
  });
})();
