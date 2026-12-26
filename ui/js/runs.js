(() => {
  'use strict';

  // Run reports, saved commands, task links, local service opening, error
  // feedback and the Node.js inspector controller for Run & Debug.

  const N = window.Nexus;
  const Core = N.runCore;
  const RC = N.resourceCore || null;
  const invoke = N.bridge.invoke;
  const CONFIG_KEY = 'nexus.run.config.v1';
  const SEQ_KEY = 'run';
  const MAX_RECENT_RUNS = 10;
  const listeners = new Set();

  let configs = loadConfigs();
  let activeRun = null;
  let runs = [];
  let promoting = false;
  let seq = 0;
  let debug = idleDebug();

  function loadConfigs() {
    try {
      const raw = localStorage.getItem(CONFIG_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (err) {
      return {};
    }
  }

  function persistConfigs() {
    try {
      localStorage.setItem(CONFIG_KEY, JSON.stringify(configs));
    } catch (err) {
      // Storage is full; the commands stay for this session.
    }
  }

  function projectRoot() {
    try {
      const proj = N.board && typeof N.board.activeProject === 'function' ? N.board.activeProject() : null;
      if (proj && proj.path) return proj.path;
      if (N.editor && typeof N.editor.root === 'function') return N.editor.root() || '';
    } catch (err) {
      // Fall through to an empty root.
    }
    return '';
  }

  function configKey(root) {
    return Core.pathKey(root || '');
  }

  function getConfig(root) {
    const key = configKey(root);
    return Core.normalizeConfig(key ? configs[key] : null);
  }

  function saveConfig(root, patch) {
    const key = configKey(root);
    if (!key) return Core.normalizeConfig(patch || null);
    const current = getConfig(root);
    const source = patch && typeof patch === 'object' ? patch : {};
    const next = Core.normalizeConfig(Object.assign({}, current, source));
    configs[key] = next;
    persistConfigs();
    return next;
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
        // One broken view must not stop run tracking.
      }
    }
  }

  function nextRunId() {
    seq += 1;
    return 'run' + Date.now().toString(36) + seq.toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function errText(err) {
    return err && err.message ? err.message : String(err || 'Unknown error');
  }

  function boardTask(taskId) {
    try {
      if (!N.board || typeof N.board.runTasks !== 'function' || !taskId) return null;
      return N.board.runTasks().find((task) => task.id === taskId) || null;
    } catch (err) {
      return null;
    }
  }

  function recordTaskReport(run) {
    if (!run || !run.taskId) return;
    try {
      if (N.board && typeof N.board.recordRun === 'function') {
        N.board.recordRun(run.taskId, Core.normalizeRunReport(run));
      }
    } catch (err) {
      // A closed board must not stop the run.
    }
  }

  function snapshotReport(run) {
    return Core.normalizeRunReport({
      id: run.id,
      kind: run.kind,
      command: run.command,
      cwd: run.cwd,
      taskId: run.taskId,
      taskTitle: run.taskTitle,
      status: run.status,
      exitCode: run.exitCode,
      stopped: run.stopped,
      errors: run.errors,
      output: run.output,
      serviceUrl: run.serviceUrl,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      durationMs: run.durationMs,
    });
  }

  async function openServiceUrl(url) {
    const target = Core.normalizeServiceUrl(url);
    if (!target) throw new Error('No local service address was found.');
    await invoke('browser_open_url', { url: target });
    return target;
  }

  function maybeDetectService(run) {
    if (!run || run.serviceUrl) return;
    if (!/https?:\/\//i.test(run.output)) return;
    const found = Core.detectServiceUrl(run.output);
    if (!found) return;
    run.serviceUrl = found;
    if (!run.serviceOpened) {
      run.serviceOpened = true;
      openServiceUrl(found).catch(() => {});
    }
    notify();
  }

  function sameRoot(a, b) {
    const left = Core.pathKey(a || '');
    return !!left && left === Core.pathKey(b || '');
  }

  function runCap(root) {
    try {
      if (N.resources && typeof N.resources.effectiveRunLimit === 'function') {
        const value = Number(N.resources.effectiveRunLimit(root));
        if (Number.isFinite(value) && value >= 1) return Math.floor(value);
      }
    } catch (err) {
      // Fall through to the default cap.
    }
    return 2;
  }

  function activeRunsForRoot(root) {
    return runs.filter((run) => run.status === 'running' && sameRoot(run.root || run.cwd, root));
  }

  function canLaunch(run) {
    if (!run || run.status !== 'queued') return false;
    if (activeRunsForRoot(run.root || run.cwd).length >= runCap(run.root || run.cwd)) return false;
    if (run.kind === 'debug' && runs.some((other) =>
      other.id !== run.id && other.kind === 'debug' && other.status === 'running')) return false;
    return true;
  }

  function pruneRuns() {
    const finished = runs
      .filter((run) => run.status !== 'running' && run.status !== 'queued')
      .sort((a, b) => (b.endedAt || b.createdAt || 0) - (a.endedAt || a.createdAt || 0));
    const keep = new Set(finished.slice(0, MAX_RECENT_RUNS));
    runs = runs.filter((run) =>
      run.status === 'running' || run.status === 'queued' || keep.has(run) || run === activeRun);
  }

  function appendOutput(run, chunk) {
    if (!run || !chunk) return;
    const low = !!(N.resources && typeof N.resources.isLowPower === 'function'
      && N.resources.isLowPower(run.root || run.cwd));
    let next = run.output + chunk;
    if (RC && typeof RC.limitOutput === 'function') {
      next = RC.limitOutput(next, low ? 80000 : 200000, low ? 1500 : 4000);
    } else {
      next = next.slice(-Core.MAX_OUTPUT);
    }
    run.output = next;
  }

  function failRun(run, message) {
    run.status = 'failed';
    run.error = message;
    run.errors = [{ file: '', rel: '', line: 1, column: 1, severity: 'error', message }];
    appendOutput(run, message + '\n');
    run.endedAt = Date.now();
    run.durationMs = Math.max(0, run.endedAt - (run.startedAt || run.createdAt || run.endedAt));
    if (run.kind === 'debug' && debug.runId === run.id) finishDebug();
    recordTaskReport(run);
    pruneRuns();
    notify();
    promoteQueued().catch(() => {});
  }

  async function startProcess(run) {
    if (!run || run.status !== 'queued') return;
    run.status = 'running';
    run.startedAt = Date.now();
    if (run.kind === 'debug') beginDebug(run);
    recordTaskReport(run);
    notify();
    try {
      await invoke('run_start', { id: run.id, command: run.command, cwd: run.cwd });
    } catch (err) {
      const message = errText(err);
      failRun(run, message);
      throw new Error(message);
    }
  }

  async function promoteQueued() {
    if (promoting) return;
    promoting = true;
    try {
      let progressed = true;
      while (progressed) {
        progressed = false;
        const queued = runs
          .filter((run) => run.status === 'queued')
          .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
        for (const run of queued) {
          if (!canLaunch(run)) continue;
          try {
            await startProcess(run);
          } catch (err) {
            // The failed run is finalized; later queued runs may still start.
          }
          progressed = true;
        }
      }
    } finally {
      promoting = false;
    }
  }

  async function startRun(kind, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const command = String(opts.command == null ? '' : opts.command).trim();
    const cwd = String(opts.cwd == null ? '' : opts.cwd).trim();
    if (!command) throw new Error('Enter a command to run.');
    if (!cwd) throw new Error('Choose a working folder first.');
    const id = nextRunId();
    const task = boardTask(opts.taskId);
    const run = {
      id,
      kind: ['run', 'build', 'test', 'debug'].includes(kind) ? kind : 'run',
      command,
      cwd,
      taskId: opts.taskId || '',
      taskTitle: task ? task.title : '',
      root: opts.root || projectRoot() || cwd,
      status: 'queued',
      exitCode: null,
      stopped: false,
      errors: [],
      output: '',
      serviceUrl: '',
      serviceOpened: false,
      createdAt: Date.now(),
      startedAt: 0,
      endedAt: 0,
      durationMs: 0,
      error: '',
      debugWsUrl: '',
    };
    runs.push(run);
    activeRun = run;
    pruneRuns();
    recordTaskReport(run);
    notify();
    if (canLaunch(run)) {
      await startProcess(run);
    } else {
      promoteQueued().catch(() => {});
    }
    return run;
  }

  async function stopRun(id) {
    const run = id ? runs.find((item) => item.id === id) : activeRun;
    if (!run) return false;
    if (run.status === 'queued') {
      run.status = 'stopped';
      run.stopped = true;
      run.endedAt = Date.now();
      run.durationMs = 0;
      recordTaskReport(run);
      pruneRuns();
      notify();
      promoteQueued().catch(() => {});
      return true;
    }
    if (run.status !== 'running') return false;
    try {
      await invoke('run_stop', { id: run.id });
    } catch (err) {
      // The process may have exited just before the stop arrived.
    }
    return true;
  }

  function finishRun(id, code, stopped) {
    const run = runs.find((item) => item.id === id);
    if (!run || run.status !== 'running') return;
    run.status = Core.runStatus(code, stopped);
    run.exitCode = Number.isFinite(Number(code)) ? Math.floor(Number(code)) : null;
    run.stopped = !!stopped;
    run.endedAt = Date.now();
    run.durationMs = Math.max(0, run.endedAt - (run.startedAt || run.createdAt || run.endedAt));
    run.errors = Core.parseErrors(run.output, run.cwd);
    if (!run.serviceUrl) {
      const found = Core.detectServiceUrl(run.output);
      if (found) run.serviceUrl = found;
    }
    if (run.kind === 'debug' && debug.runId === run.id) finishDebug();
    recordTaskReport(run);
    pruneRuns();
    notify();
    promoteQueued().catch(() => {});
  }

  function handleOutput(payload) {
    if (!payload || typeof payload.id !== 'string') return;
    const run = runs.find((item) => item.id === payload.id);
    if (!run) return;
    const chunk = typeof payload.data === 'string' ? payload.data : '';
    if (!chunk) return;
    appendOutput(run, chunk);
    if (run.kind === 'debug') debugOnOutput(run, chunk);
    maybeDetectService(run);
    notify();
  }

  function handleExit(payload) {
    if (!payload || typeof payload.id !== 'string') return;
    finishRun(payload.id, payload.code, payload.stopped);
  }

  // ---------------------------------------------------------------------------
  // Node.js inspector debugger
  // ---------------------------------------------------------------------------

  function idleDebug() {
    return {
      status: 'idle',
      runId: '',
      root: '',
      wsUrl: '',
      ws: null,
      error: '',
      paused: false,
      pauseReason: '',
      frames: [],
      pausedFrame: null,
      scopes: [],
      children: new Map(),
      bpList: [],
      bpIds: new Map(),
      applied: new Set(),
      scripts: new Map(),
      scriptIds: new Map(),
      pending: new Map(),
      req: 0,
    };
  }

  function beginDebug(run) {
    debug = idleDebug();
    debug.runId = run.id;
    debug.root = run.root || '';
    debug.status = 'starting';
    const cfg = getConfig(run.root || run.cwd);
    debug.bpList = Core.normalizeBreakpoints(cfg.breakpoints, run.cwd).map((bp) => ({
      file: bp.file,
      fullPath: bp.fullPath,
      line: bp.line,
      key: Core.pathKey(bp.fullPath) + ':' + bp.line,
      applied: false,
    }));
  }

  function finishDebug() {
    const ws = debug.ws;
    if (ws) {
      try {
        ws.close();
      } catch (err) {
        // Already closed.
      }
    }
    debug.ws = null;
    debug.wsUrl = '';
    debug.status = 'stopped';
    debug.paused = false;
    debug.pauseReason = '';
    debug.frames = [];
    debug.pausedFrame = null;
    debug.scopes = [];
    debug.children = new Map();
    debug.pending.clear();
    debug.scripts.clear();
    debug.scriptIds.clear();
    debug.req = 0;
  }

  function debugSend(method, params) {
    return new Promise((resolve, reject) => {
      const ws = debug.ws;
      if (!ws || ws.readyState !== 1) {
        reject(new Error('The Node debugger is not connected yet.'));
        return;
      }
      debug.req += 1;
      const id = debug.req;
      debug.pending.set(id, { resolve, reject });
      try {
        ws.send(JSON.stringify({ id, method, params: params || {} }));
      } catch (err) {
        debug.pending.delete(id);
        reject(err);
      }
    });
  }

  function connectDebug(run, wsUrl) {
    if (debug.ws || debug.wsUrl) return;
    if (typeof WebSocket !== 'function') {
      debug.status = 'error';
      debug.error = 'This window cannot open a WebSocket for Node debugging.';
      return;
    }
    debug.wsUrl = wsUrl;
    debug.status = 'connecting';
    let ws;
    try {
      ws = new WebSocket(wsUrl);
    } catch (err) {
      debug.status = 'error';
      debug.error = 'Cannot open the Node debugger connection.';
      return;
    }
    ws.onopen = () => {
      if (debug.ws !== ws) return;
      debug.status = 'running';
      notify();
      debugSend('Runtime.enable', {}).catch(() => {});
      debugSend('Debugger.enable', {}).catch(() => {});
    };
    ws.onmessage = (event) => {
      if (debug.ws !== ws) return;
      let message;
      try {
        message = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
      } catch (err) {
        return;
      }
      if (message && typeof message.id === 'number') {
        const pending = debug.pending.get(message.id);
        if (!pending) return;
        debug.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message || 'Debugger request failed'));
        else pending.resolve(message.result || {});
        return;
      }
      if (message && message.method) handleDebugEvent(message.method, message.params || {});
    };
    ws.onerror = () => {
      if (debug.ws !== ws) return;
      debug.error = 'Cannot connect to the Node debugger.';
    };
    ws.onclose = () => {
      if (debug.ws !== ws) return;
      debug.ws = null;
      if (debug.status !== 'stopped' && debug.status !== 'idle') {
        debug.status = 'error';
        debug.paused = false;
        debug.frames = [];
        debug.scopes = [];
        if (!debug.error) debug.error = 'The debugger connection closed.';
        notify();
      }
    };
    debug.ws = ws;
  }

  function debugOnOutput(run, chunk) {
    if (!debug || debug.runId !== run.id) return;
    if (debug.ws || debug.wsUrl) return;
    const combined = run.output || chunk;
    const wsUrl = Core.parseDebuggerWs(combined);
    if (wsUrl) connectDebug(run, wsUrl);
  }

  function handleDebugEvent(method, params) {
    if (method === 'Debugger.scriptParsed') {
      const scriptId = String(params.scriptId || '');
      const url = typeof params.url === 'string' ? params.url : '';
      if (!scriptId || !/^file:\/\//i.test(url)) return;
      const file = Core.uriToPath(url);
      const key = Core.pathKey(file);
      debug.scripts.set(scriptId, { url, file, key });
      if (!debug.scriptIds.has(key)) debug.scriptIds.set(key, []);
      debug.scriptIds.get(key).push(scriptId);
      for (const bp of debug.bpList) {
        if (Core.pathKey(bp.fullPath) !== key) continue;
        applyBreakpoint(bp, scriptId);
      }
      return;
    }
    if (method === 'Debugger.paused') {
      debug.status = 'paused';
      debug.paused = true;
      debug.pauseReason = String(params.reason || '');
      debug.frames = (Array.isArray(params.callFrames) ? params.callFrames : [])
        .slice(0, 14)
        .map((frame) => Core.normalizePausedFrame(frame))
        .filter(Boolean);
      debug.pausedFrame = debug.frames[0] || null;
      debug.scopes = [];
      debug.children = new Map();
      notify();
      loadScopes(debug.pausedFrame);
      return;
    }
    if (method === 'Debugger.resumed') {
      debug.status = 'running';
      debug.paused = false;
      debug.pauseReason = '';
      debug.frames = [];
      debug.pausedFrame = null;
      debug.scopes = [];
      debug.children = new Map();
      notify();
    }
  }

  function applyBreakpoint(bp, scriptId) {
    if (!bp || !scriptId) return;
    const marker = bp.key + '|' + scriptId;
    if (debug.applied.has(marker)) return;
    debug.applied.add(marker);
    debugSend('Debugger.setBreakpoint', {
      location: { scriptId, lineNumber: Math.max(0, bp.line - 1), columnNumber: 0 },
    }).then((res) => {
      const id = res && res.breakpointId ? String(res.breakpointId) : '';
      if (id) {
        debug.bpIds.set(bp.key, id);
        bp.applied = true;
        notify();
      }
    }).catch(() => {
      debug.applied.delete(marker);
    });
  }

  function loadScopes(frame) {
    if (!frame || !debug.ws) return;
    const scopes = [];
    if (frame.thisObject && frame.thisObject.objectId) {
      scopes.push({ name: 'This', type: 'local', objectId: frame.thisObject.objectId, variables: [], loading: true });
    }
    for (const scope of frame.scopeChain) {
      if (!Core.shouldShowScope(scope)) continue;
      scopes.push({
        name: Core.scopeLabel(scope.type),
        type: scope.type,
        objectId: scope.object.objectId,
        variables: [],
        loading: true,
      });
    }
    debug.scopes = scopes;
    notify();
    for (const scope of scopes) {
      const objectId = scope.objectId;
      debugSend('Runtime.getProperties', { objectId, ownProperties: true }).then((res) => {
        const target = debug.scopes.find((item) => item.objectId === objectId);
        if (!target) return;
        target.variables = Core.normalizeProperties(res);
        target.loading = false;
        notify();
      }).catch(() => {
        const target = debug.scopes.find((item) => item.objectId === objectId);
        if (target) {
          target.loading = false;
          target.error = 'Cannot read variables';
          notify();
        }
      });
    }
  }

  function debugChildren(objectId) {
    if (!objectId) return null;
    return debug.children.get(objectId) || null;
  }

  function debugExpand(objectId) {
    if (!objectId || debug.children.has(objectId)) return;
    debug.children.set(objectId, { loading: true, props: [], error: '' });
    notify();
    debugSend('Runtime.getProperties', { objectId, ownProperties: true }).then((res) => {
      debug.children.set(objectId, { loading: false, props: Core.normalizeProperties(res), error: '' });
      notify();
    }).catch((err) => {
      debug.children.set(objectId, { loading: false, props: [], error: errText(err) });
      notify();
    });
  }

  function debugStep(method) {
    if (!debug.ws || debug.ws.readyState !== 1) throw new Error('The debugger is not connected.');
    debugSend(method, {}).catch((err) => {
      debug.error = errText(err);
      notify();
    });
    if (method !== 'Debugger.pause') {
      debug.status = 'running';
      debug.paused = false;
      debug.pausedFrame = null;
      debug.frames = [];
      debug.scopes = [];
      debug.children = new Map();
    }
    notify();
  }

  function debugResume() {
    debugStep('Debugger.resume');
  }

  function debugStepOver() {
    debugStep('Debugger.stepOver');
  }

  function debugStepInto() {
    debugStep('Debugger.stepInto');
  }

  function debugStepOut() {
    debugStep('Debugger.stepOut');
  }

  function debugPause() {
    debugStep('Debugger.pause');
  }

  function getDebug() {
    const dbg = debug;
    return {
      status: dbg.status,
      runId: dbg.runId,
      root: dbg.root,
      wsUrl: dbg.wsUrl,
      error: dbg.error,
      paused: dbg.paused,
      pauseReason: dbg.pauseReason,
      frames: dbg.frames.map((frame) => ({
        functionName: frame.functionName,
        file: frame.file,
        line: frame.line,
        column: frame.column,
      })),
      pausedFrame: dbg.pausedFrame ? {
        functionName: dbg.pausedFrame.functionName,
        file: dbg.pausedFrame.file,
        line: dbg.pausedFrame.line,
        column: dbg.pausedFrame.column,
      } : null,
      scopes: dbg.scopes.map((scope) => ({
        name: scope.name,
        type: scope.type,
        objectId: scope.objectId,
        loading: !!scope.loading,
        error: scope.error || '',
        variables: scope.variables.map((item) => ({
          name: item.name,
          value: item.value,
          type: item.type,
          objectId: item.objectId,
          expandable: item.expandable,
        })),
      })),
      breakpoints: dbg.bpList.map((bp) => ({
        file: bp.file,
        line: bp.line,
        key: bp.key,
        applied: !!bp.applied,
      })),
    };
  }

  function activeDebugRun() {
    if (!debug.runId) return null;
    return runs.find((run) => run.id === debug.runId && run.kind === 'debug') || null;
  }

  function breakpointCwd(root) {
    const run = activeDebugRun();
    if (run && run.cwd) return run.cwd;
    const cfg = getConfig(root);
    return cfg.cwd || root;
  }

  function breakpointsFor(root) {
    const cfg = getConfig(root);
    const cwd = breakpointCwd(root);
    return cfg.breakpoints.map((bp) => {
      const fullPath = Core.resolvePath(bp.file, cwd);
      const key = Core.pathKey(fullPath) + ':' + bp.line;
      const active = debug.bpList.find((item) => item.key === key);
      return { file: bp.file, fullPath, line: bp.line, key, applied: !!(active && active.applied) };
    });
  }

  function addBreakpoint(root, file, line) {
    const next = saveConfig(root, {
      breakpoints: getConfig(root).breakpoints.concat([{ file, line }]),
    });
    const dbgRun = activeDebugRun();
    if (debug.status !== 'idle' && debug.status !== 'stopped' && dbgRun && dbgRun.status === 'running'
      && configKey(root) === configKey(debug.root)) {
      const resolved = Core.normalizeBreakpoints([{ file, line }], dbgRun.cwd)[0];
      if (resolved) {
        const bp = {
          file: resolved.file,
          fullPath: resolved.fullPath,
          line: resolved.line,
          key: Core.pathKey(resolved.fullPath) + ':' + resolved.line,
          applied: false,
        };
        if (!debug.bpList.some((item) => item.key === bp.key)) debug.bpList.push(bp);
        const scriptIds = debug.scriptIds.get(Core.pathKey(bp.fullPath)) || [];
        for (const scriptId of scriptIds) applyBreakpoint(bp, scriptId);
      }
    }
    notify();
    return next.breakpoints;
  }

  function removeBreakpoint(root, file, line) {
    const current = getConfig(root).breakpoints;
    const cwd = breakpointCwd(root);
    const full = Core.resolvePath(file, cwd);
    const key = Core.pathKey(full) + ':' + wholeLine(line);
    const kept = current.filter((bp) => {
      const resolved = Core.resolvePath(bp.file, cwd);
      return Core.pathKey(resolved) + ':' + bp.line !== key;
    });
    saveConfig(root, { breakpoints: kept });
    if (debug.bpList.length) {
      const target = debug.bpList.find((bp) => bp.key === key);
      if (target) {
        const breakpointId = debug.bpIds.get(target.key);
        if (breakpointId && debug.ws && debug.ws.readyState === 1) {
          debugSend('Debugger.removeBreakpoint', { breakpointId }).catch(() => {});
        }
        debug.bpList = debug.bpList.filter((bp) => bp.key !== key);
        debug.bpIds.delete(target.key);
      }
    }
    notify();
    return kept;
  }

  function wholeLine(value) {
    const n = Math.floor(Number(value) || 0);
    return n >= 1 ? n : 1;
  }

  // ---------------------------------------------------------------------------
  // Error feedback to an agent
  // ---------------------------------------------------------------------------

  function errorTargets(taskId) {
    const targets = [];
    const tasks = N.board && typeof N.board.runTasks === 'function' ? N.board.runTasks() : [];
    const task = taskId ? tasks.find((item) => item.id === taskId) : null;
    if (task && task.active) {
      targets.push({
        id: 'board:' + task.id,
        kind: 'board',
        key: task.id,
        label: (task.assigneeName || 'Task agent') + ' — ' + task.title,
      });
    }
    const sessions = N.store && Array.isArray(N.store.sessions) ? N.store.sessions : [];
    for (const session of sessions) {
      if (!session || session.exited || session.owner) continue;
      targets.push({
        id: 'session:' + session.id,
        kind: 'session',
        key: session.id,
        label: session.name || 'Agent',
      });
    }
    return targets;
  }

  async function sendErrorToAgent(error, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const prompt = Core.buildErrorPrompt(error, {
      kind: opts.kind,
      command: opts.command,
      taskTitle: opts.taskTitle,
    });
    let targetId = typeof opts.target === 'string' ? opts.target : '';
    if (!targetId) {
      const targets = errorTargets(opts.taskId);
      targetId = targets.length ? targets[0].id : '';
    }
    if (!targetId) {
      throw new Error('No running agent is available. Start the task agent or open an agent session first.');
    }
    if (targetId.startsWith('board:')) {
      const taskId = targetId.slice(6);
      if (!N.board || typeof N.board.sendTaskFeedback !== 'function') {
        throw new Error('The task agent is not available.');
      }
      const to = await N.board.sendTaskFeedback(taskId, prompt);
      return { to, prompt };
    }
    if (targetId.startsWith('session:')) {
      const sessionId = targetId.slice(8);
      const session = N.sessions && typeof N.sessions.find === 'function' ? N.sessions.find(sessionId) : null;
      if (!session || session.exited) throw new Error('The agent is no longer running.');
      if (!N.sessions || typeof N.sessions.send !== 'function' || !N.sessions.send(session, prompt)) {
        throw new Error('The agent did not accept the message.');
      }
      return { to: session.name || 'agent', prompt };
    }
    throw new Error('Choose an agent for the error feedback.');
  }

  function reportForTask(taskId) {
    if (!taskId) return null;
    if (activeRun && activeRun.taskId === taskId) return snapshotReport(activeRun);
    const matching = runs
      .filter((run) => run.taskId === taskId)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0];
    if (matching) return snapshotReport(matching);
    try {
      if (N.board && typeof N.board.lastRunFor === 'function') return N.board.lastRunFor(taskId);
    } catch (err) {
      // No saved report.
    }
    return null;
  }

  function selectRun(id) {
    const run = runs.find((item) => item.id === id);
    if (!run) return false;
    activeRun = run;
    notify();
    return true;
  }

  function activity() {
    return runs
      .slice()
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      .slice(0, 20)
      .map((run) => ({
        id: run.id,
        kind: run.kind,
        status: run.status,
        command: run.command,
        cwd: run.cwd,
        root: run.root || run.cwd,
        taskId: run.taskId || '',
        taskTitle: run.taskTitle || '',
        createdAt: run.createdAt || 0,
        startedAt: run.startedAt || 0,
        endedAt: run.endedAt || 0,
        exitCode: run.exitCode,
        error: run.error || '',
      }));
  }

  function usageInfo(id) {
    const run = runs.find((item) => item.id === id);
    if (!run) return null;
    return { root: run.root || run.cwd, cwd: run.cwd, status: run.status };
  }

  function resourcesChanged() {
    promoteQueued().catch(() => {});
    notify();
  }

  function openReport(taskId) {
    if (N.view && typeof N.view.setView === 'function') N.view.setView('run');
    if (N.runner && typeof N.runner.showTaskReport === 'function') N.runner.showTaskReport(taskId);
  }

  N.bridge.listen('run:output', handleOutput);
  N.bridge.listen('run:exit', handleExit);

  N.runs = {
    subscribe,
    projectRoot,
    getConfig,
    saveConfig,
    startRun,
    stopRun,
    active: () => (activeRun ? snapshotReport(activeRun) : null),
    activeErrors: () => (activeRun ? activeRun.errors.slice() : []),
    activeOutput: () => (activeRun ? activeRun.output : ''),
    selectRun,
    activity,
    usageInfo,
    resourcesChanged,
    errorTargets,
    sendErrorToAgent,
    reportForTask,
    openReport,
    openServiceUrl,
    breakpointsFor,
    addBreakpoint,
    removeBreakpoint,
    debug: {
      state: getDebug,
      children: debugChildren,
      expand: debugExpand,
      resume: debugResume,
      stepOver: debugStepOver,
      stepInto: debugStepInto,
      stepOut: debugStepOut,
      pause: debugPause,
    },
  };
})();
