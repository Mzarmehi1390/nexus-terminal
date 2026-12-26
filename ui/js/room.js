(() => {
  'use strict';

  // Agent Room as a collaboration hub: agent cards with role, scope, current
  // task, last event and exact/estimated status beside live output; direct and
  // selected-only group messages; per-task conversation threads with mentions;
  // handoffs carrying a summary and files; and a filterable decision/error
  // inbox whose replies go to the exact session that raised the item.

  const N = window.Nexus;
  const { $, $$, h, icon, iconButton, ago } = N.util;
  const { store, config } = N;
  const Core = N.collabCore;
  const invoke = N.bridge.invoke;

  const els = {
    grid: $('#room-grid'),
    stats: $('#room-stats'),
    back: $('#btn-back'),
    selectAll: $('#btn-select'),
    stopSelected: $('#btn-stop'),
    target: $('#target'),
    directClear: $('#room-direct-clear'),
    mentionHint: $('#room-mention-hint'),
    roomMentions: $('#room-mentions'),
    form: $('#broadcast'),
    prompt: $('#prompt'),
    send: $('#send'),
    tabTasks: $('#collab-tab-tasks'),
    tabInbox: $('#collab-tab-inbox'),
    taskCount: $('#collab-task-count'),
    inboxCount: $('#collab-inbox-count'),
    tasksPanel: $('#collab-tasks'),
    inboxPanel: $('#collab-inbox'),
    taskListView: $('#collab-task-list-view'),
    taskList: $('#collab-task-list'),
    newTask: $('#collab-new-task'),
    threadView: $('#collab-thread-view'),
    threadBack: $('#collab-thread-back'),
    threadTitle: $('#collab-thread-title'),
    threadMeta: $('#collab-thread-meta'),
    threadStatus: $('#collab-thread-status'),
    threadEdit: $('#collab-thread-edit'),
    threadDone: $('#collab-thread-done'),
    threadHandoff: $('#collab-thread-handoff'),
    threadDetails: $('#collab-thread-details'),
    messages: $('#collab-messages'),
    threadTarget: $('#thread-target'),
    threadMentions: $('#thread-mentions'),
    threadReply: $('#collab-reply'),
    threadReplySend: $('#collab-reply-send'),
    inboxKindFilter: $('#inbox-kind-filter'),
    inboxStatusFilter: $('#inbox-status-filter'),
    inboxAgentFilter: $('#inbox-agent-filter'),
    inboxList: $('#collab-inbox-list'),
    profileDialog: $('#agent-profile-dialog'),
    profileForm: $('#agent-profile-form'),
    profileName: $('#agent-profile-name'),
    profileRole: $('#agent-role'),
    profileScope: $('#agent-scope'),
    profileTask: $('#agent-current-task'),
    profileError: $('#agent-profile-error'),
    profileCancel: $('#agent-profile-cancel'),
    taskDialog: $('#room-task-dialog'),
    taskForm: $('#room-task-form'),
    taskDialogTitle: $('#room-task-dialog-title'),
    taskTitle: $('#room-task-title'),
    taskDesc: $('#room-task-desc'),
    taskAssignee: $('#room-task-assignee'),
    taskStatus: $('#room-task-status'),
    taskFiles: $('#room-task-files'),
    taskError: $('#room-task-error'),
    taskCancel: $('#room-task-cancel'),
    handoffDialog: $('#handoff-dialog'),
    handoffForm: $('#handoff-form'),
    handoffTask: $('#handoff-task'),
    handoffAgent: $('#handoff-agent'),
    handoffSummary: $('#handoff-summary'),
    handoffFiles: $('#handoff-files'),
    handoffCollect: $('#handoff-collect'),
    handoffFileNote: $('#handoff-file-note'),
    handoffError: $('#handoff-error'),
    handoffCancel: $('#handoff-cancel'),
  };

  const state = {
    directId: null,
    collabTab: 'tasks',
    inboxFilters: { kind: 'all', status: 'open', agent: 'all' },
    taskDialogId: null,
    handoffTaskId: null,
    profileSessionId: null,
    mention: { prompt: null, thread: null },
    threadDrafts: new Map(),
    inboxDrafts: new Map(),
    inboxErrors: new Map(),
  };

  function loadHistory() {
    try {
      const list = JSON.parse(localStorage.getItem(config.HISTORY_KEY) || '[]');
      return Array.isArray(list) ? list.filter((t) => typeof t === 'string') : [];
    } catch {
      return [];
    }
  }

  let history = loadHistory();
  let historyIdx = -1;

  const targets = () => store.sessions.filter((s) => s.checked && !s.exited);

  function focus(s) {
    store.focused = store.focused === s ? null : s;
    N.view.render();
  }

  function startDirect(s) {
    if (!s) return;
    state.directId = s.id;
    update();
    els.prompt.focus();
  }

  function clearDirect() {
    state.directId = null;
    update();
    els.prompt.focus();
  }

  function taskStatusLabel(status) {
    if (status === 'done') return 'Done';
    if (status === 'in_progress') return 'In progress';
    return 'Open';
  }

  function autoGrow(area, max) {
    if (!area) return;
    area.style.height = 'auto';
    area.style.height = Math.min(area.scrollHeight, max) + 'px';
  }

  // One agent card: checkbox, status, profile metadata, live terminal and footer.
  function card(s) {
    const expanded = store.focused === s;

    const check = h('input');
    check.type = 'checkbox';
    check.checked = s.checked;
    check.title = 'Include in group message';
    check.setAttribute('aria-label', 'Include in group message');
    check.addEventListener('change', () => {
      s.checked = check.checked;
      update();
    });

    const dot = h('span', 'dot ' + s.prev);
    const name = h('button', 'card-name', s.name);
    name.type = 'button';
    name.title = expanded ? 'Back to all agents' : 'Expand';
    name.addEventListener('click', () => focus(s));
    const stateEl = h('span', 'state ' + s.prev);
    const basisEl = h('span', 'state-basis estimated', 'estimated');
    const stop = iconButton('square', 'Stop (Ctrl+C)', () => {
      if (!s.exited) invoke('pty_write', { id: s.id, data: '\x03' }).catch(() => {});
    });
    const directBtn = iconButton('message', 'Send a direct message to this agent', () => startDirect(s));
    const expand = iconButton(expanded ? 'shrink' : 'expand', expanded ? 'Back to all agents' : 'Expand', () => focus(s));
    const close = iconButton('x', 'Close', () => N.sessions.close(s));

    const head = h('div', 'card-head');
    head.append(check, dot, name, stateEl, basisEl);
    if (s.cwd) {
      head.append(iconButton('compare', 'Show changes against the last commit', () => N.diff.open(s)));
    }
    head.append(directBtn, stop, expand, close);

    const profile = N.collab.profileFor(s);
    const meta = h('div', 'agent-meta');
    const roleRow = h('div', 'agent-meta-row');
    const roleEl = h('span', 'agent-role');
    const scopeEl = h('span', 'agent-scope');
    const editProfile = iconButton('pencil', 'Edit role and responsibility scope', () => openProfileDialog(s));
    roleRow.append(h('span', 'meta-label', 'Role'), roleEl, h('span', 'meta-sep', '·'), h('span', 'meta-label', 'Scope'), scopeEl, editProfile);
    const taskRow = h('div', 'agent-meta-row');
    const taskEl = h('span', 'agent-task');
    taskRow.append(h('span', 'meta-label', 'Task'), taskEl);
    const eventRow = h('div', 'agent-meta-row');
    const eventEl = h('span', 'agent-event');
    eventRow.append(h('span', 'meta-label', 'Last event'), eventEl);
    meta.append(roleRow, taskRow, eventRow);
    roleEl.textContent = profile.role;
    scopeEl.textContent = profile.scope;

    const body = h('div', 'card-body');
    body.append(s.pane);

    const foot = h('div', 'card-foot');
    const root = h('div', 'card ' + s.prev);
    root.append(head, meta, body, foot);

    s.card = {
      root,
      dot,
      stateEl,
      basisEl,
      foot,
      roleEl,
      scopeEl,
      taskEl,
      eventEl,
      directBtn,
    };
    s.cardName = name;
    return root;
  }

  function build() {
    N.collab.ensureRoomSessions();
    els.grid.replaceChildren();
    if (!store.sessions.length) {
      els.grid.append(h('p', 'room-empty muted', 'No agents yet. Start Claude Code or a shell from the sidebar; each one appears here.'));
    }
    for (const s of store.focused ? [store.focused] : store.sessions) els.grid.appendChild(card(s));
    els.grid.classList.toggle('focus', !!store.focused);
    renderCollab();
    update();
  }

  // Runs every second with agent states: counts, card labels and composer targets.
  // Hidden room skips DOM work; state and pending input stay in the stores.
  function update() {
    const inRoom = document.body.dataset.view === 'room';
    if (!inRoom) return;
    const count = { working: 0, input: 0, idle: 0, exited: 0 };
    for (const s of store.sessions) {
      if (count[s.prev] !== undefined) count[s.prev] += 1;
      const c = s.card;
      if (!c) continue;
      c.root.className = 'card ' + s.prev;
      c.dot.className = 'dot ' + s.prev;
      c.stateEl.className = 'state ' + s.prev;
      c.stateEl.textContent = config.STATE[s.prev] || '';
      const exact = Core.statusBasis(s) === 'exact';
      c.basisEl.textContent = exact ? 'exact' : 'estimated';
      c.basisEl.className = 'state-basis ' + (exact ? 'exact' : 'estimated');
      c.basisEl.title = exact
        ? (s.exited ? 'Process exit is an exact state' : 'Reported by Claude Code hooks')
        : 'Estimated from terminal output and activity';
      c.stateEl.title = c.basisEl.title;
      c.directBtn.classList.toggle('on', state.directId === s.id);
      c.directBtn.title = state.directId === s.id ? 'Direct message mode (click to keep)' : 'Send a direct message to this agent';
      const profile = N.collab.profileFor(s);
      const task = N.collab.activeTaskFor(s);
      const currentTask = task ? task.title : (profile.currentTask || 'No task assigned');
      c.roleEl.textContent = profile.role;
      c.roleEl.title = profile.role;
      c.scopeEl.textContent = profile.scope;
      c.scopeEl.title = profile.scope;
      c.taskEl.textContent = currentTask;
      c.taskEl.title = task ? 'Task thread: ' + task.title : currentTask;
      const event = s.lastEvent;
      c.eventEl.textContent = event ? event.text + ' · ' + ago(event.at) : 'No events yet';
      c.eventEl.title = event ? event.text : 'No events yet';
      const diff = s.diff ? ` · ${s.diff}` : '';
      c.foot.textContent = `${s.sent} sent · ${s.lastOutput ? 'output ' + ago(s.lastOutput) : 'no output yet'}${diff}`;
    }
    if (!inRoom) return;

    const parts = [];
    if (count.input) parts.push(['stat-input', `${count.input} need input`]);
    if (count.working) parts.push(['stat-working', `${count.working} working`]);
    if (count.idle) parts.push(['stat-idle', `${count.idle} idle`]);
    if (count.exited) parts.push(['stat-exited', `${count.exited} exited`]);
    els.stats.replaceChildren();
    if (!parts.length) els.stats.textContent = 'No agents';
    for (const [cls, text] of parts) {
      if (els.stats.childNodes.length) els.stats.append(document.createTextNode(' · '));
      els.stats.append(h('span', cls, text));
    }

    let directSession = state.directId
      ? store.sessions.find((s) => s.id === state.directId)
      : null;
    if (state.directId && !directSession) state.directId = null;
    let recipients;
    if (directSession) {
      recipients = directSession.exited ? [] : [directSession];
      els.target.textContent = 'Direct to ' + directSession.name + (directSession.exited ? ' (exited)' : '');
    } else {
      recipients = targets();
      els.target.textContent = recipients.length
        ? `Group to ${recipients.length} selected: ${recipients.map((s) => s.name).join(', ')}`
        : 'No agents selected';
    }
    els.directClear.hidden = !directSession;
    els.send.disabled = recipients.length === 0;

    const mentions = Core.parseMentions(els.prompt.value, store.sessions);
    if (mentions.length) {
      const named = mentions.map((match) => match.name).filter((name, i, list) => list.indexOf(name) === i);
      const unselected = mentions
        .map((match) => match.session)
        .filter((session, i, list) => list.indexOf(session) === i && !session.checked && !directSession);
      els.mentionHint.textContent = 'Mentions: ' + named.join(', ')
        + (unselected.length ? ' · not selected: ' + unselected.map((s) => s.name).join(', ') : '');
    } else {
      els.mentionHint.textContent = '';
    }

    const all = store.sessions.length > 0 && store.sessions.every((s) => s.checked);
    els.selectAll.textContent = all ? 'Clear selection' : 'Select all';
    els.selectAll.disabled = store.sessions.length === 0;
    els.stopSelected.disabled = targets().length === 0;

    updateThreadTarget();
  }

  // ---------------------------------------------------------------------------
  // Sending from the room composer (selected-only group or direct)
  // ---------------------------------------------------------------------------

  function remember(text) {
    history = [text, ...history.filter((t) => t !== text)].slice(0, config.HISTORY_MAX);
    try {
      localStorage.setItem(config.HISTORY_KEY, JSON.stringify(history));
    } catch {
      // Storage is full or unavailable; the history lasts for this session.
    }
  }

  function sendFromComposer() {
    const text = els.prompt.value;
    if (!text.trim()) return;
    const mode = state.directId ? 'direct' : 'group';
    const list = Core.resolveRecipients({
      mode,
      sessions: store.sessions,
      text,
      directId: state.directId,
    });
    if (!list.length) return;
    let sent = false;
    for (const s of list) {
      if (N.sessions.send(s, text)) {
        sent = true;
        N.collab.recordEvent(s,
          mode === 'direct' ? 'Direct message from you' : 'Group message from you',
          'message');
      }
    }
    if (!sent) return;
    const mentioned = Core.parseMentions(text, store.sessions);
    const named = mentioned.map((match) => match.session).filter((s, i, arr) => arr.indexOf(s) === i);
    for (const s of named) {
      if (list.includes(s)) N.collab.recordEvent(s, 'Mentioned in a message', 'mention');
    }
    remember(text);
    historyIdx = -1;
    els.prompt.value = '';
    autoGrow(els.prompt, 160);
    hideMentionMenu(els.roomMentions, 'prompt');
    update();
  }

  function autosize() {
    autoGrow(els.prompt, 160);
  }

  els.form.addEventListener('submit', (e) => {
    e.preventDefault();
    sendFromComposer();
  });

  els.prompt.addEventListener('input', () => {
    historyIdx = -1;
    autosize();
    renderMentionMenu(els.roomMentions, els.prompt, 'prompt');
    update();
  });

  els.prompt.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      hideMentionMenu(els.roomMentions, 'prompt');
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendFromComposer();
    } else if (e.key === 'ArrowUp' && (els.prompt.value === '' || historyIdx >= 0) && history.length) {
      e.preventDefault();
      historyIdx = Math.min(historyIdx + 1, history.length - 1);
      els.prompt.value = history[historyIdx];
      autosize();
      update();
    } else if (e.key === 'ArrowDown' && historyIdx >= 0) {
      e.preventDefault();
      historyIdx--;
      els.prompt.value = historyIdx >= 0 ? history[historyIdx] : '';
      autosize();
      update();
    }
  });

  els.directClear.addEventListener('click', clearDirect);

  els.selectAll.addEventListener('click', () => {
    const all = store.sessions.length > 0 && store.sessions.every((s) => s.checked);
    for (const s of store.sessions) s.checked = !all;
    N.view.render();
  });

  els.stopSelected.addEventListener('click', () => {
    for (const s of targets()) invoke('pty_write', { id: s.id, data: '\x03' }).catch(() => {});
  });

  els.back.addEventListener('click', () => {
    store.focused = null;
    N.view.render();
  });

  // ---------------------------------------------------------------------------
  // Mention suggestions
  // ---------------------------------------------------------------------------

  function hideMentionMenu(menuEl, kind) {
    if (!menuEl) return;
    menuEl.hidden = true;
    menuEl.replaceChildren();
    if (kind && state.mention) state.mention[kind] = null;
  }

  function renderMentionMenu(menuEl, textarea, kind) {
    const live = store.sessions.filter((s) => !s.exited);
    const trailing = Core.trailingMention(textarea.value, textarea.selectionStart, live);
    if (!trailing || !trailing.sessions.length) {
      hideMentionMenu(menuEl, kind);
      return;
    }
    state.mention[kind] = { trailing, textarea, kind };
    menuEl.replaceChildren();
    for (const session of trailing.sessions.slice(0, 8)) {
      const button = h('button', 'mention-option');
      button.type = 'button';
      button.textContent = '@' + session.name;
      button.title = 'Mention ' + session.name;
      button.addEventListener('mousedown', (event) => {
        event.preventDefault();
        const applied = Core.applyMention(textarea.value, textarea.selectionStart, session.name);
        textarea.value = applied.text;
        textarea.setSelectionRange(applied.caret, applied.caret);
        hideMentionMenu(menuEl, kind);
        if (kind === 'prompt') {
          autosize();
          update();
        } else {
          const data = N.collab.getData();
          if (data.activeTaskId) state.threadDrafts.set(data.activeTaskId, textarea.value);
          autoGrow(textarea, 140);
          updateThreadTarget();
        }
        textarea.focus();
      });
      menuEl.appendChild(button);
    }
    menuEl.hidden = false;
  }

  // ---------------------------------------------------------------------------
  // Collaboration panel: tasks and inbox
  // ---------------------------------------------------------------------------

  function renderCollab() {
    const data = N.collab.getData();
    const openTasks = data.tasks.filter((task) => task.status !== 'done').length;
    els.taskCount.hidden = openTasks === 0;
    els.taskCount.textContent = String(openTasks);
    const inboxOpen = N.collab.openInboxCount();
    els.inboxCount.hidden = inboxOpen === 0;
    els.inboxCount.textContent = String(inboxOpen);
    els.tabTasks.classList.toggle('on', state.collabTab === 'tasks');
    els.tabInbox.classList.toggle('on', state.collabTab === 'inbox');
    els.tabTasks.setAttribute('aria-selected', state.collabTab === 'tasks' ? 'true' : 'false');
    els.tabInbox.setAttribute('aria-selected', state.collabTab === 'inbox' ? 'true' : 'false');
    els.tasksPanel.hidden = state.collabTab !== 'tasks';
    els.inboxPanel.hidden = state.collabTab !== 'inbox';
    if (state.collabTab === 'tasks') renderTaskPanel();
    else renderInbox();
  }

  function renderTaskPanel() {
    const data = N.collab.getData();
    const task = data.activeTaskId ? N.collab.taskById(data.activeTaskId) : null;
    els.taskListView.hidden = !!task;
    els.threadView.hidden = !task;
    if (!task) {
      els.threadView.hidden = true;
      els.taskListView.hidden = false;
      renderTaskList();
      return;
    }
    renderThread(task);
  }

  function renderTaskList() {
    els.taskList.replaceChildren();
    const tasks = N.collab.sortedTasks();
    if (!tasks.length) {
      const empty = h('div', 'collab-empty');
      empty.append(
        h('p', '', 'No task threads yet.'),
        h('p', 'muted', 'Create a task to collect its conversation, files and handoffs in one place.'),
      );
      els.taskList.appendChild(empty);
      return;
    }
    for (const task of tasks) {
      const item = h('button', 'collab-task-card' + (N.collab.getData().activeTaskId === task.id ? ' active' : ''));
      item.type = 'button';
      const top = h('div', 'collab-task-top');
      top.append(
        h('span', 'collab-task-title', task.title),
        h('span', 'status-pill task-status-' + task.status, taskStatusLabel(task.status)),
      );
      const bottom = h('div', 'collab-task-meta muted');
      const parts = [];
      parts.push(task.assigneeName ? task.assigneeName : 'Unassigned');
      if (task.messages.length) parts.push(task.messages.length + (task.messages.length === 1 ? ' message' : ' messages'));
      if (task.files.length) parts.push(task.files.length + (task.files.length === 1 ? ' file' : ' files'));
      bottom.textContent = parts.join(' · ');
      item.append(top, bottom);
      item.addEventListener('click', () => openThread(task.id));
      els.taskList.appendChild(item);
    }
  }

  function openThread(taskId) {
    state.collabTab = 'tasks';
    N.collab.setActiveTask(taskId);
    renderCollab();
    update();
    requestAnimationFrame(() => {
      if (els.messages) els.messages.scrollTop = els.messages.scrollHeight;
    });
  }

  function renderThread(task) {
    const replyWasFocused = document.activeElement === els.threadReply;
    const replyCaret = replyWasFocused ? els.threadReply.selectionStart : null;
    els.threadTitle.textContent = task.title;
    els.threadTitle.title = task.title;
    const assignee = task.assigneeName || 'Unassigned';
    els.threadMeta.textContent = assignee
      + ' · ' + task.messages.length + (task.messages.length === 1 ? ' message' : ' messages')
      + ' · ' + task.files.length + (task.files.length === 1 ? ' file' : ' files');
    els.threadStatus.textContent = taskStatusLabel(task.status);
    els.threadStatus.className = 'status-pill task-status-' + task.status;
    els.threadDone.textContent = task.status === 'done' ? 'Reopen task' : 'Mark done';

    els.threadDetails.replaceChildren();
    if (task.desc) {
      const desc = h('div', 'thread-detail-block');
      desc.append(h('span', 'task-label', 'Description'), h('p', 'thread-desc', task.desc));
      els.threadDetails.appendChild(desc);
    }
    const owner = h('div', 'thread-detail-row');
    owner.append(h('span', 'task-label', 'Assignee'), h('span', '', assignee));
    els.threadDetails.appendChild(owner);
    if (task.files.length) {
      const filesBlock = h('div', 'thread-detail-block');
      filesBlock.appendChild(h('span', 'task-label', 'Files'));
      const list = h('div', 'thread-file-list');
      for (const file of task.files) list.appendChild(h('span', 'file-chip', file));
      filesBlock.appendChild(list);
      els.threadDetails.appendChild(filesBlock);
    }
    const changedFiles = N.changes && typeof N.changes.filesForCollabTask === 'function'
      ? N.changes.filesForCollabTask(task.id)
      : [];
    if (changedFiles.length) {
      const changesBlock = h('div', 'thread-detail-block');
      changesBlock.appendChild(h('span', 'task-label', 'Changed files'));
      const list = h('div', 'thread-file-list');
      for (const file of changedFiles.slice(0, 12)) {
        const chip = h('button', 'file-chip task-change-chip origin-' + file.origin);
        chip.type = 'button';
        const prefix = file.kind === 'created' ? '+ ' : file.kind === 'deleted' ? '\u2212 ' : '';
        chip.textContent = prefix + (file.rel || file.path);
        const origin = N.changes.originLabel ? N.changes.originLabel(file) : file.origin;
        chip.title = origin + ' — click to compare before and after';
        chip.addEventListener('click', () => {
          if (N.changes && typeof N.changes.openEvent === 'function') N.changes.openEvent(file.id, { reveal: true });
        });
        list.appendChild(chip);
      }
      if (changedFiles.length > 12) list.appendChild(h('span', 'muted', '+' + (changedFiles.length - 12) + ' more'));
      changesBlock.appendChild(list);
      els.threadDetails.appendChild(changesBlock);
    }
    if (task.summary) {
      const summary = h('div', 'thread-detail-block');
      summary.append(h('span', 'task-label', 'Latest handoff summary'), h('p', 'thread-summary', task.summary));
      els.threadDetails.appendChild(summary);
    }

    els.messages.replaceChildren();
    if (!task.messages.length) {
      const empty = h('p', 'collab-empty muted', 'No messages yet. Write below, mention agents with @, or hand the task off.');
      els.messages.appendChild(empty);
    }
    for (const message of task.messages) els.messages.appendChild(messageNode(message));

    const draft = state.threadDrafts.get(task.id) || '';
    els.threadReply.value = draft;
    autoGrow(els.threadReply, 140);
    if (replyWasFocused) {
      els.threadReply.focus();
      const pos = Math.min(els.threadReply.value.length, replyCaret == null ? 0 : replyCaret);
      try {
        els.threadReply.setSelectionRange(pos, pos);
      } catch (err) {
        // Ignore selection restore failures.
      }
    }
    updateThreadTarget();
    requestAnimationFrame(() => {
      if (els.messages) els.messages.scrollTop = els.messages.scrollHeight;
    });
  }

  function appendTextWithMentions(container, textValue, sessions) {
    const source = String(textValue == null ? '' : textValue);
    const matches = Core.parseMentions(source, sessions);
    let cursor = 0;
    for (const match of matches) {
      if (match.start > cursor) container.appendChild(document.createTextNode(source.slice(cursor, match.start)));
      container.appendChild(h('span', 'mention', source.slice(match.start, match.end)));
      cursor = match.end;
    }
    if (cursor < source.length) container.appendChild(document.createTextNode(source.slice(cursor)));
  }

  function messageNode(message) {
    const wrapper = h('div', 'collab-msg msg-' + message.kind);
    const head = h('div', 'collab-msg-head');
    const label = message.kind === 'handoff'
      ? 'Handoff'
      : message.kind === 'agent'
        ? 'Agent'
        : message.kind === 'system'
          ? 'System'
          : 'You';
    head.append(
      h('span', 'collab-msg-author', message.author || label),
      h('span', 'collab-msg-kind', label),
      h('span', 'collab-msg-time muted', ago(message.at)),
    );
    wrapper.appendChild(head);
    if (message.kind === 'handoff') {
      const cardEl = h('div', 'handoff-card');
      cardEl.append(
        h('div', 'handoff-route', (message.fromAgent || 'Previous agent') + ' → ' + (message.toAgent || 'Next agent')),
      );
      if (message.text) appendTextWithMentions(cardEl.appendChild(h('p', 'handoff-note')), message.text, store.sessions);
      if (message.summary) {
        const summary = h('div', 'handoff-summary');
        summary.append(h('span', 'task-label', 'Summary'), h('p', '', message.summary));
        cardEl.appendChild(summary);
      }
      if (message.files && message.files.length) {
        const files = h('div', 'handoff-files');
        files.appendChild(h('span', 'task-label', 'Files'));
        const list = h('div', 'thread-file-list');
        for (const file of message.files) list.appendChild(h('span', 'file-chip', file));
        files.appendChild(list);
        cardEl.appendChild(files);
      }
      wrapper.appendChild(cardEl);
      return wrapper;
    }
    const body = h('div', 'collab-msg-text');
    if (message.kind === 'system') body.textContent = message.text || '';
    else appendTextWithMentions(body, message.text || '', store.sessions);
    wrapper.appendChild(body);
    return wrapper;
  }

  function updateThreadTarget() {
    if (!els.threadTarget) return;
    const data = N.collab.getData();
    const task = data.activeTaskId ? N.collab.taskById(data.activeTaskId) : null;
    if (!task) {
      els.threadTarget.textContent = '';
      return;
    }
    const text = els.threadReply.value;
    const recipients = Core.resolveRecipients({
      mode: 'thread',
      sessions: store.sessions,
      text,
      task,
    });
    const mentions = Core.parseMentions(text, store.sessions);
    const mentionedNames = mentions.map((match) => match.name).filter((name, i, arr) => arr.indexOf(name) === i);
    if (recipients.length) {
      els.threadTarget.textContent = 'Sending to ' + recipients.map((s) => s.name).join(', ')
        + (mentionedNames.length ? ' (mentioned)' : ' (assignee)');
    } else if (task.assigneeName) {
      els.threadTarget.textContent = 'No running agent for ' + task.assigneeName
        + (mentionedNames.length ? '; mentioned agent is not running' : '');
    } else {
      els.threadTarget.textContent = 'Mention a running agent (@name) or edit the assignee';
    }
    els.threadReplySend.disabled = !recipients.length || !text.trim();
  }

  function sendThreadReply() {
    const data = N.collab.getData();
    const task = data.activeTaskId ? N.collab.taskById(data.activeTaskId) : null;
    if (!task) return;
    const textValue = els.threadReply.value;
    if (!textValue.trim()) return;
    const recipients = Core.resolveRecipients({
      mode: 'thread',
      sessions: store.sessions,
      text: textValue,
      task,
    });
    if (!recipients.length) {
      updateThreadTarget();
      return;
    }
    const mentions = Core.parseMentions(textValue, store.sessions);
    const mentionedNames = mentions.map((match) => match.name).filter((name, i, arr) => arr.indexOf(name) === i);
    let sent = 0;
    for (const session of recipients) {
      if (N.sessions.send(session, textValue)) {
        sent += 1;
        N.collab.recordEvent(session,
          mentionedNames.length
            ? 'Mentioned in task "' + task.title + '"'
            : 'Message for task "' + task.title + '"',
          'message');
      }
    }
    if (!sent) return;
    if (task.status === 'done') N.collab.updateTask(task.id, { status: 'in_progress' });
    else if (task.status === 'open') N.collab.updateTask(task.id, { status: 'in_progress' });
    N.collab.addMessage(task.id, {
      kind: 'user',
      author: 'You',
      text: textValue,
      mentions: mentionedNames,
    });
    state.threadDrafts.delete(task.id);
    els.threadReply.value = '';
    autoGrow(els.threadReply, 140);
    hideMentionMenu(els.threadMentions, 'thread');
    renderCollab();
    update();
  }

  // ---------------------------------------------------------------------------
  // Inbox: decisions and errors with filters and direct replies
  // ---------------------------------------------------------------------------

  function renderInbox() {
    const data = N.collab.getData();
    const names = new Set();
    for (const item of data.inbox) if (item.sessionName) names.add(item.sessionName);
    for (const s of store.sessions) if (s.name) names.add(s.name);
    const agentValues = ['all', ...Array.from(names).sort((a, b) => a.localeCompare(b))];
    if (!agentValues.includes(state.inboxFilters.agent)) state.inboxFilters.agent = 'all';
    els.inboxAgentFilter.replaceChildren();
    for (const value of agentValues) {
      const option = h('option', '', value === 'all' ? 'All agents' : value);
      option.value = value;
      els.inboxAgentFilter.appendChild(option);
    }
    els.inboxAgentFilter.value = state.inboxFilters.agent;
    els.inboxStatusFilter.value = state.inboxFilters.status;
    for (const button of $$('[data-inbox-kind]', els.inboxKindFilter)) {
      const on = button.dataset.inboxKind === state.inboxFilters.kind;
      button.classList.toggle('on', on);
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
    }

    els.inboxList.replaceChildren();
    const active = document.activeElement;
    let focusInboxId = '';
    let focusStart = null;
    let focusEnd = null;
    if (active && active.classList && active.classList.contains('inbox-reply-input')) {
      focusInboxId = active.dataset.inboxId || '';
      focusStart = active.selectionStart;
      focusEnd = active.selectionEnd;
    }
    const items = N.collab.inboxList({
      kind: state.inboxFilters.kind,
      status: state.inboxFilters.status,
      agent: state.inboxFilters.agent,
    }).slice().sort((a, b) => b.at - a.at);
    if (!items.length) {
      els.inboxList.appendChild(h('p', 'collab-empty muted', 'No decision requests or errors match this filter.'));
      return;
    }
    for (const item of items) els.inboxList.appendChild(inboxItemNode(item));
    if (focusInboxId) {
      const next = Array.from(els.inboxList.querySelectorAll('.inbox-reply-input'))
        .find((el) => el.dataset.inboxId === focusInboxId);
      if (next && !next.disabled) {
        next.focus();
        try {
          next.setSelectionRange(
            Math.min(next.value.length, focusStart == null ? next.value.length : focusStart),
            Math.min(next.value.length, focusEnd == null ? next.value.length : focusEnd),
          );
        } catch (err) {
          // Ignore selection restore failures.
        }
      }
    }
  }

  function inboxItemNode(item) {
    const wrapper = h('div', 'inbox-item inbox-' + item.kind + (item.resolved ? ' resolved' : ''));
    const head = h('div', 'inbox-item-head');
    head.appendChild(h('span', 'inbox-kind', item.kind === 'decision' ? 'Decision' : 'Error'));
    head.appendChild(h('span', 'inbox-agent', item.sessionName || 'Agent'));
    head.appendChild(h('span', 'inbox-time muted', ago(item.at)));
    if (item.resolved) head.appendChild(h('span', 'inbox-resolved', 'Resolved'));
    wrapper.appendChild(head);
    wrapper.appendChild(h('div', 'inbox-message', item.message));
    if (item.detail && item.detail.trim() !== item.message.trim()) {
      const detail = h('pre', 'inbox-detail', item.detail);
      detail.setAttribute('dir', 'auto');
      wrapper.appendChild(detail);
    }
    if (item.resolved) {
      if (item.response) {
        const answered = h('div', 'inbox-response');
        answered.append(h('span', 'task-label', 'Reply'), h('p', '', item.response));
        wrapper.appendChild(answered);
      }
      return wrapper;
    }
    const session = N.collab.liveSession(item.sessionId, item.sessionName);
    const replyRow = h('div', 'inbox-reply');
    const area = h('textarea', 'inbox-reply-input');
    area.dataset.inboxId = item.id;
    area.rows = 1;
    area.dir = 'auto';
    area.spellcheck = false;
    area.placeholder = session
      ? 'Reply to ' + (item.sessionName || 'this agent') + ' from here…'
      : (item.sessionName ? item.sessionName + ' is not running' : 'Session is not running');
    area.value = state.inboxDrafts.get(item.id) || '';
    area.disabled = !session;
    area.addEventListener('input', () => {
      state.inboxDrafts.set(item.id, area.value);
      sendBtn.disabled = !session || !area.value.trim();
    });
    const sendBtn = h('button', 'small primary', 'Send reply');
    sendBtn.type = 'button';
    sendBtn.disabled = !session || !area.value.trim();
    sendBtn.addEventListener('click', () => {
      try {
        N.collab.replyInbox(item.id, area.value);
        state.inboxDrafts.delete(item.id);
        state.inboxErrors.delete(item.id);
      } catch (err) {
        state.inboxErrors.set(item.id, err && err.message ? err.message : String(err));
      }
      renderCollab();
      update();
    });
    const resolveBtn = h('button', 'small', 'Resolve');
    resolveBtn.type = 'button';
    resolveBtn.addEventListener('click', () => {
      N.collab.resolveInbox(item.id, '', 'manual');
      state.inboxDrafts.delete(item.id);
      state.inboxErrors.delete(item.id);
      renderCollab();
      update();
    });
    const actions = h('div', 'inbox-reply-actions');
    actions.append(sendBtn, resolveBtn);
    replyRow.append(area, actions);
    const errorText = state.inboxErrors.get(item.id);
    if (errorText) {
      const error = h('p', 'error inbox-error', errorText);
      replyRow.appendChild(error);
    }
    wrapper.appendChild(replyRow);
    return wrapper;
  }

  // ---------------------------------------------------------------------------
  // Dialogs: agent profile, task, handoff
  // ---------------------------------------------------------------------------

  function openProfileDialog(session) {
    if (!session) return;
    state.profileSessionId = session.id;
    const profile = N.collab.profileFor(session);
    els.profileName.textContent = session.name + (session.cwd ? ' · ' + session.cwd : '');
    els.profileRole.value = profile.role;
    els.profileScope.value = profile.scope;
    els.profileTask.value = profile.currentTask || '';
    els.profileError.textContent = '';
    els.profileDialog.showModal();
    els.profileRole.focus();
    els.profileRole.select();
  }

  function populateSessionSelect(select, options) {
    const opts = options && typeof options === 'object' ? options : {};
    select.replaceChildren();
    if (opts.includeUnassigned) {
      const none = h('option', '', 'Unassigned');
      none.value = '';
      select.appendChild(none);
    }
    const sessions = store.sessions.filter((s) => (opts.liveOnly ? !s.exited : true));
    let selectedName = opts.selectedName || '';
    if (!selectedName && opts.preferDifferent && sessions.length > 1) {
      const alternative = sessions.find((s) => s.name !== opts.preferDifferent);
      if (alternative) selectedName = alternative.name;
    }
    for (const s of sessions) {
      const option = h('option', '', s.name + (s.exited ? ' (exited)' : ''));
      option.value = s.name;
      select.appendChild(option);
    }
    if (selectedName && !sessions.some((s) => s.name === selectedName)) {
      const missing = h('option', '', selectedName + ' (not running)');
      missing.value = selectedName;
      select.appendChild(missing);
    }
    if (!selectedName && sessions.length) {
      selectedName = sessions[0].name;
    }
    if (selectedName) select.value = selectedName;
    return selectedName;
  }

  function openTaskDialog(taskId) {
    const task = taskId ? N.collab.taskById(taskId) : null;
    state.taskDialogId = task ? task.id : null;
    els.taskDialogTitle.textContent = task ? 'Edit task' : 'New task';
    els.taskTitle.value = task ? task.title : '';
    els.taskDesc.value = task ? task.desc : '';
    els.taskStatus.value = task ? task.status : 'open';
    els.taskFiles.value = task ? task.files.join('\n') : '';
    populateSessionSelect(els.taskAssignee, {
      includeUnassigned: true,
      selectedName: task ? task.assigneeName : '',
    });
    els.taskError.textContent = '';
    els.taskDialog.showModal();
    els.taskTitle.focus();
  }

  function openHandoffDialog(taskId) {
    const data = N.collab.getData();
    const task = taskId ? N.collab.taskById(taskId) : (data.activeTaskId ? N.collab.taskById(data.activeTaskId) : null);
    if (!task) return;
    state.handoffTaskId = task.id;
    els.handoffTask.textContent = task.title;
    const chosen = populateSessionSelect(els.handoffAgent, {
      liveOnly: true,
      selectedName: '',
      preferDifferent: task.assigneeName,
    });
    if (!chosen) {
      const none = h('option', '', 'No running agents');
      none.value = '';
      els.handoffAgent.appendChild(none);
    }
    els.handoffSummary.value = task.summary || '';
    els.handoffFiles.value = task.files.join('\n');
    els.handoffFileNote.textContent = '';
    els.handoffError.textContent = '';
    const previous = N.collab.sessionForTask(task);
    const canCollect = !!(previous && previous.cwd);
    els.handoffCollect.disabled = !canCollect;
    els.handoffCollect.title = canCollect
      ? 'Collect changed files from ' + previous.name + "'s worktree"
      : 'Only worktree agents with a Git folder can report changed files';
    els.handoffDialog.showModal();
    if (chosen) els.handoffAgent.focus();
    else els.handoffSummary.focus();
  }

  // ---------------------------------------------------------------------------
  // Event wiring
  // ---------------------------------------------------------------------------

  els.tabTasks.addEventListener('click', () => {
    state.collabTab = 'tasks';
    renderCollab();
  });
  els.tabInbox.addEventListener('click', () => {
    state.collabTab = 'inbox';
    renderCollab();
  });
  els.newTask.addEventListener('click', () => openTaskDialog(''));
  els.threadBack.addEventListener('click', () => {
    N.collab.setActiveTask('');
    renderCollab();
  });
  els.threadEdit.addEventListener('click', () => {
    const data = N.collab.getData();
    if (data.activeTaskId && N.collab.taskById(data.activeTaskId)) openTaskDialog(data.activeTaskId);
  });
  els.threadDone.addEventListener('click', () => {
    const data = N.collab.getData();
    const task = data.activeTaskId ? N.collab.taskById(data.activeTaskId) : null;
    if (!task) return;
    N.collab.updateTask(task.id, { status: task.status === 'done' ? 'open' : 'done' });
    renderCollab();
    update();
  });
  els.threadHandoff.addEventListener('click', () => openHandoffDialog(''));
  els.threadReplySend.addEventListener('click', sendThreadReply);
  els.threadReply.addEventListener('input', () => {
    const data = N.collab.getData();
    if (data.activeTaskId) state.threadDrafts.set(data.activeTaskId, els.threadReply.value);
    autoGrow(els.threadReply, 140);
    renderMentionMenu(els.threadMentions, els.threadReply, 'thread');
    updateThreadTarget();
  });
  els.threadReply.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      hideMentionMenu(els.threadMentions, 'thread');
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendThreadReply();
    }
  });

  els.inboxKindFilter.addEventListener('click', (e) => {
    const button = e.target && e.target.closest ? e.target.closest('[data-inbox-kind]') : null;
    if (!button) return;
    state.inboxFilters.kind = button.dataset.inboxKind;
    renderInbox();
  });
  els.inboxStatusFilter.addEventListener('change', () => {
    state.inboxFilters.status = els.inboxStatusFilter.value;
    renderInbox();
  });
  els.inboxAgentFilter.addEventListener('change', () => {
    state.inboxFilters.agent = els.inboxAgentFilter.value;
    renderInbox();
  });

  els.profileCancel.addEventListener('click', () => els.profileDialog.close());
  els.profileForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const session = N.collab.findSession(state.profileSessionId, '') || store.sessions.find((s) => s.id === state.profileSessionId);
    if (!session) {
      els.profileError.textContent = 'That agent is no longer open.';
      return;
    }
    N.collab.saveProfile(session, {
      role: els.profileRole.value,
      scope: els.profileScope.value,
      currentTask: els.profileTask.value,
    });
    els.profileDialog.close();
    update();
  });

  els.taskCancel.addEventListener('click', () => els.taskDialog.close());
  els.taskForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const title = els.taskTitle.value.trim();
    if (!title) {
      els.taskError.textContent = 'Enter a title for the task.';
      els.taskTitle.focus();
      return;
    }
    const assigneeName = els.taskAssignee.value;
    const assignee = assigneeName
      ? store.sessions.find((s) => s.name === assigneeName)
      : null;
    const fields = {
      title: title.slice(0, 160),
      desc: els.taskDesc.value.slice(0, 4000),
      status: ['open', 'in_progress', 'done'].includes(els.taskStatus.value) ? els.taskStatus.value : 'open',
      assigneeId: assignee ? assignee.id : '',
      assigneeName: assignee ? assignee.name : (assigneeName || ''),
      files: Core.parseFilesText(els.taskFiles.value),
    };
    let task;
    if (state.taskDialogId) {
      const before = N.collab.taskById(state.taskDialogId);
      task = N.collab.updateTask(state.taskDialogId, fields);
      if (task && assignee && (!before || before.assigneeName !== assignee.name)) {
        N.collab.recordEvent(assignee, 'Assigned task: ' + task.title, 'task');
      }
    } else {
      task = N.collab.createTask(fields);
      if (task && assignee) {
        N.collab.addMessage(task.id, {
          kind: 'system',
          author: 'Room',
          text: 'Task created and assigned to ' + assignee.name,
        });
      }
    }
    els.taskDialog.close();
    state.taskDialogId = null;
    if (task) N.collab.setActiveTask(task.id);
    renderCollab();
    update();
  });

  els.handoffCancel.addEventListener('click', () => els.handoffDialog.close());
  els.handoffCollect.addEventListener('click', async () => {
    const task = state.handoffTaskId ? N.collab.taskById(state.handoffTaskId) : null;
    if (!task) return;
    const previous = N.collab.sessionForTask(task);
    if (!previous || !previous.cwd) return;
    els.handoffError.textContent = '';
    els.handoffCollect.disabled = true;
    els.handoffFileNote.textContent = 'Reading changes…';
    try {
      const files = await N.collab.collectChangedFiles(previous);
      if (!files.length) {
        els.handoffFileNote.textContent = 'No changed files found in the worktree.';
      } else {
        const merged = Core.cleanFiles(Core.parseFilesText(els.handoffFiles.value).concat(files));
        els.handoffFiles.value = merged.join('\n');
        els.handoffFileNote.textContent = 'Added ' + files.length + ' changed ' + (files.length === 1 ? 'file' : 'files') + '.';
      }
    } catch (err) {
      els.handoffFileNote.textContent = err && err.message ? err.message : String(err);
    } finally {
      els.handoffCollect.disabled = false;
    }
  });
  els.handoffForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const task = state.handoffTaskId ? N.collab.taskById(state.handoffTaskId) : null;
    if (!task) return;
    const agentName = els.handoffAgent.value;
    const next = store.sessions.find((s) => s.name === agentName && !s.exited);
    if (!next) {
      els.handoffError.textContent = 'Choose a running agent for the handoff.';
      return;
    }
    els.handoffError.textContent = '';
    els.handoffForm.querySelector('button[type="submit"]').disabled = true;
    try {
      await N.collab.handoffTask(task.id, {
        agentId: next.id,
        agentName: next.name,
        summary: els.handoffSummary.value,
        files: Core.parseFilesText(els.handoffFiles.value),
      });
      els.handoffDialog.close();
      state.handoffTaskId = null;
      renderCollab();
      update();
    } catch (err) {
      els.handoffError.textContent = err && err.message ? err.message : String(err);
    } finally {
      els.handoffForm.querySelector('button[type="submit"]').disabled = false;
    }
  });

  window.addEventListener('blur', () => {
    hideMentionMenu(els.roomMentions, 'prompt');
    hideMentionMenu(els.threadMentions, 'thread');
  });

  function refreshChanges() {
    if (document.body.dataset.view !== 'room') return;
    const data = N.collab.getData();
    const task = data.activeTaskId ? N.collab.taskById(data.activeTaskId) : null;
    if (state.collabTab !== 'tasks' || !task) return;
    if (els.threadView && !els.threadView.hidden) renderThread(task);
  }

  N.collab.subscribe(() => {
    if (document.body.dataset.view === 'room') {
      update();
      renderCollab();
    }
  });

  N.room = { build, update, refreshChanges };
})();
