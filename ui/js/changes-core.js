(() => {
  'use strict';

  // Pure helpers for live agent change tracking: normalizing watcher batches,
  // attributing a change to an exclusive agent worktree, a manual editor save
  // or an unknown origin, linking changed files to tasks and building line
  // feedback prompts. No DOM or storage access here so rules can be tested.

  const N = window.Nexus;
  const MAX_CHANGED_TEXT = 512 * 1024;
  const MAX_FEEDBACK = 2000;
  const MANUAL_WINDOW_MS = 12000;

  function text(value, max = MAX_CHANGED_TEXT) {
    return typeof value === 'string' ? value.slice(0, max) : '';
  }

  function whole(value, fallback = 0) {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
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
    return baseName(p);
  }

  function normalizeChange(raw, fallback) {
    if (!raw || typeof raw !== 'object') return null;
    const base = fallback && typeof fallback === 'object' ? fallback : {};
    const root = text(raw.root != null ? raw.root : base.root, 1000).trim();
    const relRaw = text(raw.rel, 400).trim();
    const pathRaw = text(raw.path, 1200).trim();
    const rel = relRaw || (root && pathRaw ? relTo(root, pathRaw) : baseName(pathRaw));
    const fullPath = pathRaw || joinPath(root, rel);
    if (!rel || !fullPath) return null;
    const kind = raw.kind === 'created' || raw.kind === 'deleted' ? raw.kind : 'modified';
    return {
      root,
      rel,
      path: fullPath,
      kind,
      at: whole(raw.at, whole(base.at, Date.now())) || Date.now(),
      before: text(raw.before, MAX_CHANGED_TEXT),
      after: text(raw.after, MAX_CHANGED_TEXT),
    };
  }

  function normalizeWatchPayload(payload) {
    if (!payload || typeof payload !== 'object') return [];
    const list = Array.isArray(payload.changes) ? payload.changes : [];
    const fallback = { root: payload.root, at: payload.at };
    const out = [];
    for (const item of list) {
      const change = normalizeChange(item, fallback);
      if (change) out.push(change);
      if (out.length >= 200) break;
    }
    return out;
  }

  function isRecentManual(manualWrites, change, now, windowMs = MANUAL_WINDOW_MS) {
    const when = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    for (const entry of Array.isArray(manualWrites) ? manualWrites : []) {
      if (!entry || !entry.path) continue;
      const at = Number(entry.at) || 0;
      if (when - at > windowMs || at - when > 2000) continue;
      if (samePath(entry.path, change.path)) return true;
    }
    return false;
  }

  // Attribution rules:
  // - A recent editor save of this file is a manual edit.
  // - Only an exclusive worktree (a root that is not the project folder and is
  //   used by exactly one room session or board task) can belong to an agent.
  // - Shared project folders, roots without a live owner and ambiguous roots
  //   stay "unknown", so a manual edit is never blamed on the wrong agent.
  function attributeEvent(raw, context) {
    const change = raw && typeof raw === 'object' ? raw : null;
    if (!change) return null;
    const ctx = context && typeof context === 'object' ? context : {};
    const now = Number.isFinite(Number(ctx.now)) ? Number(ctx.now) : Date.now();
    const manual = isRecentManual(ctx.manualWrites, change, now);
    const sessions = Array.isArray(ctx.sessions)
      ? ctx.sessions.filter((session) => session && typeof session === 'object')
      : [];
    const boardTasks = Array.isArray(ctx.boardTasks)
      ? ctx.boardTasks.filter((task) => task && typeof task === 'object')
      : [];
    const roomSessions = sessions.filter((session) =>
      !session.owner && session.cwd && samePath(session.cwd, change.root));
    const boardMatches = boardTasks.filter((task) =>
      task.worktree && samePath(task.worktree, change.root));

    let boardTaskId = '';
    let boardTaskTitle = '';
    let boardSessionId = '';
    let boardAgent = '';
    if (boardMatches.length === 1) {
      const match = boardMatches[0];
      boardTaskId = text(match.id, 80);
      boardTaskTitle = text(match.title, 160);
      boardSessionId = text(match.sessionId, 80);
      boardAgent = text(match.assigneeName, 120);
    } else if (!boardMatches.length && ctx.activeBoardTaskId
      && ctx.projectRoot && samePath(ctx.projectRoot, change.root)) {
      const shared = boardTasks.find((task) => text(task.id, 80) === text(ctx.activeBoardTaskId, 80));
      boardTaskId = text(ctx.activeBoardTaskId, 80);
      boardTaskTitle = shared ? text(shared.title, 160) : '';
      if (shared) {
        boardSessionId = text(shared.sessionId, 80);
        boardAgent = text(shared.assigneeName, 120);
      }
    }

    const rootIsProject = !!ctx.projectRoot && samePath(ctx.projectRoot, change.root);
    const exclusive = !rootIsProject && (roomSessions.length + boardMatches.length) === 1;
    let origin = 'unknown';
    let sessionId = '';
    let sessionName = '';
    if (manual) {
      origin = 'manual';
      if (exclusive && roomSessions.length === 1) sessionId = text(roomSessions[0].id, 80);
      else if (exclusive && boardMatches.length === 1) {
        sessionId = boardSessionId || text(boardMatches[0].sessionId, 80);
      }
    } else if (exclusive && roomSessions.length === 1 && !roomSessions[0].exited) {
      origin = 'agent';
      sessionId = text(roomSessions[0].id, 80);
      sessionName = text(roomSessions[0].name, 120) || 'Agent';
    } else if (exclusive && boardMatches.length === 1 && boardMatches[0].active) {
      origin = 'agent';
      sessionId = boardSessionId || text(boardMatches[0].sessionId, 80);
      sessionName = boardAgent || text(boardMatches[0].title, 160) || 'Agent';
    } else if (exclusive && roomSessions.length === 1) {
      sessionId = text(roomSessions[0].id, 80);
    } else if (exclusive && boardMatches.length === 1) {
      sessionId = boardSessionId || text(boardMatches[0].sessionId, 80);
    }

    return Object.assign({}, change, {
      origin,
      sessionId,
      sessionName,
      boardTaskId,
      boardTaskTitle,
    });
  }

  function originLabel(event) {
    if (!event) return 'Unknown origin';
    if (event.origin === 'agent') return event.sessionName || 'Agent';
    if (event.origin === 'manual') return 'Manual edit';
    return 'Unknown origin';
  }

  function latestFiles(events, predicate) {
    const pick = typeof predicate === 'function' ? predicate : () => true;
    const byFile = new Map();
    for (const event of Array.isArray(events) ? events : []) {
      if (!event || !pick(event)) continue;
      const key = pathKey(event.path) || event.rel;
      if (!key) continue;
      const existing = byFile.get(key);
      if (!existing || (Number(event.at) || 0) > (Number(existing.at) || 0)) {
        byFile.set(key, event);
      }
    }
    return Array.from(byFile.values()).sort((a, b) =>
      ((Number(b.at) || 0) - (Number(a.at) || 0)) || String(a.rel).localeCompare(String(b.rel)));
  }

  function filesForBoardTask(events, taskId) {
    const id = text(taskId, 80);
    return id ? latestFiles(events, (event) => event.boardTaskId === id) : [];
  }

  function filesForCollabTask(events, taskId) {
    const id = text(taskId, 80);
    return id ? latestFiles(events, (event) => event.collabTaskId === id) : [];
  }

  function selectedRange(ops, selectedIndices) {
    const list = Array.isArray(ops) ? ops : [];
    const picked = new Set();
    if (selectedIndices && typeof selectedIndices.forEach === 'function') {
      selectedIndices.forEach((value) => {
        const n = Number(value);
        if (Number.isFinite(n)) picked.add(n);
      });
    }
    const rows = [];
    for (let i = 0; i < list.length; i += 1) {
      if (!picked.has(i)) continue;
      const op = list[i];
      if (!op || op.type === 'same') continue;
      rows.push(op);
    }
    if (!rows.length) return null;
    const side = rows.every((op) => op.type === 'del') ? 'before' : 'after';
    const numbers = rows
      .map((op) => (side === 'before' ? op.oldLine : (op.newLine != null ? op.newLine : op.oldLine)))
      .filter((value) => Number.isFinite(Number(value)))
      .map((value) => Number(value));
    const startLine = numbers.length ? Math.min(...numbers) : 1;
    const endLine = numbers.length ? Math.max(...numbers) : startLine;
    return {
      startLine,
      endLine,
      side,
      lines: rows.map((op) => String(op.text == null ? '' : op.text)).join('\n'),
    };
  }

  function buildFixPrompt(options) {
    const opts = options && typeof options === 'object' ? options : {};
    const rel = text(opts.rel || opts.file, 260).trim() || 'the selected file';
    const startLine = Math.max(1, Math.floor(Number(opts.startLine) || 1));
    const endLine = Math.max(startLine, Math.floor(Number(opts.endLine) || startLine));
    const range = startLine === endLine ? 'line ' + startLine : 'lines ' + startLine + '\u2013' + endLine;
    let lines = '';
    if (Array.isArray(opts.lines)) lines = opts.lines.map((value) => String(value)).join('\n');
    else lines = text(opts.lines, 8000);
    lines = lines.replace(/\r\n/g, '\n').slice(0, 6000);
    const feedback = text(opts.feedback, MAX_FEEDBACK).trim();
    const fence = '```';
    const parts = [];
    parts.push('Feedback on ' + rel + ' (' + range + ') from the user:');
    if (lines.trim()) parts.push(fence + '\n' + lines + '\n' + fence);
    parts.push(feedback || 'Please review and fix the selected lines.');
    parts.push('Requested fix: change only the selected '
      + (startLine === endLine ? 'line' : 'lines') + ' in ' + rel
      + ', keep the rest of the file unchanged, and briefly report what you changed.');
    return parts.join('\n\n').slice(0, 9000);
  }

  N.changesCore = {
    MAX_CHANGED_TEXT,
    MAX_FEEDBACK,
    MANUAL_WINDOW_MS,
    text,
    baseName,
    pathKey,
    samePath,
    joinPath,
    relTo,
    normalizeChange,
    normalizeWatchPayload,
    isRecentManual,
    attributeEvent,
    originLabel,
    latestFiles,
    filesForBoardTask,
    filesForCollabTask,
    selectedRange,
    buildFixPrompt,
  };
})();
