(() => {
  'use strict';

  const N = window.Nexus;
  const KEY = 'nexus.theme';
  const ORDER = ['system', 'dark', 'light'];
  const LABEL = { system: 'System', dark: 'Dark', light: 'Light' };

  // Terminal colours are a pair per theme, tuned for contrast rather than reused from the app
  // surfaces: the ANSI palette of one theme is unreadable on the other.
  const TERM = {
    dark: {
      background: '#0b0c0f',
      foreground: '#dfe3ea',
      cursor: '#7aa2ff',
      cursorAccent: '#0b0c0f',
      selectionBackground: '#2b3a5b',
      black: '#16181e',
      red: '#f2777a',
      green: '#8fd48b',
      yellow: '#e6c46b',
      blue: '#7aa2ff',
      magenta: '#c792ea',
      cyan: '#66d9d0',
      white: '#c8ccd4',
      brightBlack: '#5c6370',
      brightRed: '#ff8d90',
      brightGreen: '#a8e6a3',
      brightYellow: '#f4d58d',
      brightBlue: '#9db9ff',
      brightMagenta: '#d8a8f5',
      brightCyan: '#8be8e0',
      brightWhite: '#ffffff',
    },
    light: {
      background: '#ffffff',
      foreground: '#23262d',
      cursor: '#3563e9',
      cursorAccent: '#ffffff',
      selectionBackground: '#dbe6ff',
      black: '#24292f',
      red: '#cf222e',
      green: '#116329',
      yellow: '#7d4e00',
      blue: '#0a3069',
      magenta: '#8250df',
      cyan: '#1b7c83',
      white: '#6e7781',
      brightBlack: '#57606a',
      brightRed: '#a40e26',
      brightGreen: '#1a7f37',
      brightYellow: '#8a6100',
      brightBlue: '#0a4bbd',
      brightMagenta: '#6639ba',
      brightCyan: '#146c74',
      brightWhite: '#8c959f',
    },
  };

  function load() {
    try {
      const v = localStorage.getItem(KEY);
      return ORDER.includes(v) ? v : 'system';
    } catch {
      return 'system';
    }
  }

  let pref = load();
  let systemDark = true;
  let ready = false;

  const effective = () => (pref === 'system' ? (systemDark ? 'dark' : 'light') : pref);

  function terminalTheme() {
    return TERM[effective()];
  }

  function paintButton() {
    const btn = document.getElementById('cycle-theme');
    if (!btn) return;
    btn.textContent = 'Theme: ' + LABEL[pref];
    btn.title = 'Follow Windows, or force a theme. Now: ' + LABEL[pref];
  }

  // Applies the theme to the page and to every open terminal, then refits them: the font can
  // change width a little between themes and a stale grid would clip the last column.
  function apply() {
    const mode = effective();
    document.documentElement.dataset.theme = mode;
    document.documentElement.style.colorScheme = mode;
    for (const s of N.store.sessions) {
      try {
        s.term.options.theme = TERM[mode];
      } catch {
        // The terminal was disposed with its session.
      }
    }
    paintButton();
    requestAnimationFrame(() => {
      for (const s of N.store.sessions) {
        try {
          N.sessions.fit(s);
        } catch {
          // Not laid out yet.
        }
      }
    });
  }

  function set(next) {
    pref = ORDER.includes(next) ? next : 'system';
    try {
      localStorage.setItem(KEY, pref);
    } catch {
      // Storage is unavailable; the choice lasts until the app closes.
    }
    apply();
  }

  function cycle() {
    set(ORDER[(ORDER.indexOf(pref) + 1) % ORDER.length]);
  }

  // Windows is the source of truth while the preference is "System".
  if (N.bridge.nativeTheme) {
    N.bridge.nativeTheme().then((dark) => {
      systemDark = !!dark;
      ready = true;
      apply();
    }).catch(() => {
      ready = true;
      apply();
    });
    if (N.bridge.onNativeTheme) {
      N.bridge.onNativeTheme((dark) => {
        systemDark = !!dark;
        if (pref === 'system') apply();
      });
    }
  } else {
    ready = true;
  }

  // Before the bridge answers, and as a fallback anywhere the bridge is missing.
  try {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    if (!ready) systemDark = mq.matches;
    mq.addEventListener('change', (e) => {
      systemDark = e.matches;
      if (pref === 'system') apply();
    });
  } catch {
    // No media query support: the dark palette stays.
  }

  if (!ready) apply();

  const btn = document.getElementById('cycle-theme');
  if (btn) btn.addEventListener('click', cycle);

  N.theme = { apply, cycle, terminalTheme, current: effective, preference: () => pref };
})();