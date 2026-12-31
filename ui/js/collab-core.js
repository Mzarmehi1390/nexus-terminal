(() => {
  'use strict';

  // Pure helpers for the Agent Room collaboration hub: agent profiles,
  // mentions, recipient routing, inbox filters, task threads and handoffs.
  // No DOM or storage access here so the rules can be tested directly.

  const N = window.Nexus;

  const MAX_TASKS = 200;
  const MAX_MESSAGES = 300;
  const MAX_INBOX = 300;
  const MAX_FILES = 100;
  const MAX_TEXT = 8000;
  const TASK_STATUS = new Set(['open', 'in_progress', 'done']);
  const MESSAGE_KINDS = new Set(['user', 'agent', 'system', 'handoff']);
  const INBOX_KINDS = new Set(['decision', 'error']);
  const ERROR_RE = /(?:^|\s)(?:error|fatal|panic|exception|failed|failure)(?:\b|:)|(?:^|\s)(?:ENOENT|EACCES|EPERM|segmentation fault|stack trace|traceback)\b/i;
  const WORD_CHAR = /[A-Za-z0-9_\u0600-\u06FF]/;

  function text(value, max = MAX_TEXT) {
    return typeof value === 'string' ? value.slice(0, max) : '';
  }

  function whole(value, fallback = 0) {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
  }

  function newId(prefix) {
    return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function cleanFiles(list, max = MAX_FILES) {
    const out = [];
    const seen = new Set();
    const source = Array.isArray(list) ? list : [];
    for (const item of source) {
      const value = text(item, 260).trim();
      if (!value) continue;
      const key = value.replace(/\\/g, '/').toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(value);
      if (out.length >= max) break;
    }
    return out;
  }

  function parseFilesText(value) {
    return cleanFiles(String(value == null ? '' : value).split(/[\r\n,]+/));
  }

  function lastPathPart(path) {
    const parts = String(path == null ? '' : path).split(/[\\/]+/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : '';
  }

  function agentKey(session) {
    const name = String(session && session.name ? session.name : '').trim().toLowerCase();
    return name ? 'agent:' + name : 'agent:unknown';
  }

  function defaultProfile(session) {
    const profile = session && session.profile;
    const cli = typeof profile === 'string'
      ? profile
      : (profile && (profile.name || profile.command)) || '';
    const key = String(cli).trim().toLowerCase();
    let role = 'Agent';
    if (key === 'claude') role = 'AI coding agent';
    else if (['powershell', 'cmd', 'wsl', 'terminal', 'bash', 'zsh', 'sh'].includes(key)) role = 'Shell';
    else if (session && session.cwd) role = 'Worktree agent';
    else if (key) role = 'Custom agent';
    const scope = session && session.cwd ? lastPathPart(session.cwd) : 'Unassigned';
    return { role, scope, currentTask: '' };
  }

  function normalizeProfile(raw, session) {
    const fallback = defaultProfile(session);
    const source = raw && typeof raw === 'object' ? raw : {};
    return {
      role: text(source.role, 120).trim() || fallback.role,
      scope: text(source.scope, 240).trim() || fallback.scope,
      currentTask: text(source.currentTask, 200).trim(),
    };
  }

  function statusBasis(session) {
    if (!session) return 'estimated';
    return (session.exact || session.exited) ? 'exact' : 'estimated';
  }

  function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function sessionNameList(sessions) {
    const out = [];
    const seen = new Set();
    for (const session of Array.isArray(sessions) ? sessions : []) {
      if (!session || typeof session.name !== 'string') continue;
      const name = session.name.trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ session, name });
    }
    out.sort((a, b) => b.name.length - a.name.length || a.name.localeCompare(b.name));
    return out;
  }

  // Finds @Agent mentions in text. Supports @Name, @"Name with spaces" and
  // @[Name with spaces]; longer names win so @Claude Code 1 is not read as @Claude.
  function parseMentions(value, sessions) {
    const source = String(value == null ? '' : value);
    const list = sessionNameList(sessions);
    if (!source || !list.length) return [];
    const matches = [];
    let index = 0;
    while (index < source.length) {
      if (source[index] !== '@') {
        index += 1;
        continue;
      }
      if (index > 0 && WORD_CHAR.test(source[index - 1])) {
        index += 1;
        continue;
      }
      let matched = null;
      if (source[index + 1] === '"' || source[index + 1] === '[') {
        const closeChar = source[index + 1] === '"' ? '"' : ']';
        const close = source.indexOf(closeChar, index + 2);
        if (close > index + 2) {
          const inner = source.slice(index + 2, close).trim().toLowerCase();
          const found = list.find((item) => item.name.toLowerCase() === inner);
          if (found) {
            matched = {
              session: found.session,
              name: found.name,
              start: index,
              end: close + 1,
            };
          }
        }
      } else {
        for (const item of list) {
          const end = index + 1 + item.name.length;
          if (end > source.length) continue;
          if (source.slice(index + 1, end).toLowerCase() !== item.name.toLowerCase()) continue;
          if (end < source.length && WORD_CHAR.test(source[end])) continue;
          matched = {
            session: item.session,
            name: item.name,
            start: index,
            end,
          };
          break;
        }
      }
      if (matched) {
        matches.push(matched);
        index = matched.end;
      } else {
        index += 1;
      }
    }
    return matches;
  }

  function uniqueMentionedSessions(matches) {
    const out = [];
    const seen = new Set();
    for (const match of Array.isArray(matches) ? matches : []) {
      const session = match.session;
      const key = session && session.id ? 'id:' + session.id : 'name:' + String(match.name).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(session);
    }
    return out;
  }

  function trailingMention(value, caret, sessions) {
    const source = String(value == null ? '' : value);
    const pos = Math.max(0, Math.min(source.length, Number(caret) || 0));
    const before = source.slice(0, pos);
    const at = before.lastIndexOf('@');
    if (at < 0) return null;
    if (at > 0 && WORD_CHAR.test(before[at - 1])) return null;
    let query = before.slice(at + 1);
    if (query.startsWith('"') || query.startsWith('[')) query = query.slice(1);
    if (query.length > 60 || /[\r\n"[\]]/.test(query)) return null;
    const lower = query.toLowerCase();
    const matched = sessionNameList(sessions)
      .filter((item) => !lower || item.name.toLowerCase().startsWith(lower))
      .map((item) => item.session);
    if (!matched.length) return null;
    return { start: at, end: pos, query, sessions: matched };
  }

  function applyMention(value, caret, sessionName) {
    const source = String(value == null ? '' : value);
    const pos = Math.max(0, Math.min(source.length, Number(caret) || 0));
    const before = source.slice(0, pos);
    const at = before.lastIndexOf('@');
    const start = at >= 0 ? at : pos;
    const name = String(sessionName == null ? '' : sessionName).trim();
    const insertion = '@' + name + ' ';
    const after = source.slice(pos);
    const rest = /^[ \t]/.test(after) ? after.slice(1) : after;
    const next = source.slice(0, start) + insertion + rest;
    return { text: next, caret: start + insertion.length };
  }

  // Recipient rules:
  // - group: only the checked, live sessions (mentions never widen it)
  // - direct: only the chosen live session
  // - thread: mentioned live sessions if any, else the task's live assignee
  function resolveRecipients(options) {
    const opts = options && typeof options === 'object' ? options : {};
    const live = (Array.isArray(opts.sessions) ? opts.sessions : []).filter((s) => s && !s.exited);
    const seen = new Set();
    const unique = (list) => list.filter((s) => {
      const key = s && s.id ? 'id:' + s.id : 'name:' + String(s && s.name).toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const mode = opts.mode === 'direct' || opts.mode === 'thread' ? opts.mode : 'group';
    if (mode === 'direct') {
      const target = unique(live.filter((s) => String(s.id) === String(opts.directId || '')));
      return target.slice(0, 1);
    }
    if (mode === 'thread') {
      const all = (Array.isArray(opts.sessions) ? opts.sessions : []).filter(Boolean);
      const matches = parseMentions(opts.text, all);
      if (matches.length) {
        const mentioned = uniqueMentionedSessions(matches).filter((s) => !s.exited);
        return unique(mentioned);
      }
      const task = opts.task && typeof opts.task === 'object' ? opts.task : null;
      if (!task) return [];
      const assigned = live.filter((s) =>
        (task.assigneeId && String(s.id) === String(task.assigneeId))
        || (task.assigneeName && String(s.name) === String(task.assigneeName)));
      return unique(assigned).slice(0, 1);
    }
    return unique(live.filter((s) => !!s.checked));
  }

  function detectErrorLine(value) {
    const lines = String(value == null ? '' : value).split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (ERROR_RE.test(trimmed)) return trimmed.slice(0, 300);
    }
    return '';
  }

  function lastLines(session, count = 3) {
    try {
      const buffer = session && session.term && session.term.buffer && session.term.buffer.active;
      if (!buffer) return '';
      const out = [];
      for (let y = buffer.length - 1; y >= Math.max(0, buffer.length - 40) && out.length < count; y -= 1) {
        const line = buffer.getLine(y);
        const value = line ? line.translateToString(true).trim() : '';
        if (value) out.unshift(value);
      }
      return out.join('\n').slice(0, 1200);
    } catch (err) {
      return '';
    }
  }

  function normalizeMessage(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const kind = MESSAGE_KINDS.has(raw.kind) ? raw.kind : 'system';
    const body = text(raw.text, MAX_TEXT).trim();
    const handoffSummary = text(raw.summary, 4000).trim();
    if (!body && !handoffSummary && !(Array.isArray(raw.files) && raw.files.length)) return null;
    const message = {
      id: text(raw.id, 64) || newId('m'),
      at: whole(raw.at, Date.now()) || Date.now(),
      kind,
      text: body,
      author: text(raw.author, 120).trim() || (kind === 'user' ? 'You' : 'System'),
      mentions: cleanFiles(raw.mentions, 20).map((name) => name.slice(0, 120)),
      files: cleanFiles(raw.files),
      createdAt: whole(raw.createdAt, Date.now()) || Date.now(),
    };
    if (kind === 'handoff') {
      message.summary = handoffSummary;
      message.fromAgent = text(raw.fromAgent, 120).trim();
      message.toAgent = text(raw.toAgent, 120).trim();
    }
    return message;
  }

  function normalizeTask(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const now = Date.now();
    const title = text(raw.title, 160).trim();
    if (!title) return null;
    const messages = [];
    for (const item of Array.isArray(raw.messages) ? raw.messages : []) {
      const message = normalizeMessage(item);
      if (message) messages.push(message);
    }
    return {
      id: text(raw.id, 64) || newId('t'),
      title,
      desc: text(raw.desc, 4000),
      status: TASK_STATUS.has(raw.status) ? raw.status : 'open',
      assigneeId: text(raw.assigneeId, 80),
      assigneeName: text(raw.assigneeName, 120),
      files: cleanFiles(raw.files),
      summary: text(raw.summary, 4000),
      messages: messages.slice(-MAX_MESSAGES),
      createdAt: whole(raw.createdAt, now) || now,
      updatedAt: whole(raw.updatedAt, now) || now,
    };
  }

  function makeTask(fields) {
    const now = Date.now();
    const source = fields && typeof fields === 'object' ? fields : {};
    return normalizeTask({
      id: newId('t'),
      title: source.title,
      desc: source.desc,
      status: source.status || 'open',
      assigneeId: source.assigneeId,
      assigneeName: source.assigneeName,
      files: source.files,
      summary: source.summary,
      messages: source.messages || [],
      createdAt: now,
      updatedAt: now,
    });
  }

  function normalizeInboxItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const kind = INBOX_KINDS.has(raw.kind) ? raw.kind : 'error';
    const message = text(raw.message, 1000).trim();
    if (!message) return null;
    return {
      id: text(raw.id, 64) || newId('i'),
      kind,
      sessionId: text(raw.sessionId, 80),
      sessionName: text(raw.sessionName, 120),
      message,
      detail: text(raw.detail, 2000),
      at: whole(raw.at, Date.now()) || Date.now(),
      resolved: !!raw.resolved,
      response: text(raw.response, 2000),
      resolvedAt: whole(raw.resolvedAt, 0),
      source: text(raw.source, 60),
    };
  }

  function normalizeRoomData(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const tasks = [];
    for (const item of Array.isArray(source.tasks) ? source.tasks : []) {
      const task = normalizeTask(item);
      if (task) tasks.push(task);
      if (tasks.length >= MAX_TASKS) break;
    }
    const inbox = [];
    for (const item of Array.isArray(source.inbox) ? source.inbox : []) {
      const entry = normalizeInboxItem(item);
      if (entry) inbox.push(entry);
      if (inbox.length >= MAX_INBOX) break;
    }
    const profiles = {};
    if (source.profiles && typeof source.profiles === 'object') {
      let count = 0;
      for (const [key, value] of Object.entries(source.profiles)) {
        if (typeof key !== 'string' || !key || count >= 200) continue;
        if (!value || typeof value !== 'object') continue;
        const stored = {
          role: text(value.role, 120).trim(),
          scope: text(value.scope, 240).trim(),
          currentTask: text(value.currentTask, 200).trim(),
        };
        if (!stored.role && !stored.scope && !stored.currentTask) continue;
        profiles[key] = stored;
        count += 1;
      }
    }
    const active = text(source.activeTaskId, 64);
    return {
      version: 1,
      tasks,
      inbox,
      profiles,
      activeTaskId: tasks.some((task) => task.id === active) ? active : '',
    };
  }

  function filterInbox(items, filters) {
    const opts = filters && typeof filters === 'object' ? filters : {};
    const kind = opts.kind === 'decision' || opts.kind === 'error' ? opts.kind : 'all';
    const status = opts.status === 'resolved' || opts.status === 'all' ? opts.status : 'open';
    const agent = typeof opts.agent === 'string' ? opts.agent : 'all';
    const list = Array.isArray(items) ? items : [];
    return list.filter((item) => {
      if (!item) return false;
      if (kind !== 'all' && item.kind !== kind) return false;
      if (status === 'open' && item.resolved) return false;
      if (status === 'resolved' && !item.resolved) return false;
      if (agent !== 'all' && item.sessionName !== agent && item.sessionId !== agent) return false;
      return true;
    });
  }

  function openInboxCount(items) {
    return (Array.isArray(items) ? items : []).filter((item) => item && !item.resolved).length;
  }

  function filesFromGitDiff(patch) {
    const out = [];
    const seen = new Set();
    for (const line of String(patch == null ? '' : patch).split(/\r?\n/)) {
      let value = '';
      const pair = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
      if (pair) value = pair[2];
      else {
        const plus = line.match(/^\+\+\+ b\/(.+)$/);
        if (plus) value = plus[1];
      }
      value = value.trim().replace(/^"(.*)"$/, '$1');
      if (!value || value === 'null') continue;
      const key = value.replace(/\\/g, '/').toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(value);
      if (out.length >= MAX_FILES) break;
    }
    return out;
  }

  function buildHandoffPrompt(task, handoff) {
    const source = task && typeof task === 'object' ? task : {};
    const details = handoff && typeof handoff === 'object' ? handoff : {};
    const files = cleanFiles(details.files);
    const summary = text(details.summary, 4000).trim();
    const fromName = text(details.fromName, 120).trim();
    const lines = [];
    lines.push('Handoff for task: ' + (text(source.title, 160).trim() || 'Untitled task'));
    lines.push(fromName
      ? 'You are taking over this task from ' + fromName + '.'
      : 'You are taking over this task from the previous agent.');
    lines.push(summary
      ? 'Summary of work so far:\n' + summary
      : 'Summary of work so far: no summary was provided.');
    lines.push(files.length
      ? 'Files involved:\n' + files.map((file) => '- ' + file).join('\n')
      : 'Files involved: none listed.');
    const desc = text(source.desc, 4000).trim();
    if (desc) lines.push('Task context:\n' + desc);
    lines.push('Review the files above, verify what is already done, and continue the task. Report progress or any decisions needed.');
    return lines.join('\n\n');
  }

  N.collabCore = {
    MAX_TASKS,
    MAX_MESSAGES,
    MAX_INBOX,
    MAX_FILES,
    text,
    cleanFiles,
    parseFilesText,
    lastPathPart,
    agentKey,
    defaultProfile,
    normalizeProfile,
    statusBasis,
    parseMentions,
    uniqueMentionedSessions,
    trailingMention,
    applyMention,
    resolveRecipients,
    detectErrorLine,
    lastLines,
    normalizeMessage,
    normalizeTask,
    makeTask,
    normalizeInboxItem,
    normalizeRoomData,
    filterInbox,
    openInboxCount,
    filesFromGitDiff,
    buildHandoffPrompt,
    newId,
    escapeRegExp,
  };
})();
