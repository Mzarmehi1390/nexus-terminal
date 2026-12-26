(() => {
  'use strict';

  // The project editor: lazy file tree, quick open, tabs in one or two columns,
  // CodeMirror editing with folding and multiple cursors, in-file and
  // project-wide find and replace, disk-change comparison, and attaching a
  // selection with its file path to a project task.

  const N = window.Nexus;
  const { $, $$, h, icon, ago } = N.util;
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
    formatBtn: $('#edit-format'),
    problemsBtn: $('#edit-problems'),
    problemsCount: $('#edit-problems-count'),
    save: $('#edit-save'),
    saveAll: $('#edit-save-all'),
    statusLsp: $('#edit-status-lsp'),
    bottomPane: $('#edit-bottom-pane'),
    bottomTitle: $('#edit-bottom-title'),
    bottomCount: $('#edit-bottom-count'),
    bottomBody: $('#edit-bottom-body'),
    bottomClose: $('#edit-bottom-close'),
    hover: $('#edit-hover'),
    complete: $('#edit-complete'),
    context: $('#edit-context'),
    renameDialog: $('#rename-dialog'),
    renameForm: $('#rename-form'),
    renameNote: $('#rename-note'),
    renameInput: $('#rename-input'),
    renameError: $('#rename-error'),
    renameCancel: $('#rename-cancel'),
    renameConfirm: $('#rename-confirm'),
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
    changesBtn: $('#edit-changes'),
    changesPane: $('#edit-changes-pane'),
    changesList: $('#edit-changes-list'),
    changesFollow: $('#edit-changes-follow'),
    changesClose: $('#edit-changes-close'),
    changeView: $('#edit-change-view'),
    changeKind: $('#edit-change-kind'),
    changeFile: $('#edit-change-file'),
    changeOrigin: $('#edit-change-origin'),
    changeTask: $('#edit-change-task'),
    changeClose: $('#edit-change-close'),
    changeSelectNote: $('#edit-change-select-note'),
    changeDiff: $('#edit-change-diff'),
    changeSelection: $('#edit-change-selection'),
    changeMessage: $('#edit-change-message'),
    changeTarget: $('#edit-change-target'),
    changeSend: $('#edit-change-send'),
    changeError: $('#edit-change-error'),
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
    lsp: {
      diagnostics: new Map(),
      sessions: new Map(),
      servers: new Map(),
      serverPromises: new Map(),
      problemsOpen: false,
      bottomMode: 'problems',
      locations: [],
      locationsTitle: '',
      hoverSeq: 0,
      hoverTimer: 0,
      completeSeq: 0,
      completion: null,
      completeTimer: 0,
      context: false,
      rename: null,
      started: false,
    },
    changes: {
      paneOpen: false,
      follow: false,
      subscribed: false,
      dirty: false,
      eventId: null,
      event: null,
      ops: [],
      selected: new Set(),
      anchor: null,
      sending: false,
    },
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
      updateLspStatusUi();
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
    updateLspStatusUi();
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
      'Ctrl-Space': (cm) => triggerCompletionForCm(cm),
      'F12': (cm) => goToDefinitionForCm(cm),
      'Shift-F12': (cm) => findReferencesForCm(cm),
      'F2': (cm) => openRenameForCm(cm),
      'Shift-Alt-F': (cm) => formatForCm(cm),
      'Ctrl-Shift-M': () => toggleProblems(),
      Esc: (cm) => {
        if (state.lsp.completion) { hideCompletion(); return; }
        if (state.lsp.context) { hideContextMenu(); return; }
        if (els.hover && !els.hover.hidden) { hideHover(); return; }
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
      gutters: ['CodeMirror-linenumbers', 'nexus-lsp-gutter', 'CodeMirror-foldgutter'],
      direction: 'ltr',
      rtlMoveVisually: true,
      viewportMargin: 12,
      spellcheck: false,
      extraKeys: makeKeymap(),
    });
    const cm = pane.cm;
    cm.on('change', (instance, change) => {
      const tab = state.docTabs.get(cm.getDoc());
      if (!tab) return;
      tab.rev += 1;
      if (tab.lsp && tab.lsp.opened) scheduleLspChange(tab);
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
      hideHover();
      if (state.lsp.completion && state.lsp.completion.tabKey === tab.key && pane.active === tab) {
        scheduleCompletionRefresh(tab);
      } else if (change && change.origin === '+input' && change.text
          && change.text.length === 1 && change.text[0].length === 1
          && LSP_TRIGGER_RE.test(change.text[0]) && pane.active === tab) {
        scheduleAutoComplete(tab);
      }
    });
    cm.on('cursorActivity', () => {
      if (state.activePane === pane.index && pane.active) updateStatus();
    });
    cm.on('scroll', () => {
      hideHover();
      hideCompletion();
      hideContextMenu();
    });
    cm.on('focus', () => {
      if (state.activePane !== pane.index) setActivePane(pane.index);
    });
    pane.bodyEl.addEventListener('mousemove', (event) => onEditorMouseMove(pane, event));
    pane.bodyEl.addEventListener('mouseleave', () => {
      clearHoverTimer();
      scheduleHideHover(180);
    });
    pane.bodyEl.addEventListener('contextmenu', (event) => onEditorContextMenu(pane, event));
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
    startLspEvents();
    paintActivePane();
    try {
      state.changes.follow = localStorage.getItem('nexus.changes.follow') === '1';
    } catch (err) {
      state.changes.follow = false;
    }
    if (els.changesFollow) els.changesFollow.checked = state.changes.follow;
    if (N.changes && typeof N.changes.subscribe === 'function' && !state.changes.subscribed) {
      state.changes.subscribed = true;
      N.changes.subscribe(() => { onChangesUpdated(); });
    }
    renderChangesList();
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
    hideHover();
    hideCompletion();
    hideContextMenu();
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
    if (!state.restoring && !tab.loading) activateLspForTab(tab);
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
      lsp: null,
      lspTimer: 0,
      lspMarks: [],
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
    closeTabLsp(tab);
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
      for (const tab of pane.tabs.slice()) closeTabLsp(tab);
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
    for (const sessionId of Array.from(state.lsp.sessions.keys())) {
      N.lsp.shutdown(sessionId).catch(() => {});
    }
    state.lsp.sessions.clear();
    state.lsp.diagnostics.clear();
    state.lsp.servers.clear();
    state.lsp.serverPromises.clear();
    hideHover();
    hideCompletion();
    hideContextMenu();
    state.lsp.problemsOpen = false;
    els.bottomPane.hidden = true;
    updateProblemsUi();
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
    clearTabDiagnosticsMarks(tab);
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
      applyTabDiagnostics(tab);
      saveSessionSoon();
      if (pane && pane.active === tab && !state.restoring) activateLspForTab(tab);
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
      if (N.changes && typeof N.changes.noteManualWrite === 'function') N.changes.noteManualWrite(tab.path);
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
      if (tab.lsp && tab.lsp.opened) syncLspNow(tab, true).catch(() => {});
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
      applyTabDiagnostics(tab);
      if (tab.lsp && tab.lsp.opened) syncLspNow(tab, false).catch(() => {});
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
      if (N.changes && typeof N.changes.noteManualWrite === 'function') {
        for (const path of Array.isArray(res.files_changed) ? res.files_changed : []) {
          N.changes.noteManualWrite(path);
        }
      }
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
    const lspLanguage = tab.binary || tab.error ? null : Core.lspLanguageForPath(tab.path);
    if (lspLanguage) {
      const server = serverState(lspLanguage);
      if (server && (server.status === 'unavailable' || server.status === 'error')) {
        const name = Core.lspServerName(lspLanguage) || 'Language server';
        const missing = server.status === 'unavailable'
          && /not found|not installed|not available/i.test(server.message || '');
        items.push({
          text: server.status === 'unavailable'
            ? (missing ? name + ' is not installed — language intelligence is off.' : name + ' could not start: ' + (server.message || 'unknown error'))
            : name + ' stopped: ' + (server.message || 'unknown error'),
          cls: server.status === 'error' ? 'error' : 'info',
          actions: [
            { label: 'Setup guide', primary: true, onClick: () => openProblemsPanel() },
            { label: 'Retry', onClick: () => retryLsp(lspLanguage) },
          ],
        });
      }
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

  function addDiffRow(container, op, opIndex, selectable) {
    const row = h('div', 'diff-row ' + (op.type === 'same' ? 'diff-same' : op.type === 'del' ? 'diff-del' : 'diff-add'));
    if (selectable) {
      row.classList.add('selectable');
      if (opIndex != null) row.dataset.index = String(opIndex);
      row.title = 'Click to select this line for feedback';
    }
    row.append(
      h('span', 'diff-no', op.oldLine == null ? '' : String(op.oldLine)),
      h('span', 'diff-no', op.newLine == null ? '' : String(op.newLine)),
      h('span', 'diff-sign', op.type === 'del' ? '\u2212' : op.type === 'add' ? '+' : ' '),
    );
    const text = h('span', 'diff-text', op.text === '' ? ' ' : op.text);
    text.setAttribute('dir', 'auto');
    row.appendChild(text);
    container.appendChild(row);
    return row;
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
    if (state.changes.eventId) closeChange();
    if (N.changes && typeof N.changes.refreshRoots === 'function') N.changes.refreshRoots().catch(() => {});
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
    activateLspForTab(activeTab());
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
      } else if (key === 'm' && event.shiftKey && !inCm) {
        event.preventDefault();
        toggleProblems();
      }
    });

    attachLspEvents();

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

    els.changesBtn.addEventListener('click', () => toggleChangesPane(!state.changes.paneOpen));
    els.changesClose.addEventListener('click', () => toggleChangesPane(false));
    els.changesFollow.addEventListener('change', () => setFollowChanges(!!els.changesFollow.checked));
    els.changeClose.addEventListener('click', closeChange);
    els.changeDiff.addEventListener('click', onChangeRowClick);
    els.changeSend.addEventListener('click', () => { sendChangeFeedback().catch(() => {}); });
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
  // Language servers (LSP): lazy start, diagnostics, navigation, rename, format
  // ---------------------------------------------------------------------------

  const LSP_GUTTER = 'nexus-lsp-gutter';
  const LSP_TRIGGER_RE = /[.:>\/'"@#]/;

  function lspEditorKey(language) {
    return language + '|' + Core.pathKey(state.root || '');
  }

  function activeLanguageForTab(tab) {
    if (!tab || tab.loading || tab.binary || tab.error) return null;
    return Core.lspLanguageForPath(tab.path);
  }

  function serverState(language) {
    if (!language || !state.root) return null;
    return state.lsp.servers.get(lspEditorKey(language)) || null;
  }

  function startLspEvents() {
    if (state.lsp.started) return;
    state.lsp.started = true;
    N.lsp.onDiagnostics(handleLspDiagnostics);
    N.lsp.onExit(handleLspExit);
  }

  function attachLspEvents() {
    els.formatBtn.addEventListener('click', () => { formatActiveDocument().catch(() => {}); });
    els.problemsBtn.addEventListener('click', () => toggleProblems());
    els.bottomClose.addEventListener('click', () => closeBottomPanel());
    els.statusLsp.addEventListener('click', () => {
      if (els.bottomPane.hidden || state.lsp.bottomMode !== 'problems') openProblemsPanel();
      else closeBottomPanel();
    });
    els.renameCancel.addEventListener('click', () => {
      state.lsp.rename = null;
      els.renameDialog.close();
    });
    els.renameDialog.addEventListener('close', () => { state.lsp.rename = null; });
    els.renameForm.addEventListener('submit', (event) => {
      event.preventDefault();
      performRename(els.renameInput.value.trim()).catch(() => {});
    });
    els.renameInput.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        els.renameDialog.close();
      }
    });
    els.hover.addEventListener('mouseenter', () => { clearHoverTimer(); });
    els.hover.addEventListener('mouseleave', () => { scheduleHideHover(120); });
    document.addEventListener('mousedown', (event) => {
      if (!els.complete.hidden && !els.complete.contains(event.target)) hideCompletion();
      if (state.lsp.context && !els.context.contains(event.target)) hideContextMenu();
      if (!els.hover.hidden && !els.hover.contains(event.target)) hideHover();
    }, true);
    document.addEventListener('keydown', completionKeyHandler, true);
    window.addEventListener('blur', () => {
      hideHover();
      hideCompletion();
      hideContextMenu();
    });
  }

  function diagnosticsSummary() {
    let total = 0;
    let errors = 0;
    let warnings = 0;
    for (const entry of state.lsp.diagnostics.values()) {
      for (const diag of entry.items) {
        total += 1;
        if (diag.severity === 1) errors += 1;
        else if (diag.severity === 2) warnings += 1;
      }
    }
    return { total, errors, warnings };
  }

  function updateProblemsButton() {
    if (!els.problemsBtn) return;
    els.problemsBtn.setAttribute('aria-pressed', state.lsp.problemsOpen ? 'true' : 'false');
    els.problemsBtn.classList.toggle('on', state.lsp.problemsOpen);
    const summary = diagnosticsSummary();
    if (summary.total > 0) {
      els.problemsCount.textContent = String(summary.total);
      els.problemsCount.hidden = false;
      els.problemsCount.classList.toggle('has-errors', summary.errors > 0);
    } else {
      els.problemsCount.hidden = true;
      els.problemsCount.textContent = '';
      els.problemsCount.classList.remove('has-errors');
    }
  }

  function updateLspStatusUi() {
    const tab = activeTab();
    const btn = els.statusLsp;
    if (!btn) return;
    const language = activeLanguageForTab(tab);
    if (!language || !state.root) {
      btn.hidden = true;
      btn.textContent = '';
      btn.className = 'ed-status-lsp';
      els.formatBtn.disabled = true;
      els.formatBtn.title = 'Format document with the project\'s language tool (Shift+Alt+F)';
      updateProblemsButton();
      return;
    }
    const server = serverState(language);
    const name = Core.lspServerName(language) || 'Language server';
    const shortName = language === 'rust' ? 'Rust' : 'TS/JS';
    let label = 'LSP: ' + shortName;
    let cls = 'ed-status-lsp';
    let title = name + ' has not started yet';
    if (tab.lsp && tab.lsp.opened) {
      label += ' · ready';
      cls += ' ok';
      title = (tab.lsp.server || name) + ' is active for this file';
    } else if (server && server.status === 'starting') {
      label += ' · starting…';
      cls += ' busy';
      title = 'Starting ' + name + '…';
    } else if (server && server.status === 'unavailable') {
      label += ' · not installed';
      cls += ' warn';
      title = (server.message || name + ' is not installed') + ' — click for setup steps';
    } else if (server && server.status === 'error') {
      label += ' · stopped';
      cls += ' bad';
      title = server.message || (name + ' stopped');
    } else if (server && server.status === 'ready') {
      label += ' · waking…';
      title = name + ' is ready';
    }
    btn.hidden = false;
    btn.textContent = label;
    btn.className = cls;
    btn.title = title;
    btn.setAttribute('aria-label', title);
    els.formatBtn.disabled = false;
    els.formatBtn.title = 'Format with ' + name + ' (Shift+Alt+F)';
    updateProblemsButton();
  }

  function updateLspUi() {
    updateStatus();
    updateBanner();
    updateProblemsUi();
  }

  function updateProblemsUi() {
    updateProblemsButton();
    if (state.lsp.problemsOpen) renderBottomPanel();
    else els.bottomPane.hidden = true;
  }

  function ensureServer(language, file, opts = {}) {
    if (!language || !state.root) return Promise.resolve(null);
    const key = lspEditorKey(language);
    if (opts.retry) state.lsp.servers.delete(key);
    const existing = state.lsp.servers.get(key);
    if (existing && !opts.retry) {
      if (existing.status === 'ready' && existing.info && existing.info.session_id
          && N.lsp.hasSession(existing.info.session_id)) {
        return Promise.resolve(existing.info);
      }
      if (existing.status === 'unavailable') return Promise.resolve(existing.info);
      if (existing.status === 'starting' && state.lsp.serverPromises.has(key)) {
        return state.lsp.serverPromises.get(key);
      }
    }
    if (state.lsp.serverPromises.has(key)) return state.lsp.serverPromises.get(key);
    const rootAtStart = state.root;
    const name = Core.lspServerName(language) || 'Language server';
    state.lsp.servers.set(key, {
      language,
      status: 'starting',
      info: existing ? existing.info : null,
      message: 'Starting ' + name + '…',
      guide: existing ? existing.guide || [] : [],
      features: existing ? existing.features || {} : {},
    });
    updateLspUi();
    const promise = N.lsp.ensure(rootAtStart, language, file)
      .then((info) => {
        state.lsp.serverPromises.delete(key);
        if (!info || !info.available || !info.session_id) {
          const wasUnavailable = !!(existing && existing.status === 'unavailable');
          const unavailable = info || {
            language,
            available: false,
            server: name,
            command: '',
            session_id: '',
            root: rootAtStart,
            message: name + ' is not available.',
            guide: [],
            features: {},
          };
          if (lspEditorKey(language) === key) {
            state.lsp.servers.set(key, {
              language,
              status: 'unavailable',
              info: unavailable,
              message: unavailable.message || '',
              guide: unavailable.guide || [],
              features: unavailable.features || {},
            });
            updateLspUi();
            if (unavailable.message) {
              setStatusMessage(unavailable.message + ' Open Problems for setup steps.', 'error');
            }
            if (!wasUnavailable) openProblemsPanel();
          }
          return unavailable;
        }
        if (lspEditorKey(language) !== key) {
          N.lsp.shutdown(info.session_id).catch(() => {});
          return info;
        }
        state.lsp.sessions.set(info.session_id, { info, tabs: new Set() });
        state.lsp.servers.set(key, {
          language,
          status: 'ready',
          info,
          message: '',
          guide: info.guide || [],
          features: info.features || {},
        });
        updateLspUi();
        return info;
      })
      .catch((err) => {
        state.lsp.serverPromises.delete(key);
        const info = {
          language,
          available: false,
          server: name,
          command: '',
          session_id: '',
          root: rootAtStart,
          message: errText(err),
          guide: [],
          features: {},
        };
        if (lspEditorKey(language) === key) {
          state.lsp.servers.set(key, { language, status: 'error', info, message: info.message, guide: [], features: {} });
          updateLspUi();
          setStatusMessage('Language server error: ' + info.message, 'error');
        }
        return info;
      });
    state.lsp.serverPromises.set(key, promise);
    return promise;
  }

  function retryLsp(language) {
    if (!language || !state.root) return;
    const key = lspEditorKey(language);
    state.lsp.servers.delete(key);
    state.lsp.serverPromises.delete(key);
    updateLspUi();
    const tab = activeTab();
    if (tab && Core.lspLanguageForPath(tab.path) === language) {
      activateLspForTab(tab, { retry: true }).catch(() => {});
    } else {
      ensureServer(language, null, { retry: true }).catch(() => {});
    }
  }

  async function activateLspForTab(tab, opts = {}) {
    if (!state.initialized || !tab || tab.loading || tab.binary || tab.error || !state.root) return;
    const language = Core.lspLanguageForPath(tab.path);
    if (!language) return;
    if (tab.lsp && !state.lsp.sessions.has(tab.lsp.sessionId)) tab.lsp = null;
    if (tab.lsp) {
      if (!tab.lsp.opened) await openTabLspDocument(tab);
      return;
    }
    const server = serverState(language);
    if (server && server.status === 'unavailable') return;
    const info = await ensureServer(language, tab.path, opts);
    if (!info || !info.available || !info.session_id) return;
    if (!state.files.has(tab.key) || tab.loading || tab.binary || tab.error) return;
    if (Core.lspLanguageForPath(tab.path) !== language) return;
    if (tab.lsp && state.lsp.sessions.has(tab.lsp.sessionId)) {
      if (!tab.lsp.opened) await openTabLspDocument(tab);
      return;
    }
    tab.lsp = {
      sessionId: info.session_id,
      root: info.root || state.root,
      language,
      opened: false,
      version: 1,
      features: info.features || {},
      server: info.server || Core.lspServerName(language),
    };
    const session = state.lsp.sessions.get(info.session_id);
    if (session) session.tabs.add(tab.key);
    await openTabLspDocument(tab);
    updateLspUi();
  }

  async function openTabLspDocument(tab) {
    if (!tab || !tab.lsp || tab.lsp.opened) return;
    if (!state.files.has(tab.key)) return;
    const lsp = tab.lsp;
    try {
      await N.lsp.open(lsp.sessionId, tab.path, tab.doc.getValue(), lsp.version);
      if (!state.files.has(tab.key) || tab.lsp !== lsp) return;
      lsp.opened = true;
      updateLspUi();
    } catch (err) {
      if (tab.lsp === lsp) tab.lsp = null;
      const session = state.lsp.sessions.get(lsp.sessionId);
      if (session) session.tabs.delete(tab.key);
      setStatusMessage('Language server could not open ' + tab.name + ': ' + errText(err), 'error');
      updateLspUi();
    }
  }

  function clearSessionDiagnostics(sessionId) {
    let changed = false;
    for (const [key, entry] of Array.from(state.lsp.diagnostics.entries())) {
      if (entry.sessionId === sessionId) {
        state.lsp.diagnostics.delete(key);
        const tab = state.files.get(key);
        if (tab) applyTabDiagnostics(tab);
        changed = true;
      }
    }
    if (changed) updateProblemsUi();
  }

  function removeDiagnosticsForPath(key) {
    if (state.lsp.diagnostics.delete(key)) {
      const tab = state.files.get(key);
      if (tab) applyTabDiagnostics(tab);
      updateProblemsUi();
    }
  }

  function closeTabLsp(tab) {
    if (!tab) return;
    if (tab.lspTimer) {
      clearTimeout(tab.lspTimer);
      tab.lspTimer = 0;
    }
    clearTabDiagnosticsMarks(tab);
    const lsp = tab.lsp;
    tab.lsp = null;
    if (lsp) {
      if (lsp.opened) N.lsp.close(lsp.sessionId, tab.path).catch(() => {});
      const session = state.lsp.sessions.get(lsp.sessionId);
      if (session) {
        session.tabs.delete(tab.key);
        if (session.tabs.size === 0) {
          state.lsp.sessions.delete(lsp.sessionId);
          N.lsp.shutdown(lsp.sessionId).catch(() => {});
          clearSessionDiagnostics(lsp.sessionId);
        }
      }
    }
    removeDiagnosticsForPath(tab.key);
  }

  function scheduleLspChange(tab) {
    if (!tab || !tab.lsp || !tab.lsp.opened) return;
    if (tab.lspTimer) clearTimeout(tab.lspTimer);
    tab.lspTimer = setTimeout(() => {
      tab.lspTimer = 0;
      if (!tab.lsp || !tab.lsp.opened || !state.files.has(tab.key)) return;
      tab.lsp.version += 1;
      const version = tab.lsp.version;
      N.lsp.change(tab.lsp.sessionId, tab.path, tab.doc.getValue(), version).catch((err) => {
        if (tab === activeTab()) setStatusMessage('Language server: ' + errText(err), 'error');
      });
    }, 120);
  }

  async function syncLspNow(tab, save) {
    if (!tab || !tab.lsp || !tab.lsp.opened || !state.files.has(tab.key)) return;
    if (tab.lspTimer) {
      clearTimeout(tab.lspTimer);
      tab.lspTimer = 0;
    }
    tab.lsp.version += 1;
    const version = tab.lsp.version;
    const text = tab.doc.getValue();
    const lsp = tab.lsp;
    try {
      await N.lsp.change(lsp.sessionId, tab.path, text, version);
      if (save) await N.lsp.save(lsp.sessionId, tab.path, text);
    } catch (err) {
      if (tab === activeTab()) setStatusMessage('Language server: ' + errText(err), 'error');
    }
  }

  async function flushLspChange(tab) {
    if (!tab || !tab.lsp || !tab.lsp.opened || !tab.lspTimer) return;
    clearTimeout(tab.lspTimer);
    tab.lspTimer = 0;
    tab.lsp.version += 1;
    const lsp = tab.lsp;
    try {
      await N.lsp.change(lsp.sessionId, tab.path, tab.doc.getValue(), lsp.version);
    } catch (err) {
      // The request that follows reports a dead session when it matters.
    }
  }

  function diagTitle(diag) {
    const severity = diag.severity === 1 ? 'Error' : diag.severity === 2 ? 'Warning' : diag.severity === 3 ? 'Information' : 'Hint';
    let text = severity + ': ' + diag.message;
    if (diag.source) text += ' (' + diag.source + (diag.code ? ' ' + diag.code : '') + ')';
    return text;
  }

  function clampDocPos(doc, line, ch) {
    const l = Math.max(0, Math.min(Math.max(0, doc.lineCount() - 1), Math.floor(Number(line) || 0)));
    const text = doc.getLine(l) || '';
    return { line: l, ch: Math.max(0, Math.min(text.length, Math.floor(Number(ch) || 0))) };
  }

  function clearTabDiagnosticsMarks(tab) {
    if (!tab) return;
    if (Array.isArray(tab.lspMarks)) {
      for (const mark of tab.lspMarks) {
        try {
          mark.clear();
        } catch (err) {
          // The marker may belong to a replaced document.
        }
      }
    }
    tab.lspMarks = [];
    if (tab.doc && typeof tab.doc.clearGutter === 'function') {
      try {
        tab.doc.clearGutter(LSP_GUTTER);
      } catch (err) {
        // Ignore a detached document.
      }
    }
  }

  function applyTabDiagnostics(tab) {
    if (!tab || !tab.doc) return;
    clearTabDiagnosticsMarks(tab);
    const entry = state.lsp.diagnostics.get(tab.key);
    if (!entry || !entry.items.length) return;
    const doc = tab.doc;
    const bestByLine = new Map();
    for (const diag of entry.items) {
      const from = clampDocPos(doc, diag.line, diag.character);
      const to = clampDocPos(doc, diag.endLine, diag.endCharacter);
      let markTo = to;
      if (to.line === from.line && to.ch === from.ch) {
        const lineText = doc.getLine(from.line) || '';
        if (from.ch < lineText.length) markTo = { line: from.line, ch: from.ch + 1 };
        else if (from.ch > 0) markTo = { line: from.line, ch: from.ch - 1 };
      } else if (CodeMirror.cmpPos(to, from) < 0) {
        markTo = from;
      }
      const title = diagTitle(diag);
      if (CodeMirror.cmpPos(markTo, from) !== 0) {
        try {
          const mark = doc.markText(from, markTo, {
            className: 'lsp-diag lsp-sev-' + diag.severity,
            title,
          });
          tab.lspMarks.push(mark);
        } catch (err) {
          // Ignore markers outside the loaded portion of a file.
        }
      }
      const prev = bestByLine.get(from.line);
      if (!prev || diag.severity < prev.severity) bestByLine.set(from.line, diag);
    }
    for (const [line, diag] of bestByLine) {
      try {
        const marker = h('span', 'lsp-gutter-dot lsp-sev-' + diag.severity);
        marker.title = diagTitle(diag);
        doc.setGutterMarker(line, LSP_GUTTER, marker);
      } catch (err) {
        // Ignore gutter errors for a stale line number.
      }
    }
    const pane = state.panes[tab.pane];
    if (pane && pane.active === tab) {
      try {
        pane.cm.refresh();
      } catch (err) {
        // Ignore refresh errors.
      }
    }
  }

  function handleLspDiagnostics(payload) {
    if (!payload || typeof payload.uri !== 'string') return;
    if (typeof payload.root === 'string' && payload.root && state.root) {
      const rootKey = Core.pathKey(payload.root);
      const editorKey = Core.pathKey(state.root);
      const inside = rootKey === editorKey
        || (editorKey === '/' ? rootKey.startsWith('/') : rootKey.startsWith(editorKey + '/'));
      if (!inside) return;
    }
    const normalized = Core.normalizeDiagnostics(payload);
    if (!normalized.path) return;
    const key = Core.pathKey(normalized.path);
    if (normalized.diagnostics.length) {
      state.lsp.diagnostics.set(key, {
        path: normalized.path,
        uri: normalized.uri,
        sessionId: typeof payload.session_id === 'string' ? payload.session_id : '',
        language: typeof payload.language === 'string' ? payload.language : '',
        items: normalized.diagnostics,
      });
    } else {
      state.lsp.diagnostics.delete(key);
    }
    const tab = state.files.get(key);
    if (tab) applyTabDiagnostics(tab);
    updateProblemsUi();
  }

  function handleLspExit(payload) {
    if (!payload || typeof payload.session_id !== 'string') return;
    const sessionId = payload.session_id;
    const session = state.lsp.sessions.get(sessionId);
    if (session) {
      for (const tabKey of Array.from(session.tabs)) {
        const tab = state.files.get(tabKey);
        if (tab && tab.lsp && tab.lsp.sessionId === sessionId) {
          if (tab.lspTimer) {
            clearTimeout(tab.lspTimer);
            tab.lspTimer = 0;
          }
          tab.lsp = null;
          clearTabDiagnosticsMarks(tab);
        }
      }
      state.lsp.sessions.delete(sessionId);
    }
    const language = typeof payload.language === 'string'
      ? payload.language
      : (session && session.info ? session.info.language : '');
    if (language && state.root) {
      const key = lspEditorKey(language);
      const server = state.lsp.servers.get(key);
      if (server && server.info && server.info.session_id === sessionId) {
        state.lsp.servers.set(key, {
          language,
          status: 'error',
          info: server.info,
          message: payload.message || 'Language server stopped.',
          guide: server.guide || [],
          features: {},
        });
      }
    }
    clearSessionDiagnostics(sessionId);
    updateLspUi();
    if (payload.message) setStatusMessage('Language server stopped: ' + payload.message, 'error');
  }

  // ---------------------------------------------------------------------------
  // Problems panel and locations list
  // ---------------------------------------------------------------------------

  function openProblemsPanel() {
    state.lsp.problemsOpen = true;
    state.lsp.bottomMode = 'problems';
    els.bottomPane.hidden = false;
    renderBottomPanel();
    updateProblemsButton();
    requestAnimationFrame(resizeCms);
  }

  function closeBottomPanel() {
    state.lsp.problemsOpen = false;
    els.bottomPane.hidden = true;
    updateProblemsButton();
    requestAnimationFrame(resizeCms);
  }

  function toggleProblems() {
    if (state.lsp.problemsOpen && state.lsp.bottomMode === 'problems') closeBottomPanel();
    else openProblemsPanel();
  }

  function renderBottomPanel() {
    if (!state.lsp.problemsOpen) {
      els.bottomPane.hidden = true;
      return;
    }
    els.bottomPane.hidden = false;
    els.bottomBody.replaceChildren();
    if (state.lsp.bottomMode === 'locations') {
      const title = state.lsp.locationsTitle || 'Locations';
      els.bottomTitle.textContent = title;
      els.bottomCount.textContent = state.lsp.locations.length
        + (state.lsp.locations.length === 1 ? ' result' : ' results');
      renderLocationsView();
      return;
    }
    els.bottomTitle.textContent = 'Problems';
    const summary = diagnosticsSummary();
    els.bottomCount.textContent = summary.total
      ? summary.errors + (summary.errors === 1 ? ' error' : ' errors') + ', '
        + summary.warnings + (summary.warnings === 1 ? ' warning' : ' warnings')
      : '';
    renderProblemsView();
  }

  function renderLocationsView() {
    const locations = state.lsp.locations.slice().sort((a, b) => {
      const pa = Core.pathKey(a.path);
      const pb = Core.pathKey(b.path);
      if (pa !== pb) return pa.localeCompare(pb);
      return a.line - b.line || a.character - b.character;
    });
    if (!locations.length) {
      els.bottomBody.appendChild(h('div', 'ed-problems-empty muted', 'No results.'));
      return;
    }
    const list = h('div', 'lsp-locations');
    for (const loc of locations) {
      const btn = h('button', 'lsp-location-item');
      btn.type = 'button';
      const rel = Core.relativeTo(state.root, loc.path) || loc.path;
      btn.append(
        icon('file-text'),
        h('span', 'lsp-location-path', rel),
        h('span', 'lsp-location-pos', (loc.line + 1) + ':' + (loc.character + 1)),
      );
      btn.title = loc.path + ':' + (loc.line + 1) + ':' + (loc.character + 1);
      btn.addEventListener('click', () => { navigateToLocation(loc); });
      list.appendChild(btn);
    }
    els.bottomBody.appendChild(list);
  }

  function appendGuideCard(language, server) {
    const name = Core.lspServerName(language) || 'Language server';
    const card = h('div', 'lsp-guide');
    const head = h('div', 'lsp-guide-head');
    head.appendChild(h('strong', '', 'Enable ' + name + ' for '
      + (language === 'rust' ? 'Rust' : 'JavaScript and TypeScript')));
    head.appendChild(h('span', 'lsp-guide-tag', server.status === 'error' ? 'stopped' : 'not installed'));
    card.appendChild(head);
    if (server.message) card.appendChild(h('p', 'lsp-guide-message', server.message));
    const steps = Array.isArray(server.guide) ? server.guide : [];
    if (steps.length) {
      const list = h('ol', 'lsp-guide-steps');
      for (const step of steps) {
        const li = h('li');
        li.appendChild(h('span', '', step.text || ''));
        if (step.command) {
          const pre = h('pre', 'lsp-guide-command');
          pre.appendChild(h('code', '', step.command));
          li.appendChild(pre);
        }
        list.appendChild(li);
      }
      card.appendChild(list);
    }
    const actions = h('div', 'lsp-guide-actions');
    const retry = h('button', 'small primary', 'Retry');
    retry.type = 'button';
    retry.addEventListener('click', () => { retryLsp(language); });
    actions.appendChild(retry);
    card.appendChild(actions);
    els.bottomBody.appendChild(card);
  }

  function renderProblemsView() {
    let guideCount = 0;
    for (const [key, server] of state.lsp.servers) {
      if (!server || (server.status !== 'unavailable' && server.status !== 'error')) continue;
      const language = server.language || key.split('|')[0];
      appendGuideCard(language, server);
      guideCount += 1;
    }
    const entries = Array.from(state.lsp.diagnostics.values());
    entries.sort((a, b) => Core.pathKey(a.path).localeCompare(Core.pathKey(b.path)));
    let shown = 0;
    for (const entry of entries) {
      if (!entry.items.length) continue;
      const group = h('div', 'lsp-problem-group');
      const rel = Core.relativeTo(state.root, entry.path) || entry.path;
      const head = h('div', 'lsp-problem-file');
      head.append(icon('file-text'), h('span', 'lsp-problem-file-name', rel),
        h('span', 'lsp-problem-file-count', String(entry.items.length)));
      head.title = entry.path;
      group.appendChild(head);
      const items = entry.items.slice().sort((a, b) => a.line - b.line || a.character - b.character || a.severity - b.severity);
      for (const diag of items) {
        const btn = h('button', 'lsp-problem-item lsp-sev-' + diag.severity);
        btn.type = 'button';
        btn.append(
          h('span', 'lsp-problem-dot'),
          h('span', 'lsp-problem-pos', 'Ln ' + (diag.line + 1) + ', Col ' + (diag.character + 1)),
          h('span', 'lsp-problem-msg', diag.message),
        );
        if (diag.source || diag.code) {
          btn.appendChild(h('span', 'lsp-problem-src', [diag.source, diag.code].filter(Boolean).join(' ')));
        }
        btn.title = diagTitle(diag);
        btn.addEventListener('click', () => {
          navigateToLocation({ path: entry.path, line: diag.line, character: diag.character });
        });
        group.appendChild(btn);
        shown += 1;
      }
      els.bottomBody.appendChild(group);
    }
    if (!shown && !guideCount) {
      const hasServer = Array.from(state.lsp.servers.values()).some((server) => server.status === 'ready' || server.status === 'starting');
      els.bottomBody.appendChild(h('div', 'ed-problems-empty muted',
        hasServer ? 'No problems reported.' : 'Open a Rust, JavaScript or TypeScript file to start its language server.'));
    }
  }

  async function navigateToLocation(loc, opts = {}) {
    if (!loc || !loc.path) return;
    try {
      const tab = await openFile(loc.path, {
        pane: state.split ? state.activePane : 0,
        focus: opts.focus !== false,
        goto: {
          line: Math.max(1, (Number(loc.line) || 0) + 1),
          column: Math.max(0, Number(loc.character) || 0),
        },
      });
      if (tab && tab.error && opts.focus !== false) {
        setStatusMessage('Could not open ' + loc.path + ': ' + tab.error, 'error');
      }
    } catch (err) {
      setStatusMessage(errText(err), 'error');
    }
  }

  function showLocations(title, locations, forcePanel) {
    if (!locations || !locations.length) {
      setStatusMessage('No ' + String(title).toLowerCase() + ' found.', 'ok');
      return;
    }
    if (locations.length === 1 && !forcePanel) {
      navigateToLocation(locations[0]);
      return;
    }
    state.lsp.problemsOpen = true;
    state.lsp.bottomMode = 'locations';
    state.lsp.locationsTitle = title;
    state.lsp.locations = locations;
    els.bottomPane.hidden = false;
    renderBottomPanel();
    updateProblemsButton();
    requestAnimationFrame(resizeCms);
  }

  // ---------------------------------------------------------------------------
  // Hover
  // ---------------------------------------------------------------------------

  function clearHoverTimer() {
    if (state.lsp.hoverTimer) {
      clearTimeout(state.lsp.hoverTimer);
      state.lsp.hoverTimer = 0;
    }
    if (state.lsp.hoverHideTimer) {
      clearTimeout(state.lsp.hoverHideTimer);
      state.lsp.hoverHideTimer = 0;
    }
  }

  function scheduleHideHover(ms) {
    if (state.lsp.hoverHideTimer) clearTimeout(state.lsp.hoverHideTimer);
    state.lsp.hoverHideTimer = setTimeout(() => {
      state.lsp.hoverHideTimer = 0;
      hideHover();
    }, ms);
  }

  function hideHover() {
    clearHoverTimer();
    state.lsp.hoverSeq += 1;
    if (els.hover) {
      els.hover.hidden = true;
      els.hover.replaceChildren();
    }
  }

  function onEditorMouseMove(pane, event) {
    if (event.buttons) {
      hideHover();
      return;
    }
    const tab = pane.active;
    if (!tab || !tab.lsp || !tab.lsp.opened || !tab.lsp.features.hover) return;
    if (event.target && event.target.closest && event.target.closest('.edit-pane-tabs')) return;
    clearHoverTimer();
    state.lsp.hoverSeq += 1;
    const x = event.clientX;
    const y = event.clientY;
    const pos = pane.cm.coordsChar({ left: x, top: y }, 'window');
    if (pos.outside) {
      hideHover();
      return;
    }
    state.lsp.hoverTimer = setTimeout(() => {
      state.lsp.hoverTimer = 0;
      requestHover(pane, tab, pos, x, y).catch(() => {});
    }, 320);
  }

  async function requestHover(pane, tab, pos, x, y) {
    if (!tab.lsp || !tab.lsp.opened || pane.active !== tab) return;
    const seq = ++state.lsp.hoverSeq;
    const sessionId = tab.lsp.sessionId;
    try {
      await flushLspChange(tab);
      if (seq !== state.lsp.hoverSeq || pane.active !== tab) return;
      const result = await N.lsp.hover(sessionId, tab.path, pos.line, pos.ch);
      if (seq !== state.lsp.hoverSeq || pane.active !== tab || !state.files.has(tab.key)) return;
      if (!tab.lsp || tab.lsp.sessionId !== sessionId) return;
      const hover = Core.normalizeHover(result);
      if (!hover || !hover.html) return;
      showHover(hover.html, x, y);
    } catch (err) {
      // Hover failures stay quiet so typing is never interrupted.
    }
  }

  function showHover(html, x, y) {
    if (!els.hover || !html) return;
    els.hover.innerHTML = html;
    els.hover.hidden = false;
    const rect = els.hover.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.min(vw - rect.width - 12, Math.max(8, x + 16));
    let top = y + 18;
    if (top + rect.height > vh - 8) top = Math.max(8, y - rect.height - 12);
    els.hover.style.left = Math.round(left) + 'px';
    els.hover.style.top = Math.round(top) + 'px';
  }

  // ---------------------------------------------------------------------------
  // Completion popup
  // ---------------------------------------------------------------------------

  function clearCompletionTimers() {
    if (state.lsp.completeTimer) {
      clearTimeout(state.lsp.completeTimer);
      state.lsp.completeTimer = 0;
    }
  }

  function hideCompletion() {
    clearCompletionTimers();
    state.lsp.completeSeq += 1;
    state.lsp.completion = null;
    if (els.complete) {
      els.complete.hidden = true;
      els.complete.replaceChildren();
    }
  }

  function scheduleAutoComplete(tab) {
    clearCompletionTimers();
    state.lsp.completeTimer = setTimeout(() => {
      state.lsp.completeTimer = 0;
      if (tab === activeTab() && state.files.has(tab.key)) {
        requestCompletion(tab, { auto: true }).catch(() => {});
      }
    }, 220);
  }

  function scheduleCompletionRefresh(tab) {
    const completion = state.lsp.completion;
    if (!completion || completion.tabKey !== tab.key) return;
    clearCompletionTimers();
    state.lsp.completeTimer = setTimeout(() => {
      state.lsp.completeTimer = 0;
      if (state.lsp.completion !== completion || !state.files.has(tab.key) || tab !== activeTab()) return;
      requestCompletion(tab, { auto: completion.auto }).catch(() => {});
    }, 140);
  }

  function completionPrefixStart(cm, pos) {
    const line = cm.getLine(pos.line) || '';
    let start = Math.max(0, Math.min(line.length, pos.ch));
    while (start > 0 && /[\w$\u0600-\u06FF]/.test(line.charAt(start - 1))) start -= 1;
    return { line: pos.line, ch: start };
  }

  function triggerCompletionForCm(cm) {
    const tab = tabForCm(cm);
    if (!tab) return;
    requestCompletion(tab, { auto: false }).catch(() => {});
  }

  async function requestCompletion(tab, opts = {}) {
    if (!tab || tab !== activeTab() || tab.binary || tab.error) return;
    const pane = state.panes[tab.pane];
    if (!pane || pane.active !== tab) return;
    const language = Core.lspLanguageForPath(tab.path);
    if (!language) {
      if (!opts.auto) setStatusMessage('No language server is configured for this file.', 'error');
      return;
    }
    if (!tab.lsp || !tab.lsp.opened) {
      if (opts.auto) return;
      const ready = await ensureTabLspReady(tab, 'Code completion');
      if (!ready) return;
    }
    if (!tab.lsp || !tab.lsp.opened) return;
    if (tab !== activeTab() || pane.active !== tab) return;
    if (tab.lsp.features && tab.lsp.features.completion === false) {
      if (!opts.auto) setStatusMessage('This language server does not support completion.', 'error');
      return;
    }
    const sequence = ++state.lsp.completeSeq;
    await flushLspChange(tab);
    if (sequence !== state.lsp.completeSeq || tab !== activeTab() || !tab.lsp || !tab.lsp.opened) return;
    const cm = pane.cm;
    const pos = cm.getCursor();
    const sessionId = tab.lsp.sessionId;
    let result;
    try {
      result = await N.lsp.complete(sessionId, tab.path, pos.line, pos.ch);
    } catch (err) {
      if (sequence === state.lsp.completeSeq && !opts.auto) {
        setStatusMessage('Completion failed: ' + errText(err), 'error');
      }
      return;
    }
    if (sequence !== state.lsp.completeSeq || tab !== activeTab() || !state.files.has(tab.key)) return;
    if (!tab.lsp || tab.lsp.sessionId !== sessionId) return;
    const all = Core.normalizeCompletions(result);
    if (!all.length) {
      if (!opts.auto) setStatusMessage('No completions here.', 'ok');
      hideCompletion();
      return;
    }
    let from = completionPrefixStart(cm, pos);
    let to = pos;
    const prefix = tab.doc.getRange(from, to);
    const prefixLower = prefix.toLowerCase();
    const filtered = [];
    for (const item of all) {
      if (prefixLower) {
        const hay = String(item.filterText || item.label || '').toLowerCase();
        if (!hay.startsWith(prefixLower) && !hay.includes(prefixLower)) continue;
      }
      filtered.push(item);
      if (filtered.length >= 200) break;
    }
    const items = filtered.length ? filtered : all.slice(0, 200);
    if (!items.length) {
      hideCompletion();
      return;
    }
    const first = items[0];
    if (first.edit && first.edit.range) {
      from = {
        line: Math.max(0, first.edit.range.start.line),
        ch: Math.max(0, first.edit.range.start.character),
      };
      to = {
        line: Math.max(0, first.edit.range.end.line),
        ch: Math.max(0, first.edit.range.end.character),
      };
    }
    showCompletion(tab, items, from, to, prefix, !!opts.auto);
  }

  function showCompletion(tab, items, from, to, prefix, auto) {
    state.lsp.completion = {
      tabKey: tab.key,
      items,
      sel: 0,
      from: { line: from.line, ch: from.ch },
      to: { line: to.line, ch: to.ch },
      prefix,
      auto,
    };
    els.complete.replaceChildren();
    const list = h('div', 'lsp-complete-list');
    items.forEach((item, index) => {
      const btn = h('button', 'lsp-complete-item' + (index === 0 ? ' selected' : ''));
      btn.type = 'button';
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', index === 0 ? 'true' : 'false');
      const label = h('span', 'lsp-complete-label');
      const lowerLabel = item.label.toLowerCase();
      const matchIndex = prefix ? lowerLabel.indexOf(prefix.toLowerCase()) : -1;
      if (matchIndex >= 0) {
        if (matchIndex > 0) label.appendChild(document.createTextNode(item.label.slice(0, matchIndex)));
        label.appendChild(h('strong', '', item.label.slice(matchIndex, matchIndex + prefix.length)));
        if (matchIndex + prefix.length < item.label.length) {
          label.appendChild(document.createTextNode(item.label.slice(matchIndex + prefix.length)));
        }
      } else {
        label.textContent = item.label;
      }
      btn.appendChild(label);
      const kindLabel = Core.completionKindLabel(item.kind);
      if (kindLabel) btn.appendChild(h('span', 'lsp-complete-kind', kindLabel));
      if (item.detail) btn.appendChild(h('span', 'lsp-complete-detail', item.detail));
      btn.title = item.documentation ? item.documentation.slice(0, 500) : (item.detail || item.label);
      btn.addEventListener('mousedown', (event) => {
        event.preventDefault();
        event.stopPropagation();
        acceptCompletion(index);
      });
      btn.addEventListener('mousemove', () => {
        if (state.lsp.completion && state.lsp.completion.sel !== index) {
          state.lsp.completion.sel = index;
          paintCompletionSelection();
        }
      });
      list.appendChild(btn);
    });
    els.complete.append(list, h('div', 'lsp-complete-foot', 'Enter or Tab inserts · Esc closes'));
    els.complete.hidden = false;
    paintCompletionSelection();
    positionCompletionPopup(tab);
  }

  function paintCompletionSelection() {
    const comp = state.lsp.completion;
    if (!comp) return;
    const buttons = Array.from(els.complete.querySelectorAll('.lsp-complete-item'));
    buttons.forEach((btn, index) => {
      const on = index === comp.sel;
      btn.classList.toggle('selected', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      if (on && btn.scrollIntoView) {
        try {
          btn.scrollIntoView({ block: 'nearest' });
        } catch (err) {
          // Ignore scrollIntoView option support.
        }
      }
    });
  }

  function positionCompletionPopup(tab) {
    const pane = state.panes[tab.pane];
    if (!pane) return;
    let coords;
    try {
      coords = pane.cm.cursorCoords(true, 'window');
    } catch (err) {
      return;
    }
    const rect = els.complete.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.min(vw - rect.width - 8, Math.max(8, coords.left));
    let top = coords.bottom + 4;
    if (top + rect.height > vh - 8) top = Math.max(8, coords.top - rect.height - 4);
    els.complete.style.left = Math.round(left) + 'px';
    els.complete.style.top = Math.round(top) + 'px';
  }

  function acceptCompletion(index) {
    const comp = state.lsp.completion;
    const tab = activeTab();
    if (!comp || !tab || comp.tabKey !== tab.key) {
      hideCompletion();
      return;
    }
    const item = comp.items[index];
    const pane = state.panes[tab.pane];
    if (!item || !pane) {
      hideCompletion();
      return;
    }
    const from = comp.from;
    const to = comp.to;
    hideCompletion();
    const cm = pane.cm;
    const doc = tab.doc;
    let editFrom = from;
    let editTo = to;
    let text = item.insertText != null ? item.insertText : item.label;
    if (item.edit && item.edit.range) {
      editFrom = clampDocPos(doc, item.edit.range.start.line, item.edit.range.start.character);
      editTo = clampDocPos(doc, item.edit.range.end.line, item.edit.range.end.character);
      text = item.edit.newText;
    } else {
      editFrom = clampDocPos(doc, from.line, from.ch);
      editTo = clampDocPos(doc, to.line, to.ch);
    }
    if (CodeMirror.cmpPos(editTo, editFrom) < 0) return;
    cm.replaceRange(text, editFrom, editTo, '+complete');
    cm.focus();
  }

  function completionKeyHandler(event) {
    const comp = state.lsp.completion;
    if (!comp) return;
    const tab = activeTab();
    const pane = activePane();
    if (!tab || !pane || tab.key !== comp.tabKey) {
      hideCompletion();
      return;
    }
    const target = event.target;
    const inside = !!(target && ((pane.bodyEl && pane.bodyEl.contains(target)) || els.complete.contains(target)));
    if (!inside) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      const dir = event.key === 'ArrowDown' ? 1 : -1;
      comp.sel = (comp.sel + dir + comp.items.length) % comp.items.length;
      paintCompletionSelection();
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      acceptCompletion(comp.sel);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      hideCompletion();
    } else if (event.key === 'PageDown' || event.key === 'PageUp') {
      event.preventDefault();
      event.stopPropagation();
      const dir = event.key === 'PageDown' ? 1 : -1;
      comp.sel = Math.max(0, Math.min(comp.items.length - 1, comp.sel + dir * 8));
      paintCompletionSelection();
    }
  }

  // ---------------------------------------------------------------------------
  // Context menu, definition, references, rename and formatting
  // ---------------------------------------------------------------------------

  function onEditorContextMenu(pane, event) {
    event.preventDefault();
    hideHover();
    hideCompletion();
    hideContextMenu();
    if (state.activePane !== pane.index) setActivePane(pane.index);
    const pos = pane.cm.coordsChar({ left: event.clientX, top: event.clientY }, 'window');
    pane.cm.setCursor(pos);
    pane.cm.focus();
    showContextMenu(event.clientX, event.clientY);
  }

  function showContextMenu(x, y) {
    const items = [
      { label: 'Go to definition', hint: 'F12', action: () => { const cm = activePane().cm; goToDefinitionForCm(cm); } },
      { label: 'Find references', hint: 'Shift+F12', action: () => { const cm = activePane().cm; findReferencesForCm(cm); } },
      { label: 'Rename symbol', hint: 'F2', action: () => { const cm = activePane().cm; openRenameForCm(cm); } },
      { separator: true },
      { label: 'Suggest completion', hint: 'Ctrl+Space', action: () => { const cm = activePane().cm; triggerCompletionForCm(cm); } },
      { label: 'Format document', hint: 'Shift+Alt+F', action: () => { formatActiveDocument().catch(() => {}); } },
      { separator: true },
      { label: 'Problems', hint: 'Ctrl+Shift+M', action: () => openProblemsPanel() },
    ];
    els.context.replaceChildren();
    for (const item of items) {
      if (item.separator) {
        els.context.appendChild(h('div', 'ed-context-sep'));
        continue;
      }
      const btn = h('button', 'ed-context-item');
      btn.type = 'button';
      btn.setAttribute('role', 'menuitem');
      btn.append(h('span', 'ed-context-label', item.label), h('span', 'ed-context-hint', item.hint || ''));
      btn.addEventListener('click', () => {
        hideContextMenu();
        item.action();
      });
      els.context.appendChild(btn);
    }
    els.context.hidden = false;
    state.lsp.context = true;
    const rect = els.context.getBoundingClientRect();
    const left = Math.min(window.innerWidth - rect.width - 8, Math.max(8, x));
    const top = Math.min(window.innerHeight - rect.height - 8, Math.max(8, y));
    els.context.style.left = Math.round(left) + 'px';
    els.context.style.top = Math.round(top) + 'px';
  }

  function hideContextMenu() {
    state.lsp.context = false;
    if (els.context) {
      els.context.hidden = true;
      els.context.replaceChildren();
    }
  }

  async function ensureTabLspReady(tab, label) {
    if (!tab || tab.binary || tab.error) return false;
    const language = Core.lspLanguageForPath(tab.path);
    if (!language) {
      if (label) setStatusMessage('No language server is configured for this file.', 'error');
      return false;
    }
    if (tab.lsp && tab.lsp.opened && state.lsp.sessions.has(tab.lsp.sessionId)) return true;
    const server = serverState(language);
    if (server && server.status === 'unavailable') {
      if (label) setStatusMessage((Core.lspServerName(language) || 'Language server') + ' is not installed — setup steps are in Problems.', 'error');
      openProblemsPanel();
      return false;
    }
    if (label) setStatusMessage('Waiting for ' + (Core.lspServerName(language) || 'language server') + '…');
    await activateLspForTab(tab);
    if (!tab.lsp || !tab.lsp.opened) {
      if (label) {
        const after = serverState(language);
        if (after && after.status === 'unavailable') {
          setStatusMessage((Core.lspServerName(language) || 'Language server') + ' is not installed — setup steps are in Problems.', 'error');
          openProblemsPanel();
        } else {
          setStatusMessage('Language server is not ready yet.', 'error');
        }
      }
      return false;
    }
    if (label) setStatusMessage('');
    return true;
  }

  function goToDefinitionForCm(cm) {
    const tab = tabForCm(cm);
    if (!tab) return;
    requestLocations(tab, cm.getCursor(), 'definition').catch(() => {});
  }

  function findReferencesForCm(cm) {
    const tab = tabForCm(cm);
    if (!tab) return;
    requestLocations(tab, cm.getCursor(), 'references').catch(() => {});
  }

  async function requestLocations(tab, pos, kind) {
    if (!tab || tab.binary || tab.error) return;
    const language = Core.lspLanguageForPath(tab.path);
    if (!language) {
      setStatusMessage('No language server is configured for this file.', 'error');
      return;
    }
    const label = kind === 'definition' ? 'Go to definition' : 'Find references';
    const ready = await ensureTabLspReady(tab, label);
    if (!ready || !tab.lsp) return;
    const feature = kind === 'definition' ? tab.lsp.features.definition : tab.lsp.features.references;
    if (feature === false) {
      setStatusMessage((tab.lsp.server || Core.lspServerName(language) || 'The language server')
        + ' does not support ' + (kind === 'definition' ? 'go to definition' : 'references') + '.', 'error');
      return;
    }
    const sessionId = tab.lsp.sessionId;
    await flushLspChange(tab);
    if (!tab.lsp || tab.lsp.sessionId !== sessionId) return;
    const pane = state.panes[tab.pane];
    const requestPos = pane && pane.active === tab ? pane.cm.getCursor() : pos;
    try {
      const result = kind === 'definition'
        ? await N.lsp.definition(sessionId, tab.path, requestPos.line, requestPos.ch)
        : await N.lsp.references(sessionId, tab.path, requestPos.line, requestPos.ch, true);
      if (!state.files.has(tab.key) || !tab.lsp || tab.lsp.sessionId !== sessionId) return;
      const locations = Core.normalizeLocations(result);
      if (!locations.length) {
        setStatusMessage(kind === 'definition' ? 'No definition found.' : 'No references found.', 'ok');
        return;
      }
      if (kind === 'definition') showLocations('Definitions', locations, false);
      else showLocations('References', locations, true);
    } catch (err) {
      setStatusMessage(label + ' failed: ' + errText(err), 'error');
    }
  }

  function wordAtCursor(doc, pos) {
    const line = doc.getLine(pos.line) || '';
    let start = Math.max(0, Math.min(line.length, pos.ch));
    let end = start;
    while (start > 0 && /[\w$\u0600-\u06FF]/.test(line.charAt(start - 1))) start -= 1;
    while (end < line.length && /[\w$\u0600-\u06FF]/.test(line.charAt(end))) end += 1;
    return line.slice(start, end);
  }

  function openRenameForCm(cm) {
    const tab = tabForCm(cm);
    if (!tab) return;
    openRenameDialog(tab, cm.getCursor()).catch(() => {});
  }

  async function openRenameDialog(tab, pos) {
    if (!tab || tab.binary || tab.error) return;
    const language = Core.lspLanguageForPath(tab.path);
    if (!language) {
      setStatusMessage('No language server is configured for this file.', 'error');
      return;
    }
    const ready = await ensureTabLspReady(tab, 'Rename symbol');
    if (!ready || !tab.lsp) return;
    if (tab.lsp.features && tab.lsp.features.rename === false) {
      setStatusMessage('This language server does not support rename.', 'error');
      return;
    }
    if (tab !== activeTab()) return;
    await flushLspChange(tab);
    if (tab !== activeTab() || !tab.lsp) return;
    const pane = state.panes[tab.pane];
    if (!pane) return;
    const cursor = pane.cm.getCursor();
    const word = pane.cm.getSelection() || wordAtCursor(tab.doc, cursor);
    state.lsp.rename = {
      tab,
      sessionId: tab.lsp.sessionId,
      path: tab.path,
      line: cursor.line,
      character: cursor.ch,
    };
    els.renameNote.textContent = 'Rename symbol at ' + (tab.rel || tab.name)
      + ', line ' + (cursor.line + 1) + ', column ' + (cursor.ch + 1) + '.';
    els.renameInput.value = word;
    els.renameError.textContent = '';
    els.renameConfirm.disabled = false;
    els.renameDialog.showModal();
    els.renameInput.focus();
    els.renameInput.select();
  }

  async function performRename(newName) {
    const rename = state.lsp.rename;
    if (!rename) {
      els.renameDialog.close();
      return;
    }
    if (!newName) {
      els.renameError.textContent = 'Enter a name.';
      els.renameInput.focus();
      return;
    }
    const tab = rename.tab;
    if (!tab || !tab.lsp || tab.lsp.sessionId !== rename.sessionId || !state.files.has(tab.key)) {
      els.renameError.textContent = 'The language server session is no longer active.';
      return;
    }
    els.renameError.textContent = '';
    els.renameConfirm.disabled = true;
    try {
      const result = await N.lsp.rename(rename.sessionId, rename.path, rename.line, rename.character, newName);
      const files = Core.workspaceEdits(result);
      if (!files.length) {
        els.renameError.textContent = 'The language server returned no edits for this symbol.';
        return;
      }
      const applied = await applyWorkspaceEdit(files);
      if (!applied.files) {
        els.renameError.textContent = 'No files could be changed.';
        return;
      }
      els.renameDialog.close();
      state.lsp.rename = null;
      setStatusMessage('Renamed to "' + newName + '" in ' + applied.files
        + (applied.files === 1 ? ' file' : ' files') + '. Save open tabs to keep the changes.', 'ok');
    } catch (err) {
      els.renameError.textContent = errText(err);
    } finally {
      els.renameConfirm.disabled = false;
    }
  }

  async function readWholeFileForEdit(path) {
    let offset = 0;
    let binary = false;
    const parts = [];
    let guard = 0;
    while (guard < 256) {
      guard += 1;
      const res = await invoke('editor_read_file', { path, offset, limit: CHUNK });
      if (res.binary) binary = true;
      parts.push(res.content || '');
      if (res.eof) break;
      if (typeof res.next_offset !== 'number' || res.next_offset <= offset) break;
      offset = res.next_offset;
    }
    if (binary) return null;
    return parts.join('');
  }

  function applyEditsToTab(tab, edits) {
    if (!tab || !Array.isArray(edits) || !edits.length) return 0;
    const ordered = edits.slice().sort((a, b) => {
      const aStart = a.range.start;
      const bStart = b.range.start;
      return (bStart.line - aStart.line) || (bStart.character - aStart.character);
    });
    const doc = tab.doc;
    let count = 0;
    for (const edit of ordered) {
      const from = clampDocPos(doc, edit.range.start.line, edit.range.start.character);
      const to = clampDocPos(doc, edit.range.end.line, edit.range.end.character);
      if (CodeMirror.cmpPos(to, from) < 0) continue;
      doc.replaceRange(edit.newText, from, to, '+lsp');
      count += 1;
    }
    if (count) {
      tab.dirty = true;
      tab.rev += 1;
      refreshTabUi(tab);
      saveSessionSoon();
      if (tab.lsp && tab.lsp.opened) scheduleLspChange(tab);
    }
    return count;
  }

  async function applyWorkspaceEdit(files) {
    let changed = 0;
    const closedChanged = [];
    for (const file of files) {
      if (!file || !file.path || !Array.isArray(file.edits) || !file.edits.length) continue;
      const key = Core.pathKey(file.path);
      const tab = state.files.get(key);
      if (tab && !tab.binary && !tab.error) {
        if (applyEditsToTab(tab, file.edits)) changed += 1;
        continue;
      }
      try {
        const text = await readWholeFileForEdit(file.path);
        if (text == null) continue;
        const updated = Core.applyTextEdits(text, file.edits);
        if (updated === text) continue;
        await invoke('editor_write_file', { path: file.path, text: updated });
        changed += 1;
        closedChanged.push(file.path);
      } catch (err) {
        setStatusMessage('Could not update ' + Core.baseName(file.path) + ': ' + errText(err), 'error');
      }
    }
    if (closedChanged.length) {
      for (const sessionId of Array.from(state.lsp.sessions.keys())) {
        N.lsp.filesChanged(sessionId, closedChanged).catch(() => {});
      }
    }
    return { files: changed };
  }

  function formatForCm(cm) {
    const tab = tabForCm(cm);
    if (!tab) return;
    formatDocument(tab).catch(() => {});
  }

  function formatActiveDocument() {
    const tab = activeTab();
    if (!tab) return Promise.resolve();
    return formatDocument(tab);
  }

  async function formatDocument(tab) {
    if (!tab || tab.binary || tab.error) return;
    const language = Core.lspLanguageForPath(tab.path);
    if (!language) {
      setStatusMessage('Formatting is available for Rust and JavaScript/TypeScript files.', 'error');
      return;
    }
    const ready = await ensureTabLspReady(tab, 'Format document');
    if (!ready || !tab.lsp) return;
    if (tab.lsp.features && tab.lsp.features.formatting === false) {
      setStatusMessage((tab.lsp.server || Core.lspServerName(language) || 'The language server')
        + ' does not support formatting.', 'error');
      return;
    }
    const sessionId = tab.lsp.sessionId;
    await flushLspChange(tab);
    if (!state.files.has(tab.key) || !tab.lsp || tab.lsp.sessionId !== sessionId) return;
    const pane = state.panes[tab.pane];
    const tabSize = Number(pane ? pane.cm.getOption('tabSize') : 2) || 2;
    const insertSpaces = pane ? !pane.cm.getOption('indentWithTabs') : true;
    setStatusMessage('Formatting ' + tab.rel + '…');
    try {
      const result = await N.lsp.format(sessionId, tab.path, tabSize, insertSpaces);
      if (!state.files.has(tab.key) || !tab.lsp || tab.lsp.sessionId !== sessionId) return;
      const edits = Core.normalizeTextEdits(result);
      if (!edits.length) {
        setStatusMessage(tab.name + ' is already formatted.', 'ok');
        return;
      }
      applyEditsToTab(tab, edits);
      setStatusMessage('Formatted ' + tab.rel + ' with ' + (tab.lsp.server || Core.lspServerName(language)) + '.', 'ok');
    } catch (err) {
      setStatusMessage('Formatting failed: ' + errText(err), 'error');
    }
  }

  // ---------------------------------------------------------------------------
  // Agent changes: event list, before/after diff and line feedback
  // ---------------------------------------------------------------------------

  function changeKindLabel(kind) {
    if (kind === 'created') return 'Added';
    if (kind === 'deleted') return 'Deleted';
    return 'Modified';
  }

  function changeTaskLabel(event) {
    if (!event) return '';
    if (event.boardTaskId) return 'Task: ' + (event.boardTaskTitle || 'Project task');
    if (event.collabTaskId && N.collab && typeof N.collab.taskById === 'function') {
      const task = N.collab.taskById(event.collabTaskId);
      if (task) return 'Task: ' + task.title;
    }
    return '';
  }

  function toggleChangesPane(open) {
    state.changes.paneOpen = !!open;
    els.changesPane.hidden = !state.changes.paneOpen;
    els.changesBtn.classList.toggle('on', state.changes.paneOpen);
    els.changesBtn.setAttribute('aria-pressed', state.changes.paneOpen ? 'true' : 'false');
    if (state.changes.paneOpen) renderChangesList();
    resizeCms();
  }

  function setFollowChanges(value) {
    state.changes.follow = !!value;
    if (els.changesFollow) els.changesFollow.checked = state.changes.follow;
    try {
      localStorage.setItem('nexus.changes.follow', state.changes.follow ? '1' : '0');
    } catch (err) {
      // The choice lasts until the app closes.
    }
    if (state.changes.follow) followLatestChange(true);
  }

  function renderChangesList() {
    if (!els.changesList) return;
    state.changes.dirty = false;
    els.changesList.replaceChildren();
    const events = N.changes && typeof N.changes.all === 'function' ? N.changes.all() : [];
    if (!events.length) {
      const empty = h('div', 'ed-changes-empty');
      empty.append(
        h('p', '', 'No file changes yet.'),
        h('p', 'muted', 'Edits in the project folder and agent worktrees appear here as they happen.'),
      );
      els.changesList.appendChild(empty);
      return;
    }
    for (const event of events.slice(0, 160)) {
      const item = h('button', 'change-event' + (state.changes.eventId === event.id ? ' active' : ''));
      item.type = 'button';
      item.title = (event.rel || event.path) + ' — ' + changeKindLabel(event.kind);
      const top = h('span', 'change-event-top');
      top.append(
        h('span', 'change-event-dot kind-' + event.kind),
        h('span', 'change-event-file', event.rel || Core.baseName(event.path)),
      );
      const metaText = [N.changes.originLabel(event), changeTaskLabel(event), ago(event.at)]
        .filter(Boolean).join(' · ');
      item.append(top, h('span', 'change-event-meta muted', metaText));
      item.addEventListener('click', () => { openChange(event.id, { reveal: false }); });
      els.changesList.appendChild(item);
    }
  }

  function followLatestChange(force) {
    if (!state.changes.follow || !state.initialized) return;
    if (N.store.view !== 'editor' || document.hidden) return;
    if (document.querySelector('dialog[open]')) return;
    const active = document.activeElement;
    if (active && els.changeView && els.changeView.contains(active)) return;
    const latest = N.changes && typeof N.changes.latest === 'function' ? N.changes.latest() : null;
    if (!latest) return;
    if (!force && latest.id === state.changes.eventId) return;
    openChange(latest.id, { follow: true });
  }

  function onChangesUpdated() {
    if (!state.initialized) return;
    if (N.store.view !== 'editor' || document.hidden) {
      state.changes.dirty = true;
      return;
    }
    if (state.changes.eventId) {
      const event = N.changes && N.changes.findEvent ? N.changes.findEvent(state.changes.eventId) : null;
      if (!event) closeChange();
    }
    if (state.changes.paneOpen) {
      renderChangesList();
    } else {
      state.changes.dirty = true;
    }
    followLatestChange(false);
  }

  function resetChangeSelection() {
    state.changes.selected = new Set();
    state.changes.anchor = null;
  }

  function openChange(eventId, opts = {}) {
    if (!N.changes || typeof N.changes.findEvent !== 'function') return false;
    const event = N.changes.findEvent(eventId);
    if (!event) return false;
    if (!state.initialized) initialize();
    const current = state.changes;
    current.eventId = event.id;
    current.event = event;
    current.ops = Core.diffLines(event.before || '', event.after || '');
    current.sending = false;
    resetChangeSelection();
    els.changeView.hidden = false;
    els.changeKind.textContent = changeKindLabel(event.kind);
    els.changeKind.className = 'change-kind change-' + event.kind;
    els.changeFile.textContent = event.rel || event.path;
    els.changeFile.title = event.path || event.rel || '';
    els.changeOrigin.textContent = N.changes.originLabel(event);
    els.changeOrigin.className = 'change-origin origin-' + event.origin;
    els.changeTask.textContent = changeTaskLabel(event);
    els.changeError.textContent = '';
    els.changeMessage.value = '';
    renderChangeDiff();
    paintChangeSelection();
    renderChangesList();
    resizeCms();
    return true;
  }

  function closeChange() {
    state.changes.eventId = null;
    state.changes.event = null;
    state.changes.ops = [];
    state.changes.sending = false;
    resetChangeSelection();
    if (els.changeView) els.changeView.hidden = true;
    if (els.changeDiff) els.changeDiff.replaceChildren();
    renderChangesList();
    resizeCms();
  }

  function renderChangeDiff() {
    const container = els.changeDiff;
    container.replaceChildren();
    const ops = state.changes.ops || [];
    const selected = state.changes.selected instanceof Set ? state.changes.selected : new Set();
    let rows = 0;
    let capped = false;
    let sameRun = [];
    const emit = (op, index) => {
      if (rows >= DIFF_ROW_LIMIT) {
        capped = true;
        return;
      }
      const selectable = op.type !== 'same';
      const row = addDiffRow(container, op, selectable ? index : null, selectable);
      if (selectable && selected.has(index)) row.classList.add('selected');
      rows += 1;
    };
    const flushSame = () => {
      if (!sameRun.length) return;
      const group = sameRun;
      sameRun = [];
      if (group.length > 8) {
        group.slice(0, 2).forEach((entry) => emit(entry.op, entry.index));
        const skipped = group.length - 4;
        if (!capped) {
          container.appendChild(h('div', 'diff-note muted', '\u2026 ' + skipped + ' unchanged '
            + (skipped === 1 ? 'line' : 'lines') + ' \u2026'));
          rows += 1;
        }
        group.slice(-2).forEach((entry) => emit(entry.op, entry.index));
      } else {
        group.forEach((entry) => emit(entry.op, entry.index));
      }
    };
    for (let i = 0; i < ops.length; i += 1) {
      if (rows >= DIFF_ROW_LIMIT) {
        capped = true;
        break;
      }
      const op = ops[i];
      if (op.type === 'same') {
        sameRun.push({ op, index: i });
        continue;
      }
      flushSame();
      emit(op, i);
    }
    if (!capped) flushSame();
    if (capped) container.appendChild(h('div', 'diff-note muted', 'Comparison shortened — the files are larger than this view.'));
    if (!ops.length) container.appendChild(h('div', 'diff-note muted', 'No text difference between before and after.'));
  }

  function onChangeRowClick(event) {
    const row = event.target && event.target.closest ? event.target.closest('.diff-row.selectable') : null;
    if (!row) return;
    const index = Number(row.dataset.index);
    if (!Number.isInteger(index)) return;
    const selectable = [];
    (state.changes.ops || []).forEach((op, i) => {
      if (op.type !== 'same') selectable.push(i);
    });
    const pos = selectable.indexOf(index);
    if (pos < 0) return;
    const current = state.changes.selected instanceof Set ? state.changes.selected : new Set();
    if (event.shiftKey && state.changes.anchor != null) {
      const anchorPos = selectable.indexOf(state.changes.anchor);
      if (anchorPos >= 0) {
        const lo = Math.min(anchorPos, pos);
        const hi = Math.max(anchorPos, pos);
        state.changes.selected = new Set(selectable.slice(lo, hi + 1));
      } else {
        state.changes.selected = new Set([index]);
        state.changes.anchor = index;
      }
    } else if (current.has(index) && current.size === 1) {
      state.changes.selected = new Set();
      state.changes.anchor = null;
    } else {
      state.changes.selected = new Set([index]);
      state.changes.anchor = index;
    }
    paintChangeSelection();
  }

  function currentSelectionInfo() {
    if (!state.changes.event) return null;
    return Core.selectedRange(state.changes.ops || [], state.changes.selected || new Set());
  }

  function paintChangeSelection() {
    if (!els.changeDiff) return;
    const selected = state.changes.selected instanceof Set ? state.changes.selected : new Set();
    for (const row of els.changeDiff.querySelectorAll('.diff-row.selectable')) {
      const index = Number(row.dataset.index);
      row.classList.toggle('selected', selected.has(index));
    }
    const info = currentSelectionInfo();
    const event = state.changes.event;
    if (!event) {
      els.changeSelection.textContent = 'Select a change event to compare it.';
      els.changeTarget.textContent = '';
      els.changeSend.disabled = true;
      return;
    }
    if (!info) {
      els.changeSelection.textContent = 'Select changed lines in the diff to send feedback.';
      els.changeTarget.textContent = '';
      els.changeSend.disabled = true;
      return;
    }
    const range = info.startLine === info.endLine
      ? 'line ' + info.startLine
      : 'lines ' + info.startLine + '\u2013' + info.endLine;
    els.changeSelection.textContent = 'Selected ' + range + ' (' + (info.side === 'before' ? 'before' : 'after')
      + ') of ' + (event.rel || event.path);
    const target = N.changes && typeof N.changes.describeTarget === 'function'
      ? N.changes.describeTarget(event)
      : { available: false, label: '' };
    els.changeTarget.textContent = target.label || '';
    els.changeSend.disabled = !!state.changes.sending || !target.available;
  }

  async function sendChangeFeedback() {
    const current = state.changes;
    const event = current.event;
    if (!event || current.sending) return;
    const info = currentSelectionInfo();
    if (!info) return;
    current.sending = true;
    els.changeError.textContent = '';
    paintChangeSelection();
    try {
      const result = await N.changes.requestFix(event.id, {
        startLine: info.startLine,
        endLine: info.endLine,
        lines: info.lines,
      }, els.changeMessage.value);
      els.changeMessage.value = '';
      resetChangeSelection();
      renderChangeDiff();
      paintChangeSelection();
      setStatusMessage('Feedback on ' + (event.rel || event.path) + ' sent to ' + result.to + '.', 'ok');
    } catch (err) {
      els.changeError.textContent = errText(err);
    } finally {
      current.sending = false;
      paintChangeSelection();
    }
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
    activateLspForTab(activeTab());
    if (state.lsp.problemsOpen) updateProblemsUi();
    if (state.changes.dirty && state.changes.paneOpen) onChangesUpdated();
    if (state.changes.follow) followLatestChange(false);
  }

  async function openAt(path, line, column, focus) {
    if (!path) return null;
    if (!state.initialized) initialize();
    try {
      return await openFile(path, {
        pane: state.split ? state.activePane : 0,
        focus: focus !== false,
        goto: {
          line: Math.max(1, Math.floor(Number(line) || 1)),
          column: Math.max(0, Math.floor(Number(column) || 0)),
        },
      });
    } catch (err) {
      return null;
    }
  }

  function location() {
    if (!state.initialized) return null;
    const tab = activeTab();
    if (!tab || !tab.path) return null;
    const pane = state.panes[tab.pane];
    let line = 1;
    if (pane && pane.active === tab) {
      try {
        line = pane.cm.getCursor().line + 1;
      } catch (err) {
        line = 1;
      }
    }
    return { path: tab.path, rel: relativeToRoot(tab.path) || tab.name, line };
  }

  N.editor = {
    show,
    fitActive: resizeCms,
    open: (path) => openFile(path, { pane: state.split ? state.activePane : 0, focus: true }),
    openAt,
    location,
    openChange,
    root: () => state.root,
  };
})();
