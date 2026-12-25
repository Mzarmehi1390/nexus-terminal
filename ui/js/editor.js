(() => {
  'use strict';

  // The project editor: lazy file tree, quick open, tabs in one or two columns,
  // CodeMirror editing with folding and multiple cursors, in-file and
  // project-wide find and replace, disk-change comparison, and attaching a
  // selection with its file path to a project task.

  const N = window.Nexus;
  const { $, $$, h, icon } = N.util;
  const invoke = N.bridge.invoke;
  const Core = N.editorCore;

  const CHUNK = 256 * 1024;
  const TREE_PAGE = 200;
  const QUICK_LIMIT = 50;
  const INDEX_LIMIT = 5000;
  const STORE_KEY = 'nexus.editor.v1';
  const ROOT_KEY = 'nexus.editorRoot.v1';
  const POLL_MS = 3000;
  const MAX_RESTORE_TABS = 24;
  const CONFLICT_READ_MAX = 4 * 1024 * 1024;
  const DIFF_ROW_LIMIT = 2500;
  const FIND_MATCH_LIMIT = 2000;

  let WORD_RE;
  try {
    WORD_RE = new RegExp('[\\p{L}\\p{N}_]', 'u');
  } catch (err) {
    WORD_RE = /[\w\u0600-\u06FF]/;
  }

  const els = {
    editor: $('#editor'),
    shell: $('#editor-shell'),
    rootName: $('#edit-root-name'),
    rootPath: $('#edit-root-path'),
    openFolder: $('#edit-open-folder'),
    useProject: $('#edit-use-project'),
    quickOpen: $('#edit-quick-open'),
    findFiles: $('#edit-find-files'),
    split: $('#edit-split'),
    direction: $('#edit-direction'),
    attach: $('#edit-attach'),
    save: $('#edit-save'),
    saveAll: $('#edit-save-all'),
    banner: $('#edit-banner'),
    main: $('#editor-main'),
    treePane: $('#edit-tree-pane'),
    treeRefresh: $('#edit-tree-refresh'),
    tree: $('#edit-tree'),
    treeDivider: $('#edit-tree-divider'),
    searchPane: $('#edit-search-pane'),
    searchClose: $('#edit-search-close'),
    searchQuery: $('#edit-search-query'),
    searchReplace: $('#edit-search-replace'),
    searchCase: $('#edit-search-case'),
    searchWord: $('#edit-search-word'),
    searchRun: $('#edit-search-run'),
    searchReplaceAll: $('#edit-search-replace-all'),
    searchStatus: $('#edit-search-status'),
    searchResults: $('#edit-search-results'),
    work: $('#editor-work'),
    findBar: $('#edit-findbar'),
    findInput: $('#edit-find-input'),
    findCase: $('#edit-find-case'),
    findWord: $('#edit-find-word'),
    findPrev: $('#edit-find-prev'),
    findNext: $('#edit-find-next'),
    findCount: $('#edit-find-count'),
    replaceInput: $('#edit-replace-input'),
    replaceOne: $('#edit-replace-one'),
    replaceAll: $('#edit-replace-all'),
    findClose: $('#edit-find-close'),
    panes: $('#editor-panes'),
    paneDivider: $('#edit-pane-divider'),
    statusFile: $('#edit-status-file'),
    statusMsg: $('#edit-status-msg'),
    statusDir: $('#edit-status-dir'),
    statusMode: $('#edit-status-mode'),
    statusCursor: $('#edit-status-cursor'),
    statusSize: $('#edit-status-size'),
    quick: $('#edit-quick'),
    quickInput: $('#edit-quick-input'),
    quickList: $('#edit-quick-list'),
    quickNote: $('#edit-quick-note'),
    folderDialog: $('#editor-folder-dialog'),
    folderForm: $('#editor-folder-form'),
    folderInput: $('#editor-folder-input'),
    folderBrowse: $('#editor-folder-browse'),
    folderError: $('#editor-folder-error'),
    folderCancel: $('#editor-folder-cancel'),
    conflictDialog: $('#conflict-dialog'),
    conflictInfo: $('#conflict-info'),
    conflictDiff: $('#conflict-diff'),
    conflictClose: $('#conflict-close'),
    conflictReload: $('#conflict-reload'),
    conflictKeep: $('#conflict-keep'),
    conflictSave: $('#conflict-save'),
    attachDialog: $('#attach-dialog'),
    attachForm: $('#attach-form'),
    attachPath: $('#attach-path'),
    attachLines: $('#attach-lines'),
    attachPreview: $('#attach-preview'),
    attachTarget: $('#attach-target'),
    attachNote: $('#attach-note'),
    attachError: $('#attach-error'),
    attachCancel: $('#attach-cancel'),
    attachConfirm: $('#attach-confirm'),
  };

  const state = {
    initialized: false,
    initializing: false,
    root: '',
    rootName: '',
    treeRoot: null,
    treeLoading: false,
    panes: [],
    activePane: 0,
    split: false,
    splitFrac: 50,
    files: new Map(),
    docTabs: new Map(),
    wrap: false,
    index: null,
    quick: {
      open: false,
      all: [],
      items: [],
      sel: 0,
      token: 0,
      truncated: false,
      loading: false,
    },
    search: {
      open: false,
      busy: false,
    },
    find: {
      open: false,
      query: '',
      replacement: '',
      sensitive: false,
      word: false,
      cache: null,
    },
    attachRef: null,
    conflictTab: null,
    polling: false,
    restoring: false,
    toastTimer: 0,
    sessionTimer: 0,
    findTimer: 0,
  };

  function errText(err) {
    return err && err.message ? err.message : String(err);
  }

  function setStatusMessage(text, kind) {
    if (state.toastTimer) clearTimeout(state.toastTimer);
    els.statusMsg.textContent = text || '';
    els.statusMsg.className = 'ed-status-msg' + (kind ? ' ' + kind : '');
    if (text) {
      state.toastTimer = setTimeout(() => {
        els.statusMsg.textContent = '';
        els.statusMsg.className = 'ed-status-msg';
      }, kind === 'error' ? 10000 : 6000);
    }
  }

  function activePane() {
    return state.panes[state.activePane] || state.panes[0] || null;
  }

  function activeTab() {
    const pane = activePane();
    return pane && pane.active ? pane.active : null;
  }

  function paneForCm(cm) {
    return state.panes.find((pane) => pane.cm === cm) || null;
  }

  function tabForCm(cm) {
    const pane = paneForCm(cm);
    return pane && pane.active && pane.cm.getDoc() === pane.active.doc ? pane.active : null;
  }

  function relativeToRoot(path) {
    return Core.relativeTo(state.root, path);
  }

  function currentDirection(tab) {
    if (!tab) return 'ltr';
    return tab.direction === 'auto' ? (tab.autoDirection || 'ltr') : tab.direction;
  }

  function updateDirectionButton() {
    const tab = activeTab();
    if (!tab) {
      els.direction.textContent = 'Dir: Auto';
      els.direction.disabled = true;
      els.direction.title = 'Text direction for the active file';
      return;
    }
    els.direction.disabled = false;
    const pref = Core.normalizeDirectionPref(tab.direction);
    const label = pref === 'auto' ? 'Auto' : pref === 'ltr' ? 'LTR' : 'RTL';
    els.direction.textContent = 'Dir: ' + label;
    els.direction.title = 'Text direction: ' + label + ' (applied ' + currentDirection(tab).toUpperCase()
      + '). Auto keeps code left-to-right and Persian prose right-to-left. Click to change.';
  }

  function updateSaveButtons() {
    const tab = activeTab();
    const anyDirty = Array.from(state.files.values()).some((item) => item.dirty && !item.error && !item.binary);
    els.save.disabled = !tab || !!tab.error || tab.binary;
    els.saveAll.disabled = !anyDirty;
  }

  function updateStatus() {
    const tab = activeTab();
    if (!tab) {
      els.statusFile.textContent = state.root ? (state.rootName || state.root) : 'No folder open';
      els.statusFile.title = state.root || '';
      els.statusDir.textContent = '';
      els.statusMode.textContent = '';
      els.statusCursor.textContent = '';
      els.statusSize.textContent = '';
      updateSaveButtons();
      updateDirectionButton();
      return;
    }
    let label = tab.rel || tab.name;
    if (tab.dirty) label += ' •';
    if (tab.diskChanged) label += ' (changed on disk)';
    if (tab.binary) label += ' (binary preview)';
    if (tab.error) label += ' (error)';
    els.statusFile.textContent = label;
    els.statusFile.title = tab.path;
    const pane = state.panes[tab.pane];
    if (pane) {
      const cm = pane.cm;
      const sels = cm.listSelections();
      const head = sels[0] ? sels[0].head : cm.getCursor();
      let cursorText = 'Ln ' + (head.line + 1) + ', Col ' + (head.ch + 1);
      if (sels.length > 1) {
        cursorText = sels.length + ' cursors · ' + cursorText;
      } else {
        const sel = cm.getSelection();
        if (sel) {
          const lines = sel.split('\n').length;
          cursorText += ' · ' + sel.length + ' chars' + (lines > 1 ? ' (' + lines + ' lines)' : '') + ' selected';
        }
      }
      els.statusCursor.textContent = cursorText;
    }
    els.statusMode.textContent = Core.languageName(tab.path);
    let sizeText = Core.formatBytes(tab.total || tab.loaded || 0);
    if (!tab.eof) sizeText += ' · ' + Core.formatBytes(tab.loaded) + ' loaded';
    els.statusSize.textContent = sizeText;
    const dir = currentDirection(tab);
    els.statusDir.textContent = 'Direction ' + dir.toUpperCase() + (tab.direction === 'auto' ? ' (auto)' : '');
    updateSaveButtons();
    updateDirectionButton();
  }

  function paintActivePane() {
    for (const pane of state.panes) {
      if (!pane) continue;
      pane.el.classList.toggle('active', pane.index === state.activePane);
    }
  }

  function setActivePane(index) {
    if (!state.panes[index]) return;
    if (!state.split && index !== 0) return;
    if (state.activePane === index) return;
    state.activePane = index;
    paintActivePane();
    updateBanner();
    updateStatus();
    paintTreeActive();
  }

  function saveSessionSoon() {
    if (!state.initialized || state.restoring) return;
    if (state.sessionTimer) clearTimeout(state.sessionTimer);
    state.sessionTimer = setTimeout(saveSession, 450);
  }

  function saveSession() {
    if (!state.initialized || state.restoring) return;
    try {
      const data = {
        root: state.root,
        split: state.split,
        splitFrac: state.splitFrac,
        activePane: state.activePane,
        panes: state.panes.map((pane) => ({
          tabs: pane.tabs.map((tab) => tab.path),
          active: pane.active ? pane.active.path : '',
        })),
      };
      localStorage.setItem(STORE_KEY, JSON.stringify(data));
    } catch (err) {
      // Storage unavailable or full: the editor keeps working without saved tabs.
    }
  }

  function persistRoot() {
    try {
      localStorage.setItem(ROOT_KEY, state.root || '');
    } catch (err) {
      // Storage unavailable; the folder lasts for this session.
    }
  }

  function readSession() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) return null;
      const data = JSON.parse(raw);
      return data && typeof data === 'object' ? data : null;
    } catch (err) {
      return null;
    }
  }

  function updateRootUi() {
    if (!state.root) {
      els.rootName.textContent = 'No folder open';
      els.rootPath.textContent = '';
      els.rootPath.title = '';
    } else {
      els.rootName.textContent = state.rootName || Core.baseName(state.root);
      els.rootPath.textContent = state.root;
      els.rootPath.title = state.root;
    }
    const proj = N.board && N.board.activeProject ? N.board.activeProject() : null;
    const differs = !!(proj && proj.path && Core.pathKey(proj.path) !== Core.pathKey(state.root));
    els.useProject.hidden = !differs;
    if (differs) els.useProject.title = 'Use ' + proj.name + ' (' + proj.path + ')';
    updateDirectionButton();
    updateStatus();
  }

  function applyPaneTabOptions(pane, tab) {
    if (!pane || !tab) return;
    const dir = currentDirection(tab);
    tab.directionResolved = dir;
    if (pane.cm.getOption('direction') !== dir) pane.cm.setOption('direction', dir);
    const readOnly = !!(tab.error || tab.binary);
    if (!!pane.cm.getOption('readOnly') !== readOnly) pane.cm.setOption('readOnly', readOnly);
    if (!!pane.cm.getOption('lineWrapping') !== state.wrap) pane.cm.setOption('lineWrapping', state.wrap);
  }

  function makeKeymap() {
    return {
      'Ctrl-S': (cm) => { const tab = tabForCm(cm); if (tab) saveTab(tab); },
      'Cmd-S': (cm) => { const tab = tabForCm(cm); if (tab) saveTab(tab); },
      'Shift-Ctrl-S': () => saveAll(),
      'Ctrl-P': () => openQuickOpen(),
      'Cmd-P': () => openQuickOpen(),
      'Ctrl-F': () => openFind(false),
      'Cmd-F': () => openFind(false),
      'Ctrl-H': () => openFind(true),
      'Cmd-H': () => openFind(true),
      'Ctrl-Shift-F': () => toggleProjectSearch(true),
      'Shift-Ctrl-F': () => toggleProjectSearch(true),
      'Ctrl-D': (cm) => addNextOccurrence(cm),
      'Cmd-D': (cm) => addNextOccurrence(cm),
      'Ctrl-Alt-Down': (cm) => addCursorVertical(cm, 1),
      'Ctrl-Alt-Up': (cm) => addCursorVertical(cm, -1),
      'Alt-Z': (cm) => toggleWrap(cm),
      'Ctrl-/': (cm) => { if (CodeMirror.commands.toggleComment) CodeMirror.commands.toggleComment(cm); },
      'Cmd-/': (cm) => { if (CodeMirror.commands.toggleComment) CodeMirror.commands.toggleComment(cm); },
      'Ctrl-W': (cm) => { const tab = tabForCm(cm); if (tab) closeTab(tab); },
      'Cmd-W': (cm) => { const tab = tabForCm(cm); if (tab) closeTab(tab); },
      'Ctrl-PageDown': (cm) => cycleTab(cm, 1),
      'Ctrl-PageUp': (cm) => cycleTab(cm, -1),
      'Ctrl-Tab': (cm) => cycleTab(cm, 1),
      'Shift-Ctrl-Tab': (cm) => cycleTab(cm, -1),
      Esc: (cm) => {
        if (state.quick.open) { closeQuickOpen(); return; }
        if (state.find.open) { closeFind(); return; }
        if (cm.listSelections().length > 1) cm.execCommand('singleSelection');
      },
    };
  }

  function createPane(index) {
    const node = $$('.edit-pane')[index];
    if (!node) return null;
    const pane = {
      index,
      el: node,
      tabsEl: $('.edit-pane-tabs', node),
      bodyEl: $('.edit-pane-body', node),
      cmHost: $('.edit-cm-host', node),
      emptyEl: $('.edit-pane-empty', node),
      cm: null,
      tabs: [],
      active: null,
    };
    pane.cm = CodeMirror(pane.cmHost, {
      mode: 'text/plain',
      lineNumbers: true,
      lineWrapping: false,
      indentUnit: 2,
      tabSize: 2,
      indentWithTabs: false,
      smartIndent: true,
      matchBrackets: true,
      autoCloseBrackets: true,
      styleActiveLine: true,
      foldGutter: true,
      gutters: ['CodeMirror-linenumbers', 'CodeMirror-foldgutter'],
      direction: 'ltr',
      rtlMoveVisually: true,
      viewportMargin: 12,
      spellcheck: false,
      extraKeys: makeKeymap(),
    });
    const cm = pane.cm;
    cm.on('change', () => {
      const tab = state.docTabs.get(cm.getDoc());
      if (!tab) return;
      tab.rev += 1;
      if (tab.suppress) return;
      if (!tab.dirty && !tab.binary && !tab.error) {
        tab.dirty = true;
        renderTabs(tab.pane);
        if (state.activePane === tab.pane && pane.active === tab) {
          updateBanner();
          updateStatus();
        }
        saveSessionSoon();
      }
      if (state.find.open && pane.active === tab) scheduleFindCount();
    });
    cm.on('cursorActivity', () => {
      if (state.activePane === pane.index && pane.active) updateStatus();
    });
    cm.on('focus', () => {
      if (state.activePane !== pane.index) setActivePane(pane.index);
    });
    node.addEventListener('mousedown', () => {
      if (state.activePane !== index) setActivePane(index);
    });
    return pane;
  }

  function initialize() {
    if (state.initialized || state.initializing) return;
    state.initializing = true;
    const nodes = $$('.edit-pane');
    nodes.forEach((node, index) => {
      const pane = createPane(index);
      if (pane) state.panes.push(pane);
    });
    attachEvents();
    paintActivePane();
    state.initialized = true;
    state.initializing = false;
    restoreSession().catch(() => {});
    setInterval(() => {
      if (state.initialized && N.store.view === 'editor' && !document.hidden && state.root) {
        checkDiskChanges();
      }
    }, POLL_MS);
    window.addEventListener('resize', () => {
      if (state.initialized) resizeCms();
    });
    window.addEventListener('focus', () => {
      if (state.initialized && N.store.view === 'editor') checkDiskChanges();
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && state.initialized && N.store.view === 'editor') checkDiskChanges();
    });
  }

  // ---------------------------------------------------------------------------
  // Tabs and panes
  // ---------------------------------------------------------------------------

  function renderTabs(paneIndex) {
    const pane = state.panes[paneIndex];
    if (!pane) return;
    pane.tabsEl.replaceChildren();
    for (const tab of pane.tabs) {
      const active = pane.active === tab;
      const el = h('div', 'ed-tab' + (active ? ' active' : ''));
      el.setAttribute('role', 'tab');
      el.setAttribute('aria-selected', active ? 'true' : 'false');
      el.tabIndex = active ? 0 : -1;
      el.title = (tab.rel || tab.path) + (tab.dirty ? ' — unsaved changes' : '');
      el.dataset.tabKey = tab.key;
      el.appendChild(h('span', 'ed-tab-name', tab.name));
      if (tab.binary) el.appendChild(h('span', 'ed-tab-tag', 'binary'));
      if (tab.diskChanged) {
        const warn = h('span', 'ed-tab-warn', '!');
        warn.title = 'Changed on disk';
        el.appendChild(warn);
      }
      if (tab.dirty) {
        const dot = h('span', 'ed-tab-dot');
        dot.title = 'Unsaved changes';
        el.appendChild(dot);
      }
      const close = h('button', 'ed-tab-close');
      close.type = 'button';
      close.title = 'Close ' + tab.name;
      close.setAttribute('aria-label', 'Close ' + tab.name);
      close.appendChild(icon('x'));
      close.addEventListener('click', (event) => {
        event.stopPropagation();
        closeTab(tab);
      });
      el.appendChild(close);
      el.addEventListener('click', (event) => {
        if (event.button === 0) activateTab(paneIndex, tab, true);
      });
      el.addEventListener('auxclick', (event) => {
        if (event.button === 1) {
          event.preventDefault();
          closeTab(tab);
        }
      });
      el.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          activateTab(paneIndex, tab, true);
        }
      });
      pane.tabsEl.appendChild(el);
    }
    const activeEl = pane.tabsEl.querySelector('.ed-tab.active');
    if (activeEl && activeEl.scrollIntoView) {
      try {
        activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      } catch (err) {
        // Older webviews ignore the options object.
      }
    }
  }

  function updatePaneEmpty(pane) {
    if (!pane) return;
    const has = !!(pane.active && pane.tabs.length);
    pane.emptyEl.hidden = has;
  }

  function showTabInPane(pane, tab) {
    if (!pane || !tab) return;
    const cm = pane.cm;
    if (pane.active && pane.active !== tab) {
      const info = cm.getScrollInfo();
      pane.active.viewState = { left: info.left, top: info.top };
    }
    pane.active = tab;
    if (cm.getDoc() !== tab.doc) cm.swapDoc(tab.doc);
    tab.mode = tab.binary ? 'text/plain' : Core.mimeForPath(tab.path);
    cm.setOption('mode', tab.mode);
    applyPaneTabOptions(pane, tab);
    if (tab.viewState) {
      try {
        cm.scrollTo(tab.viewState.left, tab.viewState.top);
      } catch (err) {
        // Ignore scroll restoration failures.
      }
    }
    renderTabs(pane.index);
    updatePaneEmpty(pane);
    paintActivePane();
    updateBanner();
    updateStatus();
    paintTreeActive();
    if (state.find.open) scheduleFindCount();
    saveSessionSoon();
  }

  function activateTab(paneIndex, tab, focus) {
    const pane = state.panes[paneIndex];
    if (!pane || !tab || !pane.tabs.includes(tab)) return;
    if (!state.split && paneIndex !== 0) return;
    const changedPane = state.activePane !== paneIndex;
    state.activePane = paneIndex;
    if (changedPane) paintActivePane();
    showTabInPane(pane, tab);
    if (focus && N.store.view === 'editor') {
      requestAnimationFrame(() => {
        try {
          pane.cm.refresh();
          pane.cm.focus();
        } catch (err) {
          // The editor can be hidden while switching views.
        }
      });
    }
  }

  function cycleTab(cm, dir) {
    const pane = paneForCm(cm);
    if (!pane || pane.tabs.length < 2) return;
    const current = pane.tabs.indexOf(pane.active);
    const next = (current + dir + pane.tabs.length) % pane.tabs.length;
    activateTab(pane.index, pane.tabs[next], true);
  }

  async function openFile(path, opts = {}) {
    if (!path) return null;
    const key = Core.pathKey(path);
    const existing = state.files.get(key);
    if (existing) {
      if (existing.error && !existing.loading) {
        existing.error = '';
        existing.loading = true;
        existing.eof = true;
        await loadInitialTab(existing);
      }
      activateTab(existing.pane, existing, opts.focus !== false);
      if (opts.goto) await revealInTab(existing, opts.goto);
      return existing;
    }
    let paneIndex = typeof opts.pane === 'number' ? opts.pane : (state.split ? state.activePane : 0);
    if (paneIndex === 1 && !state.split) paneIndex = 0;
    if (!state.panes[paneIndex]) paneIndex = 0;
    const pane = state.panes[paneIndex];
    if (!pane) return null;
    const doc = CodeMirror.Doc('', 'text/plain');
    const tab = {
      key,
      path,
      rel: relativeToRoot(path) || Core.baseName(path),
      name: Core.baseName(path),
      pane: paneIndex,
      doc,
      mode: Core.mimeForPath(path),
      dirty: false,
      error: '',
      binary: false,
      loading: true,
      loadingMore: false,
      loadPromise: null,
      saving: false,
      eof: true,
      loaded: 0,
      total: 0,
      hasBaseline: false,
      baseline: { mtime_ms: 0, size: 0 },
      diskChanged: false,
      diskMissing: false,
      diskStat: null,
      direction: 'auto',
      autoDirection: 'ltr',
      directionResolved: 'ltr',
      suppress: 0,
      rev: 0,
      viewState: null,
    };
    state.files.set(key, tab);
    state.docTabs.set(doc, tab);
    pane.tabs.push(tab);
    state.activePane = paneIndex;
    activateTab(paneIndex, tab, opts.focus !== false);
    if (!opts.silent) setStatusMessage('Opening ' + tab.rel + '…');
    await loadInitialTab(tab);
    if (opts.goto) await revealInTab(tab, opts.goto);
    return tab;
  }

  function dropTabRecord(tab) {
    const pane = state.panes[tab.pane];
    if (pane) {
      const index = pane.tabs.indexOf(tab);
      if (index >= 0) pane.tabs.splice(index, 1);
      if (pane.active === tab) pane.active = null;
    }
    state.files.delete(tab.key);
    state.docTabs.delete(tab.doc);
  }

  function closeTab(tab, force) {
    if (!tab) return;
    if (!force && tab.dirty) {
      if (!window.confirm('Close ' + (tab.rel || tab.name) + ' without saving your changes?')) return;
    }
    const pane = state.panes[tab.pane];
    if (!pane) {
      dropTabRecord(tab);
      return;
    }
    const index = pane.tabs.indexOf(tab);
    const wasActive = pane.active === tab;
    dropTabRecord(tab);
    if (wasActive) {
      const next = pane.tabs[index] || pane.tabs[index - 1] || null;
      if (next) {
        activateTab(pane.index, next, true);
      } else {
        pane.cm.swapDoc(CodeMirror.Doc('', 'text/plain'));
        pane.cm.setOption('mode', 'text/plain');
        pane.cm.setOption('readOnly', false);
        renderTabs(pane.index);
        updatePaneEmpty(pane);
        paintTreeActive();
        updateBanner();
        updateStatus();
      }
    } else {
      renderTabs(pane.index);
    }
    if (state.find.open) refreshFindCount();
    saveSessionSoon();
  }

  function closeAllTabsSilent() {
    for (const pane of state.panes) {
      if (!pane) continue;
      pane.tabs = [];
      pane.active = null;
      if (pane.cm) {
        pane.cm.swapDoc(CodeMirror.Doc('', 'text/plain'));
        pane.cm.setOption('mode', 'text/plain');
        pane.cm.setOption('readOnly', false);
      }
      renderTabs(pane.index);
      updatePaneEmpty(pane);
    }
    state.files.clear();
    state.docTabs.clear();
    state.conflictTab = null;
    updateBanner();
    updateStatus();
  }

  // ---------------------------------------------------------------------------
  // Loading, saving and disk changes
  // ---------------------------------------------------------------------------

  function appendToDoc(doc, text) {
    if (!text) return;
    const last = doc.lastLine();
    const pos = { line: last, ch: doc.getLine(last).length };
    doc.replaceRange(text, pos);
  }

  function replaceDocText(tab, text) {
    const pane = state.panes[tab.pane];
    const active = !!(pane && pane.active === tab);
    const cursor = active ? pane.cm.getCursor() : null;
    tab.suppress += 1;
    try {
      tab.doc.setValue(text || '');
    } finally {
      tab.suppress -= 1;
    }
    tab.rev += 1;
    if (active && cursor) {
      const line = Math.min(cursor.line, Math.max(0, tab.doc.lineCount() - 1));
      const ch = Math.min(cursor.ch, tab.doc.getLine(line).length);
      pane.cm.setCursor({ line, ch });
    }
  }

  function refreshTabUi(tab) {
    renderTabs(tab.pane);
    const pane = state.panes[tab.pane];
    if (pane && pane.active === tab) {
      applyPaneTabOptions(pane, tab);
      updateBanner();
      updateStatus();
    } else {
      updateSaveButtons();
    }
    paintTreeActive();
  }

  async function loadInitialTab(tab) {
    try {
      const res = await invoke('editor_read_file', { path: tab.path, offset: 0, limit: CHUNK });
      replaceDocText(tab, res.content || '');
      tab.loading = false;
      tab.error = '';
      tab.loaded = res.next_offset || 0;
      tab.total = res.total || 0;
      tab.eof = !!res.eof;
      tab.binary = !!res.binary;
      tab.mode = tab.binary ? 'text/plain' : Core.mimeForPath(tab.path);
      tab.baseline = { mtime_ms: res.mtime_ms || 0, size: res.total || 0 };
      tab.hasBaseline = true;
      tab.dirty = false;
      tab.diskChanged = false;
      tab.diskMissing = false;
      tab.diskStat = null;
      tab.autoDirection = Core.autoDirection(tab.path, res.content || '');
      tab.directionResolved = tab.direction === 'auto' ? tab.autoDirection : tab.direction;
      const pane = state.panes[tab.pane];
      if (pane && pane.active === tab) {
        pane.cm.setOption('mode', tab.mode);
        applyPaneTabOptions(pane, tab);
        pane.cm.refresh();
      }
      refreshTabUi(tab);
      if (!tab.eof && pane && pane.active === tab) {
        setStatusMessage('Large file: showing the first ' + Core.formatBytes(tab.loaded) + '.', 'ok');
      }
      saveSessionSoon();
    } catch (err) {
      tab.loading = false;
      tab.error = errText(err);
      tab.eof = true;
      tab.hasBaseline = false;
      tab.mode = 'text/plain';
      tab.binary = false;
      replaceDocText(tab, 'Could not open ' + tab.path + '\n\n' + tab.error);
      tab.dirty = false;
      refreshTabUi(tab);
    }
  }

  async function loadMoreChunk(tab) {
    if (!tab || tab.eof || tab.error) return true;
    if (tab.loadPromise) return tab.loadPromise;
    tab.loadingMore = true;
    updateBanner();
    updateStatus();
    tab.loadPromise = (async () => {
      try {
        const offset = tab.loaded;
        const res = await invoke('editor_read_file', { path: tab.path, offset, limit: CHUNK });
        if (res.content) {
          tab.suppress += 1;
          try {
            appendToDoc(tab.doc, res.content);
          } finally {
            tab.suppress -= 1;
          }
          tab.rev += 1;
        }
        const next = typeof res.next_offset === 'number' ? res.next_offset : tab.total;
        if (next <= offset && !res.eof) tab.eof = true;
        tab.loaded = next;
        if (typeof res.total === 'number') tab.total = res.total;
        tab.eof = !!res.eof || tab.eof;
        if (res.binary) {
          tab.binary = true;
          tab.eof = true;
        }
        return true;
      } catch (err) {
        setStatusMessage('Cannot load more of ' + tab.rel + ': ' + errText(err), 'error');
        return false;
      } finally {
        tab.loadingMore = false;
        tab.loadPromise = null;
        refreshTabUi(tab);
      }
    })();
    return tab.loadPromise;
  }

  async function ensureFullyLoaded(tab) {
    let guard = 0;
    while (!tab.eof && guard < 4096) {
      guard += 1;
      const ok = await loadMoreChunk(tab);
      if (!ok) return false;
    }
    return tab.eof;
  }

  async function saveTab(tab, opts = {}) {
    if (!tab || tab.saving) return false;
    if (tab.error || tab.binary) {
      setStatusMessage(tab.binary ? 'Binary files open as a read-only preview.' : 'This file did not open, so it cannot be saved.', 'error');
      return false;
    }
    if (!tab.eof) {
      const loaded = await ensureFullyLoaded(tab);
      if (!loaded) return false;
    }
    if (!opts.force && tab.hasBaseline) {
      try {
        const stat = await invoke('editor_stat', { path: tab.path });
        const differs = !stat.exists || stat.size !== tab.baseline.size || stat.mtime_ms !== tab.baseline.mtime_ms;
        if (differs) {
          if (tab.dirty) {
            tab.diskChanged = true;
            tab.diskMissing = !stat.exists;
            tab.diskStat = stat;
            refreshTabUi(tab);
            openConflictDialog(tab);
            return false;
          }
          if (stat.exists) {
            await reloadTabFromDisk(tab, { silent: true });
            return true;
          }
        }
      } catch (err) {
        // If stat fails, still try to write the file.
      }
    }
    const doc = tab.doc;
    const gen = doc.changeGeneration();
    const text = doc.getValue();
    tab.saving = true;
    setStatusMessage('Saving ' + tab.rel + '…');
    let ok = false;
    try {
      const res = await invoke('editor_write_file', { path: tab.path, text });
      tab.baseline = { mtime_ms: res.mtime_ms || 0, size: res.size || 0 };
      tab.hasBaseline = true;
      tab.loaded = res.size || text.length;
      tab.total = res.size || text.length;
      tab.eof = true;
      tab.diskChanged = false;
      tab.diskMissing = false;
      tab.diskStat = null;
      tab.error = '';
      tab.dirty = !doc.isClean(gen);
      ok = true;
      setStatusMessage('Saved ' + tab.rel, 'ok');
      refreshTabUi(tab);
      saveSessionSoon();
    } catch (err) {
      setStatusMessage('Cannot save ' + tab.rel + ': ' + errText(err), 'error');
    } finally {
      tab.saving = false;
    }
    return ok;
  }

  async function saveAll() {
    const dirty = Array.from(state.files.values()).filter((tab) => tab.dirty && !tab.error && !tab.binary);
    if (!dirty.length) {
      setStatusMessage('Nothing to save.', 'ok');
      return;
    }
    for (const tab of dirty) {
      const ok = await saveTab(tab);
      if (!ok) break;
    }
  }

  async function reloadTabFromDisk(tab, opts = {}) {
    if (!tab || tab.loading || tab.saving) return false;
    try {
      const res = await invoke('editor_read_file', { path: tab.path, offset: 0, limit: CHUNK });
      replaceDocText(tab, res.content || '');
      tab.loaded = res.next_offset || 0;
      tab.total = res.total || 0;
      tab.eof = !!res.eof;
      tab.binary = !!res.binary;
      tab.mode = tab.binary ? 'text/plain' : Core.mimeForPath(tab.path);
      tab.error = '';
      tab.baseline = { mtime_ms: res.mtime_ms || 0, size: res.total || 0 };
      tab.hasBaseline = true;
      tab.dirty = false;
      tab.diskChanged = false;
      tab.diskMissing = false;
      tab.diskStat = null;
      tab.autoDirection = Core.autoDirection(tab.path, res.content || '');
      if (tab.direction === 'auto') tab.directionResolved = tab.autoDirection;
      const pane = state.panes[tab.pane];
      if (pane && pane.active === tab) {
        pane.cm.setOption('mode', tab.mode);
        applyPaneTabOptions(pane, tab);
        pane.cm.refresh();
      }
      refreshTabUi(tab);
      if (!opts.silent) setStatusMessage('Reloaded ' + tab.rel + ' from disk.', 'ok');
      saveSessionSoon();
      return true;
    } catch (err) {
      if (!opts.silent) setStatusMessage('Cannot reload ' + tab.rel + ': ' + errText(err), 'error');
      return false;
    }
  }

  async function checkDiskChanges() {
    if (state.polling || state.restoring || !state.initialized || !state.root) return;
    if (N.store.view !== 'editor' || document.hidden) return;
    state.polling = true;
    try {
      const tabs = Array.from(state.files.values());
      for (const tab of tabs) {
        if (tab.loading || tab.error || tab.binary || tab.saving) continue;
        let stat;
        try {
          stat = await invoke('editor_stat', { path: tab.path });
        } catch (err) {
          continue;
        }
        if (!stat) continue;
        if (!tab.hasBaseline) continue;
        if (!stat.exists) {
          if (!tab.diskMissing) {
            tab.diskMissing = true;
            tab.diskChanged = true;
            tab.diskStat = stat;
            refreshTabUi(tab);
          }
          continue;
        }
        if (tab.diskMissing) tab.diskMissing = false;
        const differs = stat.mtime_ms !== tab.baseline.mtime_ms || stat.size !== tab.baseline.size;
        if (differs) {
          if (!tab.dirty) {
            await reloadTabFromDisk(tab, { silent: true });
          } else if (!tab.diskChanged) {
            tab.diskChanged = true;
            tab.diskStat = stat;
            refreshTabUi(tab);
          }
        } else if (tab.diskChanged) {
          tab.diskChanged = false;
          tab.diskStat = null;
          refreshTabUi(tab);
        }
      }
    } finally {
      state.polling = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Direction, wrap and multiple cursors
  // ---------------------------------------------------------------------------

  function cycleDirection() {
    const tab = activeTab();
    if (!tab) return;
    const order = ['auto', 'ltr', 'rtl'];
    const current = Core.normalizeDirectionPref(tab.direction);
    const next = order[(order.indexOf(current) + 1) % order.length];
    tab.direction = next;
    const pane = state.panes[tab.pane];
    if (pane) {
      applyPaneTabOptions(pane, tab);
      if (pane.cm.getDoc() === tab.doc) pane.cm.refresh();
    }
    updateStatus();
    updateDirectionButton();
    setStatusMessage('Text direction: ' + next.toUpperCase()
      + (next === 'auto' ? ' (' + currentDirection(tab).toUpperCase() + ')' : ''), 'ok');
  }

  function toggleWrap(cm) {
    state.wrap = !state.wrap;
    for (const pane of state.panes) {
      if (pane && pane.cm) pane.cm.setOption('lineWrapping', state.wrap);
    }
    if (cm) cm.refresh();
    setStatusMessage(state.wrap ? 'Line wrapping on.' : 'Line wrapping off.', 'ok');
  }

  function addCursorVertical(cm, dir) {
    const sels = cm.listSelections();
    if (!sels.length) return;
    const next = [];
    for (const sel of sels) {
      const head = sel.head;
      const line = head.line + dir;
      if (line < 0 || line > cm.lastLine()) continue;
      const goal = typeof sel.goalColumn === 'number' ? sel.goalColumn : head.ch;
      const ch = Math.min(goal, cm.getLine(line).length);
      next.push({ anchor: { line, ch }, head: { line, ch }, goalColumn: goal });
    }
    if (!next.length) return;
    const merged = [];
    const seen = new Set();
    for (const range of sels.concat(next)) {
      const anchor = { line: range.anchor.line, ch: range.anchor.ch };
      const head = { line: range.head.line, ch: range.head.ch };
      const id = anchor.line + ':' + anchor.ch + '|' + head.line + ':' + head.ch;
      if (seen.has(id)) continue;
      seen.add(id);
      merged.push({ anchor, head });
    }
    merged.sort((a, b) => a.head.line - b.head.line || a.head.ch - b.head.ch);
    cm.setSelections(merged);
    cm.focus();
  }

  function addNextOccurrence(cm) {
    const sels = cm.listSelections();
    if (!sels.length) return;
    const doc = cm.getDoc();
    const primary = sels[sels.length - 1];
    const ordered = CodeMirror.cmpPos(primary.anchor, primary.head) <= 0;
    let from = ordered ? primary.anchor : primary.head;
    let to = ordered ? primary.head : primary.anchor;
    let query = doc.getRange(from, to);
    if (!query) {
      const cursor = primary.head;
      const lineText = doc.getLine(cursor.line);
      let start = cursor.ch;
      let end = cursor.ch;
      while (start > 0 && /[\w\u0600-\u06FF]/.test(lineText.charAt(start - 1))) start -= 1;
      while (end < lineText.length && /[\w\u0600-\u06FF]/.test(lineText.charAt(end))) end += 1;
      if (start === end) {
        start = 0;
        end = lineText.length;
      }
      if (start === end) return;
      from = { line: cursor.line, ch: start };
      to = { line: cursor.line, ch: end };
      query = lineText.slice(start, end);
      cm.setSelection(from, to);
      return;
    }
    if (query.includes('\n')) return;
    const cursor = doc.getSearchCursor(query, to, { caseFold: true });
    let found = cursor.findNext() ? { from: cursor.from(), to: cursor.to() } : null;
    if (!found) {
      const wrapCursor = doc.getSearchCursor(query, { line: doc.firstLine(), ch: 0 }, { caseFold: true });
      if (wrapCursor.findNext()) found = { from: wrapCursor.from(), to: wrapCursor.to() };
    }
    if (!found) return;
    const exists = sels.some((sel) => CodeMirror.cmpPos(sel.anchor, found.from) === 0
      && CodeMirror.cmpPos(sel.head, found.to) === 0);
    if (exists) return;
    const ranges = sels.map((sel) => ({
      anchor: { line: sel.anchor.line, ch: sel.anchor.ch },
      head: { line: sel.head.line, ch: sel.head.ch },
    }));
    ranges.push({ anchor: { line: found.from.line, ch: found.from.ch }, head: { line: found.to.line, ch: found.to.ch } });
    cm.setSelections(ranges, ranges.length - 1);
    cm.focus();
  }

  // ---------------------------------------------------------------------------
  // File tree
  // ---------------------------------------------------------------------------

  function makeDirNode(path, name, depth, isRoot) {
    const el = h('div', 'tree-node dir');
    el.setAttribute('role', 'treeitem');
    const row = h('button', 'tree-row');
    row.type = 'button';
    row.dataset.path = path;
    row.dataset.key = Core.pathKey(path);
    row.title = path;
    row.style.setProperty('--depth', String(depth));
    const twisty = h('span', 'tree-twisty');
    twisty.appendChild(icon('chevron-down'));
    const folderIcon = h('span', 'tree-icon');
    folderIcon.appendChild(icon('folder'));
    const label = h('span', 'tree-name', name);
    row.append(twisty, folderIcon, label);
    const children = h('div', 'tree-children');
    children.hidden = true;
    el.append(row, children);
    const node = {
      path,
      name,
      depth,
      isRoot,
      el,
      row,
      children,
      folderIcon,
      expanded: false,
      loaded: false,
      loading: false,
      eof: false,
      offset: 0,
      total: 0,
      moreRow: null,
      childNodes: [],
    };
    row.addEventListener('click', () => toggleDir(node));
    row.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowRight' && !node.expanded) {
        event.preventDefault();
        expandDir(node);
      } else if (event.key === 'ArrowLeft' && node.expanded) {
        event.preventDefault();
        collapseDir(node);
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        toggleDir(node);
      }
    });
    return node;
  }

  function paintFolderIcon(node) {
    node.folderIcon.replaceChildren(icon(node.expanded ? 'folder-open' : 'folder'));
  }

  function collapseDir(node) {
    node.expanded = false;
    node.el.classList.remove('expanded');
    node.children.hidden = true;
    paintFolderIcon(node);
  }

  async function expandDir(node) {
    node.expanded = true;
    node.el.classList.add('expanded');
    node.children.hidden = false;
    paintFolderIcon(node);
    if (!node.loaded && !node.loading) await loadDirPage(node, 0, true);
  }

  function toggleDir(node) {
    if (node.expanded) collapseDir(node);
    else expandDir(node);
  }

  function makeFileNode(path, name, depth) {
    const el = h('div', 'tree-node file');
    el.setAttribute('role', 'treeitem');
    const row = h('button', 'tree-row');
    row.type = 'button';
    row.dataset.path = path;
    row.dataset.key = Core.pathKey(path);
    row.dataset.name = name;
    row.title = path;
    row.style.setProperty('--depth', String(depth));
    const spacer = h('span', 'tree-twisty');
    const fileIcon = h('span', 'tree-icon');
    fileIcon.appendChild(icon('file-text'));
    const label = h('span', 'tree-name', name);
    row.append(spacer, fileIcon, label);
    el.appendChild(row);
    row.addEventListener('click', () => {
      openFile(path, { pane: state.split ? state.activePane : 0, focus: true });
    });
    return { el, row, path, name };
  }

  async function loadDirPage(node, offset, reset) {
    if (node.loading) return;
    node.loading = true;
    const previousMore = node.moreRow;
    if (reset) {
      node.children.replaceChildren();
      node.childNodes = [];
      node.offset = 0;
      node.loaded = false;
      node.eof = false;
      node.total = 0;
      node.moreRow = null;
      const loading = h('div', 'tree-note muted', 'Loading…');
      node.children.appendChild(loading);
    } else if (previousMore && previousMore.parentNode === node.children) {
      previousMore.remove();
    }
    try {
      const res = await invoke('editor_list_dir', { path: node.path, offset, limit: TREE_PAGE });
      if (reset) node.children.replaceChildren();
      else {
        for (const note of Array.from(node.children.querySelectorAll('.tree-note.error'))) note.remove();
      }
      node.total = res.total || 0;
      node.offset = res.next_offset != null ? res.next_offset : offset;
      node.eof = !!res.eof;
      node.loaded = true;
      let added = 0;
      for (const entry of res.entries || []) {
        added += 1;
        if (entry.is_dir) {
          const child = makeDirNode(entry.path, entry.name, node.depth + 1, false);
          node.childNodes.push(child);
          node.children.appendChild(child.el);
        } else {
          const child = makeFileNode(entry.path, entry.name, node.depth + 1);
          node.children.appendChild(child.el);
        }
      }
      if (!node.eof) {
        const more = h('button', 'tree-more', 'Show more (' + node.offset + ' of ' + node.total + ')');
        more.type = 'button';
        more.addEventListener('click', () => loadDirPage(node, node.offset, false));
        node.moreRow = more;
        node.children.appendChild(more);
      } else if (added === 0) {
        node.children.appendChild(h('div', 'tree-note muted', 'Empty folder'));
      }
    } catch (err) {
      if (reset) node.children.replaceChildren();
      else if (previousMore && previousMore.parentNode !== node.children) node.children.appendChild(previousMore);
      node.children.appendChild(h('div', 'tree-note error', errText(err)));
    } finally {
      node.loading = false;
    }
  }

  function loadTree() {
    els.tree.replaceChildren();
    state.treeRoot = null;
    state.treeLoading = true;
    if (!state.root) {
      const empty = h('div', 'tree-empty');
      empty.append(
        h('p', '', 'No folder open.'),
        h('p', 'muted', 'Choose a project folder to browse and edit its files.'),
      );
      const btn = h('button', 'primary small', 'Open folder');
      btn.type = 'button';
      btn.addEventListener('click', openFolderDialog);
      empty.appendChild(btn);
      els.tree.appendChild(empty);
      state.treeLoading = false;
      return;
    }
    const rootNode = makeDirNode(state.root, state.rootName || Core.baseName(state.root), 0, true);
    state.treeRoot = rootNode;
    els.tree.appendChild(rootNode.el);
    state.treeLoading = false;
    expandDir(rootNode).catch(() => {});
  }

  function refreshTree() {
    state.index = null;
    state.quick.all = [];
    state.quick.loading = false;
    state.quick.token += 1;
    loadTree();
    setStatusMessage('File tree refreshed.', 'ok');
  }

  function paintTreeActive() {
    const tab = activeTab();
    const key = tab ? tab.key : '';
    for (const row of $$('.tree-row', els.tree)) {
      row.classList.toggle('active', !!key && row.dataset.key === key);
    }
  }

  // ---------------------------------------------------------------------------
  // Quick open
  // ---------------------------------------------------------------------------

  async function ensureIndex() {
    const root = state.root;
    if (!root) return false;
    if (state.index && state.index.root === root) {
      state.quick.all = state.index.files;
      state.quick.truncated = !!state.index.truncated;
      return true;
    }
    const token = ++state.quick.token;
    state.quick.loading = true;
    try {
      const res = await invoke('editor_file_index', { root, limit: INDEX_LIMIT });
      if (token !== state.quick.token || root !== state.root) return false;
      state.index = {
        root,
        files: Array.isArray(res.files) ? res.files : [],
        truncated: !!res.truncated,
      };
      state.quick.all = state.index.files;
      state.quick.truncated = state.index.truncated;
      return true;
    } catch (err) {
      if (token === state.quick.token) {
        state.quick.all = [];
        els.quickNote.textContent = errText(err);
      }
      return false;
    } finally {
      if (token === state.quick.token) state.quick.loading = false;
    }
  }

  async function openQuickOpen() {
    if (!state.initialized) return;
    if (!state.root) {
      setStatusMessage('Open a folder first.', 'error');
      return;
    }
    if (state.quick.open) {
      els.quickInput.focus();
      return;
    }
    state.quick.open = true;
    els.quick.hidden = false;
    els.quickInput.value = '';
    state.quick.sel = 0;
    state.quick.items = [];
    els.quickList.replaceChildren();
    els.quickNote.textContent = 'Indexing files…';
    els.quickInput.focus();
    const hadIndex = !!(state.index && state.index.root === state.root);
    if (!hadIndex) await ensureIndex();
    if (!state.quick.open) return;
    renderQuickList();
    els.quickInput.focus();
  }

  function closeQuickOpen() {
    if (!state.quick.open) return;
    state.quick.open = false;
    els.quick.hidden = true;
    els.quickInput.value = '';
    const pane = activePane();
    if (pane && pane.active && N.store.view === 'editor') pane.cm.focus();
  }

  function paintQuickSelection() {
    const children = Array.from(els.quickList.children);
    children.forEach((child, index) => {
      const on = index === state.quick.sel;
      child.classList.toggle('selected', on);
      child.setAttribute('aria-selected', on ? 'true' : 'false');
      if (on && child.scrollIntoView) {
        try {
          child.scrollIntoView({ block: 'nearest' });
        } catch (err) {
          // Ignore.
        }
      }
    });
  }

  function renderQuickList() {
    if (!state.quick.open) return;
    if (state.quick.loading) {
      els.quickNote.textContent = 'Indexing files…';
      return;
    }
    if (!state.quick.all.length) {
      els.quickList.replaceChildren();
      state.quick.items = [];
      if (!els.quickNote.textContent || els.quickNote.textContent === 'Indexing files…') {
        els.quickNote.textContent = 'No indexed files in this folder.';
      }
      return;
    }
    const query = els.quickInput.value.trim();
    let items;
    if (query) {
      items = Core.quickFilter(state.quick.all, query, QUICK_LIMIT);
      els.quickNote.textContent = items.length
        ? 'Showing ' + items.length + (state.quick.truncated ? ' top matches (file index is limited)' : ' of ' + state.quick.all.length + ' files')
        : 'No matching files.';
    } else {
      const opened = [];
      const seen = new Set();
      for (const pane of state.panes) {
        for (const tab of pane.tabs) {
          const rel = relativeToRoot(tab.path);
          if (rel && !seen.has(rel)) {
            seen.add(rel);
            opened.push(rel);
          }
        }
      }
      const rest = state.quick.all.filter((rel) => !seen.has(rel));
      items = opened.concat(rest).slice(0, QUICK_LIMIT);
      els.quickNote.textContent = state.quick.all.length + ' files'
        + (state.quick.truncated ? ' (index limited)' : '') + ' — type to filter';
    }
    state.quick.items = items;
    if (state.quick.sel >= items.length) state.quick.sel = Math.max(0, items.length - 1);
    els.quickList.replaceChildren();
    items.forEach((rel, index) => {
      const btn = h('button', 'quick-item' + (index === state.quick.sel ? ' selected' : ''));
      btn.type = 'button';
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', index === state.quick.sel ? 'true' : 'false');
      const slash = Math.max(rel.lastIndexOf('/'), rel.lastIndexOf('\\'));
      const dir = slash >= 0 ? rel.slice(0, slash + 1) : '';
      const base = slash >= 0 ? rel.slice(slash + 1) : rel;
      btn.append(h('span', 'quick-dir', dir), h('span', 'quick-base', base));
      btn.addEventListener('click', () => chooseQuick(rel));
      btn.addEventListener('mousemove', () => {
        if (state.quick.sel !== index) {
          state.quick.sel = index;
          paintQuickSelection();
        }
      });
      els.quickList.appendChild(btn);
    });
  }

  function chooseQuick(rel) {
    closeQuickOpen();
    openFile(Core.joinPath(state.root, rel), { pane: state.split ? state.activePane : 0, focus: true });
  }

  // ---------------------------------------------------------------------------
  // Find and replace inside the active file
  // ---------------------------------------------------------------------------

  function isWordChar(ch) {
    return !!ch && WORD_RE.test(ch);
  }

  function wholeWordAt(doc, from, to) {
    const before = from.ch > 0 ? doc.getLine(from.line).charAt(from.ch - 1) : '';
    const toLine = doc.getLine(to.line);
    const after = to.ch < toLine.length ? toLine.charAt(to.ch) : '';
    return !isWordChar(before) && !isWordChar(after);
  }

  function selectionRange(cm) {
    const sels = cm.listSelections();
    if (!sels.length) return null;
    const sel = sels[0];
    return CodeMirror.cmpPos(sel.anchor, sel.head) <= 0
      ? { from: sel.anchor, to: sel.head }
      : { from: sel.head, to: sel.anchor };
  }

  function getFindMatches(tab) {
    const find = state.find;
    const key = [tab.key, tab.rev, find.query, find.sensitive ? '1' : '0', find.word ? '1' : '0'].join('|');
    if (find.cache && find.cache.key === key) return find.cache;
    const result = { key, matches: [], overflow: false };
    if (!find.query) {
      find.cache = result;
      return result;
    }
    const doc = tab.doc;
    const cursor = doc.getSearchCursor(find.query, { line: 0, ch: 0 }, { caseFold: !find.sensitive });
    while (cursor.findNext()) {
      const from = cursor.from();
      const to = cursor.to();
      if (find.word && !wholeWordAt(doc, from, to)) continue;
      if (result.matches.length >= FIND_MATCH_LIMIT) {
        result.overflow = true;
        break;
      }
      result.matches.push({
        from: { line: from.line, ch: from.ch },
        to: { line: to.line, ch: to.ch },
      });
    }
    find.cache = result;
    return result;
  }

  function syncFindState() {
    state.find.query = els.findInput.value;
    state.find.replacement = els.replaceInput.value;
    state.find.sensitive = els.findCase.getAttribute('aria-pressed') === 'true';
    state.find.word = els.findWord.getAttribute('aria-pressed') === 'true';
  }

  function paintFindToggles() {
    els.findCase.setAttribute('aria-pressed', state.find.sensitive ? 'true' : 'false');
    els.findCase.classList.toggle('on', state.find.sensitive);
    els.findWord.setAttribute('aria-pressed', state.find.word ? 'true' : 'false');
    els.findWord.classList.toggle('on', state.find.word);
  }

  function refreshFindCount() {
    if (!state.find.open) return;
    syncFindState();
    const tab = activeTab();
    if (!tab || tab.error) {
      els.findCount.textContent = '';
      return;
    }
    if (!state.find.query) {
      els.findCount.textContent = '';
      return;
    }
    const result = getFindMatches(tab);
    if (!result.matches.length) {
      els.findCount.textContent = 'No matches';
      return;
    }
    const cm = activePane().cm;
    const range = selectionRange(cm);
    let index = -1;
    if (range) {
      index = result.matches.findIndex((item) => CodeMirror.cmpPos(item.from, range.from) === 0
        && CodeMirror.cmpPos(item.to, range.to) === 0);
    }
    const total = result.matches.length + (result.overflow ? '+' : '');
    els.findCount.textContent = (index >= 0 ? (index + 1) + ' of ' : '') + total;
  }

  function scheduleFindCount() {
    if (state.findTimer) clearTimeout(state.findTimer);
    state.findTimer = setTimeout(() => {
      state.findTimer = 0;
      refreshFindCount();
    }, 140);
  }

  function openFind(withReplace) {
    const tab = activeTab();
    if (!tab || tab.error) return;
    state.find.open = true;
    els.findBar.hidden = false;
    const cm = activePane().cm;
    const sel = cm.getSelection();
    if (sel && !sel.includes('\n') && sel.length <= 200) {
      state.find.query = sel;
      els.findInput.value = sel;
    } else if (!els.findInput.value && state.find.query) {
      els.findInput.value = state.find.query;
    }
    els.replaceInput.value = state.find.replacement;
    paintFindToggles();
    els.findInput.focus();
    els.findInput.select();
    if (withReplace) els.replaceInput.focus();
    refreshFindCount();
  }

  function closeFind() {
    if (!state.find.open) return;
    state.find.open = false;
    els.findBar.hidden = true;
    if (state.findTimer) {
      clearTimeout(state.findTimer);
      state.findTimer = 0;
    }
    const pane = activePane();
    if (pane && pane.active) pane.cm.focus();
  }

  function findStep(dir) {
    if (!state.find.open) return;
    syncFindState();
    const tab = activeTab();
    if (!tab || !state.find.query) return;
    const cm = activePane().cm;
    const result = getFindMatches(tab);
    if (!result.matches.length) {
      els.findCount.textContent = 'No matches';
      return;
    }
    const range = selectionRange(cm);
    let target = null;
    if (dir > 0) {
      for (const match of result.matches) {
        if (!range || CodeMirror.cmpPos(match.from, range.to) >= 0) {
          target = match;
          break;
        }
      }
      if (!target) target = result.matches[0];
    } else {
      for (let i = result.matches.length - 1; i >= 0; i -= 1) {
        const match = result.matches[i];
        if (!range || CodeMirror.cmpPos(match.to, range.from) <= 0) {
          target = match;
          break;
        }
      }
      if (!target) target = result.matches[result.matches.length - 1];
    }
    cm.setSelection(target.from, target.to, { scroll: true });
    cm.focus();
    refreshFindCount();
  }

  function replaceOne() {
    if (!state.find.open) return;
    syncFindState();
    const tab = activeTab();
    if (!tab || !state.find.query) return;
    if (tab.binary || tab.error) {
      setStatusMessage('This file is a read-only preview.', 'error');
      return;
    }
    const cm = activePane().cm;
    const doc = tab.doc;
    const range = selectionRange(cm);
    const selected = range ? doc.getRange(range.from, range.to) : '';
    const sameCase = state.find.sensitive
      ? selected === state.find.query
      : selected.toLowerCase() === state.find.query.toLowerCase();
    const matches = selected && sameCase && (!state.find.word || wholeWordAt(doc, range.from, range.to));
    if (matches) {
      cm.replaceRange(els.replaceInput.value, range.from, range.to);
      state.find.replacement = els.replaceInput.value;
    }
    findStep(1);
  }

  function replaceAllInFile() {
    if (!state.find.open) return;
    syncFindState();
    const tab = activeTab();
    if (!tab || !state.find.query) return;
    if (tab.binary || tab.error) {
      setStatusMessage('This file is a read-only preview.', 'error');
      return;
    }
    const cm = activePane().cm;
    const doc = tab.doc;
    const cursor = doc.getSearchCursor(state.find.query, { line: 0, ch: 0 }, { caseFold: !state.find.sensitive });
    const ranges = [];
    while (cursor.findNext()) {
      const from = cursor.from();
      const to = cursor.to();
      if (state.find.word && !wholeWordAt(doc, from, to)) continue;
      ranges.push({ from: { line: from.line, ch: from.ch }, to: { line: to.line, ch: to.ch } });
      if (ranges.length >= 50000) break;
    }
    if (!ranges.length) {
      setStatusMessage('No matches to replace in ' + tab.name + '.', 'error');
      return;
    }
    const replacement = els.replaceInput.value;
    cm.operation(() => {
      for (let i = ranges.length - 1; i >= 0; i -= 1) {
        cm.replaceRange(replacement, ranges[i].from, ranges[i].to, '+replace');
      }
    });
    setStatusMessage('Replaced ' + ranges.length + ' in ' + tab.name + '.', 'ok');
    refreshFindCount();
    cm.focus();
  }

  // ---------------------------------------------------------------------------
  // Project-wide find and replace
  // ---------------------------------------------------------------------------

  function toggleProjectSearch(open) {
    const next = typeof open === 'boolean' ? open : els.searchPane.hidden;
    els.searchPane.hidden = !next;
    state.search.open = next;
    if (next) {
      if (!state.root) els.searchStatus.textContent = 'Open a folder first.';
      els.searchQuery.focus();
      els.searchQuery.select();
    }
  }

  function setSearchStatus(text, isError) {
    els.searchStatus.textContent = text || '';
    els.searchStatus.classList.toggle('error', !!isError);
  }

  async function runProjectSearch() {
    if (!state.root) {
      setSearchStatus('Open a folder first.', true);
      return;
    }
    const query = els.searchQuery.value;
    if (!query) {
      setSearchStatus('Enter text to find.', true);
      els.searchQuery.focus();
      return;
    }
    const sensitive = els.searchCase.checked;
    const word = els.searchWord.checked;
    state.search.busy = true;
    els.searchRun.disabled = true;
    setSearchStatus('Searching…', false);
    try {
      const res = await invoke('editor_search', {
        root: state.root,
        query,
        sensitive,
        word,
        limit: 800,
      });
      renderSearchResults(res);
    } catch (err) {
      els.searchResults.replaceChildren();
      setSearchStatus(errText(err), true);
    } finally {
      state.search.busy = false;
      els.searchRun.disabled = false;
    }
  }

  function renderSearchResults(res) {
    els.searchResults.replaceChildren();
    const matches = res && Array.isArray(res.matches) ? res.matches : [];
    if (!matches.length) {
      setSearchStatus('No matches in the project. ' + ((res && res.files_scanned) || 0) + ' files searched.', false);
      return;
    }
    const groups = new Map();
    for (const match of matches) {
      if (!groups.has(match.rel)) groups.set(match.rel, []);
      groups.get(match.rel).push(match);
    }
    setSearchStatus(matches.length + (res.truncated ? '+ matches (limited)' : ' matches') + ' in ' + groups.size
      + (groups.size === 1 ? ' file' : ' files'), false);
    for (const [rel, list] of groups) {
      const group = h('div', 'search-group');
      const head = h('div', 'search-file');
      head.title = rel;
      head.append(icon('file-text'), h('span', 'search-file-name', rel), h('span', 'search-file-count', String(list.length)));
      group.appendChild(head);
      for (const match of list) {
        const hit = h('button', 'search-hit');
        hit.type = 'button';
        hit.title = rel + ':' + match.line;
        const lineNo = h('span', 'search-line-no', String(match.line));
        const lineText = h('span', 'search-line-text');
        const preview = match.preview || '';
        const col = Math.max(0, Math.min(preview.length, match.preview_column || 0));
        const len = Math.max(0, Math.min(preview.length - col, match.length || 0));
        if (col > 0) lineText.appendChild(document.createTextNode(preview.slice(0, col)));
        if (len > 0) lineText.appendChild(h('mark', '', preview.slice(col, col + len)));
        if (col + len < preview.length) lineText.appendChild(document.createTextNode(preview.slice(col + len)));
        hit.append(lineNo, lineText);
        hit.addEventListener('click', () => { jumpToMatch(match).catch(() => {}); });
        group.appendChild(hit);
      }
      els.searchResults.appendChild(group);
    }
  }

  async function revealInTab(tab, goto) {
    if (!tab || !goto || tab.error) return;
    const lineIndex = Math.max(0, (goto.line || 1) - 1);
    let guard = 0;
    while (!tab.eof && tab.doc.lineCount() <= lineIndex && guard < 1024) {
      guard += 1;
      const ok = await loadMoreChunk(tab);
      if (!ok) break;
    }
    const pane = state.panes[tab.pane];
    if (!pane) return;
    const line = Math.min(lineIndex, Math.max(0, tab.doc.lineCount() - 1));
    const lineText = tab.doc.getLine(line) || '';
    const ch = Math.max(0, Math.min(lineText.length, goto.column || 0));
    const endCh = Math.max(ch, Math.min(lineText.length, ch + (goto.length || 0)));
    pane.cm.setSelection({ line, ch }, { line, ch: endCh });
    pane.cm.scrollIntoView({ line, ch }, 80);
    pane.cm.focus();
  }

  function jumpToMatch(match) {
    if (!match || !match.path) return Promise.resolve();
    return openFile(match.path, {
      pane: state.split ? state.activePane : 0,
      focus: true,
      goto: { line: match.line || 1, column: match.column || 0, length: match.length || 0 },
    });
  }

  async function reconcileOpenTabs() {
    for (const tab of Array.from(state.files.values())) {
      if (tab.loading || tab.error || tab.binary || tab.saving) continue;
      let stat;
      try {
        stat = await invoke('editor_stat', { path: tab.path });
      } catch (err) {
        continue;
      }
      if (!stat || !stat.exists || !tab.hasBaseline) continue;
      const differs = stat.mtime_ms !== tab.baseline.mtime_ms || stat.size !== tab.baseline.size;
      if (!differs) continue;
      if (!tab.dirty) {
        await reloadTabFromDisk(tab, { silent: true });
      } else if (!tab.diskChanged) {
        tab.diskChanged = true;
        tab.diskStat = stat;
        refreshTabUi(tab);
      }
    }
    updateBanner();
  }

  async function runProjectReplace() {
    if (!state.root) {
      setSearchStatus('Open a folder first.', true);
      return;
    }
    const query = els.searchQuery.value;
    if (!query) {
      setSearchStatus('Enter text to find.', true);
      els.searchQuery.focus();
      return;
    }
    if (!window.confirm('Replace all matches in the project on disk? Open files with unsaved edits will show a comparison before anything overwrites them.')) return;
    const replacement = els.searchReplace.value;
    const sensitive = els.searchCase.checked;
    const word = els.searchWord.checked;
    state.search.busy = true;
    els.searchReplaceAll.disabled = true;
    setSearchStatus('Replacing…', false);
    let refresh = false;
    try {
      const res = await invoke('editor_replace', {
        root: state.root,
        query,
        replacement,
        sensitive,
        word,
      });
      const count = res.replacements || 0;
      const files = Array.isArray(res.files_changed) ? res.files_changed.length : 0;
      setSearchStatus('Replaced ' + count + ' ' + (count === 1 ? 'match' : 'matches') + ' in ' + files
        + ' ' + (files === 1 ? 'file' : 'files') + (res.truncated ? ' (stopped at the limit)' : ''), false);
      await reconcileOpenTabs();
      refresh = true;
    } catch (err) {
      setSearchStatus(errText(err), true);
    } finally {
      state.search.busy = false;
      els.searchReplaceAll.disabled = false;
    }
    if (refresh) await runProjectSearch();
  }

  // ---------------------------------------------------------------------------
  // Banner and conflict comparison
  // ---------------------------------------------------------------------------

  function updateBanner() {
    els.banner.replaceChildren();
    const tab = activeTab();
    if (!tab) {
      els.banner.hidden = true;
      return;
    }
    const items = [];
    if (tab.error) {
      items.push({
        text: 'Cannot open this file: ' + tab.error,
        cls: 'error',
        actions: [{ label: 'Close tab', onClick: () => closeTab(tab, true) }],
      });
    }
    if (tab.binary) {
      items.push({
        text: 'Binary file — showing a read-only text preview.',
        cls: 'info',
        actions: [],
      });
    }
    if (!tab.eof && !tab.error && !tab.binary) {
      const pct = tab.total ? Math.min(100, Math.round((tab.loaded / tab.total) * 100)) : 0;
      items.push({
        text: (tab.loadingMore ? 'Loading large file… ' : 'Large file: showing ')
          + Core.formatBytes(tab.loaded) + ' of ' + Core.formatBytes(tab.total) + ' (' + pct + '%)',
        cls: 'info',
        actions: [
          { label: tab.loadingMore ? 'Loading…' : 'Load more', disabled: tab.loadingMore, onClick: () => { loadMoreChunk(tab).catch(() => {}); } },
          { label: 'Load all', disabled: tab.loadingMore, onClick: () => { loadAll(tab).catch(() => {}); } },
        ],
      });
    }
    if (!tab.binary && !tab.error && tab.diskMissing) {
      if (tab.dirty) {
        items.push({
          text: 'This file was removed from disk and you have unsaved edits.',
          cls: 'warn',
          actions: [
            { label: 'Compare & resolve…', primary: true, onClick: () => { openConflictDialog(tab); } },
            { label: 'Keep my edits', onClick: () => keepLocalEdits(tab) },
          ],
        });
      } else {
        items.push({
          text: 'This file was removed from disk.',
          cls: 'warn',
          actions: [{ label: 'Close tab', onClick: () => closeTab(tab, true) }],
        });
      }
    } else if (!tab.binary && !tab.error && tab.diskChanged) {
      items.push({
        text: 'This file changed on disk while you have unsaved edits.',
        cls: 'warn',
        actions: [
          { label: 'Compare & resolve…', primary: true, onClick: () => { openConflictDialog(tab); } },
          { label: 'Keep my edits', onClick: () => keepLocalEdits(tab) },
        ],
      });
    }
    if (!items.length) {
      els.banner.hidden = true;
      return;
    }
    els.banner.hidden = false;
    for (const item of items) {
      const row = h('div', 'ed-banner-row ' + (item.cls || ''));
      row.appendChild(h('span', 'ed-banner-text', item.text));
      for (const action of item.actions || []) {
        const button = h('button', 'small' + (action.primary ? ' primary' : ''), action.label);
        button.type = 'button';
        button.disabled = !!action.disabled;
        button.addEventListener('click', action.onClick);
        row.appendChild(button);
      }
      els.banner.appendChild(row);
    }
  }

  async function loadAll(tab) {
    setStatusMessage('Loading ' + tab.rel + '…');
    const ok = await ensureFullyLoaded(tab);
    if (ok) setStatusMessage('Loaded ' + tab.rel + ' (' + Core.formatBytes(tab.total) + ').', 'ok');
    updateBanner();
    updateStatus();
  }

  function keepLocalEdits(tab) {
    tab.diskChanged = false;
    tab.diskMissing = false;
    tab.diskStat = null;
    tab.hasBaseline = false;
    refreshTabUi(tab);
    setStatusMessage('Keeping your edits for ' + tab.name + '. Saving will overwrite the disk version.', 'ok');
  }

  async function readDiskText(path) {
    let offset = 0;
    let total = 0;
    let binary = false;
    let truncated = false;
    const parts = [];
    let guard = 0;
    while (guard < 256) {
      guard += 1;
      const res = await invoke('editor_read_file', { path, offset, limit: CHUNK });
      parts.push(res.content || '');
      if (typeof res.total === 'number') total = res.total;
      if (res.binary) binary = true;
      if (res.eof) break;
      if (typeof res.next_offset !== 'number' || res.next_offset <= offset) break;
      offset = res.next_offset;
      if (offset >= CONFLICT_READ_MAX) {
        truncated = true;
        break;
      }
    }
    return { content: parts.join(''), total, binary, truncated, missing: false };
  }

  function addDiffRow(container, op) {
    const row = h('div', 'diff-row ' + (op.type === 'same' ? 'diff-same' : op.type === 'del' ? 'diff-del' : 'diff-add'));
    row.append(
      h('span', 'diff-no', op.oldLine == null ? '' : String(op.oldLine)),
      h('span', 'diff-no', op.newLine == null ? '' : String(op.newLine)),
      h('span', 'diff-sign', op.type === 'del' ? '\u2212' : op.type === 'add' ? '+' : ' '),
    );
    const text = h('span', 'diff-text', op.text === '' ? ' ' : op.text);
    text.setAttribute('dir', 'auto');
    row.appendChild(text);
    container.appendChild(row);
  }

  function renderConflictDiff(ops) {
    const container = els.conflictDiff;
    container.replaceChildren();
    let rows = 0;
    let capped = false;
    let sameRun = [];
    const flushSame = () => {
      if (!sameRun.length) return;
      const emit = (op) => {
        if (rows >= DIFF_ROW_LIMIT) {
          capped = true;
          return;
        }
        addDiffRow(container, op);
        rows += 1;
      };
      if (sameRun.length > 8) {
        sameRun.slice(0, 2).forEach(emit);
        const skipped = sameRun.length - 4;
        if (!capped) {
          container.appendChild(h('div', 'diff-note muted', '\u2026 ' + skipped + ' unchanged '
            + (skipped === 1 ? 'line' : 'lines') + ' \u2026'));
          rows += 1;
        }
        sameRun.slice(-2).forEach(emit);
      } else {
        sameRun.forEach(emit);
      }
      sameRun = [];
    };
    for (const op of ops) {
      if (rows >= DIFF_ROW_LIMIT) {
        capped = true;
        break;
      }
      if (op.type === 'same') {
        sameRun.push(op);
        continue;
      }
      flushSame();
      addDiffRow(container, op);
      rows += 1;
    }
    if (!capped) flushSame();
    if (capped) container.appendChild(h('div', 'diff-note muted', 'Comparison shortened — the files are larger than this view.'));
  }

  async function openConflictDialog(tab) {
    if (!tab || tab.error || tab.binary) return;
    const pane = state.panes[tab.pane];
    if (pane && pane.active !== tab) activateTab(tab.pane, tab, false);
    state.conflictTab = tab;
    els.conflictInfo.textContent = 'Comparing ' + (tab.rel || tab.name) + '…';
    els.conflictDiff.replaceChildren();
    if (!els.conflictDialog.open) els.conflictDialog.showModal();
    let disk;
    try {
      disk = await readDiskText(tab.path);
    } catch (err) {
      disk = { content: '', total: 0, binary: false, truncated: false, missing: true, error: errText(err) };
    }
    if (state.conflictTab !== tab) return;
    const mine = tab.doc.getValue();
    let info = 'Comparing the disk version and your unsaved edits of ' + (tab.rel || tab.name) + '.';
    if (disk.missing) info = 'The file was removed from disk. Your unsaved edits are shown as additions.';
    else if (disk.truncated) info += ' The disk comparison is limited to the first 4 MB.';
    els.conflictInfo.textContent = info;
    const ops = Core.diffLines(disk.content, mine);
    renderConflictDiff(ops);
  }

  // ---------------------------------------------------------------------------
  // Attach selection and file to a project task
  // ---------------------------------------------------------------------------

  function openAttachDialog() {
    if (!state.initialized) return;
    const tab = activeTab();
    if (!tab || tab.error) {
      setStatusMessage('Open a file to attach its text and path to a task.', 'error');
      return;
    }
    const cm = activePane().cm;
    let selected = '';
    let fromLine = 0;
    let toLine = 0;
    const range = selectionRange(cm);
    if (range && (range.from.line !== range.to.line || range.from.ch !== range.to.ch)) {
      selected = tab.doc.getRange(range.from, range.to);
      fromLine = range.from.line;
      toLine = range.to.line;
    }
    if (!selected) {
      const cursor = cm.getCursor();
      fromLine = cursor.line;
      toLine = cursor.line;
      selected = tab.doc.getLine(cursor.line) || '';
    }
    const ref = {
      file: tab.path,
      rel: relativeToRoot(tab.path) || tab.name,
      startLine: fromLine + 1,
      endLine: toLine + 1,
      text: selected.slice(0, 4000),
    };
    state.attachRef = ref;
    els.attachPath.textContent = ref.rel;
    els.attachPath.title = ref.file;
    els.attachLines.textContent = ref.startLine === ref.endLine
      ? 'Line ' + ref.startLine
      : 'Lines ' + ref.startLine + '\u2013' + ref.endLine;
    els.attachPreview.textContent = (selected || '(empty line)').slice(0, 4000);
    els.attachPreview.hidden = false;
    els.attachError.textContent = '';
    els.attachTarget.replaceChildren();
    const proj = N.board && N.board.activeProject ? N.board.activeProject() : null;
    if (!proj) {
      const option = h('option', '', 'No project open');
      option.value = '';
      option.disabled = true;
      option.selected = true;
      els.attachTarget.appendChild(option);
      els.attachConfirm.disabled = true;
      els.attachConfirm.textContent = 'Create task';
      els.attachNote.textContent = 'Open a project folder in the Project workspace before attaching to a task.';
    } else {
      const newOption = h('option', '', 'New task…');
      newOption.value = '';
      els.attachTarget.appendChild(newOption);
      const targets = N.board.attachTargets ? N.board.attachTargets() : [];
      let selectedId = '';
      for (const target of targets) {
        const option = h('option', '', target.title + ' — ' + target.label
          + (target.busy ? ' (stop running task to edit)' : ''));
        option.value = target.id;
        option.disabled = !!target.busy;
        if (target.selected && !target.busy) selectedId = target.id;
        els.attachTarget.appendChild(option);
      }
      els.attachTarget.value = selectedId || '';
      els.attachConfirm.disabled = false;
      els.attachConfirm.textContent = els.attachTarget.value ? 'Attach to task' : 'Create task';
      els.attachNote.textContent = 'The file path and selected lines are added to the task description and related files.';
    }
    els.attachDialog.showModal();
    els.attachTarget.focus();
  }

  // ---------------------------------------------------------------------------
  // Folder selection and session restore
  // ---------------------------------------------------------------------------

  function openFolderDialog() {
    els.folderInput.value = state.root || '';
    els.folderError.textContent = '';
    els.folderDialog.showModal();
    els.folderInput.focus();
    els.folderInput.select();
  }

  function setRoot(folder, opts = {}) {
    const next = String(folder || '').trim();
    if (!next) return;
    if (state.root && Core.pathKey(next) === Core.pathKey(state.root)) {
      refreshTree();
      return;
    }
    const dirty = Array.from(state.files.values()).some((tab) => tab.dirty);
    if (dirty && !opts.force) {
      if (!window.confirm('Switching folders closes open files and discards unsaved changes. Continue?')) return;
    }
    closeAllTabsSilent();
    state.root = next;
    state.rootName = Core.baseName(next);
    state.index = null;
    state.quick.all = [];
    state.quick.loading = false;
    state.quick.token += 1;
    state.search.open = false;
    els.searchPane.hidden = true;
    els.searchResults.replaceChildren();
    els.searchStatus.textContent = '';
    persistRoot();
    updateRootUi();
    loadTree();
    saveSessionSoon();
    checkDiskChanges();
  }

  async function restoreSession() {
    const saved = readSession();
    const proj = N.board && N.board.activeProject ? N.board.activeProject() : null;
    if (saved && typeof saved.root === 'string' && saved.root.trim()) {
      state.root = saved.root.trim();
      state.rootName = Core.baseName(state.root);
    } else {
      let stored = '';
      try {
        stored = localStorage.getItem(ROOT_KEY) || '';
      } catch (err) {
        stored = '';
      }
      if (stored.trim()) {
        state.root = stored.trim();
        state.rootName = Core.baseName(state.root);
      } else if (proj && proj.path) {
        state.root = proj.path;
        state.rootName = proj.name || Core.baseName(proj.path);
      }
    }
    updateRootUi();
    if (state.root) loadTree();
    if (!saved || !state.root) {
      saveSessionSoon();
      checkDiskChanges();
      return;
    }
    state.restoring = true;
    try {
      if (saved.split) {
        state.split = true;
        if (typeof saved.splitFrac === 'number' && isFinite(saved.splitFrac)) {
          state.splitFrac = Math.min(80, Math.max(20, saved.splitFrac));
        }
        applySplitUi();
      }
      const savedPanes = Array.isArray(saved.panes) ? saved.panes : [];
      for (let paneIndex = 0; paneIndex < 2; paneIndex += 1) {
        if (paneIndex === 1 && !state.split) break;
        const entry = savedPanes[paneIndex] || {};
        const paths = Array.isArray(entry.tabs)
          ? entry.tabs.filter((value) => typeof value === 'string' && value.trim()).slice(0, MAX_RESTORE_TABS)
          : [];
        for (const filePath of paths) {
          if (!state.panes[paneIndex]) break;
          const tab = await openFile(filePath, { pane: paneIndex, silent: true, focus: false });
          if (tab && tab.error) dropTabRecord(tab);
        }
        const pane = state.panes[paneIndex];
        if (!pane) continue;
        const activePath = typeof entry.active === 'string' ? entry.active : '';
        const activeRef = activePath ? state.files.get(Core.pathKey(activePath)) : null;
        if (activeRef && activeRef.pane === paneIndex) {
          showTabInPane(pane, activeRef);
        } else if (pane.tabs.length) {
          showTabInPane(pane, pane.tabs[0]);
        } else {
          renderTabs(paneIndex);
          updatePaneEmpty(pane);
        }
      }
      state.activePane = state.split && saved.activePane === 1 ? 1 : 0;
      if (!state.split) state.activePane = 0;
      paintActivePane();
      updateBanner();
      updateStatus();
    } finally {
      state.restoring = false;
      saveSession();
    }
    checkDiskChanges();
  }

  function applySplitUi() {
    const pane1 = state.panes[1];
    if (!pane1) return;
    pane1.el.hidden = !state.split;
    els.paneDivider.hidden = !state.split;
    els.panes.classList.toggle('split', state.split);
    els.panes.style.setProperty('--split-a', state.splitFrac + '%');
    els.split.setAttribute('aria-pressed', state.split ? 'true' : 'false');
    els.split.classList.toggle('on', state.split);
    els.split.title = state.split ? 'Merge into one column' : 'Split editor into two columns';
    els.split.setAttribute('aria-label', els.split.title);
  }

  function toggleSplit() {
    state.split = !state.split;
    if (state.split) {
      applySplitUi();
      state.activePane = 1;
      paintActivePane();
      updateBanner();
      updateStatus();
    } else {
      const p0 = state.panes[0];
      const p1 = state.panes[1];
      const wasActive = p1 ? p1.active : null;
      if (p0 && p1) {
        for (const tab of p1.tabs.slice()) {
          tab.pane = 0;
          p0.tabs.push(tab);
        }
        p1.tabs = [];
        p1.active = null;
        p1.cm.swapDoc(CodeMirror.Doc('', 'text/plain'));
        p1.cm.setOption('mode', 'text/plain');
        renderTabs(1);
        updatePaneEmpty(p1);
      }
      applySplitUi();
      state.activePane = 0;
      if (p0) {
        const target = wasActive && p0.tabs.includes(wasActive) ? wasActive : (p0.active || p0.tabs[0] || null);
        if (target) showTabInPane(p0, target);
        else renderTabs(0);
      }
      paintActivePane();
      updateBanner();
      updateStatus();
    }
    saveSessionSoon();
    requestAnimationFrame(resizeCms);
  }

  function resizeCms() {
    if (!state.initialized) return;
    for (const pane of state.panes) {
      if (!pane || !pane.cm || pane.el.hidden) continue;
      try {
        pane.cm.refresh();
      } catch (err) {
        // Ignore refresh errors while the editor is hidden.
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Event wiring
  // ---------------------------------------------------------------------------

  function attachDividerDrag(divider, onMove, onEnd) {
    divider.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      try {
        divider.setPointerCapture(event.pointerId);
      } catch (err) {
        // Pointer capture is unavailable in older webviews.
      }
      const move = (ev) => onMove(ev);
      const up = () => {
        divider.removeEventListener('pointermove', move);
        divider.removeEventListener('pointerup', up);
        divider.removeEventListener('pointercancel', up);
        if (onEnd) onEnd();
      };
      divider.addEventListener('pointermove', move);
      divider.addEventListener('pointerup', up);
      divider.addEventListener('pointercancel', up);
    });
  }

  function attachEvents() {
    els.openFolder.addEventListener('click', openFolderDialog);
    els.useProject.addEventListener('click', () => {
      const proj = N.board && N.board.activeProject ? N.board.activeProject() : null;
      if (proj && proj.path) setRoot(proj.path);
    });
    els.quickOpen.addEventListener('click', () => { openQuickOpen().catch(() => {}); });
    els.findFiles.addEventListener('click', () => toggleProjectSearch());
    els.split.addEventListener('click', toggleSplit);
    els.direction.addEventListener('click', cycleDirection);
    els.attach.addEventListener('click', openAttachDialog);
    els.save.addEventListener('click', () => { const tab = activeTab(); if (tab) saveTab(tab); });
    els.saveAll.addEventListener('click', () => { saveAll().catch(() => {}); });
    els.treeRefresh.addEventListener('click', refreshTree);

    els.editor.addEventListener('keydown', (event) => {
      if (event.defaultPrevented || !event.ctrlKey) return;
      const key = event.key.toLowerCase();
      const target = event.target;
      const inCm = !!(target && target.closest && target.closest('.CodeMirror'));
      if (key === 's' && !event.shiftKey) {
        event.preventDefault();
        const tab = activeTab();
        if (tab) saveTab(tab);
      } else if (key === 's' && event.shiftKey) {
        event.preventDefault();
        saveAll().catch(() => {});
      } else if (key === 'p' && !event.shiftKey && !inCm) {
        event.preventDefault();
        openQuickOpen().catch(() => {});
      } else if (key === 'f' && event.shiftKey && !inCm) {
        event.preventDefault();
        toggleProjectSearch(true);
      } else if (key === 'f' && !event.shiftKey && !inCm) {
        event.preventDefault();
        openFind(false);
      } else if (key === 'h' && !inCm) {
        event.preventDefault();
        openFind(true);
      }
    });

    attachDividerDrag(els.treeDivider, (ev) => {
      const rect = els.main.getBoundingClientRect();
      const width = Math.min(460, Math.max(170, ev.clientX - rect.left));
      els.main.style.setProperty('--tree-w', width + 'px');
    }, resizeCms);

    attachDividerDrag(els.paneDivider, (ev) => {
      if (!state.split) return;
      const rect = els.panes.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((ev.clientX - rect.left) / rect.width) * 100;
      state.splitFrac = Math.min(80, Math.max(20, pct));
      els.panes.style.setProperty('--split-a', state.splitFrac + '%');
    }, () => {
      resizeCms();
      saveSessionSoon();
    });

    els.quick.addEventListener('mousedown', (event) => {
      if (event.target === els.quick) closeQuickOpen();
    });
    els.quickInput.addEventListener('input', renderQuickList);
    els.quickInput.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (state.quick.items.length) {
          state.quick.sel = Math.min(state.quick.items.length - 1, state.quick.sel + 1);
          paintQuickSelection();
        }
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        if (state.quick.items.length) {
          state.quick.sel = Math.max(0, state.quick.sel - 1);
          paintQuickSelection();
        }
      } else if (event.key === 'Enter') {
        event.preventDefault();
        const rel = state.quick.items[state.quick.sel];
        if (rel) chooseQuick(rel);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        closeQuickOpen();
      }
    });

    els.findInput.addEventListener('input', () => {
      state.find.query = els.findInput.value;
      scheduleFindCount();
    });
    els.replaceInput.addEventListener('input', () => {
      state.find.replacement = els.replaceInput.value;
    });
    els.findCase.addEventListener('click', () => {
      state.find.sensitive = !state.find.sensitive;
      paintFindToggles();
      refreshFindCount();
    });
    els.findWord.addEventListener('click', () => {
      state.find.word = !state.find.word;
      paintFindToggles();
      refreshFindCount();
    });
    els.findPrev.addEventListener('click', () => findStep(-1));
    els.findNext.addEventListener('click', () => findStep(1));
    els.replaceOne.addEventListener('click', replaceOne);
    els.replaceAll.addEventListener('click', replaceAllInFile);
    els.findClose.addEventListener('click', closeFind);
    els.findInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        findStep(event.shiftKey ? -1 : 1);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        closeFind();
      }
    });
    els.replaceInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        replaceOne();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        closeFind();
      }
    });

    els.searchClose.addEventListener('click', () => toggleProjectSearch(false));
    els.searchRun.addEventListener('click', () => { runProjectSearch().catch(() => {}); });
    els.searchReplaceAll.addEventListener('click', () => { runProjectReplace().catch(() => {}); });
    els.searchQuery.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        runProjectSearch().catch(() => {});
      } else if (event.key === 'Escape') {
        event.preventDefault();
        toggleProjectSearch(false);
      }
    });
    els.searchReplace.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        runProjectSearch().catch(() => {});
      } else if (event.key === 'Escape') {
        event.preventDefault();
        toggleProjectSearch(false);
      }
    });

    els.folderCancel.addEventListener('click', () => els.folderDialog.close());
    els.folderBrowse.addEventListener('click', async () => {
      els.folderError.textContent = '';
      try {
        const picked = await invoke('project_pick_folder');
        if (typeof picked === 'string' && picked) {
          els.folderInput.value = picked;
          els.folderInput.focus();
        }
      } catch (err) {
        els.folderError.textContent = errText(err);
      }
    });
    els.folderForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const folder = els.folderInput.value.trim();
      els.folderError.textContent = '';
      if (!folder) {
        els.folderError.textContent = 'Enter a folder path.';
        return;
      }
      try {
        const stat = await invoke('editor_stat', { path: folder });
        if (!stat || !stat.exists) throw new Error('Folder not found.');
        if (stat.is_file) throw new Error('That path is a file, not a folder.');
        els.folderDialog.close();
        setRoot(folder);
      } catch (err) {
        els.folderError.textContent = errText(err);
        els.folderInput.focus();
      }
    });

    els.conflictClose.addEventListener('click', () => els.conflictDialog.close());
    els.conflictDialog.addEventListener('close', () => { state.conflictTab = null; });
    els.conflictReload.addEventListener('click', async () => {
      const tab = state.conflictTab;
      if (!tab) return;
      els.conflictDialog.close();
      let stat = null;
      try {
        stat = await invoke('editor_stat', { path: tab.path });
      } catch (err) {
        stat = null;
      }
      if (!stat || !stat.exists) {
        closeTab(tab, true);
        setStatusMessage('Closed ' + tab.name + ' — the file no longer exists on disk.', 'ok');
        return;
      }
      const ok = await reloadTabFromDisk(tab);
      if (ok) setStatusMessage('Reloaded ' + tab.rel + ' from disk.', 'ok');
    });
    els.conflictKeep.addEventListener('click', () => {
      const tab = state.conflictTab;
      els.conflictDialog.close();
      if (tab) keepLocalEdits(tab);
    });
    els.conflictSave.addEventListener('click', async () => {
      const tab = state.conflictTab;
      if (!tab) return;
      els.conflictDialog.close();
      await saveTab(tab, { force: true });
    });

    els.attachCancel.addEventListener('click', () => els.attachDialog.close());
    els.attachTarget.addEventListener('change', () => {
      els.attachConfirm.textContent = els.attachTarget.value ? 'Attach to task' : 'Create task';
    });
    els.attachForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const ref = state.attachRef;
      const proj = N.board && N.board.activeProject ? N.board.activeProject() : null;
      if (!ref || !proj) {
        els.attachError.textContent = 'Open a project folder first.';
        return;
      }
      const target = els.attachTarget.value;
      els.attachDialog.close();
      let ok = false;
      if (target) ok = !!(N.board.attachToTask && N.board.attachToTask(target, ref));
      else ok = !!(N.board.openTaskFromEditor && N.board.openTaskFromEditor(ref));
      if (ok) {
        setStatusMessage(target ? 'Attached the selection to the task.' : 'New task opened with the selection attached.', 'ok');
      } else {
        setStatusMessage('That task cannot be edited now. Stop it or choose another task.', 'error');
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Public interface
  // ---------------------------------------------------------------------------

  function show() {
    if (!state.initialized) initialize();
    if (!state.root) {
      const proj = N.board && N.board.activeProject ? N.board.activeProject() : null;
      if (proj && proj.path) {
        state.root = proj.path;
        state.rootName = proj.name || Core.baseName(proj.path);
        persistRoot();
        loadTree();
      }
    }
    updateRootUi();
    if (state.root && !state.treeRoot && !state.treeLoading) loadTree();
    requestAnimationFrame(() => {
      resizeCms();
      const pane = activePane();
      if (pane && pane.active && N.store.view === 'editor' && !document.querySelector('dialog[open]')) {
        try {
          pane.cm.refresh();
          if (!els.editor.contains(document.activeElement)) pane.cm.focus();
        } catch (err) {
          // Ignore focus errors.
        }
      }
      updateBanner();
      updateStatus();
    });
    checkDiskChanges();
  }

  N.editor = {
    show,
    fitActive: resizeCms,
    open: (path) => openFile(path, { pane: state.split ? state.activePane : 0, focus: true }),
  };
})();
