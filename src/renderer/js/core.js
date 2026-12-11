(() => {
  'use strict';

  // Shared namespace for the renderer. Each file in js/ adds its part to window.Nexus.

  const $ = (sel) => document.querySelector(sel);

  const h = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };

  const iconButton = (name, title, onClick) => {
    const b = h('button', 'icon');
    b.title = title;
    b.setAttribute('aria-label', title);
    b.addEventListener('click', onClick);
    const svg = window.NexusIcons && window.NexusIcons.icon(name);
    if (svg) b.appendChild(svg);
    else b.textContent = name;
    return b;
  };

  const ago = (t) => {
    const s = Math.round((Date.now() - t) / 1000);
    if (s < 60) return s + 's ago';
    if (s < 3600) return Math.floor(s / 60) + 'm ago';
    return Math.floor(s / 3600) + 'h ago';
  };

  window.Nexus = {
    bridge: window.nexus,

    util: { $, h, iconButton, ago },

    config: {
      LABEL: { claude: 'Claude Code', powershell: 'PowerShell', cmd: 'Command Prompt', wsl: 'WSL' },
      STATE: { working: 'Working', input: 'Needs input', idle: 'Idle', exited: 'Exited' },
      THEME: {
        background: '#0c0e12',
        foreground: '#d7dce4',
        cursor: '#8ab4ff',
        selectionBackground: '#2b3648',
      },
      SEARCH: 'https://www.google.com/search?q=',
      WORKING_MS: 2500,
      HISTORY_KEY: 'nexus.history',
      HISTORY_MAX: 50,
      HOOKS_KEY: 'nexus.hooksOff',
      // Last lines of a terminal that show an agent waiting for an answer, such as a permission prompt.
      NEEDS_INPUT: /do you want|\(y\/n\)|\[y\/n\]|press enter|allow once|allow always|\?\s*$/i,

      // Whether a session runs Claude Code. The command may be a bare name or a full
      // path, quoted or not: the file name decides.
      isClaude: (spec) => {
        if (spec === 'claude') return true;
        if (!spec || typeof spec !== 'object' || typeof spec.command !== 'string') return false;
        const m = spec.command.trim().match(/^"([^"]+)"|^(\S+)/);
        const token = m ? (m[1] || m[2]) : '';
        const base = token.split(/[\\/]/).pop().replace(/\.(exe|cmd|bat|ps1)$/i, '');
        return base.toLowerCase() === 'claude';
      },

      // Whether the Claude Code status hooks are turned off in the interface.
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
      active: null,
      view: 'term', // 'term' or 'room'
      focused: null, // the one agent shown full size in the room
      // Split panes: a leaf shows one session, a node splits either children.
      layout: { type: 'leaf', id: null },
    },
  };
})();
