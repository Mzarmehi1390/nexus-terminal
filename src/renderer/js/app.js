(() => {
  'use strict';

  const N = window.Nexus;
  const { $ } = N.util;

  // Output and exits from the main process go to the session they belong to.
  N.bridge.onData((id, data) => {
    const s = N.sessions.find(id);
    if (!s) return;
    s.lastOutput = Date.now();
    s.term.write(data);
  });

  N.bridge.onExit((id, code) => {
    const s = N.sessions.find(id);
    if (!s) return;
    s.exited = true;
    s.term.write(`\r\n\x1b[90m[process exited with code ${code}]\x1b[0m\r\n`);
    N.agents.tick();
  });

  document.querySelectorAll('[data-new]').forEach((b) => {
    b.addEventListener('click', () => N.sessions.create(b.dataset.new));
  });

  $('#go-room').addEventListener('click', () => N.view.setView('room'));

  // Restore the previous layout after one render, then keep writing it on every change.
  N.view.render();
  setInterval(() => N.agents.tick(), 1000);
  // Restoration runs from the stored module so the busy flag never collides with the first save.
  if (N.persistence && N.persistence.restore) N.persistence.restore();
})();
