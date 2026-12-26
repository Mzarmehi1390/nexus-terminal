(() => {
  'use strict';

  const N = window.Nexus;
  const { config, store } = N;

  // The last lines of a terminal, to see whether an agent is asking something.
  function tail(s, lines = 4, scan = 30) {
    const buf = s.term.buffer.active;
    const out = [];
    for (let y = buf.length - 1; y >= Math.max(0, buf.length - scan) && out.length < lines; y--) {
      const line = buf.getLine(y);
      const text = line ? line.translateToString(true).trim() : '';
      if (text) out.unshift(text);
    }
    return out.join('\n');
  }

  // Working: output in the last few seconds. Needs input: a prompt is waiting for
  // an answer. A Claude Code hook state is exact and stays in charge until the
  // next hook event (the old 30-second expiry made long-running tools fall back
  // to a guess and show "Idle" while the agent was still working).
  function state(s) {
    if (s.exited) return 'exited';
    if (s.exact) return s.exact === 'exited' ? 'exited' : s.exact;
    if (Date.now() - s.lastOutput < config.WORKING_MS) return 'working';
    return config.NEEDS_INPUT.test(tail(s)) ? 'input' : 'idle';
  }

  // A desktop notification when an agent needs you or ends, while the window is
  // in the background.
  function notify(s, st) {
    if (!document.hidden) return;
    const body = st === 'input' ? 'Waiting for your input' : st === 'exited' ? 'Session ended' : null;
    if (!body) return;
    N.bridge.invoke('notify', { title: s.name, body }).catch(() => {});
  }

  // Runs every second (and after state-changing actions): refreshes each agent's
  // state and the labels that show it.
  function tick() {
    const hidden = typeof document !== 'undefined' && !!document.hidden;
    for (const s of N.sessions.all()) {
      const st = state(s);
      if (st !== s.prev) {
        const previous = s.prev;
        notify(s, st);
        s.prev = st;
        if (N.collab && typeof N.collab.onState === 'function') {
          try {
            N.collab.onState(s, st, previous);
          } catch (err) {
            // Collaboration status tracking must not stop agent updates.
          }
        }
      }
      if (!hidden) {
        if (s.tabDot && s.tabDot.className !== 'dot ' + st) s.tabDot.className = 'dot ' + st;
        if (s.leafDot && s.leafDot.isConnected && s.leafDot.className !== 'dot ' + st) {
          s.leafDot.className = 'dot ' + st;
        }
      }
    }
    if (N.room) N.room.update();
    if (N.board) N.board.tick();
  }

  // Hook states arrive as events from the main process (see hooks.rs), so there
  // is no per-second IPC polling any more.
  N.bridge.listen('hook:state', (payload) => {
    if (!payload || typeof payload.id !== 'string') return;
    if (config.hooksOff()) return;
    const s = N.sessions.find(payload.id);
    if (!s || s.exited) return;
    if (['working', 'idle', 'input', 'exited'].includes(payload.state)) {
      s.exact = payload.state;
      tick();
    }
  });

  N.agents = { state, tick };
})();
