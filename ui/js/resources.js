(() => {
  'use strict';

  // Per-project resource monitor and capacity settings: measures active
  // processes, queue length, CPU and memory from managed process trees, offers
  // low-resource mode and configurable parallel limits (running work is never
  // interrupted; new work queues), and keeps hidden panels still.

  const N = window.Nexus;
  const RC = N.resourceCore;
  const { $, h } = N.util;
  const invoke = N.bridge.invoke;
  const KEY = 'nexus.resources.v1';
  const listeners = new Set();

  const els = {
    sidebarBtn: $('#go-resources'),
    bar: $('#project-resources'),
    barActive: $('#project-res-active'),
    barQueue: $('#project-res-queue'),
    barCpu: $('#project-res-cpu'),
    barMem: $('#project-res-mem'),
    barLow: $('#project-res-lowpower'),
    barOpen: $('#project-res-open'),
    dialog: $('#resources-dialog'),
    list: $('#resources-list'),
    global: $('#resources-global'),
    close: $('#resources-close'),
    done: $('#resources-done'),
  };

  let settings = loadSettings();
  let snapshot = { cpu: 0, memTotal: 0, memUsed: 0, usage: [] };
  let polling = false;
  let timer = 0;
  let started = false;
  let lastDialogRender = 0;

  function loadSettings() {
    try {
      const raw = localStorage.getItem(KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const out = {};
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof key !== 'string' || !key) continue;
        out[key] = RC.normalizeSettings(value);
      }
      return out;
    } catch (err) {
      return {};
    }
  }

  function persist() {
    try {
      localStorage.setItem(KEY, JSON.stringify(settings));
    } catch (err) {
      // Storage is full; settings still apply for this session.
    }
  }

  function normalizeKey(path) {
    return RC.normalizePath(path).toLowerCase();
  }

  function projectList() {
    try {
      if (N.board && typeof N.board.listProjects === 'function') return N.board.listProjects();
    } catch (err) {
      // No board state yet.
    }
    return [];
  }

  function keyFor(path) {
    const raw = RC.normalizePath(path);
    if (!raw) return '';
    const projects = projectList();
    const key = RC.projectKeyForPath(projects, raw);
    if (key) {
      const project = projects.find((item) => String(item.key || item.path) === key);
      if (project && project.path) return normalizeKey(project.path);
    }
    return raw.toLowerCase();
  }

  function settingsFor(path) {
    const key = keyFor(path);
    return RC.normalizeSettings(key ? settings[key] : null);
  }

  function updateSettings(path, patch) {
    const key = keyFor(path);
    if (!key) return RC.normalizeSettings(patch || null);
    const next = RC.normalizeSettings(Object.assign({}, settings[key] || {}, patch || {}));
    settings[key] = next;
    persist();
    notify();
    return next;
  }

  function isLowPower(path) {
    return settingsFor(path).lowPower;
  }

  function anyLowPower() {
    return Object.values(settings).some((item) => item && item.lowPower);
  }

  function effectiveTaskLimit(path, configured) {
    return RC.effectiveTaskLimit(configured, settingsFor(path));
  }

  function effectiveRunLimit(path) {
    return RC.effectiveRunLimit(settingsFor(path));
  }

  function subscribe(listener) {
    if (typeof listener === 'function') listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function notify() {
    for (const listener of Array.from(listeners)) {
      try {
        listener();
      } catch (err) {
        // A broken view must not stop resource management.
      }
    }
    renderVisible();
  }

  function collectEntries() {
    const entries = [];
    for (const item of Array.isArray(snapshot.usage) ? snapshot.usage : []) {
      if (!item) continue;
      let cwd = '';
      if (item.kind === 'session') {
        const session = N.sessions && typeof N.sessions.find === 'function' ? N.sessions.find(item.id) : null;
        cwd = session && session.cwd ? session.cwd : '';
      } else if (item.kind === 'run') {
        const info = N.runs && typeof N.runs.usageInfo === 'function' ? N.runs.usageInfo(item.id) : null;
        cwd = info ? info.root || info.cwd || '' : '';
      }
      if (!cwd) continue;
      entries.push({
        cwd,
        processes: item.processes,
        cpu: item.cpu,
        memory: item.memory,
      });
    }
    return entries;
  }

  function summarizeProject(project, agg, activity, entries) {
    const key = String(project.key || project.path);
    const bucket = agg[key] || { processes: 0, cpu: 0, memory: 0, roots: 0 };
    const cfg = settingsFor(project.path);
    const tasks = Array.isArray(project.tasks) ? project.tasks : [];
    const queuedTasks = tasks.filter((task) => task && task.status === 'queued').length;
    const runningTasks = tasks.filter((task) => task && (task.status === 'running' || task.status === 'waiting_input')).length;
    let runningRuns = 0;
    let queuedRuns = 0;
    for (const item of activity) {
      if (RC.projectKeyForPath([project], item.root || item.cwd) !== key) continue;
      if (item.status === 'running') runningRuns += 1;
      else if (item.status === 'queued') queuedRuns += 1;
    }
    const maxParallel = project.limits && Number(project.limits.maxParallel) >= 1
      ? Math.floor(Number(project.limits.maxParallel)) : 1;
    return {
      key,
      path: project.path || '',
      name: project.name || project.path || 'Project',
      isGit: !!project.is_git,
      lowPower: cfg.lowPower,
      maxRuns: cfg.maxRuns,
      maxParallel,
      activeProcesses: Number(bucket.processes) || 0,
      cpu: Number(bucket.cpu) || 0,
      memory: Number(bucket.memory) || 0,
      activeRoots: Number(bucket.roots) || 0,
      runningTasks,
      queuedTasks,
      runningRuns,
      queuedRuns,
      queueLength: queuedTasks + queuedRuns,
      effectiveTasks: RC.effectiveTaskLimit(maxParallel, cfg),
      effectiveRuns: RC.effectiveRunLimit(cfg),
      entries: entries ? entries.length : 0,
    };
  }

  function projectSummaries() {
    const projects = projectList();
    const entries = collectEntries();
    const agg = RC.aggregateUsage(projects, entries);
    const activity = N.runs && typeof N.runs.activity === 'function' ? N.runs.activity() : [];
    return projects.map((project) => summarizeProject(project, agg, activity, entries));
  }

  function currentSummary() {
    let root = '';
    try {
      const proj = N.board && typeof N.board.activeProject === 'function' ? N.board.activeProject() : null;
      if (proj && proj.path) root = proj.path;
    } catch (err) {
      root = '';
    }
    if (!root) {
      const inProjectView = typeof document !== 'undefined' && document.body && document.body.dataset.view === 'project';
      if (inProjectView) return null;
      try {
        if (N.editor && typeof N.editor.root === 'function') root = N.editor.root() || '';
        if (!root && N.runs && typeof N.runs.projectRoot === 'function') root = N.runs.projectRoot() || '';
      } catch (err) {
        root = '';
      }
    }
    if (!root) return null;
    const key = normalizeKey(root);
    const match = projectSummaries().find((item) => normalizeKey(item.path) === key);
    if (match) return match;
    const synthetic = [{ key: '__current', path: root, name: RC.normalizePath(root).split('/').pop() || root, tasks: [], limits: { maxParallel: 1 } }];
    const entries = collectEntries();
    const agg = RC.aggregateUsage(synthetic, entries);
    const activity = N.runs && typeof N.runs.activity === 'function' ? N.runs.activity() : [];
    const summary = summarizeProject(synthetic[0], agg, activity, entries);
    summary.queuedTasks = 0;
    summary.runningTasks = 0;
    summary.queueLength = summary.queuedRuns;
    return summary;
  }

  function setText(el, value) {
    if (el && el.textContent !== value) el.textContent = value;
  }

  function renderBar() {
    if (!els.bar) return;
    if (typeof document === 'undefined' || document.body.dataset.view !== 'project') return;
    const summary = currentSummary();
    if (!summary) {
      els.bar.hidden = true;
      return;
    }
    els.bar.hidden = false;
    setText(els.barActive, summary.activeProcesses + (summary.activeProcesses === 1 ? ' process' : ' processes'));
    setText(els.barQueue, 'Queue ' + summary.queueLength);
    setText(els.barCpu, 'CPU ' + RC.formatCpu(summary.cpu));
    setText(els.barMem, RC.formatBytes(summary.memory));
    els.barLow.hidden = !summary.lowPower;
    els.barLow.title = summary.lowPower ? 'Low-resource mode: one task and one command at a time' : '';
    els.bar.title = summary.runningTasks + ' running tasks, ' + summary.queuedTasks + ' queued tasks · '
      + summary.runningRuns + ' running commands, ' + summary.queuedRuns + ' queued commands';
  }

  function makeMetric(label, value) {
    const chip = h('span', 'res-chip');
    chip.append(h('span', 'res-chip-label', label), h('span', 'res-chip-value', value));
    return chip;
  }

  function renderDialog(force) {
    if (!els.dialog || !els.dialog.open) return;
    const active = document.activeElement;
    if (!force && active && els.dialog.contains(active)
      && (active.tagName === 'INPUT' || active.tagName === 'SELECT' || active.tagName === 'TEXTAREA')) {
      return;
    }
    if (!force && Date.now() - lastDialogRender < 750) return;
    lastDialogRender = Date.now();
    const rows = projectSummaries();
    els.list.replaceChildren();
    if (!rows.length) {
      els.list.appendChild(h('p', 'res-empty muted', 'No project folders yet. Open a project folder to see its process use and limits.'));
    }
    for (const row of rows) {
      const card = h('div', 'resource-row');
      const head = h('div', 'resource-head');
      head.append(h('strong', 'resource-name', row.name), h('span', 'resource-path muted', row.path));
      if (row.lowPower) head.append(h('span', 'tag res-lowbadge', 'Low power'));
      card.appendChild(head);

      const metrics = h('div', 'resource-metrics');
      metrics.append(
        makeMetric('Processes', String(row.activeProcesses)),
        makeMetric('Queue', String(row.queueLength)),
        makeMetric('CPU', RC.formatCpu(row.cpu)),
        makeMetric('Memory', RC.formatBytes(row.memory)),
      );
      card.appendChild(metrics);
      card.appendChild(h('div', 'resource-breakdown muted',
        row.runningTasks + ' running / ' + row.queuedTasks + ' queued tasks · '
        + row.runningRuns + ' running / ' + row.queuedRuns + ' queued commands'));
      card.appendChild(h('div', 'resource-effective muted',
        'Effective now: ' + row.effectiveTasks + (row.effectiveTasks === 1 ? ' task' : ' tasks')
        + ', ' + row.effectiveRuns + (row.effectiveRuns === 1 ? ' command' : ' commands')
        + (row.lowPower ? ' (low-resource mode)' : '')));

      const controls = h('div', 'resource-controls');
      const lowLabel = h('label', 'res-check');
      const lowCheck = document.createElement('input');
      lowCheck.type = 'checkbox';
      lowCheck.checked = row.lowPower;
      lowCheck.addEventListener('change', () => {
        updateSettings(row.path, { lowPower: lowCheck.checked });
        if (N.board && typeof N.board.resourcesChanged === 'function') N.board.resourcesChanged(row.path);
        if (N.runs && typeof N.runs.resourcesChanged === 'function') N.runs.resourcesChanged();
        renderDialog(true);
        poll().catch(() => {});
      });
      lowLabel.append(lowCheck, h('span', '', 'Low-resource mode'));
      controls.appendChild(lowLabel);

      const taskLabel = h('label', 'res-num');
      const taskInput = document.createElement('input');
      taskInput.type = 'number';
      taskInput.min = '1';
      taskInput.max = String(RC.MAX_LIMIT);
      taskInput.step = '1';
      taskInput.value = String(row.maxParallel);
      taskInput.setAttribute('aria-label', 'Maximum parallel tasks for ' + row.name);
      taskInput.addEventListener('change', () => {
        const value = Math.min(RC.MAX_LIMIT, Math.max(1, Math.round(Number(taskInput.value) || 1)));
        taskInput.value = String(value);
        if (N.board && typeof N.board.setMaxParallel === 'function') N.board.setMaxParallel(row.key, value);
        renderDialog(true);
        poll().catch(() => {});
      });
      taskLabel.append(h('span', '', 'Parallel tasks'), taskInput);
      controls.appendChild(taskLabel);

      const runLabel = h('label', 'res-num');
      const runInput = document.createElement('input');
      runInput.type = 'number';
      runInput.min = '1';
      runInput.max = String(RC.MAX_LIMIT);
      runInput.step = '1';
      runInput.value = String(row.maxRuns);
      runInput.setAttribute('aria-label', 'Maximum parallel commands for ' + row.name);
      runInput.addEventListener('change', () => {
        const value = Math.min(RC.MAX_LIMIT, Math.max(1, Math.round(Number(runInput.value) || 1)));
        runInput.value = String(value);
        updateSettings(row.path, { maxRuns: value });
        if (N.runs && typeof N.runs.resourcesChanged === 'function') N.runs.resourcesChanged();
        renderDialog(true);
        poll().catch(() => {});
      });
      runLabel.append(h('span', '', 'Parallel commands'), runInput);
      controls.appendChild(runLabel);
      card.appendChild(controls);
      els.list.appendChild(card);
    }
    els.global.textContent = 'Host CPU ' + RC.formatCpu(snapshot.cpu)
      + ' · Memory ' + RC.formatBytes(snapshot.memUsed) + ' / ' + RC.formatBytes(snapshot.memTotal)
      + ' · Lowering a limit only queues new work; running work continues.';
  }

  function renderVisible() {
    try {
      renderBar();
    } catch (err) {
      // A hidden or disposed bar must not stop resource polling.
    }
    try {
      if (els.dialog && els.dialog.open) renderDialog(false);
    } catch (err) {
      // Same for the dialog.
    }
  }

  function delay() {
    if (typeof document !== 'undefined' && document.hidden) return 10000;
    return anyLowPower() ? 5000 : 2000;
  }

  async function poll() {
    if (polling) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    polling = true;
    try {
      const data = await invoke('sys_resources');
      if (data && typeof data === 'object') {
        snapshot = {
          cpu: Number(data.cpu) || 0,
          memTotal: Number(data.memTotal) || 0,
          memUsed: Number(data.memUsed) || 0,
          usage: Array.isArray(data.usage) ? data.usage : [],
        };
      }
      renderVisible();
    } catch (err) {
      // Keep the last reading.
    } finally {
      polling = false;
    }
  }

  function loop() {
    clearTimeout(timer);
    if (document.hidden) {
      timer = setTimeout(loop, 10000);
      return;
    }
    poll().finally(() => {
      timer = setTimeout(loop, delay());
    });
  }

  function openDialog() {
    if (!els.dialog) return;
    if (!els.dialog.open) els.dialog.showModal();
    renderDialog(true);
    poll().catch(() => {});
  }

  function closeDialog() {
    if (els.dialog && els.dialog.open) els.dialog.close();
  }

  if (els.sidebarBtn) els.sidebarBtn.addEventListener('click', openDialog);
  if (els.barOpen) els.barOpen.addEventListener('click', openDialog);
  if (els.close) els.close.addEventListener('click', closeDialog);
  if (els.done) els.done.addEventListener('click', closeDialog);
  if (els.dialog) {
    els.dialog.addEventListener('close', () => {
      // Refresh the project bar once the dialog closes.
      renderBar();
    });
  }

  let lastRunsNotify = 0;
  if (N.runs && typeof N.runs.subscribe === 'function') {
    N.runs.subscribe(() => {
      const now = Date.now();
      if (now - lastRunsNotify < 250) return;
      lastRunsNotify = now;
      try {
        renderVisible();
      } catch (err) {
        // Never let a view update break run tracking.
      }
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    clearTimeout(timer);
    poll().finally(() => {
      timer = setTimeout(loop, delay());
    });
  });

  if (!started) {
    started = true;
    loop();
  }

  N.resources = {
    subscribe,
    settingsFor,
    updateSettings,
    isLowPower,
    anyLowPower,
    effectiveTaskLimit,
    effectiveRunLimit,
    refresh: () => poll(),
    renderVisible,
    openDialog,
    closeDialog,
    summaries: projectSummaries,
    current: currentSummary,
  };
})();
