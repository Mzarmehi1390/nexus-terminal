(() => {
  'use strict';

  const N = window.Nexus;
  const { $, $$ } = N.util;
  const invoke = N.bridge.invoke;

  N.icons.apply();

  // Platform-dependent markup: the Start buttons offer the shells of this system
  // and the path hints match its path style. The markup itself is the Windows
  // wording, so with no change here it reads correctly there as well.
  (function adaptPlatform() {
    const platform = N.config.PLATFORM;
    if (!platform || platform.isWindows) return;
    // Linux keeps the desktop's own title bar, so its window controls win: hide
    // the custom ones so the top bar does not show two sets of buttons.
    document.body.dataset.platform = 'linux';
    const buttons = $$('[data-start]');
    platform.shells.forEach((shell, i) => {
      const button = buttons[i];
      if (!button) return;
      button.dataset.new = shell.profile;
      const label = button.querySelector('span');
      if (label) label.textContent = shell.label;
    });
    for (const input of $$('#project-path-input, #editor-folder-input, #wt-repo')) {
      input.placeholder = platform.pathPlaceholder;
    }
    const keyInput = $('#ssh-key');
    if (keyInput) keyInput.placeholder = platform.keyPlaceholder;
  })();

  // Output and exits from the main process go to the session they belong to.
  // rtl.js rewrites Persian and Arabic output into shaped, visual order first.
  N.bridge.listen('pty:data', (p) => {
    if (!p || typeof p.id !== 'string') return;
    const s = N.sessions.find(p.id);
    if (!s) return;
    s.lastOutput = Date.now();
    N.sessions.feed(s, p.data || '');
    if (N.rtl) N.rtl.write(s, p.data || '');
    else s.term.write(p.data || '');
  });

  N.bridge.listen('pty:exit', (p) => {
    if (!p || typeof p.id !== 'string') return;
    const s = N.sessions.find(p.id);
    if (!s) return;
    N.sessions.markExited(s, p.code);
    N.agents.tick();
    if (N.composer) N.composer.sync();
  });

  $$('[data-new]').forEach((b) => {
    b.addEventListener('click', () => N.sessions.create(b.dataset.new));
  });

  // The window's drag regions swallow clicks even where a modal dialog covers
  // them; clicking the dark area around a dialog also closes it.
  for (const d of $$('dialog')) {
    d.addEventListener('click', (e) => {
      if (e.target === d) d.close();
    });
  }
  const showModal = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () {
    document.body.dataset.modal = 'on';
    return showModal.apply(this, arguments);
  };
  for (const d of $$('dialog')) {
    d.addEventListener('close', () => {
      if (!document.querySelector('dialog[open]')) delete document.body.dataset.modal;
    });
  }

  $('#go-room').addEventListener('click', () => N.view.setView('room'));
  $('#go-project').addEventListener('click', () => N.view.setView('project'));
  $('#go-editor').addEventListener('click', () => N.view.setView('editor'));
  $('#go-run').addEventListener('click', () => N.view.setView('run'));
  $('#go-review').addEventListener('click', () => N.view.setView('review'));

  // The sidebar: collapsible on a wide window, a drawer under 980px. The choice is remembered.
  const backdrop = $('#side-backdrop');
  const narrow = () => window.matchMedia('(max-width: 980px)').matches;
  const KEY_SIDE = 'nexus.side';

  function storedSide() {
    try {
      const v = localStorage.getItem(KEY_SIDE);
      if (v === 'open' || v === 'closed') return v === 'open';
    } catch {
      // No storage: the sidebar starts open on a wide window.
    }
    return true;
  }

  function setSide(open) {
    document.body.dataset.side = open ? 'open' : 'closed';
    backdrop.hidden = !(open && narrow());
    try {
      localStorage.setItem(KEY_SIDE, open ? 'open' : 'closed');
    } catch {
      // Storage is unavailable; the choice lasts until the app closes.
    }
  }

  setSide(narrow() ? false : storedSide());

  $('#collapse-side').addEventListener('click', () => setSide(false));
  $('#open-side').addEventListener('click', () => setSide(true));
  backdrop.addEventListener('click', () => setSide(false));

  window.addEventListener('resize', () => {
    // Crossing the breakpoint resets the drawer, so it can never hang over the terminals.
    const n = narrow();
    if (n !== setSide.wasNarrow) {
      setSide.wasNarrow = n;
      setSide(n ? false : storedSide());
    }
  });
  setSide.wasNarrow = narrow();

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && narrow() && document.body.dataset.side === 'open') setSide(false);
  });

  // The toggle decides whether Claude Code hook events or the text guess decide
  // an agent's status.
  const hooksBtn = $('#go-hooks');
  const paintHooks = () => {
    const off = N.config.hooksOff();
    hooksBtn.textContent = off ? 'Claude status hooks: off' : 'Claude status hooks: on';
    hooksBtn.title = off
      ? 'Claude Code status comes from guessing the terminal text. Click to use its hooks instead.'
      : 'Claude Code reports its exact state through hooks. Click to guess from the terminal instead.';
  };
  hooksBtn.addEventListener('click', () => {
    const off = !N.config.hooksOff();
    try {
      localStorage.setItem(N.config.HOOKS_KEY, off ? '1' : '0');
    } catch {
      // Storage is unavailable; the choice lasts until the app closes.
    }
    // Stale exact states would otherwise linger after switching to text guessing.
    for (const s of N.sessions.all()) s.exact = null;
    paintHooks();
    N.agents.tick();
  });
  paintHooks();

  // Top bar toggles: the Persian text fix and the input bar.
  $('#toggle-rtl').addEventListener('click', () => N.rtl.toggle());

  // Window controls: the window is undecorated, so the top bar draws them.
  const winMax = $('#win-max');
  const paintMax = (maximized) => {
    winMax.replaceChildren(N.icons.icon(maximized ? 'restore' : 'maximize'));
    winMax.title = maximized ? 'Restore' : 'Maximize';
    winMax.setAttribute('aria-label', winMax.title);
  };
  const syncMax = () => invoke('win_is_maximized').then(paintMax).catch(() => {});
  $('#win-min').addEventListener('click', () => invoke('win_minimize').catch(() => {}));
  $('#win-close').addEventListener('click', () => invoke('win_close').catch(() => {}));
  winMax.addEventListener('click', () => invoke('win_toggle_maximize').then(paintMax).catch(() => {}));
  window.addEventListener('resize', syncMax);
  syncMax();

  // Dragging empty parts of the top bar and the brand row moves the window;
  // double-clicking them maximizes or restores it.
  const notDrag = 'button, input, textarea, select, a, .tab, .segment, .win-controls, .side-btn';
  for (const el of [$('#topbar'), $('#brand-row')]) {
    if (!el) continue;
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.detail === 2) return;
      if (e.target.closest(notDrag)) return;
      invoke('win_drag').catch(() => {});
    });
    el.addEventListener('dblclick', (e) => {
      if (e.target.closest(notDrag)) return;
      invoke('win_toggle_maximize').then(paintMax).catch(() => {});
    });
  }

  // Restore the previous layout after one render, then keep writing it on every change.
  N.view.render();
  setInterval(() => N.agents.tick(), 1000);
  try {
    const p = N.persistence && N.persistence.restore && N.persistence.restore();
    if (p && p.catch) p.catch(() => {
      // A failed restore leaves the fresh layout as it is.
    });
  } catch (err) {
    // Same for a synchronous failure.
  }
})();
