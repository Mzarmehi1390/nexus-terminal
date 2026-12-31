(() => {
  'use strict';

  // Pure helpers for per-project resource accounting, low-resource capacity
  // limits, output-history bounds and windowed (virtualized) long lists.

  const N = window.Nexus;
  const MAX_LIMIT = 8;
  const DEFAULT_MAX_RUNS = 2;

  function whole(value, fallback = 0) {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
  }

  function clampInt(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  }

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '0 MB';
    if (n < 1024 * 1024) return Math.max(1, Math.round(n / 1024)) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
    return (n / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
  }

  function formatCpu(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return '0%';
    if (n < 10) return (Math.round(n * 10) / 10).toFixed(1) + '%';
    return Math.round(n) + '%';
  }

  function normalizeSettings(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    return {
      lowPower: !!source.lowPower,
      maxRuns: clampInt(source.maxRuns, 1, MAX_LIMIT, DEFAULT_MAX_RUNS),
    };
  }

  function effectiveTaskLimit(configured, settings) {
    const limit = clampInt(configured, 1, MAX_LIMIT, 1);
    const cfg = normalizeSettings(settings);
    return cfg.lowPower ? 1 : limit;
  }

  function effectiveRunLimit(settings) {
    const cfg = normalizeSettings(settings);
    return cfg.lowPower ? 1 : cfg.maxRuns;
  }

  function normalizePath(path) {
    return String(path == null ? '' : path).replace(/\\/g, '/').replace(/\/+$/, '');
  }

  // Windows paths are case-insensitive; Linux paths (and file names) are not.
  // Comparing by the platform's own rules keeps "Repo" and "repo" apart on Linux.
  function isWindowsPath(value) {
    const raw = String(value == null ? '' : value);
    return /^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith('//') || raw.includes('\\');
  }

  function comparablePath(path) {
    const normalized = normalizePath(path);
    return isWindowsPath(path) ? normalized.toLowerCase() : normalized;
  }

  function pathUnder(root, path) {
    const r = comparablePath(root);
    const p = comparablePath(path);
    if (!r || !p) return false;
    return p === r || p.startsWith(r + '/');
  }

  function worktreesBase(project) {
    const gitRoot = normalizePath(project && project.git_root);
    if (!gitRoot) return '';
    const parts = gitRoot.split('/');
    if (parts.length < 2) return '';
    const name = parts[parts.length - 1];
    const parent = parts.slice(0, -1).join('/');
    return parent + '/' + name + '-worktrees';
  }

  function projectRoots(project) {
    const roots = [];
    if (!project) return roots;
    if (project.path) roots.push(normalizePath(project.path));
    if (project.git_root) roots.push(normalizePath(project.git_root));
    const base = worktreesBase(project);
    if (base) roots.push(base);
    for (const task of Array.isArray(project.tasks) ? project.tasks : []) {
      if (task && task.worktree) roots.push(normalizePath(task.worktree));
    }
    return roots.filter(Boolean);
  }

  function projectKeyForPath(projects, path) {
    const target = normalizePath(path);
    if (!target) return '';
    for (const project of Array.isArray(projects) ? projects : []) {
      if (!project) continue;
      for (const root of projectRoots(project)) {
        if (pathUnder(root, target)) return String(project.key || project.path || '');
      }
    }
    return '';
  }

  // Sums measured process trees per project. Entries carry the cwd of each
  // session or command root; entries without a matching project are ignored.
  function aggregateUsage(projects, entries) {
    const out = {};
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (!entry) continue;
      const key = projectKeyForPath(projects, entry.cwd);
      if (!key) continue;
      if (!out[key]) out[key] = { processes: 0, cpu: 0, memory: 0, roots: 0 };
      const bucket = out[key];
      bucket.processes += Math.max(0, Math.floor(Number(entry.processes) || 0));
      bucket.cpu += Math.max(0, Number(entry.cpu) || 0);
      bucket.memory += Math.max(0, Number(entry.memory) || 0);
      bucket.roots += 1;
    }
    for (const key of Object.keys(out)) {
      out[key].cpu = Math.round(out[key].cpu * 10) / 10;
    }
    return out;
  }

  function virtualWindow(count, scrollTop, rowHeight, viewportHeight, overscan = 6) {
    const total = Math.max(0, Math.floor(Number(count) || 0));
    const height = Math.max(1, Number(rowHeight) || 1);
    const view = Math.max(0, Number(viewportHeight) || 0);
    const extra = Math.max(0, Math.floor(Number(overscan) || 0));
    if (!total) return { start: 0, end: 0, top: 0, height: 0 };
    const visible = Math.max(1, Math.ceil(view / height));
    const first = Math.floor(Math.max(0, Number(scrollTop) || 0) / height);
    const start = Math.max(0, Math.min(total, first - extra));
    const end = Math.max(start, Math.min(total, first + visible + extra));
    return {
      start,
      end,
      top: start * height,
      height: total * height,
      rowHeight: height,
    };
  }

  function limitOutput(value, maxChars = 200000, maxLines = 4000) {
    let text = String(value == null ? '' : value);
    const charLimit = Math.max(0, Math.floor(Number(maxChars) || 0));
    const lineLimit = Math.max(0, Math.floor(Number(maxLines) || 0));
    if (charLimit > 0 && text.length > charLimit) {
      text = text.slice(text.length - charLimit);
      const newline = text.indexOf('\n');
      if (newline >= 0 && newline < text.length - 1) text = text.slice(newline + 1);
    }
    if (lineLimit > 0) {
      let lines = 1;
      let index = text.length;
      while (index > 0) {
        const nl = text.lastIndexOf('\n', index - 1);
        if (nl < 0) break;
        lines += 1;
        if (lines > lineLimit) {
          text = text.slice(nl + 1);
          break;
        }
        index = nl;
      }
    }
    return text;
  }

  function outputLines(value) {
    const text = String(value == null ? '' : value);
    if (!text) return [];
    const lines = text.split(/\r?\n/);
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
    return lines.slice(-5000);
  }

  N.resourceCore = {
    MAX_LIMIT,
    DEFAULT_MAX_RUNS,
    formatBytes,
    formatCpu,
    normalizeSettings,
    effectiveTaskLimit,
    effectiveRunLimit,
    normalizePath,
    comparablePath,
    projectRoots,
    projectKeyForPath,
    aggregateUsage,
    virtualWindow,
    limitOutput,
    outputLines,
  };
})();
