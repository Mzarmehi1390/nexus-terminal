(() => {
  'use strict';

  // Shared namespace for the interface. Each file in js/ adds its part to window.Nexus.

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const h = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  // Inline SVG icons (Lucide-style, 24x24, stroke currentColor). Inline SVG needs
  // no icon font, so an unknown name can never turn into a wrong glyph.
  const ICONS = {
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    minus: '<path d="M5 12h14"/>',
    maximize: '<rect x="5" y="5" width="14" height="14" rx="1.5"/>',
    restore: '<rect x="8" y="8" width="11" height="11" rx="1.5"/><path d="M5 15V6.5A1.5 1.5 0 0 1 6.5 5H15"/>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    'panel-close': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M16 10l-2 2 2 2"/>',
    terminal: '<path d="m5 8 4 4-4 4M12 16h6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    'git-branch': '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="7" r="2"/><path d="M6 7v10M18 9c0 4-6 3-10 5"/>',
    users: '<path d="M16 20v-1.5a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4V20"/><circle cx="9.5" cy="7.5" r="3"/><path d="M17 11a3 3 0 1 0-2.5-4.6M20 20v-1.5a3.6 3.6 0 0 0-2.5-3.4"/>',
    'file-text': '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
    swap: '<path d="M7 7h13l-3-3M17 17H4l3 3"/>',
    keyboard: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.2a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.2a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.2a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.5 1h.2a2 2 0 1 1 0 4h-.2a1.7 1.7 0 0 0-1.5 1z"/>',
    eraser: '<path d="m7 21-4-4a2 2 0 0 1 0-3l10-10a2 2 0 0 1 3 0l5 5a2 2 0 0 1 0 3l-9 9zM18 13l-6-6M5 21h16"/>',
    columns: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>',
    rows: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 12h18"/>',
    square: '<rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" stroke="none"/>',
    expand: '<path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3M16 21h3a2 2 0 0 0 2-2v-3"/>',
    shrink: '<path d="M8 3v3a2 2 0 0 1-2 2H3M16 3v3a2 2 0 0 0 2 2h3M8 21v-3a2 2 0 0 0-2-2H3M16 21v-3a2 2 0 0 1 2-2h3"/>',
    compare: '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v4A2.5 2.5 0 0 0 8.5 15H16M18 15.5v-4A2.5 2.5 0 0 0 15.5 9H8"/>',
    'chevron-up': '<path d="m6 15 6-6 6 6"/>',
    'chevron-down': '<path d="m6 9 6 6 6-6"/>',
    'arrow-left': '<path d="M19 12H5M11 6l-6 6 6 6"/>',
    'arrow-right': '<path d="M5 12h14M13 6l6 6-6 6"/>',
    rotate: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6"/>',
    home: '<path d="m3 11 9-8 9 8M5 10v10h14V10"/>',
    'folder-open': '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H3zM3 10h18l-2 9H5z"/>',
    save: '<path d="M5 3h11l3 3v15H5zM8 3v6h7V3M8 21v-7h8v7"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
    play: '<path d="m8 5 11 7-11 7Z"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    pencil: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5"/>',
    send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
    alert: '<path d="M12 9v4M12 17h.01M10.3 3.7 2 18a2 2 0 0 0 1.7 3h16.6a2 2 0 0 0 1.7-3L13.7 3.7a2 2 0 0 0-3.4 0Z"/>',
    message: '<path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z"/>',
    'layout-board': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 4v16M15 10v10"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    sparkles: '<path d="m12 3-1.7 4.3L6 9l4.3 1.7L12 15l1.7-4.3L18 9l-4.3-1.7Z"/><path d="m19 15-.8 2.2L16 18l2.2.8L19 21l.8-2.2L22 18l-2.2-.8ZM5 14l-.7 1.8L2.5 16.5l1.8.7L5 19l.7-1.8 1.8-.7-1.8-.7Z"/>',
    sliders: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    replace: '<path d="M4 7h11M11 3l4 4-4 4M20 17H9M13 13l-4 4 4 4"/>',
    'save-all': '<path d="M8 3h9l3 3v11H8zM11 3v5h6V3M11 17v-5h5v5"/><path d="M4 7v14h12"/>',
    'chevron-right': '<path d="m9 6 6 6-6 6"/>',
  };

  const SVG_NS = 'http://www.w3.org/2000/svg';

  function icon(name) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = ICONS[name] || ICONS.square;
    return svg;
  }

  function iconButton(name, title, onClick) {
    const b = h('button', 'icon');
    b.type = 'button';
    b.title = title;
    b.setAttribute('aria-label', title);
    b.appendChild(icon(name));
    b.addEventListener('click', onClick);
    return b;
  }

  // Fills every [data-icon] / [data-icon-before] placeholder in the static HTML.
  function applyIcons(root = document) {
    for (const el of $$('[data-icon]', root)) {
      if (el.querySelector('svg')) continue;
      el.appendChild(icon(el.dataset.icon));
    }
    for (const el of $$('[data-icon-before]', root)) {
      if (el.querySelector('svg.ico')) continue;
      const svg = icon(el.dataset.iconBefore);
      svg.classList.add('ico');
      el.insertBefore(svg, el.firstChild);
    }
  }

  const ago = (t) => {
    const s = Math.max(0, Math.round((Date.now() - t) / 1000));
    if (s < 60) return s + 's ago';
    if (s < 3600) return Math.floor(s / 60) + 'm ago';
    return Math.floor(s / 3600) + 'h ago';
  };

  const tauri = window.__TAURI__;
  const invoke = (cmd, args) => {
    if (!tauri || !tauri.core) return Promise.reject(new Error('Bridge unavailable'));
    return tauri.core.invoke(cmd, args);
  };
  const listen = (event, cb) => {
    if (!tauri || !tauri.event) return Promise.resolve(() => {});
    return tauri.event.listen(event, (e) => cb(e.payload));
  };

  // Platform details the interface adapts to. Windows offers PowerShell, cmd and
  // WSL; Linux offers the login shell, Bash and Zsh. The backend accepts every
  // built-in profile name on both platforms, so a saved layout always restores.
  const ua = typeof navigator !== 'undefined' && navigator && navigator.userAgent
    ? String(navigator.userAgent)
    : '';
  const isWindows = /Windows/i.test(ua);
  const PLATFORM = isWindows
    ? {
      isWindows: true,
      shells: [
        { profile: 'powershell', label: 'PowerShell' },
        { profile: 'cmd', label: 'Command Prompt' },
        { profile: 'wsl', label: 'WSL' },
      ],
      defaultShell: 'powershell',
      newTerminalLabel: 'New PowerShell',
      pathPlaceholder: 'C:\\Projects\\my-app',
      keyPlaceholder: 'C:\\Users\\me\\.ssh\\id_ed25519',
    }
    : {
      isWindows: false,
      shells: [
        { profile: 'terminal', label: 'Terminal' },
        { profile: 'bash', label: 'Bash' },
        { profile: 'zsh', label: 'Zsh' },
      ],
      defaultShell: 'terminal',
      newTerminalLabel: 'New terminal',
      pathPlaceholder: '~/projects/my-app',
      keyPlaceholder: '~/.ssh/id_ed25519',
    };

  window.Nexus = {
    util: { $, $$, h, icon, iconButton, applyIcons, ago },
    icons: { icon, apply: applyIcons },
    bridge: { invoke, listen },

    config: {
      LABEL: {
        claude: 'Claude Code',
        powershell: 'PowerShell',
        cmd: 'Command Prompt',
        wsl: 'WSL',
        terminal: 'Terminal',
        bash: 'Bash',
        zsh: 'Zsh',
        sh: 'sh',
      },
      PLATFORM,
      STATE: { working: 'Working', input: 'Needs input', idle: 'Idle', exited: 'Exited' },
      THEME: {
        background: '#0c0e12',
        foreground: '#d7dce4',
        cursor: '#8ab4ff',
        selectionBackground: '#2b3648',
      },
      WORKING_MS: 2500,
      SEND_ENTER_DELAY: 90,
      HISTORY_KEY: 'nexus.history',
      HISTORY_MAX: 50,
      HOOKS_KEY: 'nexus.hooksOff',
      RTL_KEY: 'nexus.rtl',
      COMPOSER_KEY: 'nexus.composer',
      // Last lines of a terminal that show an agent waiting for an answer.
      NEEDS_INPUT: /do you want|\(y\/n\)|\[y\/n\]|press enter|allow once|allow always|\?\s*$/i,
      hooksOff: () => {
        try {
          return localStorage.getItem('nexus.hooksOff') === '1';
        } catch {
          return false;
        }
      },
    },

    // What is open and what is shown. Modules read and change it directly.
    store: {
      sessions: [],
      // Task terminals belong to a project board, not to the split-pane layout.
      // Keeping them apart means restoring the app never re-runs a task.
      boardSessions: [],
      active: null,
      view: 'term', // 'term', 'room' or 'project'
      focused: null, // the one agent shown full size in the room
      // Split panes: a leaf shows one session, a node splits either children.
      layout: { type: 'leaf', id: null },
    },
  };
})();
