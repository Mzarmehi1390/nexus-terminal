(() => {
  'use strict';

  const N = window.Nexus;
  const { $, h } = N.util;
  const list = $('#ai-list');
  const hint = $('#ai-hint');
  const hooksBtn = $('#go-hooks');

  // The AI CLIs this machine can run, found on PATH (and in installer folders) by
  // the main process, in parallel. The sidebar shows what is actually installed
  // instead of one hard-coded product.
  async function detect() {
    let found = [];
    try {
      found = (await N.bridge.invoke('clis_detect')) || [];
    } catch {
      found = [];
    }
    N.detected = found;
    if (N.board) N.board.agentsChanged();

    list.replaceChildren(...found.map((cli) => {
      const b = h('button', 'side-btn', cli.name);
      b.type = 'button';
      b.title = cli.command;
      b.addEventListener('click', () => N.sessions.create({ name: cli.name, command: cli.command }));
      return b;
    }));

    hint.hidden = found.length > 0;
    // Status hooks exist for Claude Code only; without it the switch would be
    // noise. Check the CLI id, not the command: a Claude Code found by full path
    // ("C:\...\claude.cmd") is still Claude Code.
    if (hooksBtn) hooksBtn.hidden = !found.some((c) => c.id === 'claude');
  }

  N.detectReady = detect();
})();
