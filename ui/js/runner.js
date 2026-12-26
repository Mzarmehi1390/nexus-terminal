(() => {
  'use strict';

  // Run & Debug view: reviewed project commands (run/build/test) with chosen
  // working folder and task link, live output, parsed errors that jump to the
  // editor and can be sent to an agent, local service opening in the browser,
  // and Node.js debugging with breakpoints, stepping and variable inspection.

  const N = window.Nexus;
  const { $, h, icon, iconButton, ago } = N.util;
  const Core = N.runCore;
  const RC = N.resourceCore;
  const invoke = N.bridge.invoke;

  const els = {
    root: $('#runner'),
    rootLabel: $('#runner-root'),
    headStatus: $('#runner-active-status'),
    stop: $('#runner-stop'),
    task: $('#run-task'),
    cwd: $('#run-cwd'),
    cwdList: $('#run-cwd-list'),
    cwdBrowse: $('#run-cwd-browse'),
    cmdRun: $('#run-cmd-run'),
    cmdBuild: $('#run-cmd-build'),
    cmdTest: $('#run-cmd-test'),
    startRun: $('#run-start-run'),
    startBuild: $('#run-start-build'),
    startTest: $('#run-start-test'),
    runError: $('#run-error'),
    detectNote: $('#runner-detect-note'),
    nodeState: $('#run-node-state'),
    debugEntry: $('#run-debug-entry'),
    debugStart: $('#run-debug-start'),
    debugResume: $('#run-debug-resume'),
    debugOver: $('#run-debug-over'),
    debugInto: $('#run-debug-into'),
    debugOut: $('#run-debug-out'),
    bpFile: $('#run-bp-file'),
    bpLine: $('#run-bp-line'),
    bpAdd: $('#run-bp-add'),
    bpCursor: $('#run-bp-cursor'),
    bpList: $('#run-bp-list'),
    debugStatus: $('#run-debug-status'),
    debugError: $('#run-debug-error'),
    debugLocation: $('#run-debug-location'),
    debugFrames: $('#run-debug-frames'),
    debugVariables: $('#run-debug-variables'),
    reportTitle: $('#runner-report-title'),
    reportStatus: $('#runner-report-status'),
    reportMeta: $('#runner-report-meta'),
    openService: $('#runner-open-service'),
    service: $('#runner-service'),
    errorCount: $('#runner-error-count'),
    errors: $('#runner-errors'),
    errorFeedback: $('#runner-error-feedback'),
    errorSelected: $('#runner-error-selected'),
    errorMessage: $('#runner-error-message'),
    errorTarget: $('#runner-error-target'),
    errorSend: $('#runner-error-send'),
    errorNote: $('#runner-error-send-note'),
    output: $('#runner-output'),
    outputMeta: $('#runner-output-meta'),
    runList: $('#run-list'),
    queueCount: $('#run-queue-count'),
  };

  const state = {
    root: '',
    rootToken: 0,
    taskId: '',
    cwd: '',
    loadedRoot: '',
    nodePath: null,
    nodeChecked: false,
    selectedError: -1,
    shownReport: null,
    reportSig: '',
    outputSig: '',
    debugSig: '',
    breakpointsSig: '',
    tasksSig: '',
    detectedNote: '',
    out: { reportId: '', text: '', lines: [], rowHeight: 18 },
    outStickBottom: true,
    outDrawing: false,
    focusRunId: '',
  };

  function errText(err) {
    return err && err.message ? err.message : String(err || 'Unknown error');
  }

  function setRunError(message) {
    els.runError.textContent = message || '';
  }

  function setDebugError(message) {
    els.debugError.textContent = message || '';
  }

  function activeReport() {
    const active = N.runs.active();
    if (active && (active.status === 'running' || active.status === 'queued')) return active;
    if (active && state.focusRunId && active.id === state.focusRunId) return active;
    if (state.taskId) {
      const taskReport = N.runs.reportForTask(state.taskId);
      if (taskReport) return taskReport;
    }
    if (active) return active;
    if (state.shownReport) return state.shownReport;
    return null;
  }

  function rootLabel() {
    if (!state.root) return 'No project folder open';
    return state.root;
  }

  function persistConfig(patch) {
    if (!state.root) return;
    const base = {
      run: els.cmdRun.value.trim(),
      build: els.cmdBuild.value.trim(),
      test: els.cmdTest.value.trim(),
      cwd: (patch && patch.cwd != null ? patch.cwd : state.cwd || els.cwd.value).trim(),
      debugEntry: els.debugEntry.value.trim(),
      taskId: state.taskId,
    };
    N.runs.saveConfig(state.root, Object.assign(base, patch || {}));
  }

  function readFieldConfig() {
    return {
      run: els.cmdRun.value.trim(),
      build: els.cmdBuild.value.trim(),
      test: els.cmdTest.value.trim(),
      cwd: els.cwd.value.trim(),
      debugEntry: els.debugEntry.value.trim(),
    };
  }

  function taskOptions() {
    if (!N.board || typeof N.board.runTasks !== 'function') return [];
    try {
      return N.board.runTasks();
    } catch (err) {
      return [];
    }
  }

  function refreshRoot() {
    const root = N.runs.projectRoot();
    els.rootLabel.textContent = rootLabel();
    els.rootLabel.title = root || '';
    if (root === state.root && state.loadedRoot === root) return false;
    state.root = root;
    state.loadedRoot = '';
    loadProjectConfig(root).catch(() => {});
    return true;
  }

  async function loadProjectConfig(root) {
    const token = ++state.rootToken;
    state.loadedRoot = root;
    if (!root) {
      els.cmdRun.value = '';
      els.cmdBuild.value = '';
      els.cmdTest.value = '';
      els.cwd.value = '';
      els.debugEntry.value = '';
      state.cwd = '';
      state.detectedNote = '';
      populateCwds([]);
      renderAll();
      return;
    }
    const cfg = N.runs.getConfig(root);
    els.cmdRun.value = cfg.run || '';
    els.cmdBuild.value = cfg.build || '';
    els.cmdTest.value = cfg.test || '';
    els.cwd.value = cfg.cwd || root;
    els.debugEntry.value = cfg.debugEntry || '';
    state.cwd = els.cwd.value;
    state.taskId = cfg.taskId || '';
    refreshTasks();
    if (!cfg.taskId && !state.taskId) {
      const selected = taskOptions().find((task) => task.selected);
      if (selected) {
        state.taskId = selected.id;
        if (!cfg.cwd && !selectedTaskWorktree()) els.cwd.value = root;
        refreshTasks();
      }
    }
    if (!cfg.cwd) {
      const worktree = selectedTaskWorktree();
      els.cwd.value = worktree || root;
    }
    state.cwd = els.cwd.value;
    let detected = { run: '', build: '', test: '', debugEntry: '', projectType: '' };
    let packageJson = null;
    let hasCargo = false;
    try {
      const file = await invoke('file_read', { path: Core.joinPath(root, 'package.json') });
      packageJson = Core.parsePackageJson(file && file.content ? file.content : '');
    } catch (err) {
      packageJson = null;
    }
    try {
      const stat = await invoke('editor_stat', { path: Core.joinPath(root, 'Cargo.toml') });
      hasCargo = !!(stat && stat.exists && stat.is_file);
    } catch (err) {
      hasCargo = false;
    }
    if (token !== state.rootToken || state.root !== root) return;
    detected = Core.detectCommands({ packageJson, hasCargo });
    if (!detected.debugEntry && detected.projectType === 'node') {
      const candidates = ['index.js', 'src/index.js', 'server.js', 'app.js', 'main.js', 'src/main.js'];
      for (const candidate of candidates) {
        try {
          const stat = await invoke('editor_stat', { path: Core.joinPath(root, candidate) });
          if (stat && stat.exists && stat.is_file) {
            detected.debugEntry = candidate;
            break;
          }
        } catch (err) {
          // Missing candidates are skipped.
        }
      }
    }
    if (token !== state.rootToken || state.root !== root) return;
    let usedDefaults = false;
    if (!els.cmdRun.value && detected.run) { els.cmdRun.value = detected.run; usedDefaults = true; }
    if (!els.cmdBuild.value && detected.build) { els.cmdBuild.value = detected.build; usedDefaults = true; }
    if (!els.cmdTest.value && detected.test) { els.cmdTest.value = detected.test; usedDefaults = true; }
    if (!els.debugEntry.value && detected.debugEntry) { els.debugEntry.value = detected.debugEntry; usedDefaults = true; }
    if (!els.cwd.value) els.cwd.value = root;
    state.cwd = els.cwd.value;
    state.detectedNote = detected.projectType
      ? 'Detected ' + (detected.projectType === 'node' ? 'package.json scripts' : 'Rust project commands')
      : '';
    els.detectNote.textContent = state.detectedNote;
    if (usedDefaults) persistConfig();
    await detectNode(token);
    refreshTasks();
    populateCwds(taskOptions());
    renderAll();
  }

  async function detectNode(token) {
    let node = null;
    try {
      node = await invoke('node_detect');
    } catch (err) {
      node = null;
    }
    if (token != null && token !== state.rootToken) return;
    state.nodePath = typeof node === 'string' && node ? node : null;
    state.nodeChecked = true;
    els.nodeState.textContent = state.nodePath ? 'Node.js ready' : 'Node.js not found';
    els.nodeState.title = state.nodePath || 'Install Node.js to debug JavaScript projects';
    renderDebug();
  }

  function refreshTasks() {
    if (!els.task) return;
    const tasks = taskOptions();
    if (!tasks.length) state.taskId = '';
    else if (state.taskId && !tasks.some((task) => task.id === state.taskId)) state.taskId = '';
    if (!state.taskId) {
      const selected = tasks.find((task) => task.selected);
      if (selected && !state.loadedRoot) state.taskId = selected.id;
    }
    const sig = state.taskId + '|' + tasks.map((task) => task.id + ':' + task.title + ':' + task.status + ':' + (task.active ? '1' : '0')).join(',');
    if (els.task.dataset && els.task.dataset.sig === sig) return;
    if (els.task.dataset) els.task.dataset.sig = sig;
    els.task.replaceChildren();
    const none = h('option', '', 'No task (keep report here)');
    none.value = '';
    els.task.appendChild(none);
    for (const task of tasks) {
      const option = h('option', '', task.title + ' — ' + task.status + (task.active ? ' · agent running' : ''));
      option.value = task.id;
      els.task.appendChild(option);
    }
    els.task.value = state.taskId;
  }

  function populateCwds(tasks) {
    if (!els.cwdList) return;
    const seen = new Set();
    els.cwdList.replaceChildren();
    const add = (path) => {
      const value = String(path == null ? '' : path).trim();
      if (!value) return;
      const key = Core.pathKey(value);
      if (!key || seen.has(key)) return;
      seen.add(key);
      const option = document.createElement('option');
      option.value = value;
      els.cwdList.appendChild(option);
    };
    add(state.root);
    for (const task of Array.isArray(tasks) ? tasks : []) add(task.worktree);
    const sessions = N.store && Array.isArray(N.store.sessions) ? N.store.sessions : [];
    for (const session of sessions) {
      if (session && session.cwd && !session.exited) add(session.cwd);
    }
  }

  function refreshTasksAndCwds() {
    refreshTasks();
    populateCwds(taskOptions());
  }

  function selectedTaskWorktree() {
    if (!state.taskId) return '';
    const task = taskOptions().find((item) => item.id === state.taskId);
    return task && task.worktree ? task.worktree : '';
  }

  async function start(kind) {
    setRunError('');
    state.focusRunId = '';
    const command = kind === 'run' ? els.cmdRun.value.trim()
      : kind === 'build' ? els.cmdBuild.value.trim() : els.cmdTest.value.trim();
    if (!command) {
      setRunError('Enter a ' + kind + ' command first.');
      return;
    }
    if (!state.root) {
      setRunError('Open a project folder in the Project workspace or Editor first.');
      return;
    }
    const cwd = els.cwd.value.trim() || state.root;
    state.cwd = cwd;
    persistConfig({ cwd });
    try {
      await N.runs.startRun(kind, { command, cwd, taskId: state.taskId, root: state.root });
      state.selectedError = -1;
      renderAll();
    } catch (err) {
      setRunError(errText(err));
      renderAll();
    }
  }

  async function startDebug() {
    setRunError('');
    setDebugError('');
    state.focusRunId = '';
    if (!state.root) {
      setRunError('Open a project folder in the Project workspace or Editor first.');
      return;
    }
    if (!state.nodePath) {
      setDebugError('Node.js was not found on this machine.');
      return;
    }
    const entry = els.debugEntry.value.trim();
    if (!entry) {
      setDebugError('Enter the JavaScript file to debug.');
      return;
    }
    const cwd = els.cwd.value.trim() || state.root;
    state.cwd = cwd;
    persistConfig({ cwd });
    let port = 9229;
    try {
      const picked = await invoke('debug_port');
      if (Number(picked) > 0) port = Number(picked);
    } catch (err) {
      port = 9229;
    }
    const command = Core.buildNodeDebugCommand(state.nodePath, entry, port);
    try {
      await N.runs.startRun('debug', { command, cwd, taskId: state.taskId, root: state.root });
      renderAll();
    } catch (err) {
      setDebugError(errText(err));
      renderAll();
    }
  }

  async function stopActive() {
    const active = N.runs.active();
    if (active && (active.status === 'running' || active.status === 'queued')) {
      await N.runs.stopRun(active.id);
      return;
    }
    const items = N.runs.activity ? N.runs.activity() : [];
    const target = items.find((item) => item.status === 'running')
      || items.find((item) => item.status === 'queued');
    if (target) await N.runs.stopRun(target.id);
  }

  function openError(error) {
    if (!error || !error.file) return;
    const column = Math.max(0, (Number(error.column) || 1) - 1);
    if (N.view && typeof N.view.setView === 'function') N.view.setView('editor');
    if (N.editor && typeof N.editor.openAt === 'function') {
      N.editor.openAt(error.file, error.line || 1, column, true).catch(() => {});
    }
  }

  function selectError(index) {
    state.selectedError = index;
    renderErrors(activeReport());
  }

  function errorTargetsFor(report) {
    const taskId = (report && report.taskId) || state.taskId;
    return N.runs.errorTargets(taskId);
  }

  function renderErrorFeedback(report) {
    const errors = report && Array.isArray(report.errors) ? report.errors : [];
    const error = state.selectedError >= 0 ? errors[state.selectedError] : null;
    els.errorFeedback.hidden = !error;
    if (!error) return;
    const loc = (error.rel || error.file || '') + (error.line ? ':' + error.line : '')
      + (error.column ? ':' + error.column : '');
    els.errorSelected.textContent = loc + ' — ' + (error.message || '');
    const targets = errorTargetsFor(report);
    const previous = els.errorTarget.value;
    els.errorTarget.replaceChildren();
    if (!targets.length) {
      const option = h('option', '', 'No running agent available');
      option.value = '';
      els.errorTarget.appendChild(option);
      els.errorSend.disabled = true;
      els.errorNote.textContent = 'Start the task agent or open an agent session in Agent Room to send this error.';
      return;
    }
    for (const target of targets) {
      const option = h('option', '', target.label);
      option.value = target.id;
      els.errorTarget.appendChild(option);
    }
    if (targets.some((target) => target.id === previous)) els.errorTarget.value = previous;
    els.errorSend.disabled = false;
    els.errorNote.textContent = '';
  }

  async function sendSelectedError() {
    const report = activeReport();
    const errors = report && Array.isArray(report.errors) ? report.errors : [];
    const error = state.selectedError >= 0 ? errors[state.selectedError] : null;
    if (!error) return;
    els.errorNote.textContent = '';
    els.errorSend.disabled = true;
    try {
      const result = await N.runs.sendErrorToAgent(error, {
        kind: report.kind,
        command: report.command,
        taskId: report.taskId || state.taskId,
        taskTitle: report.taskTitle,
        target: els.errorTarget.value,
      });
      els.errorNote.textContent = 'Sent to ' + result.to + '.';
      els.errorMessage.value = '';
    } catch (err) {
      els.errorNote.textContent = errText(err);
    } finally {
      els.errorSend.disabled = false;
    }
  }

  function renderErrors(report) {
    els.errors.replaceChildren();
    const errors = report && Array.isArray(report.errors) ? report.errors : [];
    if (state.selectedError >= errors.length) state.selectedError = -1;
    els.errorCount.textContent = errors.length ? errors.length + (errors.length === 1 ? ' error' : ' errors') : '';
    if (!errors.length) {
      const hint = report && report.status === 'queued'
        ? 'Waiting for a free run slot. Errors appear here when the command finishes.'
        : (report && report.status === 'running'
          ? 'Errors appear here when the command finishes.'
          : 'No errors were found in the output.');
      els.errors.appendChild(h('p', 'run-empty muted', hint));
      els.errorFeedback.hidden = true;
      return;
    }
    errors.forEach((error, index) => {
      const row = h('div', 'run-error-row' + (state.selectedError === index ? ' selected' : '') + (error.severity === 'warning' ? ' warning' : ''));
      const main = h('button', 'run-error-main');
      main.type = 'button';
      const loc = (error.rel || error.file || '') + (error.line ? ':' + error.line : '')
        + (error.column ? ':' + error.column : '');
      main.append(
        h('span', 'run-error-loc', loc || 'Error'),
        h('span', 'run-error-msg', error.message || ''),
      );
      main.addEventListener('click', () => selectError(index));
      const open = h('button', 'small run-error-open', 'Open');
      open.type = 'button';
      open.title = 'Open this file and line in the editor';
      open.disabled = !error.file;
      open.addEventListener('click', (event) => {
        event.stopPropagation();
        openError(error);
      });
      row.append(main, open);
      els.errors.appendChild(row);
    });
    renderErrorFeedback(report);
  }

  function renderRunList() {
    if (!els.runList) return;
    const items = N.runs.activity ? N.runs.activity() : [];
    const running = items.filter((item) => item.status === 'running').length;
    const queued = items.filter((item) => item.status === 'queued').length;
    if (els.queueCount) els.queueCount.textContent = items.length ? running + ' running · ' + queued + ' queued' : '';
    els.runList.replaceChildren();
    if (!items.length) {
      els.runList.appendChild(h('p', 'run-empty muted', 'No commands run yet.'));
      return;
    }
    const current = activeReport();
    for (const item of items.slice(0, 20)) {
      const row = h('button', 'run-list-row' + (current && current.id === item.id ? ' active' : ''));
      row.type = 'button';
      row.title = item.command;
      const top = h('span', 'run-list-top');
      top.append(
        h('span', 'status-pill run-status run-' + item.status, Core.runStatusLabel(item.status)),
        h('span', 'run-list-kind', Core.runKindLabel(item.kind)),
        h('span', 'run-list-cmd', item.command),
      );
      const metaText = item.status === 'queued'
        ? ('Waiting for capacity' + (item.taskTitle ? ' · ' + item.taskTitle : ''))
        : (item.taskTitle ? 'Task: ' + item.taskTitle : ago(item.createdAt || Date.now()));
      row.append(top, h('span', 'run-list-meta muted', metaText));
      row.addEventListener('click', () => {
        if (!N.runs.selectRun || !N.runs.selectRun(item.id)) return;
        state.focusRunId = item.id;
        state.selectedError = -1;
        state.outputSig = '';
        state.reportSig = '';
        state.out.reportId = '';
        renderAll();
      });
      els.runList.appendChild(row);
    }
  }

  function renderOutput(report, output, busy) {
    const lines = RC && typeof RC.outputLines === 'function'
      ? RC.outputLines(output)
      : (output ? output.split(/\r?\n/) : []);
    const same = state.out.reportId === (report && report.id) && state.out.text === output;
    els.outputMeta.textContent = lines.length
      ? lines.length + (lines.length === 1 ? ' line' : ' lines')
        + (RC && typeof RC.formatBytes === 'function' ? ' · ' + RC.formatBytes(output.length) : '')
      : '';
    if (same) return;
    const stick = state.out.reportId !== (report && report.id) || state.outStickBottom || !!busy;
    state.out = {
      reportId: report && report.id ? report.id : '',
      text: output,
      lines,
      rowHeight: 18,
    };
    state.outStickBottom = stick;
    drawOutputWindow(stick);
  }

  function outputPadding(el) {
    let top = 8;
    let bottom = 8;
    try {
      if (typeof getComputedStyle === 'function') {
        const style = getComputedStyle(el);
        top = parseFloat(style.paddingTop) || 0;
        bottom = parseFloat(style.paddingBottom) || 0;
      }
    } catch (err) {
      // Fall back to the stylesheet's 8px vertical padding.
    }
    return { top, vertical: top + bottom };
  }

  function drawOutputWindow(stick) {
    if (!els.output) return;
    if (!RC || typeof RC.virtualWindow !== 'function') {
      els.output.textContent = state.out.text || '';
      return;
    }
    const data = state.out;
    const count = data.lines.length;
    if (!count) {
      if (data.reportId) els.output.replaceChildren(h('div', 'run-empty muted', 'No output yet.'));
      else els.output.replaceChildren();
      return;
    }
    const rowHeight = data.rowHeight || 18;
    const total = count * rowHeight;
    const client = els.output.clientHeight || 260;
    const pad = outputPadding(els.output);
    const viewport = Math.max(1, client - pad.vertical);
    const previous = els.output.scrollTop;
    const maxScroll = Math.max(0, total + pad.vertical - client);
    const target = stick ? maxScroll : Math.min(previous, maxScroll);
    const win = RC.virtualWindow(count, Math.max(0, target - pad.top), rowHeight, viewport, 12);
    const track = h('div', 'run-out-track');
    track.style.height = total + 'px';
    track.style.position = 'relative';
    for (let i = win.start; i < win.end; i += 1) {
      const line = h('div', 'run-out-line', data.lines[i] === '' ? ' ' : data.lines[i]);
      line.style.top = (i * rowHeight) + 'px';
      line.style.height = rowHeight + 'px';
      track.appendChild(line);
    }
    state.outDrawing = true;
    try {
      els.output.replaceChildren(track);
      els.output.scrollTop = target;
    } finally {
      state.outDrawing = false;
    }
  }

  function onOutputScroll() {
    if (state.outDrawing) return;
    const el = els.output;
    if (!el || !state.out.lines.length) return;
    state.outStickBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    drawOutputWindow(false);
  }

  function renderReport() {
    const report = activeReport();
    const active = N.runs.active();
    const activeBusy = !!(active && (active.status === 'running' || active.status === 'queued'));
    const items = activeBusy || !N.runs.activity ? [] : N.runs.activity();
    const stopTarget = activeBusy
      ? active
      : (items.find((item) => item.status === 'running') || items.find((item) => item.status === 'queued'));
    els.stop.hidden = !stopTarget;
    els.stop.title = stopTarget && stopTarget.status === 'queued' ? 'Remove this queued command' : 'Stop the running command';
    if (!report) {
      els.reportTitle.textContent = 'Run report';
      els.reportStatus.hidden = true;
      els.reportMeta.textContent = '';
      els.openService.hidden = true;
      els.service.hidden = true;
      els.errors.replaceChildren(h('p', 'run-empty muted', 'Run a command to see its output and result here.'));
      els.errorCount.textContent = '';
      els.errorFeedback.hidden = true;
      state.out = { reportId: '', text: '', lines: [], rowHeight: 18 };
      els.output.replaceChildren();
      els.outputMeta.textContent = '';
      state.reportSig = '';
      state.outputSig = '';
      return;
    }
    const kindLabel = Core.runKindLabel(report.kind);
    els.reportTitle.textContent = kindLabel + (report.taskTitle ? ' — ' + report.taskTitle : '');
    els.reportStatus.hidden = false;
    els.reportStatus.textContent = Core.runStatusLabel(report.status);
    els.reportStatus.className = 'status-pill run-status run-' + report.status;
    const metaParts = [];
    if (report.command) metaParts.push(report.command);
    if (report.exitCode != null) metaParts.push('exit ' + report.exitCode);
    if (report.durationMs) metaParts.push(formatDuration(report.durationMs));
    if (report.endedAt) metaParts.push(ago(report.endedAt));
    els.reportMeta.textContent = metaParts.join(' · ');
    els.reportMeta.title = report.cwd || '';
    const serviceable = !!report.serviceUrl;
    els.openService.hidden = !serviceable;
    els.service.hidden = !serviceable;
    if (serviceable) {
      els.service.textContent = 'Local service: ' + report.serviceUrl;
      els.openService.title = 'Open ' + report.serviceUrl + ' in the built-in browser';
    }
    if (report.taskId !== state.taskId && report.taskTitle) {
      const option = Array.from(els.task.options || []).find((item) => item.value === report.taskId);
      if (option) els.task.value = report.taskId;
    }
    if (state.reportSig !== report.id) {
      state.reportSig = report.id;
      state.selectedError = -1;
      els.errorNote.textContent = '';
      els.errorMessage.value = '';
    }
    const sig = report.id + '|' + report.status + '|' + report.errors.length + '|' + report.exitCode;
    if (!els.errors.dataset || els.errors.dataset.sig !== sig || !els.errors.childNodes.length) {
      if (els.errors.dataset) els.errors.dataset.sig = sig;
      renderErrors(report);
    }
    const output = report.output || '';
    renderOutput(report, output, report.status === 'running' || report.status === 'queued');
  }

  function formatDuration(ms) {
    const value = Number(ms) || 0;
    if (value < 1000) return value + ' ms';
    if (value < 60000) return (value / 1000).toFixed(1) + ' s';
    return Math.floor(value / 60000) + 'm ' + Math.round((value % 60000) / 1000) + 's';
  }

  function renderBreakpoints() {
    if (!els.bpList) return;
    if (!state.root) {
      els.bpList.replaceChildren();
      return;
    }
    const list = N.runs.breakpointsFor(state.root);
    const sig = list.map((bp) => bp.key + ':' + (bp.applied ? '1' : '0')).join(',');
    if (state.breakpointsSig === sig) return;
    state.breakpointsSig = sig;
    els.bpList.replaceChildren();
    if (!list.length) {
      els.bpList.appendChild(h('p', 'run-empty muted', 'No breakpoints yet. Add a file and line, or use the editor cursor.'));
      return;
    }
    for (const bp of list) {
      const row = h('div', 'run-bp-row');
      const label = h('button', 'run-bp-label', (bp.file || '') + ':' + bp.line + (bp.applied ? ' · set' : ''));
      label.type = 'button';
      label.title = bp.fullPath || bp.file;
      label.addEventListener('click', () => {
        if (N.view && typeof N.view.setView === 'function') N.view.setView('editor');
        if (N.editor && typeof N.editor.openAt === 'function') N.editor.openAt(bp.fullPath, bp.line, 0, true).catch(() => {});
      });
      const remove = iconButton('x', 'Remove breakpoint', () => {
        N.runs.removeBreakpoint(state.root, bp.file, bp.line);
        renderBreakpoints();
      });
      row.append(label, remove);
      els.bpList.appendChild(row);
    }
  }

  function appendVariables(container, variables, depth, seen) {
    for (const variable of variables) {
      const row = h('div', 'run-var-row');
      row.style.setProperty('--depth', String(depth));
      const name = h('span', 'run-var-name', variable.name);
      const value = h('span', 'run-var-value', variable.value);
      value.title = variable.value;
      row.append(name, value);
      if (variable.expandable && variable.objectId && depth < 4 && !seen.has(variable.objectId)) {
        const toggle = h('button', 'run-var-toggle', '\u25b8');
        toggle.type = 'button';
        toggle.title = 'Show properties';
        toggle.addEventListener('click', () => {
          N.runs.debug.expand(variable.objectId);
        });
        row.insertBefore(toggle, name);
        container.appendChild(row);
        const children = N.runs.debug.children(variable.objectId);
        if (children) {
          if (children.loading) {
            container.appendChild(h('div', 'run-var-note muted', 'Loading…'));
          } else if (children.error) {
            container.appendChild(h('div', 'run-var-note error', children.error));
          } else {
            const next = new Set(seen);
            next.add(variable.objectId);
            appendVariables(container, children.props, depth + 1, next);
          }
        }
      } else {
        container.appendChild(row);
      }
      if (container.children.length > 400) break;
    }
  }

  function renderDebug() {
    const dbg = N.runs.debug.state();
    const activity = N.runs.activity ? N.runs.activity() : [];
    const debugRunning = activity.some((item) => item.kind === 'debug' && item.status === 'running');
    const debugActive = activity.some((item) => item.kind === 'debug' && (item.status === 'running' || item.status === 'queued'));
    const statusText = debugRunning
      ? (dbg.status === 'paused' ? 'Paused' : dbg.status === 'starting' ? 'Starting…' : dbg.status === 'connecting' ? 'Connecting…' : 'Running')
      : (dbg.status === 'stopped' ? 'Stopped' : 'Not debugging');
    els.debugStatus.textContent = statusText + (dbg.paused && dbg.pauseReason ? ' · ' + dbg.pauseReason : '');
    els.debugError.textContent = dbg.error || '';
    els.debugStart.disabled = !state.nodePath || debugActive;
    els.debugStart.title = !state.nodePath
      ? 'Node.js was not found'
      : (debugActive
        ? (debugRunning ? 'Stop the running debug session first' : 'Remove the queued debug session first')
        : 'Start debugging with Node.js');
    const paused = dbg.status === 'paused' && dbg.paused;
    els.debugResume.hidden = !paused;
    els.debugOver.hidden = !paused;
    els.debugInto.hidden = !paused;
    els.debugOut.hidden = !paused;
    const frame = dbg.pausedFrame;
    els.debugLocation.textContent = frame
      ? frame.functionName + ' — ' + (frame.file || '(script)') + ':' + frame.line + ':' + frame.column
      : '';
    els.debugFrames.replaceChildren();
    if (dbg.frames.length) {
      dbg.frames.slice(0, 8).forEach((item) => {
        const row = h('button', 'run-frame-row', item.functionName + ' · ' + (item.file || '(script)') + ':' + item.line);
        row.type = 'button';
        row.title = 'Open this frame in the editor';
        row.addEventListener('click', () => {
          if (!item.file) return;
          if (N.view && typeof N.view.setView === 'function') N.view.setView('editor');
          if (N.editor && typeof N.editor.openAt === 'function') N.editor.openAt(item.file, item.line, Math.max(0, item.column - 1), true).catch(() => {});
        });
        els.debugFrames.appendChild(row);
      });
    }
    els.debugVariables.replaceChildren();
    if (dbg.paused && dbg.scopes.length) {
      for (const scope of dbg.scopes) {
        const block = h('div', 'run-scope');
        block.appendChild(h('div', 'run-scope-name', scope.name));
        if (scope.loading) {
          block.appendChild(h('div', 'run-var-note muted', 'Loading variables…'));
        } else if (scope.error) {
          block.appendChild(h('div', 'run-var-note error', scope.error));
        } else if (!scope.variables.length) {
          block.appendChild(h('div', 'run-var-note muted', 'No variables'));
        } else {
          appendVariables(block, scope.variables, 0, new Set());
        }
        els.debugVariables.appendChild(block);
      }
    } else if (paused) {
      els.debugVariables.appendChild(h('p', 'run-empty muted', 'No local variables in this frame.'));
    }
    renderBreakpoints();
  }

  function renderAll() {
    renderRunList();
    renderReport();
    renderDebug();
  }

  function addBreakpoint() {
    if (!state.root) {
      setDebugError('Open a project folder first.');
      return;
    }
    const file = els.bpFile.value.trim();
    const line = Math.max(1, Math.floor(Number(els.bpLine.value) || 0));
    if (!file || !line) {
      setDebugError('Enter a file and a line number for the breakpoint.');
      return;
    }
    setDebugError('');
    N.runs.addBreakpoint(state.root, file, line);
    els.bpLine.value = '';
    state.breakpointsSig = '';
    renderBreakpoints();
  }

  function useEditorCursor() {
    const loc = N.editor && typeof N.editor.location === 'function' ? N.editor.location() : null;
    if (!loc) {
      setDebugError('Open a file in the editor and place the cursor on a line first.');
      return;
    }
    els.bpFile.value = loc.path;
    els.bpLine.value = String(loc.line || 1);
  }

  function show() {
    refreshRoot();
    refreshTasksAndCwds();
    renderAll();
    if (!state.nodeChecked) detectNode(state.rootToken).catch(() => {});
  }

  function showTaskReport(taskId) {
    state.focusRunId = '';
    state.taskId = taskId || '';
    refreshTasks();
    if (els.task) els.task.value = state.taskId;
    state.selectedError = -1;
    state.reportSig = '';
    state.outputSig = '';
    state.shownReport = taskId ? N.runs.reportForTask(taskId) : null;
    renderReport();
  }

  els.cmdRun.addEventListener('input', () => persistConfig());
  els.cmdBuild.addEventListener('input', () => persistConfig());
  els.cmdTest.addEventListener('input', () => persistConfig());
  els.cwd.addEventListener('input', () => { state.cwd = els.cwd.value.trim(); persistConfig(); });
  els.debugEntry.addEventListener('input', () => persistConfig());
  els.task.addEventListener('change', () => {
    state.focusRunId = '';
    state.taskId = els.task.value;
    const worktree = selectedTaskWorktree();
    if (worktree) {
      state.cwd = worktree;
      els.cwd.value = worktree;
    }
    persistConfig();
    refreshTasksAndCwds();
    renderReport();
  });
  els.cwdBrowse.addEventListener('click', async () => {
    try {
      const picked = await invoke('project_pick_folder');
      if (typeof picked === 'string' && picked) {
        state.cwd = picked;
        els.cwd.value = picked;
        persistConfig({ cwd: picked });
      }
    } catch (err) {
      setRunError(errText(err));
    }
  });

  els.startRun.addEventListener('click', () => { start('run'); });
  els.startBuild.addEventListener('click', () => { start('build'); });
  els.startTest.addEventListener('click', () => { start('test'); });
  els.stop.addEventListener('click', () => { stopActive().catch(() => {}); });

  els.debugStart.addEventListener('click', () => { startDebug(); });
  els.debugResume.addEventListener('click', () => { try { N.runs.debug.resume(); } catch (err) { setDebugError(errText(err)); } });
  els.debugOver.addEventListener('click', () => { try { N.runs.debug.stepOver(); } catch (err) { setDebugError(errText(err)); } });
  els.debugInto.addEventListener('click', () => { try { N.runs.debug.stepInto(); } catch (err) { setDebugError(errText(err)); } });
  els.debugOut.addEventListener('click', () => { try { N.runs.debug.stepOut(); } catch (err) { setDebugError(errText(err)); } });
  els.bpAdd.addEventListener('click', addBreakpoint);
  els.bpCursor.addEventListener('click', useEditorCursor);

  els.openService.addEventListener('click', () => {
    const report = activeReport();
    if (!report || !report.serviceUrl) return;
    N.runs.openServiceUrl(report.serviceUrl).catch((err) => setRunError(errText(err)));
  });

  els.errorSend.addEventListener('click', () => { sendSelectedError(); });
  els.output.addEventListener('scroll', onOutputScroll);
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('resize', () => {
      if (document.body.dataset.view === 'run') drawOutputWindow(false);
    });
  }

  N.runs.subscribe(() => {
    if (document.body.dataset.view === 'run') {
      refreshTasksAndCwds();
      renderAll();
    }
  });

  if (N.resources && typeof N.resources.subscribe === 'function') {
    N.resources.subscribe(() => {
      if (document.body.dataset.view === 'run') renderAll();
    });
  }

  N.runner = { show, showTaskReport, focusReport: showTaskReport };
})();
