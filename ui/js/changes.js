(() => {
  'use strict';

  // Live file-change store for the project folder and agent worktrees. The
  // backend watcher emits before/after batches on `fs:changes`; this store
  // attributes each change, links it to its board or room task, and serves the
  // editor change list, board task cards and room task threads.

  const N = window.Nexus;
  const Core = N.changesCore;
  const invoke = N.bridge.invoke;
  const MAX_EVENTS = 240;
  const ROOT_REFRESH_MS = 2500;
  const MANUAL_KEEP_MS = 60000;
  const listeners = new Set();

  let events = [];
  let seq = 0;
  let manualWrites = [];
  let rootsSig = '';
  let started = false;

  function subscribe(listener) {
    if (typeof listener === 'function') listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function notify() {
    for (const listener of Array.from(listeners)) {
      try {
        listener();
      } catch (err) {
        // One broken view must not stop change tracking.
      }
    }
  }

  function boardContext() {
    try {
      return N.board && typeof N.board.changesContext === 'function' ? N.board.changesContext() : null;
    } catch (err) {
      return null;
    }
  }

  function editorRoot() {
    try {
      return N.editor && typeof N.editor.root === 'function' ? N.editor.root() : '';
    } catch (err) {
      return '';
    }
  }

  function currentContext() {
    const board = boardContext();
    const sessions = N.store && Array.isArray(N.store.sessions) ? N.store.sessions : [];
    return {
      sessions: sessions.map((session) => ({
        id: session.id || '',
        name: session.name || '',
        cwd: session.cwd || '',
        exited: !!session.exited,
        owner: session.owner || '',
      })),
      boardTasks: board && Array.isArray(board.tasks) ? board.tasks : [],
      activeBoardTaskId: board ? board.activeTaskId || '' : '',
      projectRoot: board && board.path ? board.path : editorRoot(),
      manualWrites: manualWrites.slice(),
      now: Date.now(),
    };
  }

  function collectRoots() {
    const list = [];
    const add = (path) => {
      const value = String(path == null ? '' : path).trim();
      if (!value) return;
      const key = Core.pathKey(value);
      if (!key) return;
      if (list.some((item) => Core.pathKey(item) === key)) return;
      if (list.length < 16) list.push(value);
    };
    const board = boardContext();
    if (board && board.path) add(board.path);
    const root = editorRoot();
    if (root) add(root);
    if (board && Array.isArray(board.tasks)) {
      for (const task of board.tasks) {
        if (task && task.worktree) add(task.worktree);
      }
    }
    const sessions = N.store && Array.isArray(N.store.sessions) ? N.store.sessions : [];
    for (const session of sessions) {
      if (session && session.cwd && !session.exited) add(session.cwd);
    }
    return list;
  }

  async function refreshRoots() {
    if (!N.bridge || typeof N.bridge.invoke !== 'function') return [];
    const roots = collectRoots();
    const sig = roots.map((root) => Core.pathKey(root)).sort().join('|');
    if (sig === rootsSig) return roots;
    rootsSig = sig;
    try {
      await invoke('watch_set', { roots });
    } catch (err) {
      rootsSig = '';
    }
    return roots;
  }

  function noteManualWrite(path) {
    const value = String(path == null ? '' : path).trim();
    if (!value) return;
    const now = Date.now();
    manualWrites.push({ path: value, at: now });
    manualWrites = manualWrites.filter((entry) => now - entry.at <= MANUAL_KEEP_MS).slice(-100);
  }

  function collabTaskIdFor(event) {
    if (!event || !event.sessionId || !N.collab || typeof N.collab.activeTaskFor !== 'function') return '';
    const sessions = N.store && Array.isArray(N.store.sessions) ? N.store.sessions : [];
    const session = sessions.find((item) => item && item.id === event.sessionId);
    if (!session || session.owner) return '';
    const task = N.collab.activeTaskFor(session);
    return task ? task.id : '';
  }

  function stamp(event) {
    seq += 1;
    const now = Number.isFinite(Number(event.at)) && Number(event.at) > 0 ? Number(event.at) : Date.now();
    return Object.assign({}, event, {
      id: 'c' + now.toString(36) + seq.toString(36),
      at: now,
      fileKey: Core.pathKey(event.path),
      origin: event.origin || 'unknown',
      sessionId: event.sessionId || '',
      sessionName: event.sessionName || '',
      boardTaskId: event.boardTaskId || '',
      boardTaskTitle: event.boardTaskTitle || '',
      collabTaskId: '',
    });
  }

  function dispatchViews() {
    try {
      if (N.board && typeof N.board.refreshChanges === 'function') N.board.refreshChanges();
    } catch (err) {
      // A view refresh must not stop change tracking.
    }
    try {
      if (N.room && typeof N.room.refreshChanges === 'function') N.room.refreshChanges();
    } catch (err) {
      // Same for the room.
    }
  }

  function acceptPayload(payload) {
    const changes = Core.normalizeWatchPayload(payload);
    if (!changes.length) return [];
    const ctx = currentContext();
    const added = [];
    for (const change of changes) {
      const attributed = Core.attributeEvent(change, ctx);
      if (!attributed) continue;
      const event = stamp(attributed);
      event.collabTaskId = collabTaskIdFor(event);
      added.push(event);
    }
    if (!added.length) return [];
    events = added.concat(events);
    if (events.length > MAX_EVENTS) events.length = MAX_EVENTS;
    notify();
    dispatchViews();
    return added;
  }

  function all() {
    return events.slice();
  }

  function latest() {
    return events[0] || null;
  }

  function findEvent(id) {
    if (!id) return null;
    return events.find((event) => event.id === id) || null;
  }

  function filesForBoardTask(taskId) {
    return Core.filesForBoardTask(events, taskId);
  }

  function filesForCollabTask(taskId) {
    return Core.filesForCollabTask(events, taskId);
  }

  function originLabel(event) {
    return Core.originLabel(event);
  }

  function liveSessionFor(id) {
    if (!id || !N.sessions || typeof N.sessions.find !== 'function') return null;
    const session = N.sessions.find(id);
    return session && !session.exited ? session : null;
  }

  function boardTaskState(taskId) {
    const board = boardContext();
    if (!board || !Array.isArray(board.tasks)) return null;
    return board.tasks.find((task) => task && task.id === taskId) || null;
  }

  function resolveTarget(event) {
    if (!event) return null;
    if (event.boardTaskId) {
      const task = boardTaskState(event.boardTaskId);
      if (task && task.active) {
        return {
          kind: 'board',
          taskId: event.boardTaskId,
          label: task.assigneeName || task.title || 'task agent',
        };
      }
    }
    if (event.sessionId) {
      const session = liveSessionFor(event.sessionId);
      if (session && session.owner !== 'board') {
        return { kind: 'session', sessionId: event.sessionId, label: session.name || 'agent' };
      }
    }
    if (event.boardTaskId) {
      const task = boardTaskState(event.boardTaskId);
      if (task && task.active) {
        return {
          kind: 'board',
          taskId: event.boardTaskId,
          label: task.assigneeName || task.title || 'task agent',
        };
      }
    }
    return null;
  }

  function describeTarget(event) {
    const target = resolveTarget(event);
    if (target) return { available: true, kind: target.kind, label: 'Send to ' + target.label };
    if (event && (event.origin === 'manual' || event.origin === 'unknown')) {
      return { available: false, label: 'No running agent is linked to this change' };
    }
    return { available: false, label: 'The agent is not running' };
  }

  async function requestFix(eventId, selection, feedback) {
    const event = findEvent(eventId);
    if (!event) throw new Error('This change is no longer available.');
    const info = selection && typeof selection === 'object' ? selection : {};
    const prompt = Core.buildFixPrompt({
      rel: event.rel || event.path,
      startLine: info.startLine,
      endLine: info.endLine,
      lines: info.lines,
      feedback,
    });
    const target = resolveTarget(event);
    if (!target) throw new Error('No agent is running for this change.');
    let to = '';
    if (target.kind === 'board') {
      if (!N.board || typeof N.board.sendTaskFeedback !== 'function') {
        throw new Error('The task agent is not available.');
      }
      to = await N.board.sendTaskFeedback(target.taskId, prompt);
    } else {
      const session = liveSessionFor(target.sessionId);
      if (!session) throw new Error('The agent is no longer running.');
      if (!N.sessions || typeof N.sessions.send !== 'function' || !N.sessions.send(session, prompt)) {
        throw new Error('The agent did not accept the feedback.');
      }
      to = session.name || target.label || 'agent';
    }
    if (event.collabTaskId && N.collab && typeof N.collab.taskById === 'function'
      && N.collab.taskById(event.collabTaskId) && typeof N.collab.addMessage === 'function') {
      const fb = String(feedback == null ? '' : feedback).trim();
      const start = Number(info.startLine) || 1;
      const end = Number(info.endLine) || start;
      const range = start === end ? 'line ' + start : 'lines ' + start + '\u2013' + end;
      N.collab.addMessage(event.collabTaskId, {
        kind: 'user',
        author: 'You (line feedback)',
        text: 'Feedback on ' + (event.rel || event.path) + ' (' + range + ')' + (fb ? ': ' + fb : ''),
        mentions: event.sessionName ? [event.sessionName] : [],
      });
    }
    return { to, prompt };
  }

  function openEvent(id, opts) {
    const event = findEvent(id);
    if (!event) return false;
    const reveal = !opts || opts.reveal !== false;
    if (reveal && N.store && N.store.view !== 'editor' && N.view && typeof N.view.setView === 'function') {
      N.view.setView('editor');
    }
    if (N.editor && typeof N.editor.openChange === 'function') {
      return N.editor.openChange(id, { reveal, focus: false });
    }
    return false;
  }

  function start() {
    if (started) return;
    started = true;
    if (N.bridge && typeof N.bridge.listen === 'function') {
      try {
        const listening = N.bridge.listen('fs:changes', (payload) => {
          try {
            acceptPayload(payload);
          } catch (err) {
            // A malformed batch must not stop later changes.
          }
        });
        if (listening && typeof listening.catch === 'function') listening.catch(() => {});
      } catch (err) {
        // The listener is unavailable outside the desktop shell.
      }
    }
    if (typeof setInterval === 'function') {
      setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        refreshRoots().catch(() => {});
      }, ROOT_REFRESH_MS);
    }
    if (typeof setTimeout === 'function') {
      setTimeout(() => { refreshRoots().catch(() => {}); }, 0);
    }
  }

  start();

  N.changes = {
    subscribe,
    refreshRoots,
    noteManualWrite,
    acceptPayload,
    all,
    latest,
    findEvent,
    filesForBoardTask,
    filesForCollabTask,
    originLabel,
    describeTarget,
    requestFix,
    openEvent,
  };
})();
