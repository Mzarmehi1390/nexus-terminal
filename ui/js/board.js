(() => {
  'use strict';

  const N = window.Nexus;
  const { $, $$, h, icon, iconButton, ago } = N.util;
  const invoke = N.bridge.invoke;

  const BOARDS_KEY = 'nexus.boards.v1';
  const ACTIVE_KEY = 'nexus.project.v1';
  const SIZES_KEY = 'nexus.projectSizes.v1';
  const MAX_OUTPUT = 12000;
  const SAVE_OUTPUT = 2200;
  const READY_MAX_MS = 15000;
  const DEFAULT_MAX_PARALLEL = 2;
  const DEFAULT_AGENT_CAPACITY = 2;
  const MAX_LIMIT = 8;
  const STARTUP_RE = /trust (?:this|the)|sign in to|select (?:a |an )?(?:theme|login)|permission required|confirm to continue/i;

  const STATUS = {
    todo: 'Planned',
    queued: 'Queued',
    running: 'Working',
    waiting_input: 'Needs input',
    stopped: 'Stopped',
    review: 'Needs review',
    interrupted: 'Interrupted',
    failed: 'Could not start',
    blocked: 'Blocked by dependency',
    done: 'Closed after review',
  };
  const PRIORITIES = { high: 'High', normal: 'Normal', low: 'Low' };
  const PRIORITY_RANK = { high: 0, normal: 1, low: 2 };
  const ACTIVE = new Set(['queued', 'running', 'waiting_input']);
  const RUNNING = new Set(['running', 'waiting_input']);
  const RUNNABLE = new Set(['todo', 'stopped', 'interrupted', 'failed', 'blocked', 'review']);
  const FILTERS = {
    all: () => true,
    todo: (t) => t.status === 'todo' || t.status === 'stopped',
    active: (t) => ACTIVE.has(t.status),
    review: (t) => ['review', 'interrupted', 'failed', 'blocked'].includes(t.status),
    done: (t) => t.status === 'done',
  };

  function text(value, max = 4000) {
    return typeof value === 'string' ? value.slice(0, max) : '';
  }

  function whole(value, fallback = 0) {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
  }

  function normalizeKey(path) {
    const original = String(path || '').trim();
    const dir = original.replace(/\\/g, '/').replace(/\/+$/, '');
    const windows = /^[A-Za-z]:\//.test(dir) || dir.startsWith('//') || original.includes('\\');
    return windows ? dir.toLowerCase() : dir;
  }

  function newTaskId() {
    return 't' + Array.from(crypto.getRandomValues(new Uint8Array(12)), n => n.toString(16).padStart(2, '0')).join('');
  }

  function newWorktreeName(id) {
    return 'task-' + id;
  }

  function normalizeAssignee(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const command = text(raw.command, 500).trim();
    if (!command) return null;
    return {
      id: text(raw.id, 80),
      name: text(raw.name, 80) || command,
      command,
    };
  }

  function normalizeLimits(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const maxParallel = Math.min(MAX_LIMIT, Math.max(1, whole(source.maxParallel, DEFAULT_MAX_PARALLEL)));
    const capacity = {};
    if (source.capacity && typeof source.capacity === 'object') {
      for (const [command, value] of Object.entries(source.capacity)) {
        if (typeof command !== 'string' || !command || command.length > 500) continue;
        capacity[command] = Math.min(MAX_LIMIT, Math.max(1, whole(value, DEFAULT_AGENT_CAPACITY)));
      }
    }
    return { maxParallel, capacity };
  }

  function normalizeTaskRun(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (N.runCore && typeof N.runCore.normalizeRunReport === 'function') {
      try {
        return N.runCore.normalizeRunReport(raw);
      } catch (err) {
        return null;
      }
    }
    return null;
  }

  function normalizeTask(raw, seenIds) {
    if (!raw || typeof raw !== 'object') return null;
    let id = text(raw.id, 40);
    if (!/^[A-Za-z0-9_-]{4,40}$/.test(id) || seenIds.has(id)) id = newTaskId();
    seenIds.add(id);
    const worktreeName = newWorktreeName(id);

    let status = Object.prototype.hasOwnProperty.call(STATUS, raw.status) ? raw.status : 'todo';
    let error = text(raw.error, 1200);
    let interrupted = false;
    if (ACTIVE.has(status)) {
      // A saved task was never restarted automatically in this run, so its old
      // "running" state is not true any more. It is marked for the user instead.
      status = 'interrupted';
      error = 'Session was stopped when the app closed. Review the output and run the task again.';
      interrupted = true;
    }
    const title = text(raw.title, 160).trim() || 'Untitled task';
    const now = Date.now();
    const task = {
      id,
      title,
      desc: text(raw.desc, 4000),
      priority: PRIORITIES[raw.priority] ? raw.priority : 'normal',
      assignee: normalizeAssignee(raw.assignee),
      acceptance: text(raw.acceptance, 4000),
      status,
      worktreeName,
      worktree: text(raw.worktree, 1000),
      branch: text(raw.branch, 160),
      output: text(raw.output, MAX_OUTPUT),
      error,
      lastActivity: whole(raw.lastActivity),
      runCount: whole(raw.runCount),
      deps: Array.isArray(raw.deps)
        ? Array.from(new Set(raw.deps.filter((id) => typeof id === 'string').map((id) => id.slice(0, 40)))).slice(0, 50)
        : [],
      relatedFiles: Array.isArray(raw.relatedFiles)
        ? raw.relatedFiles.filter((file) => typeof file === 'string' && file.trim())
          .map((file) => file.trim().slice(0, 260)).slice(0, 80)
        : [],
      lastRun: normalizeTaskRun(raw.lastRun),
      createdAt: whole(raw.createdAt, now) || now,
      updatedAt: whole(raw.updatedAt, now) || now,
    };
    if (interrupted) {
      task.lastActivity = task.lastActivity || task.updatedAt;
    }
    return task;
  }

  function normalizeBoard(raw, key, seen) {
    if (!raw || typeof raw !== 'object') return null;
    const path = text(raw.path, 1000).trim();
    if (!path) return null;
    const tasks = Array.isArray(raw.tasks)
      ? raw.tasks.map((item) => normalizeTask(item, seen)).filter(Boolean)
      : [];
    const ids = new Set(tasks.map((task) => task.id));
    for (const task of tasks) {
      task.deps = task.deps.filter((id) => id !== task.id && ids.has(id));
    }
    return {
      key,
      path,
      goal: text(raw.goal, 500),
      limits: normalizeLimits(raw.limits),
      name: text(raw.name, 120) || path.split(/[\\/]/).filter(Boolean).pop() || path,
      is_git: !!raw.is_git,
      git_root: text(raw.git_root, 1000) || null,
      tasks,
      updatedAt: whole(raw.updatedAt, Date.now()),
    };
  }

  function loadBoards() {
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(BOARDS_KEY) || 'null');
    } catch {
      saved = null;
    }
    const out = {};
    if (!saved || typeof saved !== 'object' || !saved.boards || typeof saved.boards !== 'object') return out;
    const seen = new Set();
    for (const [givenKey, raw] of Object.entries(saved.boards)) {
      const key = normalizeKey(raw && raw.path ? raw.path : givenKey);
      const board = normalizeBoard(raw, key, seen);
      if (key && board) out[key] = board;
    }
    return out;
  }

  function loadActiveKey() {
    try {
      return localStorage.getItem(ACTIVE_KEY) || '';
    } catch {
      return '';
    }
  }

  function loadSizes() {
    const fallback = { board: 392, agents: 142 };
    try {
      const raw = JSON.parse(localStorage.getItem(SIZES_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return fallback;
      return {
        board: Math.max(260, Math.min(640, Number(raw.board) || fallback.board)),
        agents: Math.max(64, Math.min(340, Number(raw.agents) || fallback.agents)),
      };
    } catch {
      return fallback;
    }
  }

  const boards = loadBoards();
  let activeKey = loadActiveKey();
  if (!boards[activeKey]) activeKey = '';
  let selectedTaskId = null;
  let filter = 'all';
  let needsListRebuild = true;
  let outputsDirty = false;
  let lastOutputSave = 0;
  let runCounter = 0;
  let editingTask = null;
  let dialogRelatedFiles = [];
  let planner = null;
  let draft = null;
  let draftRefs = new Map();
  let lastPlanConstraints = '';
  let planPaintTimer = 0;
  const sizes = loadSizes();

  const runtimes = new Map(); // task id -> live or retired session runtime
  const pendingRuns = new Map(); // task id -> queued shared-folder run
  const cards = new Map();
  const outputTimers = new Map();

  const els = {
    project: $('#project'),
    projectName: $('#project-name'),
    projectPath: $('#project-path'),
    projectGit: $('#project-git'),
    projectEmpty: $('#project-empty'),
    body: $('#project-body'),
    board: $('#project-board'),
    list: $('#task-list'),
    count: $('#task-count'),
    add: $('#add-task'),
    filters: $('#task-filters'),
    boardDivider: $('#board-divider'),
    right: $('#project-right'),
    agentsList: $('#project-agents-list'),
    agentCount: $('#agent-count'),
    agentsDivider: $('#agents-divider'),
    termHeadDot: $('#board-term-head .dot'),
    termTitle: $('#board-term-title'),
    termMeta: $('#board-term-meta'),
    termStatus: $('#board-term-status'),
    termHost: $('#board-term-host'),
    termEmpty: $('#board-term-empty'),
    paneStore: $('#board-pane-store'),
    projectDialog: $('#project-dialog'),
    projectForm: $('#project-form'),
    projectPathInput: $('#project-path-input'),
    projectBrowse: $('#project-browse'),
    projectError: $('#project-error'),
    taskDialog: $('#task-dialog'),
    taskForm: $('#task-form'),
    taskDialogTitle: $('#task-dialog-title'),
    taskTitle: $('#task-title'),
    taskDesc: $('#task-desc'),
    taskPriority: $('#task-priority'),
    taskAssignee: $('#task-assignee'),
    taskAcceptance: $('#task-acceptance'),
    taskFiles: $('#task-files'),
    taskError: $('#task-error'),
    taskDelete: $('#task-delete'),
    planDialog: $('#plan-dialog'),
    planSetup: $('#plan-setup'),
    planDraft: $('#plan-draft'),
    planGoal: $('#plan-goal'),
    planConstraints: $('#plan-constraints'),
    planAgent: $('#plan-agent'),
    planError: $('#plan-error'),
    planProgress: $('#plan-progress'),
    planStatus: $('#plan-status'),
    planSendNow: $('#plan-send-now'),
    planStop: $('#plan-stop'),
    planTerminalHost: $('#plan-terminal-host'),
    planGenerate: $('#plan-generate'),
    planCancel: $('#plan-cancel'),
    planClose: $('#plan-close'),
    planSummary: $('#plan-summary'),
    planIssues: $('#plan-issues'),
    planDraftList: $('#plan-draft-list'),
    planAdd: $('#plan-add-subtask'),
    planDiscard: $('#plan-discard'),
    planApprove: $('#plan-approve'),
    limitsDialog: $('#limits-dialog'),
    limitsForm: $('#limits-form'),
    limitsMax: $('#limits-max'),
    limitsAgents: $('#limits-agents'),
    limitsError: $('#limits-error'),
    limitsCancel: $('#limits-cancel'),
  };

  function currentBoard() {
    return activeKey ? boards[activeKey] || null : null;
  }

  function pageHidden() {
    return typeof document !== 'undefined' && !!document.hidden;
  }

  function boardVisible(board) {
    return !!board && currentBoard() === board && N.store.view === 'project' && !pageHidden();
  }

  function selectedTask() {
    const board = currentBoard();
    if (!board || !selectedTaskId) return null;
    return board.tasks.find((t) => t.id === selectedTaskId) || null;
  }

  function serializeTask(task) {
    return {
      id: task.id,
      title: task.title,
      desc: task.desc,
      priority: task.priority,
      assignee: task.assignee,
      acceptance: task.acceptance,
      status: task.status,
      worktreeName: task.worktreeName,
      worktree: task.worktree,
      branch: task.branch,
      output: String(task.output || '').slice(-SAVE_OUTPUT),
      error: task.error,
      lastActivity: task.lastActivity,
      runCount: task.runCount,
      deps: Array.isArray(task.deps) ? task.deps : [],
      relatedFiles: Array.isArray(task.relatedFiles) ? task.relatedFiles : [],
      lastRun: task.lastRun || null,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    };
  }

  function saveBoards() {
    const warning = $('#board-warning');
    warning.hidden = true;
    const out = {};
    for (const [key, board] of Object.entries(boards)) {
      out[key] = {
        path: board.path,
        goal: board.goal,
        limits: board.limits,
        name: board.name,
        is_git: board.is_git,
        git_root: board.git_root,
        updatedAt: board.updatedAt,
        tasks: board.tasks.map(serializeTask),
      };
    }
    try {
      localStorage.setItem(BOARDS_KEY, JSON.stringify({ version: 1, boards: out }));
    } catch {
      // If the quota is full, keep every board and task but drop bulky previews.
      try {
        for (const board of Object.values(out)) {
          for (const task of board.tasks) {
            task.output = '';
            if (task.lastRun) task.lastRun.output = '';
          }
        }
        localStorage.setItem(BOARDS_KEY, JSON.stringify({ version: 1, boards: out }));
        warning.textContent = 'Storage full. Tasks saved without output previews.';
        warning.hidden = false;
      } catch {
        warning.textContent = 'Board not saved. Free some local storage before closing Nexus.';
        warning.hidden = false;
      }
    }
    try {
      if (activeKey) localStorage.setItem(ACTIVE_KEY, activeKey);
      else localStorage.removeItem(ACTIVE_KEY);
    } catch {
      // Same as above.
    }
    outputsDirty = false;
    lastOutputSave = Date.now();
  }

  function errorText(err) {
    return err && err.message ? err.message : String(err || 'Unknown error');
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function tailOutput(value, lines = 8, maxChars = 1800) {
    let out = String(value || '').replace(/\n{3,}/g, '\n\n').trimEnd();
    if (!out) return '';
    const parts = out.split('\n');
    if (parts.length > lines) out = parts.slice(-lines).join('\n');
    if (out.length > maxChars) out = out.slice(-maxChars);
    return out;
  }

  function knownAgents() {
    const found = new Map();
    for (const cli of N.detected || []) {
      if (!cli || typeof cli.command !== 'string') continue;
      found.set(cli.command.toLowerCase(), {
        id: text(cli.id, 80),
        name: text(cli.name, 80) || cli.command,
        command: cli.command,
        source: 'detected',
      });
    }
    for (const cli of N.customClis || []) {
      if (!cli || typeof cli.command !== 'string') continue;
      const key = cli.command.toLowerCase();
      if (!found.has(key)) {
        found.set(key, {
          id: 'custom-' + key.replace(/[^a-z0-9]+/g, '-').slice(0, 50),
          name: text(cli.name, 80) || cli.command,
          command: cli.command,
          source: 'custom',
        });
      }
    }
    return Array.from(found.values());
  }

  function resolveAgent(assignee) {
    if (!assignee) return null;
    return knownAgents().find((agent) =>
      agent.command === assignee.command ||
      (agent.source === 'detected' && agent.id && assignee.id && agent.id === assignee.id)) || null;
  }

  function populateAssigneeSelect(selected) {
    const agents = knownAgents();
    const wanted = selected || '';
    els.taskAssignee.replaceChildren();
    const none = h('option', '', 'Unassigned');
    none.value = '';
    els.taskAssignee.appendChild(none);
    for (const agent of agents) {
      const option = h('option', '', agent.name + (agent.source === 'custom' ? ' (custom)' : ''));
      option.value = agent.command;
      option.title = agent.command;
      els.taskAssignee.appendChild(option);
    }
    // An existing task keeps showing its owner even when that CLI is missing.
    if (wanted && !agents.some((agent) => agent.command === wanted)) {
      const missing = h('option', '', (editingTask && editingTask.assignee ? editingTask.assignee.name : wanted) + ' (not installed)');
      missing.value = wanted;
      els.taskAssignee.appendChild(missing);
    }
    els.taskAssignee.value = wanted;
  }

  function agentsChanged() {
    if (els.taskDialog && els.taskDialog.open) {
      const keep = els.taskAssignee.value;
      populateAssigneeSelect(keep);
    }
    if (els.planDialog && els.planDialog.open && !els.planSetup.hidden) {
      const keep = els.planAgent.value;
      populatePlannerSelect(keep);
      els.planGenerate.disabled = knownAgents().length === 0;
    }
    if (currentBoard()) renderAgents();
  }

  function openProjectDialog() {
    const board = currentBoard();
    els.projectPathInput.value = board ? board.path : '';
    els.projectError.textContent = '';
    els.projectDialog.showModal();
    els.projectPathInput.focus();
    els.projectPathInput.select();
  }

  function openProject(info) {
    const key = normalizeKey(info.path);
    let board = boards[key];
    if (!board) {
      board = {
        key,
        path: info.path,
        goal: '',
        limits: normalizeLimits(null),
        name: info.name || info.path,
        is_git: !!info.is_git,
        git_root: info.git_root || null,
        tasks: [],
        updatedAt: Date.now(),
      };
      boards[key] = board;
    } else {
      board.path = info.path;
      board.name = info.name || board.name;
      board.is_git = !!info.is_git;
      board.git_root = info.git_root || null;
    }
    activeKey = key;
    selectedTaskId = null;
    filter = 'all';
    needsListRebuild = true;
    saveBoards();
    N.store.view = 'project';
    if (N.view) N.view.render();
    if (N.changes && typeof N.changes.refreshRoots === 'function') N.changes.refreshRoots().catch(() => {});
  }

  function addDialogRelatedFile(file) {
    const value = text(file, 260).trim();
    if (!value) return;
    if (!dialogRelatedFiles.includes(value) && dialogRelatedFiles.length < 80) {
      dialogRelatedFiles.push(value);
    }
  }

  function paintDialogFiles() {
    if (!els.taskFiles) return;
    els.taskFiles.textContent = dialogRelatedFiles.length ? 'Related files: ' + dialogRelatedFiles.join(', ') : '';
    els.taskFiles.hidden = !dialogRelatedFiles.length;
  }

  function openTaskDialog(task, options = {}) {
    if (!currentBoard() || (task && (jobBusy(currentBoard(), task) || task.status === 'done'))) return false;
    editingTask = task || null;
    els.taskDialogTitle.textContent = task ? 'Edit task' : 'New task';
    els.taskTitle.value = task ? task.title : '';
    let desc = task ? task.desc : '';
    dialogRelatedFiles = task && Array.isArray(task.relatedFiles) ? task.relatedFiles.slice() : [];
    if (options.attach) {
      const ref = options.attach;
      addDialogRelatedFile(ref.rel || ref.file || '');
      desc = N.editorCore && typeof N.editorCore.appendTaskReference === 'function'
        ? N.editorCore.appendTaskReference(desc, ref, 4000)
        : (desc ? desc + '\n\nEditor reference: ' + (ref.rel || ref.file || '') : 'Editor reference: ' + (ref.rel || ref.file || ''));
    }
    els.taskDesc.value = (desc || '').slice(0, 4000);
    els.taskPriority.value = task ? task.priority : 'normal';
    els.taskAcceptance.value = task ? task.acceptance : '';
    populateAssigneeSelect(task && task.assignee ? task.assignee.command : options.assignee ? options.assignee.command : '');
    els.taskDelete.hidden = task?.status !== 'todo';
    els.taskError.textContent = '';
    paintDialogFiles();
    els.taskDialog.showModal();
    els.taskTitle.focus();
    return true;
  }

  function deleteTask(task) {
    const board = currentBoard();
    if (!board || !task) return;
    if (jobBusy(board, task)) {
      els.taskError.textContent = 'Stop the task before deleting it.';
      return;
    }
    if (task.status !== 'todo' || !window.confirm(`Delete draft "${task.title}"?`)) return;
    pendingRuns.delete(task.id);
    cleanupRuntime(task.id);
    board.tasks = board.tasks.filter((t) => t !== task);
    for (const other of board.tasks) {
      if ((other.deps || []).includes(task.id)) {
        other.deps = other.deps.filter((id) => id !== task.id);
      }
    }
    board.updatedAt = Date.now();
    if (selectedTaskId === task.id) selectedTaskId = null;
    editingTask = null;
    needsListRebuild = true;
    saveBoards();
    els.taskDialog.close();
    if (activeKey && N.store.view === 'project') show();
    scheduleBoard(board);
  }

  function attachDialogs() {
    $('#project-change').addEventListener('click', openProjectDialog);
    $('#project-empty-open').addEventListener('click', openProjectDialog);
    $('#project-cancel').addEventListener('click', () => els.projectDialog.close());

    els.projectBrowse.addEventListener('click', async () => {
      els.projectError.textContent = '';
      els.projectBrowse.disabled = true;
      try {
        const picked = await invoke('project_pick_folder');
        if (typeof picked === 'string' && picked) {
          els.projectPathInput.value = picked;
          els.projectPathInput.focus();
        }
      } catch (err) {
        els.projectError.textContent = errorText(err);
      } finally {
        els.projectBrowse.disabled = false;
      }
    });

    els.projectForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      els.projectError.textContent = '';
      const folder = els.projectPathInput.value.trim();
      if (!folder) {
        els.projectError.textContent = 'Choose a project folder first.';
        els.projectPathInput.focus();
        return;
      }
      try {
        const info = await invoke('project_inspect', { folder });
        els.projectDialog.close();
        openProject(info);
      } catch (err) {
        els.projectError.textContent = errorText(err);
        els.projectPathInput.focus();
      }
    });

    els.add.addEventListener('click', () => openTaskDialog(null));
    $('#task-cancel').addEventListener('click', () => els.taskDialog.close());

    els.taskForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const board = currentBoard();
      if (!board) return;
      const titleValue = els.taskTitle.value.trim();
      if (!titleValue) {
        els.taskError.textContent = 'Enter a title for the task.';
        els.taskTitle.focus();
        return;
      }
      const command = els.taskAssignee.value;
      let assignee = null;
      if (command) {
        const found = resolveAgent({ command });
        if (found) {
          assignee = { id: found.id, name: found.name, command: found.command };
        } else if (editingTask && editingTask.assignee && editingTask.assignee.command === command) {
          assignee = editingTask.assignee;
        } else {
          els.taskError.textContent = 'That agent is not available. Choose another assignee.';
          els.taskAssignee.focus();
          return;
        }
      }
      const now = Date.now();
      const next = {
        title: titleValue.slice(0, 160),
        desc: els.taskDesc.value.slice(0, 4000),
        priority: PRIORITIES[els.taskPriority.value] ? els.taskPriority.value : 'normal',
        assignee,
        acceptance: els.taskAcceptance.value.slice(0, 4000),
        relatedFiles: dialogRelatedFiles.slice(0, 80),
      };
      if (editingTask) {
        Object.assign(editingTask, next, { updatedAt: now });
        board.updatedAt = now;
      } else {
        const id = newTaskId();
        const task = {
          id,
          ...next,
          status: 'todo',
          worktreeName: newWorktreeName(id),
          worktree: '',
          branch: '',
          output: '',
          error: '',
          lastActivity: 0,
          runCount: 0,
          createdAt: now,
          updatedAt: now,
        };
        board.tasks.push(task);
        board.updatedAt = now;
        selectedTaskId = task.id;
        filter = 'all';
      }
      editingTask = null;
      dialogRelatedFiles = [];
      needsListRebuild = true;
      saveBoards();
      els.taskDialog.close();
      if (N.store.view === 'project') show();
    });

    els.taskDelete.addEventListener('click', () => {
      if (editingTask) deleteTask(editingTask);
    });


  }

  function jobBusy(board, task) {
    return ACTIVE.has(task.status) || pendingRuns.has(task.id) || !!task._running || !!task._starting;
  }
  function actionButton(iconName, label, cls = '') {
    const button = h('button', cls);
    button.type = 'button';
    button.append(icon(iconName), h('span', '', label));
    return button;
  }

  function setActionLabel(button, label) {
    const span = button.querySelector('span');
    if (span && span.textContent !== label) span.textContent = label;
  }

  function isStarting(task, rt) {
    return !!(task && task.status === 'running' && rt && !rt.handled && !rt.promptSent);
  }

  function statusText(task, rt) {
    if (rt && rt.paused && !rt.handled) return 'Waiting to send task';
    if (isStarting(task, rt)) return 'Starting agent…';
    return STATUS[task.status] || task.status;
  }

  function dotState(task, rt) {
    if (isStarting(task, rt)) return 'working';
    if (task.status === 'running') return 'working';
    if (task.status === 'waiting_input' || task.status === 'blocked') return 'input';
    if (task.status === 'stopped' || task.status === 'failed') return 'exited';
    return '';
  }

  function outputText(task, rt) {
    const out = tailOutput(task.output);
    if (out) return out;
    if (rt?.paused) return 'The agent is waiting in its terminal. Finish setup, then send the task.';
    if (task.status === 'todo') return 'No output yet — run the task to start its agent.';
    if (task.status === 'queued') return 'Waiting for its turn…';
    if (task.status === 'running') return isStarting(task, rt) ? 'Starting the agent…' : 'Waiting for output…';
    if (task.status === 'blocked') return task.error || 'Blocked because a dependency failed.';
    if (task.status === 'interrupted') return 'The session was interrupted when the app closed.';
    if (task.status === 'failed') return 'No output was captured.';
    if (task.status === 'stopped') return 'The task was stopped by you.';
    return 'No output captured.';
  }

  function submitReply(task, input, button) {
    const value = input.value;
    if (!value.trim() || input.readOnly) return;
    input.readOnly = true;
    button.disabled = true;
    sendReply(task, value).then((ok) => {
      if (ok) input.value = '';
    }).finally(() => {
      input.readOnly = false;
      button.disabled = !input.value.trim();
    });
  }

  function makeCard(task) {
    const root = h('article', 'task-card');
    root.tabIndex = 0;
    root.dataset.id = task.id;
    root.setAttribute('aria-label', 'Task: ' + task.title);

    const top = h('div', 'task-top');
    const statusEl = h('span', 'status-pill');
    const priorityEl = h('span', 'priority-pill');
    const editBtn = iconButton('pencil', 'Edit task', (e) => {
      e.stopPropagation();
      openTaskDialog(task);
    });
    top.append(statusEl, priorityEl, h('div', 'spacer'), editBtn);

    const title = h('h3', 'task-title', task.title);
    title.dir = 'auto';
    const desc = h('p', 'task-desc', task.desc);
    desc.dir = 'auto';

    const acceptance = h('div', 'task-acceptance');
    const accLabel = h('div', 'task-label', 'Acceptance criteria');
    const accText = h('p', 'task-acceptance-text', task.acceptance);
    accText.dir = 'auto';
    acceptance.append(accLabel, accText);

    const meta = h('div', 'task-meta');
    const owner = h('span', 'task-owner');
    const location = h('span', 'task-location');
    const updated = h('span', 'task-updated');
    const deps = h('span', 'task-deps');
    const files = h('span', 'task-files');
    meta.append(owner, location, updated, deps, files);

    const changes = h('div', 'task-changes');
    changes.hidden = true;
    const runReport = h('div', 'task-run-report');
    runReport.hidden = true;

    const wait = h('div', 'task-wait');
    wait.append(icon('alert'), h('span', '', 'Agent needs input before it can continue.'));
    const error = h('p', 'task-error error');

    const outputWrap = h('div', 'task-output-wrap');
    outputWrap.append(h('div', 'task-label', 'Latest output'));
    const output = h('pre', 'task-output');
    output.dir = 'auto';
    outputWrap.append(output);

    const replyWrap = h('div', 'task-reply');
    const replyInput = h('textarea', 'task-reply-input');
    replyInput.rows = 1;
    replyInput.dir = 'auto';
    replyInput.spellcheck = false;
    replyInput.setAttribute('aria-label', 'Reply to ' + task.title);
    const replySend = actionButton('send', 'Send', 'small task-reply-send');
    replyWrap.append(replyInput, replySend);

    const actions = h('div', 'task-actions');
    const runBtn = actionButton('play', 'Run task', 'small primary task-run');
    const stopBtn = actionButton('square', 'Stop', 'small task-stop');
    const closeBtn = actionButton('check', 'Review', 'small task-close');
    const readyBtn = actionButton('send', 'Send task now', 'small primary');
    readyBtn.addEventListener('click', () => {
      const rt = runtimes.get(task.id);
      if (!rt?.paused || rt.handled) return;
      rt.resume = true;
      readyBtn.disabled = true;
    });
    actions.append(runBtn, readyBtn, stopBtn, closeBtn);

    root.append(top, title, desc, acceptance, meta, changes, runReport, wait, error, outputWrap, replyWrap, actions);

    const choose = () => selectTask(task);
    root.addEventListener('click', (e) => {
      if (e.target.closest('button, textarea, input, select, a')) return;
      choose();
    });
    root.addEventListener('keydown', (e) => {
      if (e.target !== root) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        choose();
      }
    });
    replyInput.addEventListener('input', () => {
      const rt = runtimes.get(task.id);
      replySend.disabled = !replyInput.value.trim() || !rt || !rt.session || rt.handled;
    });
    replyInput.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (!replySend.disabled) submitReply(task, replyInput, replySend);
      }
    });
    replySend.addEventListener('click', (e) => {
      e.stopPropagation();
      submitReply(task, replyInput, replySend);
    });
    runBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      runTask(task);
    });
    stopBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      stopTask(task);
    });
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openReviewDialog(task);
    });

    return {
      root, statusEl, priorityEl, editBtn, title, desc, acceptance, accText,
      owner, location, updated, deps, files, changes, runReport, wait, error, output, replyWrap, replyInput,
      replySend, runBtn, readyBtn, stopBtn, closeBtn,
    };
  }

  function paintTaskChanges(task, container) {
    if (!container) return;
    const files = N.changes && typeof N.changes.filesForBoardTask === 'function'
      ? N.changes.filesForBoardTask(task.id)
      : [];
    const sig = files.map((file) => file.id + '|' + file.origin).join(',');
    if (container.dataset && container.dataset.changesSig === sig) return;
    if (container.dataset) container.dataset.changesSig = sig;
    container.replaceChildren();
    container.hidden = !files.length;
    if (!files.length) return;
    const head = h('div', 'task-changes-head');
    head.append(
      h('span', 'task-label', 'Changed files'),
      h('span', 'muted', files.length + (files.length === 1 ? ' file' : ' files')),
    );
    container.appendChild(head);
    const list = h('div', 'task-change-list');
    for (const file of files.slice(0, 8)) {
      const chip = h('button', 'task-change-chip origin-' + file.origin);
      chip.type = 'button';
      const kindText = file.kind === 'created' ? 'added' : file.kind === 'deleted' ? 'deleted' : 'modified';
      const origin = N.changes.originLabel ? N.changes.originLabel(file) : file.origin;
      chip.title = (file.rel || file.path) + ' — ' + kindText + ' · ' + origin + ' — click to compare before and after';
      chip.append(
        h('span', 'task-change-kind', file.kind === 'created' ? '+' : file.kind === 'deleted' ? '\u2212' : '~'),
        h('span', 'task-change-file', file.rel || file.path),
      );
      chip.addEventListener('click', (event) => {
        event.stopPropagation();
        if (N.changes && typeof N.changes.openEvent === 'function') N.changes.openEvent(file.id, { reveal: true });
      });
      list.appendChild(chip);
    }
    if (files.length > 8) list.appendChild(h('span', 'muted', '+' + (files.length - 8) + ' more'));
    container.appendChild(list);
  }

  function paintTaskRun(task, container) {
    if (!container) return;
    const report = task.lastRun || null;
    const sig = report
      ? [report.id, report.kind, report.status, report.exitCode, report.endedAt, report.errors.length].join('|')
      : '';
    if (container.dataset && container.dataset.runSig === sig) return;
    if (container.dataset) container.dataset.runSig = sig;
    container.replaceChildren();
    container.hidden = !report;
    if (!report) return;
    const core = N.runCore;
    const kindLabel = core ? core.runKindLabel(report.kind) : report.kind;
    const statusLabel = core ? core.runStatusLabel(report.status) : report.status;
    const head = h('div', 'task-run-head');
    head.append(
      h('span', 'task-label', 'Last run'),
      h('span', 'task-run-kind', kindLabel),
      h('span', 'status-pill task-run-status status-' + report.status, statusLabel),
    );
    const details = [report.command || ''];
    if (report.errors && report.errors.length) {
      details.push(report.errors.length + (report.errors.length === 1 ? ' error' : ' errors'));
    }
    if (report.exitCode != null && report.status !== 'passed') details.push('exit ' + report.exitCode);
    const meta = h('span', 'muted task-run-meta', details.filter(Boolean).join(' · '));
    meta.title = report.command || '';
    const open = h('button', 'small task-run-open', 'Open report');
    open.type = 'button';
    open.addEventListener('click', (event) => {
      event.stopPropagation();
      if (N.runs && typeof N.runs.openReport === 'function') N.runs.openReport(task.id);
    });
    container.append(head, meta, open);
  }

  function patchCard(task) {
    const refs = cards.get(task.id);
    const board = currentBoard();
    if (!refs || !board) return;
    const set = (el, value) => {
      if (el.textContent !== value) el.textContent = value;
    };
    const rt = runtimes.get(task.id);
    const live = !!(rt && rt.session && !rt.handled);
    const starting = isStarting(task, rt);
    const selected = selectedTaskId === task.id;
    const className = 'task-card status-' + task.status + (selected ? ' selected' : '') + (starting ? ' starting' : '');
    if (refs.root.className !== className) refs.root.className = className;
    refs.root.setAttribute('aria-current', selected ? 'true' : 'false');

    refs.statusEl.className = 'status-pill status-' + task.status;
    set(refs.statusEl, statusText(task, rt));
    refs.priorityEl.className = 'priority-pill priority-' + task.priority;
    set(refs.priorityEl, PRIORITIES[task.priority] || 'Normal');

    set(refs.title, task.title);
    set(refs.desc, task.desc);
    refs.desc.hidden = !task.desc;
    refs.acceptance.hidden = !task.acceptance;
    set(refs.accText, task.acceptance);

    set(refs.owner, task.assignee ? task.assignee.name : 'Unassigned');
    refs.owner.title = task.assignee ? task.assignee.command : 'Assign an installed agent';
    set(refs.location, task.branch
      ? task.branch
      : board.is_git
        ? 'Own worktree'
        : 'Shared folder · one writer');
    refs.location.title = task.worktree || board.path;
    set(refs.updated, task.lastActivity ? 'active ' + ago(task.lastActivity) : 'not started');
    const depNames = (task.deps || [])
      .map((id) => board.tasks.find((item) => item.id === id))
      .filter(Boolean)
      .map((item) => item.title);
    set(refs.deps, depNames.length ? 'After: ' + depNames.join(', ') : '');
    refs.deps.hidden = !depNames.length;
    refs.deps.title = depNames.join('\n');
    const related = Array.isArray(task.relatedFiles) ? task.relatedFiles : [];
    const filePreview = related.slice(0, 4).join(', ') + (related.length > 4 ? ' +' + (related.length - 4) : '');
    set(refs.files, related.length ? 'Files: ' + filePreview : '');
    refs.files.hidden = !related.length;
    refs.files.title = related.join('\n');
    paintTaskChanges(task, refs.changes);
    paintTaskRun(task, refs.runReport);

    refs.wait.hidden = task.status !== 'waiting_input';
    refs.readyBtn.hidden = !live || !rt.paused;
    refs.readyBtn.disabled = !!rt?.resume;
    set(refs.wait.lastElementChild, rt?.paused
      ? 'Check the terminal and finish any setup or permission prompt, then send the task.'
      : 'Agent needs input before it can continue.');
    set(refs.error, task.error || '');
    refs.error.hidden = !task.error;
    const output = outputText(task, rt);
    if (refs.output.textContent !== output) {
      refs.output.textContent = output;
      refs.output.scrollTop = refs.output.scrollHeight;
    }

    const canReply = !!(live && rt.promptSent && (task.status === 'running' || task.status === 'waiting_input'));
    refs.replyWrap.hidden = !canReply;
    refs.replyInput.placeholder = task.status === 'waiting_input'
      ? 'Answer the agent…'
      : 'Send a message to this agent…';
    refs.replySend.disabled = refs.replyInput.readOnly || !refs.replyInput.value.trim() || !canReply;

    refs.runBtn.hidden = !RUNNABLE.has(task.status);
    setActionLabel(refs.runBtn, task.status === 'todo' ? 'Run task' : 'Run again');
    refs.runBtn.disabled = jobBusy(board, task) || task.status === 'queued';
    refs.stopBtn.hidden = !ACTIVE.has(task.status);
    const canClose = task.status === 'review' ||
      ((task.status === 'running' || task.status === 'waiting_input') && rt && rt.promptSent && !rt.handled) ||
      ((task.status === 'stopped' || task.status === 'interrupted') && task.runCount > 0);
    refs.closeBtn.hidden = !canClose;
    refs.editBtn.hidden = task.status === 'done';
    refs.editBtn.disabled = jobBusy(board, task);
    refs.editBtn.title = refs.editBtn.disabled ? 'Stop the task before editing it' : 'Edit task';
    refs.editBtn.setAttribute('aria-label', refs.editBtn.title);
  }

  function paintSelection() {
    for (const [id, refs] of cards) {
      const on = id === selectedTaskId;
      refs.root.classList.toggle('selected', on);
      refs.root.setAttribute('aria-current', on ? 'true' : 'false');
    }
  }

  function selectTask(task) {
    if (!task) return;
    selectedTaskId = task.id;
    paintSelection();
    showActiveTerminal();
  }

  function ensureSelection(board) {
    if (!board) {
      selectedTaskId = null;
      return;
    }
    if (selectedTaskId && board.tasks.some((t) => t.id === selectedTaskId)) return;
    const ordered = board.tasks.slice().sort(compareTasks);
    const first = ordered.find((t) => ACTIVE.has(t.status)) ||
      ordered.find((t) => ['review', 'interrupted', 'failed', 'blocked'].includes(t.status)) ||
      ordered[0];
    selectedTaskId = first ? first.id : null;
  }

  function compareTasks(a, b) {
    const pa = PRIORITY_RANK[a.priority] === undefined ? 1 : PRIORITY_RANK[a.priority];
    const pb = PRIORITY_RANK[b.priority] === undefined ? 1 : PRIORITY_RANK[b.priority];
    if (pa !== pb) return pa - pb;
    return (a.createdAt || 0) - (b.createdAt || 0);
  }

  function setFilter(next) {
    if (!FILTERS[next]) return;
    filter = next;
    rebuildList();
    if (N.store.view === 'project') show();
  }

  function paintFilters() {
    if (!els.filters) return;
    for (const button of $$('[data-task-filter]', els.filters)) {
      const on = button.dataset.taskFilter === filter;
      button.classList.toggle('on', on);
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  function paintCounts() {
    const board = currentBoard();
    if (!board) {
      els.count.textContent = '';
      return;
    }
    const count = { active: 0, review: 0, done: 0, todo: 0 };
    for (const task of board.tasks) {
      if (task.status === 'todo') count.todo++;
      if (ACTIVE.has(task.status)) count.active++;
      if (['review', 'interrupted', 'failed', 'blocked'].includes(task.status)) count.review++;
      if (task.status === 'done') count.done++;
    }
    const parts = [`${board.tasks.length} task${board.tasks.length === 1 ? '' : 's'}`];
    if (count.active) parts.push(`${count.active} active`);
    if (count.review) parts.push(`${count.review} need review`);
    if (count.done) parts.push(`${count.done} closed`);
    els.count.textContent = parts.join(' · ');
  }

  function rebuildList() {
    const board = currentBoard();
    cards.clear();
    els.list.replaceChildren();
    if (!board) return;
    const shown = board.tasks.filter(FILTERS[filter] || FILTERS.all).sort(compareTasks);
    if (!shown.length) {
      const empty = h('div', 'task-empty');
      empty.append(
        h('p', 'task-empty-title', board.tasks.length ? 'No tasks in this filter' : 'No tasks yet'),
        h('p', 'muted', board.tasks.length
          ? 'Choose another filter or add a new task.'
          : 'Divide the goal into clear tasks with an owner and acceptance criteria.'),
      );
      const add = actionButton('plus', 'New task', 'small');
      add.addEventListener('click', () => openTaskDialog(null));
      empty.appendChild(add);
      els.list.appendChild(empty);
      return;
    }
    for (const task of shown) {
      const refs = makeCard(task);
      cards.set(task.id, refs);
      els.list.appendChild(refs.root);
      patchCard(task);
    }
  }

  function renderAgents() {
    if (!els.agentsList) return;
    const agents = knownAgents();
    els.agentCount.textContent = agents.length ? `${agents.length} available` : '';
    els.agentsList.replaceChildren();
    if (!agents.length) {
      els.agentsList.append(h('p', 'agent-hint muted', 'No AI CLI found yet. Install one on PATH or add it under Your CLIs in the sidebar.'));
      return;
    }
    const board = currentBoard();
    for (const agent of agents) {
      const active = board
        ? board.tasks.filter((task) => task.assignee && task.assignee.command === agent.command && ACTIVE.has(task.status)).length
        : 0;
      const button = h('button', 'agent-item');
      button.type = 'button';
      button.title = `New task assigned to ${agent.name} (${agent.command})`;
      button.append(icon('terminal'));
      const info = h('span', 'agent-info');
      info.append(h('span', 'agent-name', agent.name), h('span', 'agent-command', agent.command));
      button.append(info);
      if (active) button.append(h('span', 'agent-busy', `${active} active`));
      button.addEventListener('click', () => openTaskDialog(null, { assignee: agent }));
      els.agentsList.appendChild(button);
    }
  }

  function paintHeader() {
    const board = currentBoard();
    $('#board-goal').value = board?.goal || '';
    els.projectName.textContent = board ? board.name : 'No project open';
    els.projectName.title = board ? board.path : '';
    els.projectPath.textContent = board ? board.path : '';
    els.projectPath.title = board ? board.path : '';
    els.projectGit.hidden = !board || !board.is_git;
    els.projectEmpty.hidden = !!board;
    els.body.hidden = !board;
  }

  function applySizes() {
    if (!els.project) return;
    els.project.style.setProperty('--board-w', Math.round(sizes.board) + 'px');
    els.project.style.setProperty('--agents-h', Math.round(sizes.agents) + 'px');
    if (els.boardDivider) {
      els.boardDivider.setAttribute('aria-valuenow', String(Math.round(sizes.board)));
      els.boardDivider.setAttribute('aria-valuetext', Math.round(sizes.board) + ' pixels');
    }
    if (els.agentsDivider) {
      els.agentsDivider.setAttribute('aria-valuenow', String(Math.round(sizes.agents)));
      els.agentsDivider.setAttribute('aria-valuetext', Math.round(sizes.agents) + ' pixels');
    }
  }

  function saveSizes() {
    try {
      localStorage.setItem(SIZES_KEY, JSON.stringify(sizes));
    } catch {
      // Sizes still apply until the app closes.
    }
  }

  function terminalEmptyText(task, board) {
    if (!board) return 'Choose a project folder to start.';
    if (!task) return board.tasks.length ? 'Select a task from the board.' : 'Create a task to assign an AI agent.';
    if (task.status === 'done') return 'This task was closed after review. Its last output stays on the card.';
    if (task.status === 'interrupted') return 'This task was interrupted when the app closed. Run it again to start a new session.';
    if (task.status === 'queued' && !board.is_git) return 'Waiting for the shared project folder to become free.';
    if (task.status === 'running' || task.status === 'queued') return 'Preparing the task terminal…';
    if (task.status === 'failed') return 'The agent could not start. Check the error on the card and run it again.';
    if (task.status === 'blocked') return task.error || 'This task is blocked because a dependency failed.';
    if (task.status === 'stopped') return 'This task is stopped. Run it again to start a new session.';
    return 'Run this task from the card to open its live terminal.';
  }

  function showActiveTerminal() {
    if (!els.termHost) return;
    const task = selectedTask();
    const rt = task ? runtimes.get(task.id) : null;
    const session = rt && rt.session;
    for (const other of N.store.boardSessions) {
      if (other === session || other.owner === 'planner') continue;
      if (other.pane && other.pane.parentElement !== els.paneStore) els.paneStore.appendChild(other.pane);
    }
    if (session && session.pane) {
      if (session.pane.parentElement !== els.termHost) els.termHost.appendChild(session.pane);
      els.termEmpty.hidden = true;
      requestAnimationFrame(() => N.sessions.fit(session));
    } else {
      els.termEmpty.hidden = false;
      els.termEmpty.textContent = terminalEmptyText(task, currentBoard());
    }
    paintTerminalHeader();
  }

  function paintTerminalHeader() {
    const task = selectedTask();
    const rt = task ? runtimes.get(task.id) : null;
    if (!task) {
      els.termTitle.textContent = 'Task terminal';
      els.termTitle.removeAttribute('title');
      els.termMeta.textContent = '';
      els.termMeta.removeAttribute('title');
      els.termStatus.textContent = '';
      els.termStatus.className = 'status-pill';
      els.termHeadDot.className = 'dot';
      return;
    }
    const board = currentBoard();
    els.termTitle.textContent = task.title;
    els.termTitle.title = task.title;
    const where = task.worktree || (board && board.is_git ? 'Own worktree' : 'Shared project folder');
    els.termMeta.textContent = task.branch ? task.branch + ' · ' + where : where;
    els.termMeta.title = task.worktree || (board ? board.path : '');
    els.termStatus.textContent = statusText(task, rt);
    els.termStatus.className = 'status-pill status-' + task.status;
    els.termHeadDot.className = 'dot ' + dotState(task, rt);
  }

  function fitActive() {
    const task = selectedTask();
    const rt = task ? runtimes.get(task.id) : null;
    if (rt && rt.session) N.sessions.fit(rt.session);
  }

  function show() {
    paintHeader();
    applySizes();
    const board = currentBoard();
    if (!board) {
      cards.clear();
      els.list.replaceChildren();
      if (N.resources && typeof N.resources.renderVisible === 'function') N.resources.renderVisible();
      return;
    }
    ensureSelection(board);
    if (needsListRebuild) {
      rebuildList();
      needsListRebuild = false;
    } else {
      for (const task of board.tasks) patchCard(task);
    }
    renderAgents();
    paintCounts();
    paintFilters();
    showActiveTerminal();
    if (N.resources && typeof N.resources.renderVisible === 'function') N.resources.renderVisible();
  }

  function cleanupRuntime(taskId) {
    const rt = runtimes.get(taskId);
    if (!rt) return;
    rt.handled = true;
    if (rt.session) {
      try {
        N.sessions.close(rt.session);
      } catch {
        // Already disposed.
      }
    }
    runtimes.delete(taskId);
    rt.task._running = false;
  }

  function buildPrompt(board, task) {
    const parts = [];
    if (board.goal.trim()) parts.push('Project goal (context only): ' + board.goal.trim());
    parts.push('Your task: ' + task.title.trim(), 'Priority: ' + PRIORITIES[task.priority]);
    const prerequisites = (task.deps || [])
      .map((id) => board.tasks.find((item) => item.id === id))
      .filter((item) => item && item.status === 'done')
      .map((item) => '- ' + item.title);
    if (prerequisites.length) parts.push('Prerequisite tasks already completed:\n' + prerequisites.join('\n'));
    if (task.desc && task.desc.trim()) parts.push(task.desc.trim());
    if (task.relatedFiles && task.relatedFiles.length) {
      parts.push('Related files:\n' + task.relatedFiles.map((file) => '- ' + file).join('\n'));
    }
    if (task.acceptance && task.acceptance.trim()) {
      parts.push('Acceptance criteria:\n' + task.acceptance.trim());
    }
    parts.push('Work in the current project folder. When finished, summarize what changed and how you verified it.');
    return parts.join('\n\n');
  }

  function scheduleOutputPaint(board, task, rt) {
    if (outputTimers.has(task.id)) return;
    outputTimers.set(task.id, setTimeout(() => {
      outputTimers.delete(task.id);
      if (rt.handled || currentBoard() !== board) return;
      if (!boardVisible(board)) return;
      if (cards.has(task.id)) patchCard(task);
      if (selectedTaskId === task.id) paintTerminalHeader();
    }, 120));
  }

  async function waitReady(rt, session) {
    const started = Date.now();
    while (Date.now() - started < READY_MAX_MS) {
      if (rt.handled || session.exited || session._exitMarked) return false;
      const startup = rt.task.output.slice(-450);
      if (session.exact === 'input' || N.config.NEEDS_INPUT.test(startup.trim()) ||
          STARTUP_RE.test(startup)) break;
      if (session.exact === 'idle') return true;
      if (rt.sawOutput && session.term.modes?.bracketedPasteMode &&
          Date.now() - rt.firstOutputAt >= 900 && Date.now() - rt.lastOutputAt >= 650) return true;
      if (rt.sawOutput && Date.now() - rt.lastOutputAt >= 1400) break;
      await sleep(100);
    }
    // A timeout or an onboarding question must not receive an automatic Enter.
    if (rt.handled || session.exited) return false;
    rt.paused = true;
    rt.task.status = 'waiting_input';
    saveBoards();
    if (currentBoard()?.key === rt.boardKey && N.store.view === 'project' && !pageHidden()) patchCard(rt.task);
    while (!rt.handled && !session.exited && !rt.resume) await sleep(150);
    if (rt.handled || session.exited) return false;
    rt.paused = false;
    rt.task.status = 'running';
    return true;
  }

  function boardLimits(board) {
    return board && board.limits ? board.limits : normalizeLimits(null);
  }

  function lowPowerBoard(board) {
    try {
      return !!(board && N.resources && typeof N.resources.isLowPower === 'function'
        && N.resources.isLowPower(board.path));
    } catch (err) {
      return false;
    }
  }

  function capacityFor(board, command) {
    const limits = boardLimits(board);
    const value = Number(limits.capacity && limits.capacity[command]);
    return Number.isFinite(value) && value >= 1
      ? Math.min(MAX_LIMIT, Math.floor(value))
      : DEFAULT_AGENT_CAPACITY;
  }

  function dependencyState(board, task) {
    for (const depId of task.deps || []) {
      const dep = board.tasks.find((item) => item.id === depId);
      if (!dep) continue;
      if (dep.status === 'failed' || dep.status === 'blocked') {
        return { ok: false, failed: dep.title || 'task' };
      }
      if (dep.status !== 'done') return { ok: false, waiting: true };
    }
    return { ok: true };
  }

  function markBlocked(board, task, reason) {
    pendingRuns.delete(task.id);
    task._run = (task._run || 0) + 1;
    if (RUNNING.has(task.status) || ['review', 'stopped', 'interrupted'].includes(task.status)) {
      cleanupRuntime(task.id);
    }
    pendingRuns.delete(task.id);
    task.status = 'blocked';
    task._running = false;
    task.error = reason;
    task.updatedAt = Date.now();
  }

  // Failure stops only tasks that depend on the failed one, including transitive
  // dependents. Independent queued work keeps its place and can still start.
  function cascadeFailure(board, failedTask) {
    const visited = new Set([failedTask.id]);
    const queue = [failedTask.id];
    let changed = false;
    while (queue.length) {
      const depId = queue.shift();
      for (const task of board.tasks) {
        if (visited.has(task.id) || !(task.deps || []).includes(depId)) continue;
        visited.add(task.id);
        const convertible = ['todo', 'queued', 'running', 'waiting_input', 'stopped', 'interrupted', 'review'].includes(task.status);
        if (convertible) {
          markBlocked(board, task, `Blocked because dependency "${failedTask.title}" failed.`);
          changed = true;
        }
        if (convertible || task.status === 'blocked' || task.status === 'failed') queue.push(task.id);
      }
    }
    return changed;
  }

  function scheduleBoard(board) {
    if (!board || boards[board.key] !== board) return;
    let dirty = false;
    let guard = 0;
    while (guard++ < 100) {
      const active = board.tasks.filter((task) => RUNNING.has(task.status));
      const limits = boardLimits(board);
      const lowPower = lowPowerBoard(board);
      const maxParallel = lowPower ? 1 : limits.maxParallel;
      if (active.length >= maxParallel) break;
      if (!board.is_git && active.length >= 1) break;
      const queued = board.tasks
        .filter((task) => task.status === 'queued' && pendingRuns.has(task.id))
        .sort(compareTasks);
      if (!queued.length) break;
      let pick = null;
      for (const task of queued) {
        const pending = pendingRuns.get(task.id);
        if (!pending || pending.boardKey !== board.key || task._run !== pending.run) {
          pendingRuns.delete(task.id);
          continue;
        }
        const dep = dependencyState(board, task);
        if (!dep.ok) {
          if (dep.failed) {
            markBlocked(board, task, `Blocked because dependency "${dep.failed}" failed.`);
            cascadeFailure(board, task);
            dirty = true;
          }
          continue;
        }
        const command = pending.cli.command;
        const sameAgent = active.filter((item) => item.assignee && item.assignee.command === command).length;
        const capacity = lowPower ? 1 : capacityFor(board, command);
        if (sameAgent >= capacity) continue;
        pick = task;
        break;
      }
      if (!pick) break;
      const pending = pendingRuns.get(pick.id);
      pendingRuns.delete(pick.id);
      startTask(board, pick, pending.cli, pending.run, pending.retries || 0);
    }
    if (dirty) {
      saveBoards();
      if (currentBoard() === board) {
        if (filter !== 'all') needsListRebuild = true;
        if (!pageHidden() && N.store.view === 'project') show();
      }
    }
  }

  function releaseBlocked(board) {
    let released = false;
    for (const task of board.tasks) {
      if (task.status !== 'blocked') continue;
      const deps = task.deps || [];
      if (!deps.length) continue;
      const ready = deps.every((id) => board.tasks.find((item) => item.id === id)?.status === 'done');
      if (!ready) continue;
      const cli = resolveAgent(task.assignee);
      if (!cli) continue;
      const run = ++runCounter;
      task._run = run;
      task._prompt = buildPrompt(board, task);
      task.status = 'queued';
      task.error = '';
      task.assignee = { id: cli.id, name: cli.name, command: cli.command };
      task.updatedAt = Date.now();
      pendingRuns.set(task.id, { boardKey: board.key, cli, run, retries: 0 });
      released = true;
    }
    return released;
  }

  function promoteShared(board) {
    scheduleBoard(board);
  }

  function finishTask(board, task, rt, code, startError) {
    if (rt.handled) return;
    rt.handled = true;
    if (task._run !== rt.run) {
      promoteShared(board);
      return;
    }
    task._running = false;
    if (task.status === 'stopped' || task.status === 'done') {
      promoteShared(board);
      return;
    }
    if (!rt.promptSent && !startError) {
      startError = `Agent exited before task delivery (code ${code}). Check its terminal.`;
    }
    let cascaded = false;
    if (startError) {
      task.status = 'failed';
      task.error = String(startError);
      cascaded = cascadeFailure(board, task);
    } else {
      task.status = 'review';
      task.error = code && code !== 0
        ? `Agent process exited with code ${code}. Review its output before closing the task.`
        : '';
    }
    task.lastActivity = Date.now();
    task.updatedAt = Date.now();
    saveBoards();
    const visible = boardVisible(board);
    if (visible) {
      if (filter !== 'all' || cascaded) {
        needsListRebuild = true;
        show();
      } else {
        if (cards.has(task.id)) patchCard(task);
        paintCounts();
        renderAgents();
        paintTerminalHeader();
        if (selectedTaskId === task.id) showActiveTerminal();
      }
    }
    promoteShared(board);
  }

  function retryShared(board, task, cli, run, rt, retries) {
    rt.handled = true;
    if (rt.session) {
      try {
        N.sessions.close(rt.session);
      } catch {
        // Already disposed.
      }
    }
    if (runtimes.get(task.id) === rt) runtimes.delete(task.id);
    if (task._run === run) task._running = false;
    if (boards[board.key] !== board || task._run !== run) return;
    task.status = 'queued';
    pendingRuns.set(task.id, { boardKey: board.key, cli, run, retries });
    saveBoards();
    if (boardVisible(board)) {
      if (cards.has(task.id)) patchCard(task);
      paintCounts();
      renderAgents();
      paintTerminalHeader();
    }
    setTimeout(() => {
      const pending = pendingRuns.get(task.id);
      if (pending && pending.run === run) promoteShared(board);
    }, 220);
  }

  async function startTask(board, task, cli, run, retries = 0) {
    if (boards[board.key] !== board || task._run !== run || task.status !== 'queued') return;
    const rt = {
      task,
      boardKey: board.key,
      run,
      session: null,
      promptSent: false,
      handled: false,
      sawOutput: false,
      firstOutputAt: 0,
      lastOutputAt: 0,
    };
    runtimes.set(task.id, rt);
    task.status = 'running';
    task._running = true;
    task.lastActivity = Date.now();
    task.updatedAt = Date.now();
    task.error = '';
    saveBoards();
    if (boardVisible(board)) {
      if (cards.has(task.id)) patchCard(task);
      paintCounts();
      renderAgents();
      if (selectedTaskId === task.id) showActiveTerminal();
    }

    let cwd;
    try {
      const info = await invoke('project_inspect', { folder: board.path });
      if (boards[board.key] !== board || task._run !== run || task.status !== 'running' || rt.handled) return;
      if (normalizeKey(info.path) !== board.key || info.is_git !== board.is_git ||
          normalizeKey(info.git_root) !== normalizeKey(board.git_root)) {
        throw new Error('Project location or Git status changed. Open the folder again.');
      }
      if (board.is_git) {
        const worktree = await invoke('git_worktree_ensure', {
          repo: board.path,
          name: task.worktreeName,
        });
        if (boards[board.key] !== board || task._run !== run || task.status !== 'running' || rt.handled) return;
        task.worktree = String(worktree);
        task.branch = 'nexus/' + task.worktreeName;
        task.updatedAt = Date.now();
        saveBoards();
        if (N.changes && typeof N.changes.refreshRoots === 'function') N.changes.refreshRoots().catch(() => {});
        if (boardVisible(board)) {
          if (cards.has(task.id)) patchCard(task);
          paintTerminalHeader();
        }
        cwd = task.worktree;
      } else {
        task.worktree = '';
        task.branch = '';
        cwd = board.path;
      }
    } catch (err) {
      if (boards[board.key] !== board || task._run !== run || rt.handled) return;
      if (runtimes.get(task.id) === rt) runtimes.delete(task.id);
      finishTask(board, task, rt, -1, errorText(err));
      return;
    }

    let session;
    try {
      session = await N.sessions.create(
        { name: task.title.slice(0, 60), command: cli.command, cwd, strict_cwd: true },
        task.title.slice(0, 80),
        {
          owner: 'board',
          quiet: true,
          onOutput: (chunk) => {
            if (rt.handled) return;
            const now = Date.now();
            if (!rt.sawOutput) {
              rt.sawOutput = true;
              rt.firstOutputAt = now;
            }
            rt.lastOutputAt = now;
            if (chunk && task.status !== 'done') {
              task.output = (task.output + chunk).slice(-MAX_OUTPUT);
              task.lastActivity = now;
              outputsDirty = true;
              scheduleOutputPaint(board, task, rt);
            }
          },
          onExit: (code) => {
            if (!rt.session || rt.delivering) {
              rt.pendingExit = code;
              return;
            }
            finishTask(board, task, rt, code);
          },
        },
      );
    } catch (err) {
      finishTask(board, task, rt, -1, errorText(err));
      return;
    }

    if (boards[board.key] !== board || task._run !== run || task.status !== 'running') {
      rt.handled = true;
      if (session) {
        try {
          N.sessions.close(session);
        } catch {
          // Already disposed.
        }
      }
      if (runtimes.get(task.id) === rt) runtimes.delete(task.id);
      if (task._run === run) task._running = false;
      return;
    }
    rt.session = session;
    if (session.startError) {
      if (!board.is_git && session.startError.includes('Another task is still writing') && retries < 12) {
        retryShared(board, task, cli, run, rt, retries + 1);
        return;
      }
      try {
        N.sessions.close(session);
      } catch {
        // Already disposed.
      }
      rt.session = null;
      if (runtimes.get(task.id) === rt) runtimes.delete(task.id);
      finishTask(board, task, rt, -1, session.startError);
      return;
    }
    if (rt.pendingExit !== undefined) {
      finishTask(board, task, rt, rt.pendingExit);
      return;
    }
    if (session.exited) {
      finishTask(board, task, rt, -1);
      return;
    }
    if (boardVisible(board) && selectedTaskId === task.id) showActiveTerminal();

    const ready = await waitReady(rt, session);
    if (!ready || rt.handled || task._run !== run || task.status !== 'running' || session.exited) {
      if (session.exited && !rt.handled) finishTask(board, task, rt, -1);
      return;
    }
    const prompt = buildPrompt(board, task);
    rt.delivering = true;
    try {
      await N.sessions.deliver(session, prompt);
    } catch (err) {
      if (task._run === run && !rt.handled) {
        const message = errorText(err);
        try {
          N.sessions.close(session);
        } catch {
          // Already disposed.
        }
        rt.session = null;
        if (runtimes.get(task.id) === rt) runtimes.delete(task.id);
        finishTask(board, task, rt, -1, 'Could not send the task to the agent: ' + message);
      }
      return;
    } finally {
      rt.delivering = false;
    }
    if (rt.handled || task._run !== run || task.status !== 'running') return;
    rt.promptSent = true;
    task.runCount = whole(task.runCount) + 1;
    if (rt.pendingExit !== undefined) return finishTask(board, task, rt, rt.pendingExit);
    task.status = 'running';
    task.lastActivity = Date.now();
    task.updatedAt = Date.now();
    saveBoards();
    if (boardVisible(board)) {
      if (cards.has(task.id)) patchCard(task);
      if (selectedTaskId === task.id) paintTerminalHeader();
    }
  }

  async function runTask(task) {
    const board = currentBoard();
    if (!board || !task || !board.tasks.includes(task)) return;
    if (jobBusy(board, task) || !RUNNABLE.has(task.status)) return;
    task.error = '';
    if (!task.assignee) {
      task.error = 'Assign an installed agent before running this task.';
      task.updatedAt = Date.now();
      if (cards.has(task.id)) patchCard(task);
      saveBoards();
      return;
    }
    if (N.detectReady && typeof N.detectReady.then === 'function') {
      task._starting = true;
      try {
        await N.detectReady;
      } catch {
        // Detection failure leaves the saved assignee to be validated below.
      } finally {
        task._starting = false;
      }
    }
    if (!board.tasks.includes(task) || board !== currentBoard() || !RUNNABLE.has(task.status)) return;
    const cli = resolveAgent(task.assignee);
    if (!cli) {
      task.error = (task.assignee.name || task.assignee.command) + ' is not installed right now. Choose another assignee.';
      task.updatedAt = Date.now();
      if (boardVisible(board) && cards.has(task.id)) patchCard(task);
      saveBoards();
      return;
    }

    cleanupRuntime(task.id);
    pendingRuns.delete(task.id);
    const run = ++runCounter;
    task._run = run;
    task._prompt = buildPrompt(board, task);
    task.output = '';
    selectedTaskId = task.id;
    filter = 'all';
    needsListRebuild = true;
    task.status = 'queued';
    task.error = '';
    task.assignee = { id: cli.id, name: cli.name, command: cli.command };
    task.updatedAt = Date.now();
    pendingRuns.set(task.id, { boardKey: board.key, cli, run, retries: 0 });
    saveBoards();
    show();
    cards.get(task.id)?.root.scrollIntoView({ block: 'nearest' });
    scheduleBoard(board);
  }

  async function sendReply(task, value) {
    const message = String(value || '');
    if (!message.trim()) return false;
    const rt = runtimes.get(task.id);
    const session = rt && rt.session;
    if (!rt || !session || rt.handled || session.exited || !rt.promptSent) {
      task.error = 'The agent session is not running. Use Run again to start a new one.';
      if (currentBoard() && cards.has(task.id)) patchCard(task);
      return false;
    }
    try {
      await N.sessions.deliver(session, message);
    } catch (err) {
      if (task._run === rt.run && !rt.handled) {
        task.error = 'Could not send the message: ' + errorText(err);
        if (session.exited) finishTask(boards[rt.boardKey], task, rt, -1);
        saveBoards();
        if (currentBoard() && cards.has(task.id)) patchCard(task);
        paintTerminalHeader();
      }
      return false;
    }
    if (rt.handled || task._run !== rt.run || task.status === 'done') return false;
    task.status = 'running';
    task.error = '';
    task.lastActivity = Date.now();
    task.updatedAt = Date.now();
    saveBoards();
    if (currentBoard() && cards.has(task.id)) patchCard(task);
    paintTerminalHeader();
    return true;
  }

  function stopTask(task) {
    const board = currentBoard();
    if (!board || !task) return;
    task._run = (task._run || 0) + 1;
    pendingRuns.delete(task.id);
    cleanupRuntime(task.id);
    if (task.status === 'done') return;
    task.status = 'stopped';
    task._running = false;
    task.error = '';
    task.lastActivity = Date.now();
    task.updatedAt = Date.now();
    saveBoards();
    if (boardVisible(board)) {
      if (filter !== 'all') needsListRebuild = true;
      show();
    }
    promoteShared(board);
  }

  function openReviewDialog(task) {
    const dialog = $('#review-dialog');
    $('#review-title').textContent = task.title;
    const criteria = $('#review-criteria');
    criteria.textContent = task.acceptance || 'No acceptance criteria were added.';
    criteria.classList.toggle('muted', !task.acceptance);
    const preview = tailOutput(task.output, 40, 9000);
    $('#review-output').textContent = preview || 'No output was captured for this task.';
    dialog.returnValue = 'cancel';
    dialog.addEventListener('close', () => {
      if (dialog.returnValue === 'approve' && currentBoard() && currentBoard().tasks.includes(task)) {
        closeTaskDone(task);
      }
    }, { once: true });
    dialog.showModal();
  }

  function closeTaskDone(task) {
    const board = currentBoard();
    if (!board || !task) return;
    const rt = runtimes.get(task.id);
    const allowed = task.status === 'review' ||
      ((task.status === 'running' || task.status === 'waiting_input') && rt && rt.promptSent) ||
      ((task.status === 'stopped' || task.status === 'interrupted') && task.runCount > 0);
    if (!allowed) return;
    task._run = (task._run || 0) + 1;
    pendingRuns.delete(task.id);
    cleanupRuntime(task.id);
    task.status = 'done';
    task._running = false;
    task.error = '';
    task.lastActivity = Date.now();
    task.updatedAt = Date.now();
    const released = releaseBlocked(board);
    saveBoards();
    if (boardVisible(board)) {
      if (filter !== 'all' || released) {
        needsListRebuild = true;
        show();
      } else {
        if (cards.has(task.id)) patchCard(task);
        paintCounts();
        renderAgents();
        showActiveTerminal();
        paintTerminalHeader();
      }
    }
    // The backend keeps its writer reservation until process exit.
    promoteShared(board);
  }

  function tick() {
    if (outputsDirty && Date.now() - lastOutputSave > 4000) {
      outputsDirty = false;
      lastOutputSave = Date.now();
      saveBoards();
    }
    let changed = false;
    for (const { task, session, handled, promptSent } of runtimes.values()) {
      if (handled || !session || !promptSent || session.exited) continue;
      // Even an exact idle event is not user approval or a process exit.
      const next = session.prev === 'input' || session.exact === 'input' ? 'waiting_input' : 'running';
      if (task.status !== next) {
        task.status = next;
        task.updatedAt = Date.now();
        changed = true;
      }
    }
    const board = currentBoard();
    const visible = boardVisible(board);
    if (changed) {
      saveBoards();
      if (visible) {
        paintCounts();
        renderAgents();
        paintTerminalHeader();
      }
    }
    if (board && visible) {
      if (filter !== 'all' && board.tasks.some(t => FILTERS[filter](t) !== cards.has(t.id))) rebuildList();
      for (const rt of runtimes.values()) {
        if (!rt.handled && rt.boardKey === board.key) patchCard(rt.task);
      }
      paintTerminalHeader();
    }
  }

  function populatePlannerSelect(preferred) {
    const agents = knownAgents();
    const previous = preferred === undefined ? els.planAgent.value : preferred;
    els.planAgent.replaceChildren();
    if (!agents.length) {
      const none = h('option', '', 'No installed AI agent');
      none.value = '';
      els.planAgent.appendChild(none);
      return;
    }
    for (const agent of agents) {
      const option = h('option', '', agent.name + (agent.source === 'custom' ? ' (custom)' : ''));
      option.value = agent.command;
      option.title = agent.command;
      els.planAgent.appendChild(option);
    }
    if (previous && agents.some((agent) => agent.command === previous)) els.planAgent.value = previous;
    else els.planAgent.value = agents[0].command;
  }

  function plannerPrompt(board, goal, constraints, agents, files, resultPath) {
    const agentLines = agents.map((agent) => '- ' + agent.name + ': command "' + agent.command + '"').join('\n');
    const fileLines = files.slice(0, 260).join('\n').slice(0, 6000);
    return [
      'You are the planning agent for a software project. Plan only: do not implement the work, do not run commands that change the project, and do not edit any existing file.',
      'Project folder: ' + board.path,
      'Project goal:\n' + goal,
      'Constraints:\n' + (constraints || '(none provided)'),
      'Installed agents you may suggest for subtasks:\n' + (agentLines || '(none)'),
      'Project files (bounded list, relative to the project folder):\n' + (fileLines || '(no files listed)'),
      'Break the goal into small, concrete subtasks that one agent can finish in one session. Return dependencies, related files, acceptance criteria and one suggested installed agent per subtask.',
      'Write a single valid UTF-8 JSON object (no markdown fences) to this exact absolute path:\n' + resultPath,
      'Use this schema:\n' + [
        '{',
        '  "summary": "short plan summary",',
        '  "subtasks": [',
        '    {',
        '      "id": "t1",',
        '      "title": "short imperative title",',
        '      "description": "scope and useful context",',
        '      "priority": "high | normal | low",',
        '      "acceptance": "how the user can verify this is done",',
        '      "relatedFiles": ["relative/path", "relative/dir/*"],',
        '      "suggestedAgent": "command of an installed agent",',
        '      "dependsOn": []',
        '    }',
        '  ]',
        '}',
      ].join('\n'),
      'Rules: ids are unique within this file. dependsOn may reference only ids in this same subtasks list and must not form cycles. relatedFiles are paths relative to the project folder; prefer paths from the file list and use directories or globs for wide scopes. Use only an installed agent command in suggestedAgent. Leave dependsOn empty for independent subtasks. Write the file with your file-writing tool, then reply briefly that it is ready.',
    ].join('\n\n');
  }

  function plannerStatusPaint() {
    const ps = planner;
    if (!ps) {
      els.planProgress.hidden = true;
      els.planSendNow.hidden = true;
      els.planGenerate.disabled = knownAgents().length === 0;
      return;
    }
    els.planProgress.hidden = false;
    els.planGenerate.disabled = true;
    els.planSendNow.hidden = !ps.paused;
    els.planSendNow.disabled = !!ps.resume;
    els.planStop.hidden = false;
    let status = ps.status || '';
    if (ps.paused && !ps.resume) {
      status = 'Check the planner terminal, finish any setup or permission prompt, then send the request.';
    } else if (ps.waiting) {
      status = 'Planner needs your input — type in the terminal.';
    }
    els.planStatus.textContent = status;
  }

  function schedulePlannerPaint(ps) {
    if (planPaintTimer) return;
    planPaintTimer = setTimeout(() => {
      planPaintTimer = 0;
      if (planner === ps) plannerStatusPaint();
    }, 100);
  }

  function stopPlannerSession(ps) {
    if (!ps) return;
    ps.cancelled = true;
    const session = ps.session;
    ps.session = null;
    if (session) {
      try {
        N.sessions.close(session);
      } catch {
        // Already disposed.
      }
    }
    if (ps.resultPath && !ps.cleaned) {
      ps.cleaned = true;
      invoke('planner_cleanup_file', { root: ps.root, id: ps.id }).catch(() => {});
    }
  }

  function abortPlanner() {
    const ps = planner;
    planner = null;
    if (ps) stopPlannerSession(ps);
    els.planProgress.hidden = true;
    els.planTerminalHost.replaceChildren();
    els.planStatus.textContent = '';
    els.planSendNow.hidden = true;
    els.planGenerate.disabled = knownAgents().length === 0;
  }

  function failPlanner(ps, message) {
    if (planner !== ps) return;
    const outputTail = tailOutput(ps.output, 14, 1600);
    planner = null;
    stopPlannerSession(ps);
    els.planProgress.hidden = true;
    els.planTerminalHost.replaceChildren();
    els.planGenerate.disabled = knownAgents().length === 0;
    els.planError.textContent = message + (outputTail ? '\n\n' + outputTail : '');
  }

  function mountPlannerTerminal(session) {
    if (!session || !session.pane) return;
    els.planTerminalHost.replaceChildren(session.pane);
    requestAnimationFrame(() => N.sessions.fit(session));
  }

  async function plannerWaitReady(ps) {
    const started = Date.now();
    while (Date.now() - started < READY_MAX_MS) {
      if (planner !== ps || ps.cancelled || !ps.session || ps.session.exited || ps.session._exitMarked) return false;
      const startup = ps.output.slice(-450);
      if (ps.session.exact === 'input' || N.config.NEEDS_INPUT.test(startup.trim()) || STARTUP_RE.test(startup)) break;
      if (ps.session.exact === 'idle') return true;
      if (ps.sawOutput && ps.session.term?.modes?.bracketedPasteMode &&
          Date.now() - ps.firstOutputAt >= 900 && Date.now() - ps.lastOutputAt >= 650) return true;
      if (ps.sawOutput && Date.now() - ps.lastOutputAt >= 1400) break;
      await sleep(100);
    }
    if (planner !== ps || ps.cancelled || !ps.session || ps.session.exited) return false;
    ps.paused = true;
    plannerStatusPaint();
    while (planner === ps && !ps.cancelled && !ps.resume && ps.session && !ps.session.exited) await sleep(120);
    if (planner !== ps || ps.cancelled || !ps.session || ps.session.exited) return false;
    ps.paused = false;
    ps.resume = false;
    plannerStatusPaint();
    return true;
  }

  async function readPlannerResult(ps) {
    try {
      const file = await invoke('file_read', { path: ps.resultPath });
      if (file && typeof file.content === 'string') return file.content;
    } catch {
      // The planner may not have created the file yet.
    }
    return null;
  }

  function finishPlanDraft(ps, nextDraft) {
    if (planner !== ps) return;
    planner = null;
    stopPlannerSession(ps);
    els.planProgress.hidden = true;
    els.planTerminalHost.replaceChildren();
    els.planError.textContent = '';
    draft = nextDraft;
    draftRefs.clear();
    els.planSummary.value = draft.summary || '';
    els.planSetup.hidden = true;
    els.planDraft.hidden = false;
    rebuildDraftList();
    els.planApprove.focus?.();
  }

  async function startPlanGeneration() {
    if (planner) return;
    const board = currentBoard();
    if (!board) return;
    const goal = els.planGoal.value.trim();
    const constraints = els.planConstraints.value.trim();
    els.planError.textContent = '';
    if (!goal) {
      els.planError.textContent = 'Write a goal first.';
      els.planGoal.focus();
      return;
    }
    const agent = knownAgents().find((item) => item.command === els.planAgent.value);
    if (!agent) {
      els.planError.textContent = 'Choose an installed planner agent.';
      els.planAgent.focus();
      return;
    }
    lastPlanConstraints = constraints;
    draft = null;
    draftRefs.clear();
    const id = 'p' + Array.from(crypto.getRandomValues(new Uint8Array(12)), (n) => n.toString(16).padStart(2, '0')).join('');
    const ps = {
      id,
      boardKey: board.key,
      root: board.path,
      agent,
      resultPath: '',
      session: null,
      output: '',
      sawOutput: false,
      firstOutputAt: 0,
      lastOutputAt: 0,
      paused: false,
      resume: false,
      waiting: false,
      status: 'Preparing planner…',
      cancelled: false,
      cleaned: false,
    };
    planner = ps;
    plannerStatusPaint();
    let files = [];
    try {
      files = (await invoke('project_files', { root: board.path })) || [];
    } catch {
      files = [];
    }
    if (planner !== ps) return;
    try {
      ps.resultPath = await invoke('planner_prepare_file', { root: board.path, id });
    } catch (err) {
      failPlanner(ps, 'Could not prepare the plan file: ' + errorText(err));
      return;
    }
    if (planner !== ps) {
      invoke('planner_cleanup_file', { root: ps.root, id: ps.id }).catch(() => {});
      return;
    }
    const prompt = plannerPrompt(board, goal, constraints, knownAgents(), files, ps.resultPath);
    try {
      const session = await N.sessions.create(
        { name: 'Planner · ' + board.name, command: agent.command, cwd: board.path, strict_cwd: true, read_only: true },
        'Plan ' + board.name,
        {
          owner: 'planner',
          quiet: true,
          onOutput: (chunk) => {
            if (planner !== ps) return;
            const now = Date.now();
            if (!ps.sawOutput) {
              ps.sawOutput = true;
              ps.firstOutputAt = now;
            }
            ps.lastOutputAt = now;
            if (chunk) {
              ps.output = (ps.output + chunk).slice(-12000);
              schedulePlannerPaint(ps);
            }
          },
          onExit: (code) => {
            ps.exitCode = code;
            ps.exited = true;
            if (planner === ps) schedulePlannerPaint(ps);
          },
        },
      );
      if (planner !== ps) {
        try {
          N.sessions.close(session);
        } catch {
          // Already disposed.
        }
        return;
      }
      ps.session = session;
      if (session.startError) {
        failPlanner(ps, session.startError);
        return;
      }
      if (session.exited) {
        failPlanner(ps, 'The planner exited before writing a plan.');
        return;
      }
      mountPlannerTerminal(session);
      ps.status = 'Starting planner…';
      plannerStatusPaint();
      const ready = await plannerWaitReady(ps);
      if (!ready || planner !== ps || !ps.session) {
        if (planner === ps && !ps.cancelled) failPlanner(ps, 'The planner exited before writing a plan.');
        return;
      }
      ps.status = 'Sending the goal to the planner…';
      plannerStatusPaint();
      try {
        await N.sessions.deliver(ps.session, prompt);
      } catch (err) {
        if (planner === ps) failPlanner(ps, 'Could not send the request to the planner: ' + errorText(err));
        return;
      }
      if (planner !== ps) return;
      ps.status = 'Planner is working. Finish any prompt it shows in the terminal.';
      plannerStatusPaint();
      const startedAt = Date.now();
      let parseError = '';
      while (planner === ps && !ps.cancelled) {
        const state = ps.session ? N.agents.state(ps.session) : 'idle';
        const waiting = state === 'input';
        if (ps.waiting !== waiting) {
          ps.waiting = waiting;
          plannerStatusPaint();
        }
        const text = await readPlannerResult(ps);
        if (planner !== ps) return;
        if (text !== null) {
          const parsed = N.plan.parsePlan(text, knownAgents(), ps.root);
          if (parsed.ok) {
            finishPlanDraft(ps, parsed.draft);
            return;
          }
          parseError = parsed.error || 'The plan file is not valid yet.';
        }
        if (ps.session?.exited) {
          const lastText = await readPlannerResult(ps);
          if (planner !== ps) return;
          if (lastText !== null) {
            const parsed = N.plan.parsePlan(lastText, knownAgents(), ps.root);
            if (parsed.ok) {
              finishPlanDraft(ps, parsed.draft);
              return;
            }
            parseError = parsed.error || parseError;
          }
          failPlanner(ps, 'The planner exited before writing a valid plan.' + (parseError ? '\n' + parseError : ''));
          return;
        }
        if (Date.now() - startedAt > 300000) {
          failPlanner(ps, 'The planner did not finish within 5 minutes.');
          return;
        }
        await sleep(900);
      }
    } catch (err) {
      if (planner === ps) failPlanner(ps, 'Could not start the planner: ' + errorText(err));
    }
  }

  function openPlanDialog() {
    const board = currentBoard();
    if (!board) return;
    abortPlanner();
    draft = null;
    draftRefs.clear();
    els.planGoal.value = board.goal || '';
    els.planConstraints.value = lastPlanConstraints;
    populatePlannerSelect();
    els.planError.textContent = '';
    els.planSetup.hidden = false;
    els.planDraft.hidden = true;
    els.planProgress.hidden = true;
    els.planTerminalHost.replaceChildren();
    els.planGenerate.disabled = knownAgents().length === 0;
    els.planDialog.showModal();
    els.planGoal.focus();
  }

  function closePlanDialog() {
    const hasDraft = !!draft && !els.planDraft.hidden;
    if (hasDraft && !window.confirm('Discard this plan draft?')) return;
    abortPlanner();
    draft = null;
    draftRefs.clear();
    els.planDialog.close();
  }

  function draftField(labelText, control, cls = '') {
    const label = h('label', 'plan-field ' + cls);
    label.append(h('span', 'field-label', labelText), control);
    return label;
  }

  function makeDraftCard(item, index) {
    const card = h('div', 'draft-card');
    card.dataset.localId = item.localId;
    const top = h('div', 'draft-card-top');
    const remove = iconButton('trash', 'Remove this subtask', (e) => {
      e.stopPropagation();
      removeDraftSubtask(item.localId);
    });
    top.append(h('span', 'draft-index', 'Subtask ' + (index + 1)), h('div', 'spacer'), remove);

    const title = h('input');
    title.type = 'text';
    title.maxLength = 160;
    title.dir = 'auto';
    title.placeholder = 'Short imperative title';
    title.value = item.title;
    title.setAttribute('aria-label', 'Subtask ' + (index + 1) + ' title');
    title.addEventListener('input', () => {
      item.title = title.value;
      paintDraftDependencyLabels();
      refreshDraftIssues();
    });

    const desc = h('textarea');
    desc.rows = 3;
    desc.maxLength = 4000;
    desc.dir = 'auto';
    desc.placeholder = 'Scope and useful context';
    desc.value = item.desc;
    desc.addEventListener('input', () => { item.desc = desc.value; });

    const priority = h('select');
    for (const [value, label] of [['high', 'High'], ['normal', 'Normal'], ['low', 'Low']]) {
      const option = h('option', '', label);
      option.value = value;
      priority.appendChild(option);
    }
    priority.value = item.priority;
    priority.addEventListener('change', () => { item.priority = priority.value; });

    const assignee = h('select');
    const none = h('option', '', 'Unassigned');
    none.value = '';
    assignee.appendChild(none);
    for (const agent of knownAgents()) {
      const option = h('option', '', agent.name);
      option.value = agent.command;
      option.title = agent.command;
      assignee.appendChild(option);
    }
    assignee.value = item.assignee ? item.assignee.command : '';
    assignee.addEventListener('change', () => {
      const found = knownAgents().find((agent) => agent.command === assignee.value);
      item.assignee = found
        ? { id: found.id, name: found.name, command: found.command }
        : null;
      refreshDraftIssues();
    });

    const acceptance = h('textarea');
    acceptance.rows = 2;
    acceptance.maxLength = 4000;
    acceptance.dir = 'auto';
    acceptance.placeholder = 'How should we know this is finished?';
    acceptance.value = item.acceptance;
    acceptance.addEventListener('input', () => { item.acceptance = acceptance.value; });

    const files = h('textarea');
    files.rows = 2;
    files.dir = 'ltr';
    files.spellcheck = false;
    files.placeholder = 'One relative path, directory or glob per line';
    files.value = (item.relatedFiles || []).join('\n');
    files.addEventListener('input', () => {
      item.relatedFiles = N.plan.normalizeFiles(files.value, currentBoard()?.path || '');
      refreshDraftIssues();
    });

    const depGroup = h('fieldset', 'draft-dep-group');
    depGroup.appendChild(h('legend', '', 'Depends on'));
    const depList = h('div', 'draft-dep-list');
    const depLabels = [];
    const others = draft.subtasks.filter((other) => other.localId !== item.localId);
    if (!others.length) {
      depList.appendChild(h('span', 'muted', 'No other subtasks yet.'));
    }
    for (const other of others) {
      const depLabel = h('label', 'draft-dep');
      const check = h('input');
      check.type = 'checkbox';
      check.checked = item.dependsOn.includes(other.localId);
      const caption = h('span', '', other.title.trim() || 'Untitled subtask');
      depLabel.append(check, caption);
      depList.appendChild(depLabel);
      depLabels.push({ target: other.localId, span: caption });
      check.addEventListener('change', () => {
        if (check.checked) {
          if (!item.dependsOn.includes(other.localId)) item.dependsOn.push(other.localId);
        } else {
          item.dependsOn = item.dependsOn.filter((id) => id !== other.localId);
        }
        refreshDraftIssues();
      });
    }
    depGroup.appendChild(depList);

    const pair = h('div', 'draft-fields');
    pair.append(draftField('Priority', priority), draftField('Suggested agent', assignee));
    card.append(
      top,
      draftField('Title', title),
      draftField('Description', desc),
      pair,
      draftField('Acceptance criteria', acceptance),
      draftField('Related files', files),
      depGroup,
    );
    return { card, depLabels };
  }

  function paintDraftDependencyLabels() {
    if (!draft) return;
    for (const refs of draftRefs.values()) {
      for (const { target, span } of refs.depLabels) {
        const item = draft.subtasks.find((entry) => entry.localId === target);
        const label = item ? (item.title.trim() || 'Untitled subtask') : 'Untitled subtask';
        if (span.textContent !== label) span.textContent = label;
      }
    }
  }

  function refreshDraftIssues() {
    if (!draft) {
      els.planApprove.disabled = true;
      return { blocking: [], warnings: [], ready: false };
    }
    const result = N.plan.computeIssues(draft);
    els.planIssues.replaceChildren();
    for (const issue of result.blocking) {
      els.planIssues.appendChild(h('div', 'plan-issue is-error', issue.text));
    }
    for (const issue of result.warnings) {
      els.planIssues.appendChild(h('div', 'plan-issue is-warn', issue.text));
    }
    els.planApprove.disabled = !result.ready;
    els.planApprove.title = result.ready ? '' : (result.blocking[0]?.text || 'Fix the draft before approving.');
    return result;
  }

  function rebuildDraftList(focusLocalId) {
    if (!draft) return;
    draftRefs.clear();
    els.planDraftList.replaceChildren();
    draft.subtasks.forEach((item, index) => {
      const refs = makeDraftCard(item, index);
      draftRefs.set(item.localId, refs);
      els.planDraftList.appendChild(refs.card);
    });
    refreshDraftIssues();
    if (focusLocalId) {
      const refs = draftRefs.get(focusLocalId);
      const target = refs && refs.card.children[1]?.children[1];
      if (target?.focus) target.focus();
    }
  }

  function addDraftSubtask() {
    if (!draft) return;
    const localId = N.plan.nextLocalId(draft.subtasks);
    draft.subtasks.push({
      localId,
      title: '',
      desc: '',
      priority: 'normal',
      assignee: null,
      acceptance: '',
      relatedFiles: [],
      dependsOn: [],
    });
    rebuildDraftList(localId);
  }

  function removeDraftSubtask(localId) {
    if (!draft) return;
    draft.subtasks = draft.subtasks.filter((item) => item.localId !== localId);
    for (const item of draft.subtasks) {
      item.dependsOn = item.dependsOn.filter((id) => id !== localId);
    }
    rebuildDraftList();
  }

  function approveDraft() {
    if (!draft) return;
    const issues = refreshDraftIssues();
    if (!issues.ready) return;
    const board = currentBoard();
    if (!board) return;
    const now = Date.now();
    const localToTask = new Map();
    const created = [];
    draft.subtasks.forEach((item, index) => {
      const id = newTaskId();
      const task = {
        id,
        title: item.title.trim().slice(0, 160),
        desc: item.desc || '',
        priority: item.priority || 'normal',
        assignee: item.assignee ? { ...item.assignee } : null,
        acceptance: item.acceptance || '',
        status: 'todo',
        worktreeName: newWorktreeName(id),
        worktree: '',
        branch: '',
        output: '',
        error: '',
        lastActivity: 0,
        runCount: 0,
        deps: [],
        relatedFiles: [...(item.relatedFiles || [])],
        createdAt: now + index,
        updatedAt: now,
      };
      localToTask.set(item.localId, id);
      board.tasks.push(task);
      created.push({ task, item });
    });
    for (const { task, item } of created) {
      task.deps = Array.from(new Set((item.dependsOn || [])
        .map((localId) => localToTask.get(localId))
        .filter((id) => id && id !== task.id)));
    }
    let firstId = null;
    for (const { task, item } of created) {
      const cli = resolveAgent(item.assignee);
      if (!cli) {
        task.status = 'blocked';
        task.error = 'The suggested agent is not installed. Run this task again after assigning one.';
        continue;
      }
      const run = ++runCounter;
      task._run = run;
      task._prompt = buildPrompt(board, task);
      task.status = 'queued';
      task.error = '';
      task.assignee = { id: cli.id, name: cli.name, command: cli.command };
      pendingRuns.set(task.id, { boardKey: board.key, cli, run, retries: 0 });
      if (!firstId) firstId = task.id;
    }
    board.updatedAt = now;
    draft = null;
    draftRefs.clear();
    planner = null;
    els.planDialog.close();
    filter = 'all';
    selectedTaskId = firstId;
    needsListRebuild = true;
    saveBoards();
    show();
    scheduleBoard(board);
  }

  function openLimitsDialog() {
    const board = currentBoard();
    if (!board) return;
    const limits = boardLimits(board);
    els.limitsMax.value = String(limits.maxParallel);
    els.limitsAgents.replaceChildren();
    const agents = knownAgents();
    for (const agent of agents) {
      const row = h('label', 'limit-row');
      const name = h('span', 'limit-name');
      name.append(h('span', '', agent.name), h('span', 'limit-command', agent.command));
      const input = h('input');
      input.type = 'number';
      input.min = '1';
      input.max = String(MAX_LIMIT);
      input.step = '1';
      input.value = String(capacityFor(board, agent.command));
      input.dataset.command = agent.command;
      input.setAttribute('aria-label', 'Concurrent tasks for ' + agent.name);
      row.append(name, input);
      els.limitsAgents.appendChild(row);
    }
    if (!agents.length) {
      els.limitsAgents.appendChild(h('p', 'muted', 'No installed AI agents to configure yet.'));
    }
    els.limitsError.textContent = '';
    els.limitsDialog.showModal();
    els.limitsMax.focus();
    els.limitsMax.select?.();
  }

  function saveLimits(event) {
    event.preventDefault();
    const board = currentBoard();
    if (!board) return;
    const max = Number(els.limitsMax.value);
    if (!Number.isInteger(max) || max < 1 || max > MAX_LIMIT) {
      els.limitsError.textContent = 'Maximum tasks must be a whole number from 1 to ' + MAX_LIMIT + '.';
      els.limitsMax.focus();
      return;
    }
    const next = { maxParallel: max, capacity: {} };
    for (const input of $$('input[data-command]', els.limitsAgents)) {
      const value = Number(input.value);
      if (!Number.isInteger(value) || value < 1 || value > MAX_LIMIT) {
        els.limitsError.textContent = 'Agent capacity must be a whole number from 1 to ' + MAX_LIMIT + '.';
        input.focus();
        return;
      }
      next.capacity[input.dataset.command] = value;
    }
    board.limits = normalizeLimits(next);
    board.updatedAt = Date.now();
    saveBoards();
    els.limitsDialog.close();
    scheduleBoard(board);
  }

  function attachPlanning() {
    $('#plan-open').addEventListener('click', openPlanDialog);
    $('#limits-open').addEventListener('click', openLimitsDialog);
    els.planGenerate.addEventListener('click', startPlanGeneration);
    els.planStop.addEventListener('click', () => {
      abortPlanner();
      els.planError.textContent = '';
    });
    els.planSendNow.addEventListener('click', () => {
      if (!planner || !planner.paused) return;
      planner.resume = true;
      plannerStatusPaint();
    });
    els.planCancel.addEventListener('click', closePlanDialog);
    els.planClose.addEventListener('click', closePlanDialog);
    els.planAdd.addEventListener('click', addDraftSubtask);
    els.planDiscard.addEventListener('click', () => {
      abortPlanner();
      draft = null;
      draftRefs.clear();
      els.planDialog.close();
    });
    els.planApprove.addEventListener('click', approveDraft);
    els.planSummary.addEventListener('input', () => {
      if (draft) draft.summary = els.planSummary.value;
    });
    els.planDialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      closePlanDialog();
    });
    els.planDialog.addEventListener('close', () => {
      if (planner) abortPlanner();
      if (draft) {
        draft = null;
        draftRefs.clear();
      }
    });
    els.limitsCancel.addEventListener('click', () => els.limitsDialog.close());
    els.limitsForm.addEventListener('submit', saveLimits);
  }

  function attachResizers() {
    const clampBoard = (x) => {
      const rect = els.body.getBoundingClientRect();
      const max = Math.max(260, Math.min(640, rect.width - 320));
      return Math.max(260, Math.min(max, x));
    };
    const moveBoard = (x) => {
      sizes.board = clampBoard(x);
      applySizes();
      fitActive();
    };
    els.boardDivider.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      els.boardDivider.setPointerCapture(e.pointerId);
      const rect = els.body.getBoundingClientRect();
      const onMove = (ev) => moveBoard(ev.clientX - rect.left);
      const onUp = () => {
        els.boardDivider.removeEventListener('pointermove', onMove);
        els.boardDivider.removeEventListener('pointerup', onUp);
        els.boardDivider.removeEventListener('pointercancel', onUp);
        saveSizes();
      };
      els.boardDivider.addEventListener('pointermove', onMove);
      els.boardDivider.addEventListener('pointerup', onUp);
      els.boardDivider.addEventListener('pointercancel', onUp);
    });
    els.boardDivider.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      const rect = els.body.getBoundingClientRect();
      const max = Math.max(260, Math.min(640, rect.width - 320));
      if (e.key === 'ArrowLeft') sizes.board = Math.max(260, sizes.board - 16);
      else if (e.key === 'ArrowRight') sizes.board = Math.min(max, sizes.board + 16);
      else if (e.key === 'Home') sizes.board = 260;
      else sizes.board = max;
      applySizes();
      fitActive();
      saveSizes();
    });

    const clampAgents = (y) => {
      const rect = els.right.getBoundingClientRect();
      const max = Math.max(64, Math.min(340, rect.height - 220));
      return Math.max(64, Math.min(max, y));
    };
    const moveAgents = (y) => {
      sizes.agents = clampAgents(y);
      applySizes();
      fitActive();
    };
    els.agentsDivider.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      els.agentsDivider.setPointerCapture(e.pointerId);
      const rect = els.right.getBoundingClientRect();
      const onMove = (ev) => moveAgents(ev.clientY - rect.top);
      const onUp = () => {
        els.agentsDivider.removeEventListener('pointermove', onMove);
        els.agentsDivider.removeEventListener('pointerup', onUp);
        els.agentsDivider.removeEventListener('pointercancel', onUp);
        saveSizes();
      };
      els.agentsDivider.addEventListener('pointermove', onMove);
      els.agentsDivider.addEventListener('pointerup', onUp);
      els.agentsDivider.addEventListener('pointercancel', onUp);
    });
    els.agentsDivider.addEventListener('keydown', (e) => {
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      const rect = els.right.getBoundingClientRect();
      const max = Math.max(64, Math.min(340, rect.height - 220));
      if (e.key === 'ArrowUp') sizes.agents = Math.max(64, sizes.agents - 16);
      else if (e.key === 'ArrowDown') sizes.agents = Math.min(max, sizes.agents + 16);
      else if (e.key === 'Home') sizes.agents = 64;
      else sizes.agents = max;
      applySizes();
      fitActive();
      saveSizes();
    });

    if (els.filters) {
      for (const button of $$('[data-task-filter]', els.filters)) {
        button.addEventListener('click', (e) => {
          e.stopPropagation();
          setFilter(button.dataset.taskFilter);
        });
      }
    }
  }

  $('.folder-badge').append(icon('folder'));
  $('.project-empty-icon').append(icon('layout-board'));
  $('#board-goal').addEventListener('input', (event) => {
    const board = currentBoard();
    if (!board) return;
    board.goal = event.target.value;
    saveBoards();
  });
  attachDialogs();
  attachPlanning();
  attachResizers();
  if (activeKey && currentBoard()) {
    N.store.view = 'project';
    saveBoards();
  }
  window.addEventListener('beforeunload', saveBoards);

  N.board = {
    hasActiveProject: () => !!currentBoard(),
    activeProject: () => {
      const board = currentBoard();
      return board ? { path: board.path, name: board.name, is_git: !!board.is_git } : null;
    },
    attachTargets: () => {
      const board = currentBoard();
      if (!board) return [];
      return board.tasks
        .filter((task) => task.status !== 'done')
        .map((task) => ({
          id: task.id,
          title: task.title,
          status: task.status,
          label: STATUS[task.status] || task.status,
          busy: jobBusy(board, task),
          selected: task.id === selectedTaskId,
        }));
    },
    openTaskFromEditor: (ref) => openTaskDialog(null, { attach: ref }),
    attachToTask: (taskId, ref) => {
      const board = currentBoard();
      if (!board) return false;
      const task = board.tasks.find((item) => item.id === taskId);
      if (!task) return false;
      return openTaskDialog(task, { attach: ref });
    },
    agentsChanged,
    show,
    fitActive,
    tick,
    changesContext: () => {
      const board = currentBoard();
      if (!board) return null;
      const tasks = [];
      let activeTaskId = '';
      for (const task of board.tasks) {
        const rt = runtimes.get(task.id);
        const live = !!(rt && rt.session && !rt.handled && !rt.session.exited && rt.boardKey === board.key);
        if (!board.is_git && live && !activeTaskId) activeTaskId = task.id;
        if (task.status === 'done' && !task.worktree) continue;
        if (tasks.length >= 60) break;
        tasks.push({
          id: task.id,
          title: task.title,
          worktree: task.worktree || '',
          active: live,
          sessionId: live && rt.session ? rt.session.id : '',
          assigneeName: task.assignee ? task.assignee.name : '',
        });
      }
      return { path: board.path, isGit: !!board.is_git, activeTaskId, tasks };
    },
    refreshChanges: () => {
      const board = currentBoard();
      if (!board || !boardVisible(board)) return;
      for (const task of board.tasks) {
        if (cards.has(task.id)) patchCard(task);
      }
    },
    runTasks: () => {
      const board = currentBoard();
      if (!board) return [];
      return board.tasks.map((task) => {
        const rt = runtimes.get(task.id);
        const live = !!(rt && rt.session && !rt.handled && !rt.session.exited);
        return {
          id: task.id,
          title: task.title,
          status: task.status,
          worktree: task.worktree || '',
          active: live,
          assigneeName: task.assignee ? task.assignee.name : '',
          selected: task.id === selectedTaskId,
        };
      });
    },
    reviewTasks: () => {
      const board = currentBoard();
      if (!board) return [];
      const out = [];
      for (const task of board.tasks) {
        if (!task.worktree) continue;
        const rt = runtimes.get(task.id);
        const live = !!(rt && rt.session && !rt.handled && !rt.session.exited);
        out.push({
          id: task.id,
          title: task.title,
          worktree: task.worktree,
          branch: task.branch || ('nexus/' + (task.worktreeName || '')),
          worktreeName: task.worktreeName || '',
          active: live,
          assigneeName: task.assignee ? task.assignee.name : '',
          status: task.status,
          lastRun: task.lastRun || null,
          selected: task.id === selectedTaskId,
        });
      }
      return out;
    },
    recordRun: (taskId, report) => {
      const board = currentBoard();
      if (!board) return null;
      const task = board.tasks.find((item) => item.id === taskId);
      if (!task) return null;
      task.lastRun = normalizeTaskRun(report);
      task.updatedAt = Date.now();
      saveBoards();
      if (boardVisible(board) && cards.has(task.id)) patchCard(task);
      return task.lastRun;
    },
    lastRunFor: (taskId) => {
      const board = currentBoard();
      const task = board ? board.tasks.find((item) => item.id === taskId) : null;
      return task && task.lastRun ? task.lastRun : null;
    },
    listProjects: () => Object.values(boards).map((board) => ({
      key: board.key,
      path: board.path,
      name: board.name,
      is_git: !!board.is_git,
      git_root: board.git_root || '',
      limits: { maxParallel: boardLimits(board).maxParallel },
      tasks: board.tasks.map((task) => ({
        id: task.id,
        title: task.title,
        status: task.status,
        worktree: task.worktree || '',
        worktreeName: task.worktreeName || '',
        branch: task.branch || '',
        assigneeName: task.assignee ? task.assignee.name : '',
      })),
    })),
    setMaxParallel: (key, value) => {
      const wanted = Math.min(MAX_LIMIT, Math.max(1, Math.floor(Number(value) || 0)));
      if (!Number.isFinite(wanted) || wanted < 1) return false;
      const board = boards[key] || Object.values(boards).find((item) => normalizeKey(item.path) === normalizeKey(key));
      if (!board) return false;
      const limits = boardLimits(board);
      board.limits = normalizeLimits({ maxParallel: wanted, capacity: limits.capacity });
      board.updatedAt = Date.now();
      saveBoards();
      scheduleBoard(board);
      return true;
    },
    resourcesChanged: (projectPath) => {
      const target = projectPath ? normalizeKey(projectPath) : '';
      const candidates = target
        ? Object.values(boards).filter((item) =>
          normalizeKey(item.path) === target || normalizeKey(item.path).startsWith(target + '/'))
        : [currentBoard()].filter(Boolean);
      for (const board of candidates) scheduleBoard(board);
    },
    sendTaskFeedback: async (taskId, message) => {
      const board = currentBoard();
      const task = board ? board.tasks.find((item) => item.id === taskId) : null;
      if (!task) throw new Error('Task not found.');
      const rt = runtimes.get(task.id);
      if (!rt || !rt.session || rt.handled || rt.session.exited) {
        throw new Error('The task agent is not running.');
      }
      try {
        await N.sessions.deliver(rt.session, message);
      } catch (err) {
        throw new Error('Could not send the feedback: ' + errorText(err));
      }
      if (rt.handled || task._run !== rt.run || task.status === 'done') {
        throw new Error('The task agent is no longer running.');
      }
      task.status = 'running';
      task.error = '';
      task.lastActivity = Date.now();
      task.updatedAt = Date.now();
      saveBoards();
      if (boardVisible(board)) {
        if (cards.has(task.id)) patchCard(task);
        paintCounts();
        paintTerminalHeader();
      }
      return task.assignee ? task.assignee.name : task.title;
    },
  };
})();
