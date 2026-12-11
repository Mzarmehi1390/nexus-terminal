(() => {
  'use strict';

  const N = window.Nexus;
  const { config, store } = N;

  // The last lines of a terminal, to see whether an agent is asking something.
  function tail(s, lines = 4, scan = 30) {
    const buf = s.term.buffer.active;
    const out = [];
    for (let y = buf.length - 1; y >= Math.max(0, buf.length - scan) && out.length < lines; y--) {
      const text = buf.getLine(y)?.translateToString(true).trim();
      if (text) out.unshift(text);
    }
    return out.join('\n');
  }

  // Working: output in the last few seconds. Needs input: a prompt is waiting for an answer.
  function state(s) {
    if (s.exited) return 'exited';
    // A hook event is exact: it wins over the text guess whenever there is a fresh one.
    if (s.exact && Date.now() - s.exactAt < 30000) return s.exact;
    if (Date.now() - s.lastOutput < config.WORKING_MS) return 'working';
    return config.NEEDS_INPUT.test(tail(s)) ? 'input' : 'idle';
  }

  // Reads the state files of the Claude Code sessions. Hooks write the state, so this is
  // exact; sessions without hooks keep the text guess.
  async function pollHooks() {
    if (config.hooksOff()) return;
    for (const s of store.sessions) {
      if (s.exited || !config.isClaude(s.profile)) continue;
      try {
        const st = await N.bridge.hookState(s.id);
        if (st) {
          s.exact = st;
          s.exactAt = Date.now();
        }
      } catch {
        // The bridge is gone; the text guess stays in charge.
      }
    }
  }

  // A desktop notification when an agent needs you or ends, while the window is in the background.
  function notify(s, st) {
    if (document.hasFocus()) return;
    const body = st === 'input' ? 'Waiting for your input' : st === 'exited' ? 'Session ended' : null;
    if (!body) return;
    try {
      new Notification(s.name, { body });
    } catch {
      // Notifications are unavailable; the status still shows in the tab.
    }
  }

  // Runs every second: refreshes each agent's state and the labels that show it.
  async function tick() {
    await pollHooks();
    for (const s of store.sessions) {
      const st = state(s);
      if (st !== s.prev) {
        notify(s, st);
        s.prev = st;
      }
      s.tabDot.className = 'dot ' + st;
      if (s.leafDot) s.leafDot.className = 'dot ' + st;
    }
    N.room.update();
  }

  N.agents = { state, tick };
})();
