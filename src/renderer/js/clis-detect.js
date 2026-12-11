(() => {
  'use strict';

  const N = window.Nexus;
  const { $, h } = N.util;
  const list = $('#ai-list');
  const hint = $('#ai-hint');
  const hooksBtn = $('#go-hooks');

  // The AI CLIs this machine can run, found on PATH by the main process. The sidebar shows what
  // is actually installed instead of one hard-coded product.
  async function detect() {
    let found = [];
    try {
      found = (await N.bridge.detectClis()) || [];
    } catch {
      found = [];
    }
    N.detected = found;

    list.replaceChildren(...found.map((cli) => {
      const b = h('button', 'side-btn', cli.name);
      b.title = cli.command;
      b.addEventListener('click', () => N.sessions.create({ name: cli.name, command: cli.command }));
      return b;
    }));

    hint.hidden = found.length > 0;
    // Status hooks exist for Claude Code only; without it the switch would be noise.
    if (hooksBtn) hooksBtn.hidden = !found.some((c) => c.command === 'claude');
  }

  detect();
})();