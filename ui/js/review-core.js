(() => {
  'use strict';

  // Pure helpers for the review and merge view: file labels, diff preview
  // rows, destination-risk checks and the prompt sent when a fix is requested.

  const N = window.Nexus;

  function text(value, max = 4000) {
    return typeof value === 'string' ? value.slice(0, max) : '';
  }

  function statusLabel(status) {
    if (status === 'added') return 'New file';
    if (status === 'deleted') return 'Deleted';
    return 'Modified';
  }

  function statusGlyph(status) {
    if (status === 'added') return '+';
    if (status === 'deleted') return '\u2212';
    return '~';
  }

  function normalizeRel(path) {
    return String(path == null ? '' : path).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  }

  function parsePatch(patch, limit = 2500) {
    const raw = String(patch == null ? '' : patch);
    if (!raw) return [];
    const out = [];
    const rows = raw.split(/\r?\n/);
    const max = Math.max(1, Number(limit) || 2500);
    for (const line of rows) {
      let type = 'same';
      if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git')
        || line.startsWith('index ') || line.startsWith('new file') || line.startsWith('deleted file')) {
        type = 'meta';
      } else if (line.startsWith('@@')) {
        type = 'hunk';
      } else if (line.startsWith('+')) {
        type = 'add';
      } else if (line.startsWith('-')) {
        type = 'del';
      }
      out.push({ type, text: line });
      if (out.length >= max) break;
    }
    return out;
  }

  function pathsOverlap(a, b) {
    const left = normalizeRel(a);
    const right = normalizeRel(b);
    if (!left || !right) return false;
    return left === right || left.startsWith(right + '/') || right.startsWith(left + '/');
  }

  function overlapLocalChanges(selected, dirty) {
    const chosen = Array.isArray(selected) ? selected : [];
    const changed = Array.isArray(dirty) ? dirty : [];
    const out = [];
    for (const path of changed) {
      if (chosen.some((item) => pathsOverlap(path, item)) && !out.includes(path)) out.push(path);
    }
    return out;
  }

  function defaultMergeMessage(options) {
    const opts = options && typeof options === 'object' ? options : {};
    const branch = text(opts.branch, 120).trim() || 'worktree';
    const target = text(opts.target, 120).trim() || 'the destination branch';
    const title = text(opts.taskTitle, 120).trim();
    const message = title
      ? 'Merge ' + title + ' (' + branch + ') into ' + target
      : 'Merge ' + branch + ' into ' + target;
    return text(message, 180);
  }

  function buildReviewPrompt(options) {
    const opts = options && typeof options === 'object' ? options : {};
    const parts = [];
    const target = text(opts.target, 120).trim() || 'the destination branch';
    parts.push('Please fix the worktree result before it is merged into ' + target + ':');
    if (opts.taskTitle) parts.push('Task: ' + text(opts.taskTitle, 160));
    if (opts.branch) parts.push('Worktree branch: ' + text(opts.branch, 120));
    const files = Array.isArray(opts.files) ? opts.files.filter((item) => typeof item === 'string' && item) : [];
    if (files.length) {
      parts.push('Changed files:\n' + files.slice(0, 60).map((file) => '- ' + text(file, 260)).join('\n'));
    }
    const conflicts = Array.isArray(opts.conflicts) ? opts.conflicts.filter((item) => typeof item === 'string' && item) : [];
    if (conflicts.length) {
      parts.push('Files also changed on ' + target + ':\n'
        + conflicts.slice(0, 30).map((file) => '- ' + text(file, 260)).join('\n'));
    }
    const local = Array.isArray(opts.localChanges) ? opts.localChanges.filter((item) => typeof item === 'string' && item) : [];
    if (local.length) {
      parts.push('Local changes on ' + target + ':\n' + local.slice(0, 30).map((file) => '- ' + text(file, 260)).join('\n'));
    }
    const feedback = text(opts.feedback, 2000).trim();
    parts.push(feedback || 'Please review these changes and fix any problems.');
    parts.push('Keep the changes in this worktree and report what you changed.');
    return parts.join('\n\n').slice(0, 4000);
  }

  function confirmSummary(options) {
    const opts = options && typeof options === 'object' ? options : {};
    const files = Array.isArray(opts.files) ? opts.files : [];
    const target = text(opts.target, 120).trim() || 'the destination branch';
    const branch = text(opts.branch, 120).trim() || 'the worktree branch';
    if (opts.mode === 'overwrite') {
      const conflicts = Array.isArray(opts.conflicts) ? opts.conflicts : [];
      return 'The destination branch ' + target + ' also changed '
        + (conflicts.length === 1 ? 'this file' : 'these files') + '. Merging from ' + branch
        + ' will replace them:\n' + conflicts.map((file) => '- ' + file).join('\n');
    }
    const lines = [];
    lines.push('Merge ' + files.length + (files.length === 1 ? ' selected file' : ' selected files')
      + ' from ' + branch + ' into ' + target + '?');
    lines.push(files.slice(0, 40).map((file) => '- ' + file).join('\n'));
    if (files.length > 40) lines.push('- … and ' + (files.length - 40) + ' more');
    return lines.join('\n');
  }

  N.reviewCore = {
    statusLabel,
    statusGlyph,
    normalizeRel,
    parsePatch,
    pathsOverlap,
    overlapLocalChanges,
    defaultMergeMessage,
    buildReviewPrompt,
    confirmSummary,
  };
})();
