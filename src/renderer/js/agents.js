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
    if (Date.now() - s.lastOutput < config.WORKING_MS) return 'working';
    return config.NEEDS_INPUT.test(tail(s)) ? 'input' : 'idle';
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
  function tick() {
    for (const s of store.sessions) {
      const st = state(s);
      if (st !== s.prev) {
        notify(s, st);
        s.prev = st;
      }
      s.tabDot.className = 'dot ' + st;
    }
    N.room.update();
  }

  N.agents = { state, tick };
})();
