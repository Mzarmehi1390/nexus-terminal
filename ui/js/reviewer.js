(() => {
  'use strict';

  // Review & merge view: inspect each worktree's changed and new files against
  // the destination branch, preview the selected diff, see the related task's
  // last test result, request a fix from the agent, and merge selected files
  // into the destination branch only after explicit confirmation, with conflict
  // and local-change handling and confirmed worktree cleanup.

  const N = window.Nexus;
  const { $, h, ago } = N.util;
  const Core = N.reviewCore;
  const invoke = N.bridge.invoke;

  const els = {
    root: $('#reviewer'),
    repo: $('#rev-repo'),
    refresh: $('#rev-refresh'),
    target: $('#rev-target'),
    info: $('#rev-info'),
    tests: $('#rev-tests'),
    openReport: $('#rev-open-report'),
    feedback: $('#rev-feedback'),
    requestFix: $('#rev-request-fix'),
    fixNote: $('#rev-fix-note'),
    remove: $('#rev-remove'),
    summary: $('#rev-summary'),
    selectAll: $('#rev-select-all'),
    merge: $('#rev-merge'),
    error: $('#rev-error'),
    result: $('#rev-result'),
    resultTitle: $('#rev-result-title'),
    resultText: $('#rev-result-text'),
    resultList: $('#rev-result-list'),
    stashMerge: $('#rev-stash-merge'),
    overwriteMerge: $('#rev-overwrite-merge'),
    filesCount: $('#rev-files-count'),
    files: $('#rev-files'),
    previewPath: $('#rev-preview-path'),
    previewMeta: $('#rev-preview-meta'),
    preview: $('#rev-preview'),
    confirmDialog: $('#merge-confirm-dialog'),
    confirmTitle: $('#merge-confirm-title'),
    confirmText: $('#merge-confirm-text'),
    confirmList: $('#merge-confirm-list'),
    confirmWarning: $('#merge-confirm-warning'),
    confirmBtn: $('#merge-confirm-btn'),
    confirmCancel: $('#merge-confirm-cancel'),
    removeDialog: $('#remove-worktree-dialog'),
    removeText: $('#remove-worktree-text'),
    removeBranchLabel: $('#remove-branch-label'),
    removeBranchCheck: $('#remove-branch-check'),
    removeError: $('#remove-worktree-error'),
    removeConfirm: $('#remove-worktree-confirm'),
    removeCancel: $('#remove-worktree-cancel'),
  };

  const state = {
    targets: [],
    targetKey: '',
    repo: '',
    review: null,
    selected: new Set(),
    previewPath: '',
    loading: false,
    token: 0,
    error: '',
    result: null,
    confirmMode: 'merge',
    removeInfo: null,
  };

  function errText(err) {
    return err && err.message ? err.message : String(err || 'Unknown error');
  }

  function pathKey(path) {
    const original = String(path == null ? '' : path);
    const raw = original.replace(/\\/g, '/').replace(/\/+$/, '');
    const windows = /^[A-Za-z]:\//.test(raw) || raw.startsWith('//') || original.includes('\\');
    return windows ? raw.toLowerCase() : raw;
  }

  function projectRoot() {
    try {
      if (N.runs && typeof N.runs.projectRoot === 'function') {
        const root = N.runs.projectRoot();
        if (root) return root;
      }
      const proj = N.board && N.board.activeProject ? N.board.activeProject() : null;
      if (proj && proj.path) return proj.path;
      if (N.editor && typeof N.editor.root === 'function') return N.editor.root() || '';
    } catch (err) {
      // Fall through to an empty root.
    }
    return '';
  }

  function collectTargets() {
    const out = [];
    const seen = new Set();
    if (N.board && typeof N.board.reviewTasks === 'function') {
      let tasks = [];
      try {
        tasks = N.board.reviewTasks();
      } catch (err) {
        tasks = [];
      }
      for (const task of tasks) {
        if (!task || !task.worktree) continue;
        const key = 'task:' + task.id;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          key,
          kind: 'task',
          id: task.id,
          title: task.title || 'Task',
          worktree: task.worktree,
          branch: task.branch || '',
          active: !!task.active,
          assigneeName: task.assigneeName || '',
          lastRun: task.lastRun || null,
          label: 'Task: ' + (task.title || 'Task'),
        });
      }
    }
    const sessions = N.store && Array.isArray(N.store.sessions) ? N.store.sessions : [];
    for (const session of sessions) {
      if (!session || !session.cwd || session.exited || session.owner) continue;
      if (out.some((item) => pathKey(item.worktree) === pathKey(session.cwd))) continue;
      const key = 'session:' + session.id;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        key,
        kind: 'session',
        id: session.id,
        title: session.name || 'Agent',
        worktree: session.cwd,
        branch: '',
        active: true,
        assigneeName: session.name || '',
        lastRun: null,
        label: 'Agent: ' + (session.name || 'Agent'),
      });
    }
    return out;
  }

  function currentTarget() {
    return state.targets.find((item) => item.key === state.targetKey) || null;
  }

  function setError(message) {
    state.error = message || '';
  }

  function populateTargets() {
    const targets = collectTargets();
    state.targets = targets;
    if (!targets.some((item) => item.key === state.targetKey)) {
      state.targetKey = targets.length ? targets[0].key : '';
      state.previewPath = '';
      state.result = null;
      state.review = null;
    }
    els.target.replaceChildren();
    if (!targets.length) {
      const none = h('option', '', 'No worktree available');
      none.value = '';
      els.target.appendChild(none);
      els.target.disabled = true;
      return false;
    }
    els.target.disabled = false;
    for (const item of targets) {
      const option = h('option', '', item.label + (item.branch ? ' — ' + item.branch : ''));
      option.value = item.key;
      els.target.appendChild(option);
    }
    els.target.value = state.targetKey;
    return true;
  }

  async function loadReview() {
    const target = currentTarget();
    const token = ++state.token;
    if (!target) {
      state.review = null;
      state.selected = new Set();
      state.repo = '';
      state.loading = false;
      renderAll();
      return;
    }
    const repo = projectRoot();
    if (!repo) {
      state.review = null;
      state.selected = new Set();
      setError('Open a project folder in the Project workspace or Editor first.');
      state.loading = false;
      renderAll();
      return;
    }
    state.loading = true;
    setError('');
    renderAll();
    try {
      const review = await invoke('git_review', {
        repo,
        worktree: target.worktree,
        branch: target.branch || null,
      });
      if (token !== state.token) return;
      state.review = review;
      state.repo = review.repo || repo;
      const paths = Array.isArray(review.files) ? review.files.map((file) => file.path) : [];
      state.selected = new Set(paths);
      if (!state.previewPath || !paths.includes(state.previewPath)) {
        state.previewPath = paths[0] || '';
      }
      state.loading = false;
      renderAll();
    } catch (err) {
      if (token !== state.token) return;
      state.review = null;
      state.loading = false;
      setError(errText(err));
      renderAll();
    }
  }

  async function refreshAll(clearResult) {
    if (clearResult) {
      state.result = null;
      state.removeInfo = null;
    }
    const previousKey = state.targetKey;
    const hasTargets = populateTargets();
    if (!hasTargets) {
      state.review = null;
      state.selected = new Set();
      state.repo = '';
      setError('');
      renderAll();
      return;
    }
    if (state.targetKey !== previousKey) {
      state.review = null;
      state.selected = new Set();
      state.previewPath = '';
      state.result = null;
      setError('');
    }
    await loadReview();
  }

  function renderInfo() {
    els.info.replaceChildren();
    const target = currentTarget();
    const review = state.review;
    const addRow = (label, value, cls) => {
      const row = h('div', 'rev-info-row');
      row.append(h('span', 'rev-info-label', label), h('span', 'rev-info-value' + (cls ? ' ' + cls : ''), value));
      els.info.appendChild(row);
    };
    if (!target) {
      els.info.appendChild(h('p', 'rev-empty muted', 'Open a board task in a worktree or a worktree agent to review its changes.'));
      return;
    }
    addRow('Worktree', target.worktree);
    if (review) {
      addRow('Branch', review.branch);
      addRow('Destination', review.target_branch);
      addRow('Base', String(review.base || '').slice(0, 10));
      if (review.target_dirty && review.target_dirty.length) {
        addRow('Local changes', review.target_dirty.length + (review.target_dirty.length === 1 ? ' file' : ' files'), 'rev-warn');
        addRow('  ', review.target_dirty.slice(0, 6).join(', ') + (review.target_dirty.length > 6 ? ' +' + (review.target_dirty.length - 6) : ''), 'rev-warn');
      } else {
        addRow('Local changes', 'None', 'rev-ok');
      }
      const conflicts = Array.isArray(review.conflicts) ? review.conflicts : [];
      addRow('Conflicts', conflicts.length
        ? conflicts.length + (conflicts.length === 1 ? ' file' : ' files')
        : 'None', conflicts.length ? 'rev-bad' : 'rev-ok');
    } else if (state.loading) {
      addRow('Status', 'Reading worktree changes…');
    }
  }

  function renderTests() {
    els.tests.replaceChildren();
    const target = currentTarget();
    if (!target) {
      els.openReport.hidden = true;
      return;
    }
    if (target.kind !== 'task') {
      els.tests.appendChild(h('p', 'rev-empty muted', 'Test results are recorded on board tasks. Run tests for this worktree in Run & Debug.'));
      els.openReport.hidden = true;
      return;
    }
    let report = null;
    if (N.runs && typeof N.runs.reportForTask === 'function') {
      try {
        report = N.runs.reportForTask(target.id);
      } catch (err) {
        report = null;
      }
    }
    if (!report) report = target.lastRun || null;
    if (!report) {
      els.tests.appendChild(h('p', 'rev-empty muted', 'No test run recorded for this task yet.'));
      els.openReport.hidden = true;
      return;
    }
    const head = h('div', 'rev-test-head');
    head.append(
      h('span', '', N.runCore ? N.runCore.runKindLabel(report.kind) : report.kind),
      h('span', 'status-pill rev-test-status status-' + report.status,
        N.runCore ? N.runCore.runStatusLabel(report.status) : report.status),
    );
    els.tests.appendChild(head);
    const parts = [];
    if (report.command) parts.push(report.command);
    if (report.errors && report.errors.length) {
      parts.push(report.errors.length + (report.errors.length === 1 ? ' error' : ' errors'));
    }
    if (report.exitCode != null && report.status !== 'passed') parts.push('exit ' + report.exitCode);
    if (report.endedAt) parts.push(ago(report.endedAt));
    if (parts.length) els.tests.appendChild(h('div', 'muted', parts.join(' · ')));
    els.openReport.hidden = false;
  }

  function renderTop() {
    const review = state.review;
    const files = review && Array.isArray(review.files) ? review.files : [];
    const selected = Array.from(state.selected);
    let additions = 0;
    let deletions = 0;
    for (const file of files) {
      additions += Number(file.additions) || 0;
      deletions += Number(file.deletions) || 0;
    }
    els.summary.textContent = review
      ? files.length + (files.length === 1 ? ' changed file' : ' changed files')
        + ' · +' + additions + ' \u2212' + deletions + ' · ' + selected.length
        + ' selected for merge'
      : (state.loading ? 'Loading…' : '');
    els.selectAll.checked = files.length > 0 && selected.length === files.length;
    els.selectAll.indeterminate = selected.length > 0 && selected.length < files.length;
    els.selectAll.disabled = !files.length;
    els.merge.disabled = !!state.loading || !review || selected.length === 0;
    els.remove.hidden = !(review && currentTarget());
  }

  function renderFiles() {
    els.files.replaceChildren();
    const review = state.review;
    const files = review && Array.isArray(review.files) ? review.files : [];
    els.filesCount.textContent = files.length ? String(files.length) : '';
    if (!files.length) {
      els.files.appendChild(h('p', 'rev-empty muted', review
        ? 'This worktree has no changes against the destination branch.'
        : (state.loading ? 'Loading changes…' : 'Choose a worktree to review its changes.')));
      return;
    }
    for (const file of files) {
      const row = h('div', 'rev-file' + (state.previewPath === file.path ? ' previewing' : ''));
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = state.selected.has(file.path);
      check.title = 'Include in merge';
      check.setAttribute('aria-label', 'Include ' + file.path + ' in merge');
      check.addEventListener('change', () => {
        if (check.checked) state.selected.add(file.path);
        else state.selected.delete(file.path);
        renderTop();
      });
      const main = h('button', 'rev-file-main');
      main.type = 'button';
      main.title = 'Preview ' + file.path;
      main.addEventListener('click', () => {
        state.previewPath = file.path;
        renderFiles();
        renderPreview();
      });
      const top = h('span', 'rev-file-top');
      top.append(
        h('span', 'rev-status ' + file.status, Core.statusGlyph(file.status) + ' ' + Core.statusLabel(file.status)),
        h('span', 'rev-file-path', file.path),
      );
      const metaParts = [];
      if (file.additions) metaParts.push('+' + file.additions);
      if (file.deletions) metaParts.push('\u2212' + file.deletions);
      if (file.committed) metaParts.push('committed');
      if (file.uncommitted) metaParts.push('uncommitted');
      if (file.status === 'added') metaParts.push('new file');
      const meta = h('span', 'rev-file-meta');
      meta.append(h('span', '', metaParts.join(' · ')));
      if (file.conflict || file.target_changed) {
        meta.append(h('span', 'rev-conflict', ' · conflict with ' + (review ? review.target_branch : 'destination')));
      }
      main.append(top, meta);
      row.append(check, main);
      els.files.appendChild(row);
    }
  }

  function renderPreview() {
    els.preview.replaceChildren();
    const review = state.review;
    const files = review && Array.isArray(review.files) ? review.files : [];
    const file = files.find((item) => item.path === state.previewPath) || null;
    if (!file) {
      els.previewPath.textContent = 'Preview';
      els.previewPath.title = '';
      els.previewMeta.textContent = '';
      els.preview.appendChild(h('div', 'rev-empty muted', 'Select a changed file to preview its diff.'));
      return;
    }
    els.previewPath.textContent = file.path;
    els.previewPath.title = file.path;
    els.previewMeta.textContent = Core.statusLabel(file.status)
      + ' · +' + (Number(file.additions) || 0) + ' \u2212' + (Number(file.deletions) || 0)
      + (file.conflict || file.target_changed ? ' · conflict with ' + review.target_branch : '');
    const rows = Core.parsePatch(file.patch || '', 2500);
    if (!rows.length) {
      els.preview.appendChild(h('div', 'rev-empty muted', 'No text preview is available for this file.'));
      return;
    }
    for (const row of rows) {
      const line = h('div', 'rev-diff-row ' + row.type, row.text === '' ? ' ' : row.text);
      line.setAttribute('dir', 'auto');
      els.preview.appendChild(line);
    }
  }

  function renderResult() {
    const result = state.result;
    els.result.hidden = !result;
    if (!result) return;
    const status = result.status || '';
    els.result.className = status === 'merged' || status === 'removed' ? 'merged' : status === 'blocked' ? '' : 'error';
    if (status === 'merged') {
      els.resultTitle.textContent = 'Merged into ' + (result.target_branch || 'the destination branch');
    } else if (status === 'removed') {
      els.resultTitle.textContent = 'Worktree removed';
    } else if (status === 'blocked' && result.reason === 'local-changes') {
      els.resultTitle.textContent = 'Local changes on ' + (result.target_branch || 'the destination branch');
    } else if (status === 'blocked' && result.reason === 'conflicts') {
      els.resultTitle.textContent = 'Conflicts with ' + (result.target_branch || 'the destination branch');
    } else {
      els.resultTitle.textContent = 'Merge stopped';
    }
    els.resultText.textContent = result.message || '';
    els.resultList.replaceChildren();
    let items = [];
    if (status === 'blocked' && result.reason === 'local-changes') {
      items = Array.isArray(result.local_changes) ? result.local_changes : [];
    } else if (status === 'blocked' && result.reason === 'conflicts') {
      items = Array.isArray(result.conflicts) ? result.conflicts.map((item) => item.path || item) : [];
    } else if (status === 'merged') {
      items = Array.isArray(result.files) ? result.files : [];
    }
    for (const item of items.slice(0, 60)) {
      els.resultList.appendChild(h('li', '', String(item)));
    }
    els.resultList.hidden = !items.length;
    els.stashMerge.hidden = !(status === 'blocked' && result.reason === 'local-changes');
    els.overwriteMerge.hidden = !(status === 'blocked' && result.reason === 'conflicts');
  }

  function renderAll() {
    const target = currentTarget();
    els.repo.textContent = state.review ? state.review.repo : (state.repo || projectRoot());
    els.repo.title = els.repo.textContent;
    els.target.value = state.targetKey;
    els.error.textContent = state.error || '';
    renderInfo();
    renderTests();
    renderTop();
    renderFiles();
    renderPreview();
    renderResult();
  }

  function openMergeConfirm(mode) {
    const review = state.review;
    const target = currentTarget();
    if (!review || !target) return;
    const files = Array.from(state.selected);
    if (!files.length) {
      setError('Select at least one file to merge.');
      renderAll();
      return;
    }
    state.confirmMode = mode === 'overwrite' ? 'overwrite' : 'merge';
    const conflicts = review.files.filter((file) => file.conflict && files.includes(file.path)).map((file) => file.path);
    const lines = state.confirmMode === 'overwrite' ? conflicts : files;
    els.confirmTitle.textContent = state.confirmMode === 'overwrite' ? 'Confirm conflict resolution' : 'Confirm merge';
    els.confirmText.textContent = Core.confirmSummary({
      mode: state.confirmMode,
      files,
      conflicts,
      branch: review.branch,
      target: review.target_branch,
    });
    els.confirmList.textContent = lines.map((file) => '- ' + file).join('\n');
    els.confirmList.hidden = !lines.length;
    els.confirmWarning.textContent = state.confirmMode === 'overwrite'
      ? 'The worktree versions will replace the destination branch versions of these files.'
      : (conflicts.length
        ? conflicts.length + (conflicts.length === 1 ? ' selected file is' : ' selected files are') + ' also changed on ' + review.target_branch + '; expect a conflict step.'
        : 'This creates one commit on ' + review.target_branch + '.');
    els.confirmBtn.textContent = state.confirmMode === 'overwrite'
      ? 'Overwrite and merge'
      : 'Merge into ' + review.target_branch;
    els.confirmDialog.showModal();
  }

  async function runMerge(options) {
    const review = state.review;
    const target = currentTarget();
    if (!review || !target || state.loading) return;
    const files = Array.from(state.selected);
    if (!files.length) {
      setError('Select at least one file to merge.');
      renderAll();
      return;
    }
    const overwrite = !!(options && options.overwrite);
    const stash = !!(options && options.stash);
    state.loading = true;
    setError('');
    state.result = null;
    renderAll();
    const message = Core.defaultMergeMessage({
      taskTitle: target.kind === 'task' ? target.title : '',
      branch: review.branch,
      target: review.target_branch,
    });
    try {
      const result = await invoke('git_merge_selected', {
        repo: state.repo || projectRoot(),
        worktree: target.worktree,
        target: review.target_branch,
        files,
        message,
        overwrite,
        stash,
      });
      state.result = result;
      state.loading = false;
      if (result && result.status === 'merged') {
        await loadReview();
      } else {
        renderAll();
      }
    } catch (err) {
      state.loading = false;
      state.result = { status: 'error', message: errText(err) };
      renderAll();
    }
  }

  async function requestFix() {
    const review = state.review;
    const target = currentTarget();
    if (!target) return;
    els.fixNote.textContent = '';
    const allPaths = review && Array.isArray(review.files) ? review.files.map((file) => file.path) : [];
    const selected = Array.from(state.selected);
    const prompt = Core.buildReviewPrompt({
      taskTitle: target.kind === 'task' ? target.title : '',
      branch: review ? review.branch : target.branch,
      target: review ? review.target_branch : '',
      files: selected.length ? selected : allPaths,
      conflicts: review && Array.isArray(review.conflicts) ? review.conflicts.map((item) => item.path) : [],
      localChanges: review && Array.isArray(review.target_dirty) ? review.target_dirty : [],
      feedback: els.feedback.value,
    });
    try {
      let to = '';
      if (target.kind === 'task') {
        const tasks = N.board && N.board.runTasks ? N.board.runTasks() : [];
        const live = tasks.find((task) => task.id === target.id && task.active);
        if (!live) throw new Error('The task agent is not running. Start the task first.');
        if (!N.board || typeof N.board.sendTaskFeedback !== 'function') {
          throw new Error('The task agent is not available.');
        }
        to = await N.board.sendTaskFeedback(target.id, prompt);
      } else {
        const session = N.sessions && typeof N.sessions.find === 'function' ? N.sessions.find(target.id) : null;
        if (!session || session.exited) throw new Error('The agent is no longer running.');
        if (!N.sessions.send(session, prompt)) throw new Error('The agent did not accept the message.');
        to = session.name || 'agent';
      }
      els.fixNote.textContent = 'Fix request sent to ' + to + '.';
      els.feedback.value = '';
    } catch (err) {
      els.fixNote.textContent = errText(err);
    }
  }

  function openRemoveDialog() {
    const target = currentTarget();
    const review = state.review;
    if (!target || !review || state.loading) return;
    state.removeInfo = { target, review };
    els.removeText.textContent = 'Remove the worktree ' + review.worktree + ' on branch ' + review.branch + '?';
    els.removeBranchLabel.textContent = 'Also delete branch ' + review.branch;
    els.removeBranchCheck.checked = false;
    els.removeError.textContent = '';
    els.removeDialog.showModal();
  }

  async function confirmRemove() {
    const info = state.removeInfo;
    if (!info) return;
    els.removeConfirm.disabled = true;
    els.removeError.textContent = '';
    try {
      const message = await invoke('git_remove_worktree', {
        repo: state.repo || projectRoot(),
        worktree: info.target.worktree,
        branch: info.review.branch,
        delete: els.removeBranchCheck.checked,
      });
      els.removeDialog.close();
      state.removeInfo = null;
      state.targetKey = '';
      state.review = null;
      state.previewPath = '';
      await refreshAll(false);
      state.result = {
        status: 'removed',
        message,
        files: [],
        conflicts: [],
        local_changes: [],
      };
      renderAll();
    } catch (err) {
      els.removeError.textContent = errText(err);
    } finally {
      els.removeConfirm.disabled = false;
    }
  }

  function show() {
    refreshAll(true).catch(() => {});
  }

  els.refresh.addEventListener('click', () => { refreshAll(true).catch(() => {}); });
  els.target.addEventListener('change', () => {
    state.targetKey = els.target.value;
    state.review = null;
    state.selected = new Set();
    state.previewPath = '';
    state.result = null;
    setError('');
    loadReview().catch(() => {});
  });
  els.selectAll.addEventListener('change', () => {
    const review = state.review;
    const paths = review && Array.isArray(review.files) ? review.files.map((file) => file.path) : [];
    state.selected = els.selectAll.checked ? new Set(paths) : new Set();
    renderTop();
    renderFiles();
  });
  els.merge.addEventListener('click', () => openMergeConfirm('merge'));
  els.confirmCancel.addEventListener('click', () => els.confirmDialog.close());
  els.confirmBtn.addEventListener('click', () => {
    const mode = state.confirmMode;
    els.confirmDialog.close();
    runMerge(mode === 'overwrite' ? { overwrite: true } : {}).catch(() => {});
  });
  els.stashMerge.addEventListener('click', () => { runMerge({ stash: true }).catch(() => {}); });
  els.overwriteMerge.addEventListener('click', () => openMergeConfirm('overwrite'));
  els.requestFix.addEventListener('click', () => { requestFix().catch(() => {}); });
  els.openReport.addEventListener('click', () => {
    const target = currentTarget();
    if (!target || target.kind !== 'task') return;
    if (N.runs && typeof N.runs.openReport === 'function') N.runs.openReport(target.id);
  });
  els.remove.addEventListener('click', openRemoveDialog);
  els.removeCancel.addEventListener('click', () => els.removeDialog.close());
  els.removeConfirm.addEventListener('click', () => { confirmRemove().catch(() => {}); });

  N.reviewer = { show };
})();
