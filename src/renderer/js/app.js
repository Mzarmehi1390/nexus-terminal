(() => {
  'use strict';

  const N = window.Nexus;
  const { $ } = N.util;

  // Output and exits from the main process go to the session they belong to.
  // rtl.js rewrites Persian and Arabic output into shaped, visual order first.
  N.bridge.onData((id, data) => {
    const s = N.sessions.find(id);
    if (!s) return;
    s.lastOutput = Date.now();
    if (N.rtl) N.rtl.write(s, data);
    else s.term.write(data);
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

  // The window's drag regions (title bar and brand row) swallow clicks even where a modal
  // dialog covers them. While any dialog is open, mark the body so CSS releases the drag.
  // Clicking the dark area around a dialog also closes it, the way people expect.
  for (const d of document.querySelectorAll('dialog')) {
    d.addEventListener('close', () => { delete document.body.dataset.modal; });
    d.addEventListener('click', (e) => {
      if (e.target === d) d.close();
    });
  }
  const showModal = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () {
    document.body.dataset.modal = 'on';
    return showModal.apply(this, arguments);
  };

  $('#go-room').addEventListener('click', () => N.view.setView('room'));

  // The sidebar: collapsible on a wide window, a drawer under 980px. The choice is remembered.
  const backdrop = $('#side-backdrop');
  const narrow = () => window.matchMedia('(max-width: 980px)').matches;
  const KEY_SIDE = 'nexus.side';

  function setSide(open) {
    document.body.dataset.side = open ? 'open' : 'closed';
    backdrop.hidden = !(open && narrow());
    try {
      localStorage.setItem(KEY_SIDE, open ? 'open' : 'closed');
    } catch {
      // Storage is unavailable; the choice lasts until the app closes.
    }
  }

  let storedSide = true;
  try {
    const v = localStorage.getItem(KEY_SIDE);
    if (v === 'open' || v === 'closed') storedSide = v === 'open';
  } catch {
    // No storage: the sidebar starts open on a wide window.
  }
  setSide(narrow() ? false : storedSide);

  $('#collapse-side').addEventListener('click', () => setSide(false));
  $('#open-side').addEventListener('click', () => setSide(true));
  backdrop.addEventListener('click', () => setSide(false));

  window.addEventListener('resize', () => {
    // Crossing the breakpoint resets the drawer, so it can never hang over the terminals.
    const n = narrow();
    if (n !== setSide.wasNarrow) {
      setSide.wasNarrow = n;
      if (!n) {
        let v = true;
        try {
          const s = localStorage.getItem(KEY_SIDE);
          if (s === 'open' || s === 'closed') v = s === 'open';
        } catch {
          // Keep the default.
        }
        setSide(v);
      } else {
        setSide(false);
      }
    }
  });
  setSide.wasNarrow = narrow();

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && narrow() && document.body.dataset.side === 'open') setSide(false);
  });

  // The toggle decides whether Claude Code hook events or the text guess decide an agent's status.
  const hooksBtn = $('#go-hooks');
  const paintHooks = () => {
    const off = N.config.hooksOff();
    hooksBtn.textContent = off ? 'Claude hooks: off' : 'Claude hooks: on';
    hooksBtn.title = off
      ? 'Claude Code status comes from guessing the terminal text. Click to use its hooks instead.'
      : 'Claude Code reports its exact state through hooks. Click to guess from the terminal instead.';
  };
  hooksBtn.addEventListener('click', () => {
    try {
      localStorage.setItem(N.config.HOOKS_KEY, N.config.hooksOff() ? '0' : '1');
    } catch {
      // Storage is unavailable; the choice lasts until the app closes.
    }
    paintHooks();
  });
  paintHooks();

  // Restore the previous layout after one render, then keep writing it on every change.
  N.view.render();
  setInterval(() => N.agents.tick(), 1000);
  // Restoration runs from the stored module so the busy flag never collides with the first save.
  try {
    const p = N.persistence && N.persistence.restore && N.persistence.restore();
    if (p && p.catch) p.catch(() => {
      // A failed restore leaves the fresh layout as it is.
    });
  } catch {
    // Same for a synchronous failure.
  }
})();
