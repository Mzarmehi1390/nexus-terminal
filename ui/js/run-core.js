(() => {
  'use strict';

  // Pure helpers for project runs, error parsing, local service detection,
  // task run reports and the Node.js inspector protocol used by the debugger.
  // No DOM, WebSocket or bridge access here so every rule can be tested.

  const N = window.Nexus;
  const MAX_ERRORS = 200;
  const MAX_OUTPUT = 300000;
  const MAX_REPORT_OUTPUT = 5000;
  const MAX_ERROR_MESSAGE = 500;

  const ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x9b[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)|\x1b[()][0-9A-Za-z]|\x1b[@-Z\\-_]/g;

  function text(value, max = 4000) {
    return typeof value === 'string' ? value.slice(0, max) : '';
  }

  function whole(value, fallback = 0) {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
  }

  function stripAnsi(value) {
    return String(value == null ? '' : value).replace(ANSI_RE, '');
  }

  function baseName(path) {
    const raw = String(path == null ? '' : path);
    const parts = raw.split(/[\\/]+/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : raw;
  }

  function pathKey(path) {
    const raw = String(path == null ? '' : path);
    const normalized = raw.replace(/\\/g, '/').replace(/\/+$/, '');
    const windows = /^[A-Za-z]:\//.test(normalized) || /^\/\//.test(normalized) || raw.includes('\\');
    return windows ? normalized.toLowerCase() : normalized;
  }

  function samePath(a, b) {
    const left = pathKey(a);
    return !!left && left === pathKey(b);
  }

  function isAbsolutePath(path) {
    const value = String(path == null ? '' : path);
    return /^[A-Za-z]:[\\/]/.test(value) || /^\\\\/.test(value) || value.startsWith('/');
  }

  function joinPath(root, rel) {
    const base = String(root == null ? '' : root).replace(/[\\/]+$/, '');
    const tail = String(rel == null ? '' : rel).replace(/^[\\/]+/, '');
    if (!base) return tail;
    if (!tail) return base;
    const useBackslash = base.includes('\\');
    return base + (useBackslash ? '\\' : '/') + (useBackslash ? tail.replace(/\//g, '\\') : tail.replace(/\\/g, '/'));
  }

  function relTo(root, path) {
    const r = String(root == null ? '' : root).replace(/\\/g, '/').replace(/\/+$/, '');
    const p = String(path == null ? '' : path).replace(/\\/g, '/');
    if (!r) return p;
    const rl = r.toLowerCase();
    const pl = p.toLowerCase();
    if (pl === rl) return baseName(p);
    if (pl.startsWith(rl + '/')) return p.slice(r.length + 1);
    return p;
  }

  function resolvePath(file, root) {
    const raw = String(file == null ? '' : file).trim().replace(/^["'(]+|["')]+$/g, '');
    if (!raw) return '';
    const unix = uriToPath(raw);
    if (isAbsolutePath(unix)) return unix;
    return joinPath(root || '', unix);
  }

  function uriToPath(uri) {
    const value = String(uri == null ? '' : uri).trim();
    if (!/^file:\/\//i.test(value)) return value;
    let rest = value.slice(7);
    const cut = rest.search(/[?#]/);
    if (cut >= 0) rest = rest.slice(0, cut);
    try {
      rest = decodeURIComponent(rest);
    } catch (err) {
      // Leave malformed escapes as they came in.
    }
    if (/^\/[A-Za-z]:[\\/]/.test(rest)) rest = rest.slice(1);
    else if (!rest.startsWith('/')) rest = '//' + rest;
    return rest;
  }

  function pathToFileUrl(path) {
    let value = String(path == null ? '' : path).replace(/\\/g, '/');
    if (!value) return '';
    if (!value.startsWith('/')) value = '/' + value;
    return 'file://' + encodeURI(value).replace(/#/g, '%23').replace(/\?/g, '%3F');
  }

  function looksLikeSourceFile(value) {
    const candidate = String(value == null ? '' : value).trim();
    if (!candidate || candidate.length > 400) return false;
    if (/^https?:\/\//i.test(candidate)) return false;
    if (/^node:/i.test(candidate)) return false;
    if (candidate.startsWith('internal/') || candidate.includes('/internal/')) return false;
    if (/^\d+$/.test(candidate)) return false;
    return /[\\/]/.test(candidate) || /\.[A-Za-z][A-Za-z0-9]{0,11}$/.test(candidate);
  }

  function hasForeignScheme(value) {
    const raw = String(value == null ? '' : value);
    if (/^[A-Za-z]:[\\/]/.test(raw)) return false;
    return /^(?:https?|ftp|file|node|chrome|webpack|data):/i.test(raw);
  }

  function makeError(file, line, column, severity, message, cwd) {
    const clean = String(file == null ? '' : file).trim().replace(/^["'(]+|["')]+$/g, '');
    if (!looksLikeSourceFile(clean)) return null;
    const fromUri = uriToPath(clean);
    const full = isAbsolutePath(fromUri) ? fromUri : joinPath(cwd || '', fromUri);
    const lineNo = Math.max(1, whole(line, 1) || 1);
    const colNo = Math.max(1, whole(column, 1) || 1);
    const sev = severity === 'warning' ? 'warning' : 'error';
    const msg = text(String(message == null ? '' : message).trim(), MAX_ERROR_MESSAGE) || 'Build error';
    return {
      file: full,
      rel: cwd ? relTo(cwd, full) : baseName(full),
      line: lineNo,
      column: colNo,
      severity: sev,
      message: msg,
    };
  }

  function splitSeverity(rest) {
    let value = String(rest == null ? '' : rest).trim();
    let severity = 'error';
    let m = value.match(/^-?\s*(error|warning|fatal|fail(?:ed)?)\b[:\s-]*/i);
    if (m) {
      const word = m[1].toLowerCase();
      severity = word === 'warning' ? 'warning' : 'error';
      value = value.slice(m[0].length).trim();
    }
    value = value.replace(/^(?:TS\d+|E\d+)\s*[:\-]\s*/i, '').trim();
    return { severity, message: value };
  }

  // Extracts file and line locations from compiler, test runner, linter and
  // runtime output: Rust/cargo arrows, TypeScript, GCC/Clang, Go, ESLint,
  // Python tracebacks and Node stack traces. Relative paths resolve against cwd.
  function parseErrors(output, cwd) {
    const lines = stripAnsi(output).split(/\r?\n/);
    const out = [];
    const seen = new Set();
    const add = (error) => {
      if (!error || out.length >= MAX_ERRORS) return;
      const key = pathKey(error.file) + '|' + error.line + '|' + error.column + '|' + error.severity + '|' + error.message;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(error);
    };
    let pendingHeader = null;
    let pendingPython = null;
    let lastErrorLine = '';

    for (const rawLine of lines) {
      if (out.length >= MAX_ERRORS) break;
      const trimmed = rawLine.trim();
      if (!trimmed) {
        pendingPython = null;
        continue;
      }

      // Rust / cargo: "error[E0308]: message" then "--> src/main.rs:12:5".
      let m = trimmed.match(/^(error|warning)(?:\[[^\]]+\])?:\s*(.+)$/);
      if (m) {
        pendingHeader = {
          severity: m[1] === 'warning' ? 'warning' : 'error',
          message: m[2].trim(),
        };
        lastErrorLine = trimmed.slice(0, MAX_ERROR_MESSAGE);
        continue;
      }
      m = trimmed.match(/^-->\s+(.+?):(\d+)(?::(\d+))?\s*$/);
      if (m) {
        const header = pendingHeader || { severity: 'error', message: lastErrorLine || 'Compiler error' };
        add(makeError(m[1], m[2], m[3], header.severity, header.message, cwd));
        pendingHeader = null;
        continue;
      }

      // TypeScript: "src/app.ts(12,5): error TS2322: message".
      m = trimmed.match(/^(.+?)\((\d+),(\d+)\):\s*(.+)$/);
      if (m && looksLikeSourceFile(m[1])) {
        const sev = splitSeverity(m[4]);
        add(makeError(m[1], m[2], m[3], sev.severity, sev.message, cwd));
        pendingHeader = null;
        continue;
      }

      // TypeScript pretty form: "src/app.ts:9:3 - error TS2304: message".
      m = trimmed.match(/^(.+?):(\d+):(\d+)\s+-\s+(.+)$/);
      if (m && looksLikeSourceFile(m[1]) && !hasForeignScheme(m[1])) {
        const sev = splitSeverity(m[4]);
        add(makeError(m[1], m[2], m[3], sev.severity, sev.message, cwd));
        pendingHeader = null;
        continue;
      }

      // Python traceback frame: File "path", line 12, in function.
      m = trimmed.match(/^File\s+"([^"]+)",\s+line\s+(\d+)(?:,\s+in\s+.+)?$/);
      if (m) {
        pendingPython = { file: m[1], line: m[2] };
        continue;
      }
      m = trimmed.match(/^([A-Za-z_][A-Za-z0-9_.]*(?:Error|Exception|Warning))(?:\s*:[^\n]*)?$/);
      if (m && pendingPython) {
        add(makeError(pendingPython.file, pendingPython.line, 1, 'error', trimmed, cwd));
        pendingPython = null;
        lastErrorLine = trimmed.slice(0, MAX_ERROR_MESSAGE);
        continue;
      }

      // Node stack frame: "at fn (C:\app\index.js:12:5)" or "at C:\app\index.js:12:5".
      m = trimmed.match(/^at\s+(?:.*?\s+\()?(.+?):(\d+):(\d+)\)?$/);
      if (m && looksLikeSourceFile(m[1]) && !/node_modules/i.test(m[1])) {
        add(makeError(m[1], m[2], m[3], 'error', lastErrorLine || 'Runtime error', cwd));
        continue;
      }
      // Other stack frames (Node internals, anonymous frames) are not errors.
      if (/^at\s+/.test(trimmed)) continue;

      // file:line:column: [severity] message  (GCC, Go, ESLint, tsc pretty).
      m = trimmed.match(/^(.+?):(\d+):(\d+):\s*(.*)$/);
      if (m && looksLikeSourceFile(m[1]) && !hasForeignScheme(m[1])) {
        const file = m[1];
        const rest = m[4];
        if (!rest && !/\.\w+$/.test(file)) continue;
        const sev = splitSeverity(rest);
        add(makeError(file, m[2], m[3], sev.severity, sev.message || 'Error', cwd));
        pendingHeader = null;
        continue;
      }

      // file:line: message (two-field form used by several test tools).
      m = trimmed.match(/^(.+?):(\d+):\s*(.*)$/);
      if (m && looksLikeSourceFile(m[1]) && !hasForeignScheme(m[1])) {
        const rest = m[3];
        if (!rest) continue;
        if (!/^error|^warning|^fatal/i.test(rest) && !/[\\/]/.test(m[1]) && !/\.[A-Za-z]/.test(m[1])) continue;
        const sev = splitSeverity(rest);
        add(makeError(m[1], m[2], 1, sev.severity, sev.message || 'Error', cwd));
        pendingHeader = null;
        continue;
      }

      // Error message header used by Node and test runners.
      if (/^(?:Uncaught\s+)?(?:[A-Za-z_][A-Za-z0-9_.]*)?(?:Error|Exception)(?:\s*\[[^\]]+\])?:/.test(trimmed)
        || /^AssertionError\b/.test(trimmed)) {
        lastErrorLine = trimmed.slice(0, MAX_ERROR_MESSAGE);
        pendingPython = null;
      }
    }
    return out;
  }

  function normalizeServiceUrl(raw) {
    let url = String(raw == null ? '' : raw).trim();
    if (!url) return '';
    url = url.replace(/[),.;\]]+$/, '');
    url = url
      .replace(/^(https?):\/\/0\.0\.0\.0/i, '$1://localhost')
      .replace(/^(https?):\/\/\[::1\]/i, '$1://localhost')
      .replace(/^http:\/\/localhost/i, 'http://localhost');
    if (!/^https?:\/\//i.test(url)) return '';
    if (!/^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:[\/?#]|$)/i.test(url)) return '';
    return url.replace(/\/+$/, '') || url;
  }

  // Finds the first local service address printed by a dev server.
  function detectServiceUrl(output) {
    const plain = stripAnsi(output);
    const re = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(?:\/[^\s"'<>]*)?/gi;
    let match;
    let count = 0;
    while ((match = re.exec(plain)) && count < 12) {
      count += 1;
      const url = normalizeServiceUrl(match[0]);
      if (url) return url;
    }
    return '';
  }

  function parseDebuggerWs(output) {
    const plain = stripAnsi(output);
    const match = plain.match(/Debugger listening on (ws:\/\/[^\s]+)/i);
    return match ? match[1].replace(/[),.;]+$/, '') : '';
  }

  function parsePackageJson(source) {
    try {
      const data = JSON.parse(String(source == null ? '' : source));
      return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
    } catch (err) {
      return null;
    }
  }

  function isNodeProject(options) {
    const o = options && typeof options === 'object' ? options : {};
    if (o.packageJson && typeof o.packageJson === 'object') return true;
    const files = Array.isArray(o.files) ? o.files : [];
    return files.some((file) => typeof file === 'string' && /\.(?:js|mjs|cjs|jsx)$/i.test(file));
  }

  function detectCommands(options) {
    const o = options && typeof options === 'object' ? options : {};
    const result = { run: '', build: '', test: '', debugEntry: '', projectType: '' };
    const pkg = o.packageJson && typeof o.packageJson === 'object' ? o.packageJson : null;
    if (pkg) {
      const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
      if (scripts.dev) result.run = 'npm run dev';
      else if (scripts.start) result.run = 'npm start';
      else if (scripts.serve) result.run = 'npm run serve';
      if (scripts.build) result.build = 'npm run build';
      if (scripts.test && !/no test specified/i.test(String(scripts.test))) result.test = 'npm test';
      if (typeof pkg.main === 'string' && pkg.main.trim()) result.debugEntry = pkg.main.trim();
      result.projectType = 'node';
    }
    if (o.hasCargo) {
      if (!result.run) result.run = 'cargo run';
      if (!result.build) result.build = 'cargo build';
      if (!result.test) result.test = 'cargo test';
      if (!result.projectType) result.projectType = 'rust';
    }
    if (!result.debugEntry && Array.isArray(o.files)) {
      const entry = ['src/index.js', 'index.js', 'src/main.js', 'main.js', 'server.js', 'app.js']
        .find((name) => o.files.includes(name));
      if (entry) result.debugEntry = entry;
    }
    return result;
  }

  function normalizeBreakpoints(list, root) {
    const base = String(root == null ? '' : root);
    const out = [];
    const seen = new Set();
    for (const item of Array.isArray(list) ? list : []) {
      if (!item || typeof item !== 'object') continue;
      const rawFile = text(item.file != null ? item.file : item.path, 500).trim();
      const line = whole(item.line, 0);
      if (!rawFile || line < 1) continue;
      const full = resolvePath(rawFile, base);
      const key = pathKey(full) + ':' + line;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ file: rawFile, fullPath: full, line });
      if (out.length >= 60) break;
    }
    return out;
  }

  function formatRemoteValue(remote) {
    if (!remote || typeof remote !== 'object') return '';
    if (remote.type === 'undefined') return 'undefined';
    if (remote.subtype === 'null') return 'null';
    if (typeof remote.unserializableValue === 'string') return remote.unserializableValue;
    if (remote.type === 'string') return '"' + text(String(remote.value == null ? '' : remote.value), 400) + '"';
    if (remote.type === 'number' || remote.type === 'boolean') return String(remote.value);
    if (typeof remote.description === 'string' && remote.description) {
      return text(remote.description.split('\n')[0], 300);
    }
    if (remote.value != null) return text(String(remote.value), 300);
    return remote.type || 'value';
  }

  function remoteIsExpandable(remote) {
    return !!(remote && remote.objectId && (remote.type === 'object' || remote.type === 'function'));
  }

  function normalizeProperties(result) {
    const out = [];
    const list = result && Array.isArray(result.result) ? result.result : [];
    for (const prop of list) {
      if (!prop || typeof prop.name !== 'string') continue;
      if (prop.name === '__proto__') continue;
      const value = prop.value || (prop.get ? { type: 'accessor', description: '[Getter]' } : { type: 'undefined' });
      out.push({
        name: prop.name,
        value: formatRemoteValue(value),
        type: value.type || '',
        objectId: value.objectId || '',
        expandable: remoteIsExpandable(value),
      });
      if (out.length >= 200) break;
    }
    return out;
  }

  function normalizePausedFrame(frame) {
    if (!frame || typeof frame !== 'object') return null;
    const location = frame.location && typeof frame.location === 'object' ? frame.location : {};
    const url = typeof frame.url === 'string' ? frame.url : '';
    const file = uriToPath(url);
    return {
      functionName: text(frame.functionName, 160) || '(anonymous)',
      url,
      file,
      line: Math.max(1, whole(location.lineNumber, 0) + 1),
      column: Math.max(1, whole(location.columnNumber, 0) + 1),
      scriptId: String(location.scriptId || ''),
      scopeChain: Array.isArray(frame.scopeChain) ? frame.scopeChain : [],
      thisObject: frame.this || null,
    };
  }

  function scopeLabel(type) {
    const labels = {
      local: 'Local',
      closure: 'Closure',
      block: 'Block',
      script: 'Script',
      module: 'Module',
      global: 'Global',
      eval: 'Eval',
      with: 'With',
      catch: 'Catch',
    };
    return labels[type] || type || 'Scope';
  }

  function shouldShowScope(scope) {
    return !!(scope && scope.type && scope.type !== 'global' && scope.object && scope.object.objectId);
  }

  function quoteArg(value) {
    const raw = String(value == null ? '' : value);
    if (!raw) return '""';
    return /\s/.test(raw) ? '"' + raw.replace(/"/g, '\\"') + '"' : raw;
  }

  function buildNodeDebugCommand(nodePath, entry, port) {
    const program = quoteArg(nodePath || 'node');
    const script = quoteArg(entry);
    return program + ' --inspect-brk=127.0.0.1:' + (whole(port, 9229) || 9229) + ' ' + script;
  }

  function buildErrorPrompt(error, context) {
    const ctx = context && typeof context === 'object' ? context : {};
    const err = error && typeof error === 'object' ? error : {};
    const kindLabel = ctx.kind === 'test' ? 'test run'
      : ctx.kind === 'build' ? 'build'
        : ctx.kind === 'debug' ? 'debug run' : 'run';
    const parts = [];
    parts.push('Fix this error from the project ' + kindLabel + ':');
    if (ctx.command) parts.push('Command: ' + text(ctx.command, 500));
    if (err.file || err.rel) {
      let loc = err.rel || err.file;
      if (err.line) loc += ':' + err.line;
      if (err.column) loc += ':' + err.column;
      parts.push('Location: ' + loc);
    }
    parts.push('Error: ' + (text(err.message, 800).trim() || 'Unknown error'));
    parts.push('Please fix the cause of this error, keep the change focused, and report what you changed.');
    return parts.join('\n').slice(0, 3000);
  }

  function runStatus(exitCode, stopped) {
    if (stopped) return 'stopped';
    return Number(exitCode) === 0 ? 'passed' : 'failed';
  }

  function runStatusLabel(status) {
    if (status === 'passed') return 'Passed';
    if (status === 'failed') return 'Failed';
    if (status === 'stopped') return 'Stopped';
    if (status === 'running') return 'Running';
    if (status === 'queued') return 'Queued';
    return 'Not run';
  }

  function runKindLabel(kind) {
    if (kind === 'build') return 'Build';
    if (kind === 'test') return 'Test';
    if (kind === 'debug') return 'Debug';
    return 'Run';
  }

  function normalizeRunReport(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const kind = ['run', 'build', 'test', 'debug'].includes(raw.kind) ? raw.kind : 'run';
    const status = ['passed', 'failed', 'stopped', 'running', 'queued'].includes(raw.status) ? raw.status : 'stopped';
    const errors = [];
    for (const item of Array.isArray(raw.errors) ? raw.errors : []) {
      if (!item || typeof item !== 'object') continue;
      const message = text(item.message, MAX_ERROR_MESSAGE).trim();
      if (!message) continue;
      errors.push({
        file: text(item.file, 1000),
        rel: text(item.rel, 260) || text(item.file, 260),
        line: Math.max(1, whole(item.line, 1) || 1),
        column: Math.max(1, whole(item.column, 1) || 1),
        severity: item.severity === 'warning' ? 'warning' : 'error',
        message,
      });
      if (errors.length >= 30) break;
    }
    return {
      id: text(raw.id, 64),
      kind,
      command: text(raw.command, 500),
      cwd: text(raw.cwd, 1000),
      taskId: text(raw.taskId, 80),
      taskTitle: text(raw.taskTitle, 160),
      status,
      exitCode: Number.isFinite(Number(raw.exitCode)) ? Math.floor(Number(raw.exitCode)) : null,
      stopped: !!raw.stopped,
      errors,
      output: text(raw.output, MAX_REPORT_OUTPUT),
      serviceUrl: text(raw.serviceUrl, 500),
      startedAt: whole(raw.startedAt, 0),
      endedAt: whole(raw.endedAt, 0),
      durationMs: whole(raw.durationMs, 0),
    };
  }

  function normalizeConfig(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    return {
      run: text(source.run, 2000).trim(),
      build: text(source.build, 2000).trim(),
      test: text(source.test, 2000).trim(),
      cwd: text(source.cwd, 1000).trim(),
      debugEntry: text(source.debugEntry, 500).trim(),
      serviceUrl: normalizeServiceUrl(source.serviceUrl) || text(source.serviceUrl, 500).trim(),
      breakpoints: normalizeBreakpoints(source.breakpoints, '').map((item) => ({ file: item.file, line: item.line })),
      taskId: text(source.taskId, 80),
    };
  }

  N.runCore = {
    MAX_ERRORS,
    MAX_OUTPUT,
    MAX_REPORT_OUTPUT,
    stripAnsi,
    baseName,
    pathKey,
    samePath,
    isAbsolutePath,
    joinPath,
    relTo,
    resolvePath,
    uriToPath,
    pathToFileUrl,
    looksLikeSourceFile,
    parseErrors,
    normalizeServiceUrl,
    detectServiceUrl,
    parseDebuggerWs,
    parsePackageJson,
    isNodeProject,
    detectCommands,
    normalizeBreakpoints,
    formatRemoteValue,
    remoteIsExpandable,
    normalizeProperties,
    normalizePausedFrame,
    scopeLabel,
    shouldShowScope,
    quoteArg,
    buildNodeDebugCommand,
    buildErrorPrompt,
    runStatus,
    runStatusLabel,
    runKindLabel,
    normalizeRunReport,
    normalizeConfig,
  };
})();
