(() => {
  'use strict';

  // Persistent collaboration store for the Agent Room: agent profiles, task
  // conversation threads, handoff records and the decision/error inbox. All
  // rule helpers live in N.collabCore so they can be tested on their own.

  const N = window.Nexus;
  const Core = N.collabCore;
  const invoke = N.bridge.invoke;
  const KEY = 'nexus.room.v1';

  function readStorage() {
    try {
      const raw = localStorage.getItem(KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (err) {
      return null;
    }
  }

  let data = Core.normalizeRoomData(readStorage());
  const listeners = new Set();
  let saveTimer = 0;

  function persist() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = 0;
      try {
        localStorage.setItem(KEY, JSON.stringify(data));
      } catch (err) {
        // Storage is full or unavailable; collaboration data stays in memory.
      }
    }, 80);
  }

  function notify() {
    persist();
    for (const listener of Array.from(listeners)) {
      try {
        listener();
      } catch (err) {
        // One broken view must not stop the store.
      }
    }
  }

  window.addEventListener('beforeunload', () => {
    try {
      localStorage.setItem(KEY, JSON.stringify(data));
    } catch (err) {
      // Ignore storage failures on exit.
    }
  });

  function subscribe(listener) {
    if (typeof listener === 'function') listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function roomSessions() {
    return N.store && Array.isArray(N.store.sessions) ? N.store.sessions : [];
  }

  function findSession(id, name) {
    if (id && N.sessions && typeof N.sessions.find === 'function') {
      const found = N.sessions.find(id);
      if (found) return found;
    }
    if (name) {
      const lower = String(name).trim().toLowerCase();
      return roomSessions().find((s) => s && String(s.name).trim().toLowerCase() === lower) || null;
    }
    return null;
  }

  function liveSession(id, name) {
    const session = findSession(id, name);
    return session && !session.exited ? session : null;
  }

  function profileFor(session) {
    if (!session) return Core.normalizeProfile(null, null);
    const key = Core.agentKey(session);
    return Core.normalizeProfile(data.profiles[key], session);
  }

  function saveProfile(session, patch) {
    if (!session) return null;
    const key = Core.agentKey(session);
    const current = profileFor(session);
    const next = Core.normalizeProfile(Object.assign({}, current, patch || {}), session);
    data.profiles[key] = {
      role: next.role,
      scope: next.scope,
      currentTask: next.currentTask,
    };
    notify();
    return next;
  }

  function recordEvent(session, message, kind) {
    if (!session || !message) return;
    session.lastEvent = {
      text: Core.text(String(message).replace(/\s+/g, ' ').trim(), 180),
      at: Date.now(),
      kind: kind || 'event',
    };
  }

  function ensureSession(session) {
    if (!session || session._collabSeen) return;
    session._collabSeen = true;
    if (!session.lastEvent) {
      recordEvent(session, 'Session opened', 'session');
    }
  }

  function ensureRoomSessions() {
    for (const session of roomSessions()) ensureSession(session);
  }

  function taskById(id) {
    return data.tasks.find((task) => task.id === id) || null;
  }

  function activeTaskFor(session) {
    if (!session) return null;
    const id = String(session.id || '');
    const name = String(session.name || '').trim().toLowerCase();
    const matches = data.tasks.filter((task) => {
      if (!task || task.status === 'done') return false;
      if (task.assigneeId || task.assigneeName) {
        if (task.assigneeId && String(task.assigneeId) === id) return true;
        return !!(task.assigneeName && String(task.assigneeName).trim().toLowerCase() === name);
      }
      if (!name) return false;
      return task.messages.some((message) => Array.isArray(message.mentions)
        && message.mentions.some((mention) => String(mention).trim().toLowerCase() === name));
    });
    matches.sort((a, b) => b.updatedAt - a.updatedAt);
    return matches[0] || null;
  }

  function sessionForTask(task) {
    if (!task) return null;
    return findSession(task.assigneeId, task.assigneeName);
  }

  function sortedTasks() {
    return data.tasks.slice().sort((a, b) => b.updatedAt - a.updatedAt);
  }

  function createTask(fields) {
    const task = Core.makeTask(fields);
    if (!task) return null;
    data.tasks.push(task);
    while (data.tasks.length > Core.MAX_TASKS) {
      const removable = data.tasks.findIndex((item) => item.id !== task.id && item.status === 'done');
      data.tasks.splice(removable >= 0 ? removable : 0, 1);
    }
    data.activeTaskId = task.id;
    const assignee = sessionForTask(task);
    if (assignee) recordEvent(assignee, 'Assigned task: ' + task.title, 'task');
    notify();
    return task;
  }

  function updateTask(id, patch) {
    const task = taskById(id);
    if (!task) return null;
    const source = patch && typeof patch === 'object' ? patch : {};
    if (Object.prototype.hasOwnProperty.call(source, 'title')) {
      const title = Core.text(source.title, 160).trim();
      if (title) task.title = title;
    }
    if (Object.prototype.hasOwnProperty.call(source, 'desc')) task.desc = Core.text(source.desc, 4000);
    if (Object.prototype.hasOwnProperty.call(source, 'status')) {
      if (['open', 'in_progress', 'done'].includes(source.status)) task.status = source.status;
    }
    if (Object.prototype.hasOwnProperty.call(source, 'assigneeId')) task.assigneeId = Core.text(source.assigneeId, 80);
    if (Object.prototype.hasOwnProperty.call(source, 'assigneeName')) task.assigneeName = Core.text(source.assigneeName, 120);
    if (Object.prototype.hasOwnProperty.call(source, 'files')) task.files = Core.cleanFiles(source.files);
    if (Object.prototype.hasOwnProperty.call(source, 'summary')) task.summary = Core.text(source.summary, 4000);
    task.updatedAt = Date.now();
    notify();
    return task;
  }

  function setActiveTask(id) {
    const next = id && taskById(id) ? id : '';
    if (data.activeTaskId === next) return;
    data.activeTaskId = next;
    notify();
  }

  function addMessage(taskId, message) {
    const task = taskById(taskId);
    if (!task) return null;
    const normalized = Core.normalizeMessage(Object.assign({
      at: Date.now(),
      author: 'You',
      kind: 'user',
    }, message || {}));
    if (!normalized) return null;
    task.messages.push(normalized);
    if (task.messages.length > Core.MAX_MESSAGES) {
      task.messages = task.messages.slice(-Core.MAX_MESSAGES);
    }
    task.updatedAt = Date.now();
    notify();
    return normalized;
  }

  function appendAgentMessage(session, body) {
    if (!session || !body) return null;
    const task = activeTaskFor(session);
    if (!task) return null;
    const clean = Core.text(String(body).trim(), 1200);
    if (!clean) return null;
    const last = task.messages[task.messages.length - 1];
    if (last && last.kind === 'agent' && last.text === clean) return null;
    return addMessage(task.id, {
      kind: 'agent',
      author: session.name || 'Agent',
      text: clean,
    });
  }

  function assignTask(taskId, session) {
    const task = taskById(taskId);
    if (!task || !session) return null;
    task.assigneeId = session.id || '';
    task.assigneeName = session.name || '';
    if (task.status === 'open') task.status = 'in_progress';
    task.updatedAt = Date.now();
    recordEvent(session, 'Assigned task: ' + task.title, 'task');
    addMessage(task.id, {
      kind: 'system',
      author: 'Room',
      text: 'Assigned to ' + (session.name || 'agent'),
    });
    return task;
  }

  async function handoffTask(taskId, options) {
    const task = taskById(taskId);
    if (!task) throw new Error('Task not found.');
    const opts = options && typeof options === 'object' ? options : {};
    const next = liveSession(opts.agentId, opts.agentName);
    if (!next) throw new Error('Choose a running agent for the handoff.');
    const summary = Core.text(opts.summary, 4000).trim();
    const files = Core.cleanFiles((task.files || []).concat(Array.isArray(opts.files) ? opts.files : []));
    const previous = findSession(task.assigneeId, task.assigneeName);
    const fromName = previous && previous.name && previous.id !== next.id
      ? previous.name
      : (task.assigneeName || 'You');
    const prompt = Core.buildHandoffPrompt(task, {
      summary,
      files,
      fromName,
    });
    if (!N.sessions.send(next, prompt)) throw new Error('The next agent is not accepting input.');
    task.summary = summary;
    task.files = files;
    task.assigneeId = next.id || '';
    task.assigneeName = next.name || '';
    task.status = 'in_progress';
    task.updatedAt = Date.now();
    const handoff = Core.normalizeMessage({
      kind: 'handoff',
      author: 'You',
      at: Date.now(),
      text: 'Handed off to ' + (next.name || 'next agent'),
      summary,
      files,
      fromAgent: fromName,
      toAgent: next.name || '',
      mentions: next.name ? [next.name] : [],
    });
    if (handoff) {
      task.messages.push(handoff);
      if (task.messages.length > Core.MAX_MESSAGES) task.messages = task.messages.slice(-Core.MAX_MESSAGES);
    }
    if (previous && previous.id !== next.id) {
      recordEvent(previous, 'Handed off "' + task.title + '" to ' + (next.name || 'next agent'), 'handoff');
    }
    recordEvent(next, 'Received handoff for "' + task.title + '" from ' + fromName, 'handoff');
    notify();
    return { task, prompt, to: next.name || '' };
  }

  function appendTaskMessageForSession(session, message) {
    const task = activeTaskFor(session);
    if (!task) return null;
    return addMessage(task.id, message);
  }

  // ---------------------------------------------------------------------------
  // Inbox: decision requests and errors
  // ---------------------------------------------------------------------------

  function addInboxItem(fields) {
    const item = Core.normalizeInboxItem(Object.assign({ at: Date.now() }, fields || {}));
    if (!item) return null;
    const existing = data.inbox.find((entry) =>
      !entry.resolved
      && entry.kind === item.kind
      && ((item.sessionId && entry.sessionId === item.sessionId)
        || (!item.sessionId && item.sessionName && entry.sessionName === item.sessionName))
      && (item.kind === 'decision' || entry.message === item.message));
    if (existing) {
      existing.message = item.message;
      existing.detail = item.detail || existing.detail;
      existing.at = item.at;
      existing.sessionName = item.sessionName || existing.sessionName;
      if (item.sessionId) existing.sessionId = item.sessionId;
      notify();
      return existing;
    }
    data.inbox.push(item);
    while (data.inbox.length > Core.MAX_INBOX) {
      const removable = data.inbox.findIndex((entry) => entry.resolved);
      data.inbox.splice(removable >= 0 ? removable : 0, 1);
    }
    notify();
    return item;
  }

  function resolveInbox(id, response, source) {
    const item = data.inbox.find((entry) => entry.id === id);
    if (!item) return null;
    item.resolved = true;
    item.response = Core.text(response, 2000);
    item.resolvedAt = Date.now();
    if (source) item.source = source;
    notify();
    return item;
  }

  function openDecisionItems(session) {
    return data.inbox.filter((item) =>
      item && !item.resolved && item.kind === 'decision'
      && ((session.id && item.sessionId === session.id)
        || (session.name && String(item.sessionName).toLowerCase() === String(session.name).toLowerCase())));
  }

  function resolveSessionDecisions(session, source) {
    let changed = false;
    for (const item of openDecisionItems(session)) {
      item.resolved = true;
      item.resolvedAt = Date.now();
      item.source = source || 'terminal';
      changed = true;
    }
    if (changed) notify();
  }

  function replyInbox(id, textValue) {
    const item = data.inbox.find((entry) => entry.id === id);
    if (!item) throw new Error('Inbox item not found.');
    const body = Core.text(textValue, 4000).trim();
    if (!body) throw new Error('Write a reply first.');
    const session = liveSession(item.sessionId, item.sessionName);
    if (!session) throw new Error('That session is no longer running.');
    if (!N.sessions.send(session, body)) throw new Error('The session did not accept the reply.');
    item.resolved = true;
    item.response = body;
    item.resolvedAt = Date.now();
    item.source = 'inbox';
    recordEvent(session, item.kind === 'decision' ? 'Decision answered' : 'Reply sent from inbox', 'reply');
    appendTaskMessageForSession(session, {
      kind: 'user',
      author: 'You (inbox reply)',
      text: body,
    });
    notify();
    return item;
  }

  function inboxList(filters) {
    return Core.filterInbox(data.inbox, filters);
  }

  function openInboxCount() {
    return Core.openInboxCount(data.inbox);
  }

  // ---------------------------------------------------------------------------
  // Session hooks
  // ---------------------------------------------------------------------------

  function onState(session, state, previous) {
    if (!session || session.owner) return;
    ensureSession(session);
    if (!state || state === previous) return;
    if (state === 'exited') {
      handleExit(session, null);
      return;
    }
    if (state === 'input') {
      const detail = Core.lastLines(session, 4) || 'The agent is waiting for input.';
      const firstLine = detail.split('\n').filter(Boolean).pop() || detail;
      addInboxItem({
        kind: 'decision',
        sessionId: session.id,
        sessionName: session.name,
        message: firstLine.slice(0, 500),
        detail,
        source: session.exact ? 'hook' : 'terminal',
      });
      recordEvent(session, 'Needs input: ' + firstLine.slice(0, 120), 'input');
      appendAgentMessage(session, detail);
      return;
    }
    recordEvent(session, state === 'working' ? 'Working' : 'Idle', state);
    if (previous === 'input') resolveSessionDecisions(session, 'terminal');
    if (state === 'idle' && previous === 'working') {
      const tail = Core.lastLines(session, 2);
      if (tail) appendAgentMessage(session, tail);
    }
  }

  function handleExit(session, code) {
    if (!session || session.owner) return;
    if (session._collabExitHandled) return;
    session._collabExitHandled = true;
    const numeric = typeof code === 'number' ? code : null;
    const message = session.startError
      ? session.startError
      : numeric && numeric !== 0
        ? 'Process exited with code ' + numeric
        : '';
    recordEvent(session, numeric === null ? 'Session ended' : 'Exited with code ' + numeric, 'exited');
    if (message) {
      addInboxItem({
        kind: 'error',
        sessionId: session.id,
        sessionName: session.name,
        message: message.slice(0, 500),
        detail: Core.lastLines(session, 4),
        source: session.startError ? 'start' : 'exit',
      });
    }
    resolveSessionDecisions(session, 'exit');
    const task = activeTaskFor(session);
    if (task) {
      addMessage(task.id, {
        kind: 'system',
        author: 'Room',
        text: (session.name || 'Agent') + (numeric === null || numeric === 0 ? ' ended' : ' exited with code ' + numeric),
      });
    }
  }

  function onOutput(session, plainText) {
    if (!session || session.owner || !plainText) return;
    ensureSession(session);
    const errorLine = Core.detectErrorLine(plainText);
    if (!errorLine) return;
    const item = addInboxItem({
      kind: 'error',
      sessionId: session.id,
      sessionName: session.name,
      message: errorLine,
      detail: Core.lastLines(session, 3),
      source: 'output',
    });
    if (item) recordEvent(session, 'Error: ' + errorLine.slice(0, 120), 'error');
  }

  function onExit(session, code) {
    if (!session || session.owner) return;
    handleExit(session, typeof code === 'number' ? code : null);
  }

  async function collectChangedFiles(session) {
    if (!session || !session.cwd) throw new Error('This agent has no worktree folder.');
    const patch = await invoke('git_diff', { cwd: session.cwd });
    return Core.filesFromGitDiff(patch);
  }

  N.collab = {
    getData: () => data,
    subscribe,
    profileFor,
    saveProfile,
    ensureSession,
    ensureRoomSessions,
    recordEvent,
    findSession,
    liveSession,
    taskById,
    activeTaskFor,
    sessionForTask,
    sortedTasks,
    createTask,
    updateTask,
    setActiveTask,
    addMessage,
    appendAgentMessage,
    assignTask,
    handoffTask,
    addInboxItem,
    resolveInbox,
    replyInbox,
    inboxList,
    openInboxCount,
    collectChangedFiles,
    onState,
    onOutput,
    onExit,
  };
})();
