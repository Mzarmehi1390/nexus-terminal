(() => {
  'use strict';

  // Thin client for the Rust LSP backend. Servers are started on demand by
  // editor.js; this module only carries requests, notifications and events.

  const N = window.Nexus;
  const invoke = N.bridge.invoke;

  const sessions = new Map();
  const diagnosticsListeners = [];
  const exitListeners = [];

  function emit(listeners, payload) {
    for (const listener of listeners.slice()) {
      try {
        listener(payload);
      } catch (err) {
        // A broken listener must not stop the others.
      }
    }
  }

  N.bridge.listen('lsp:diagnostics', (payload) => {
    emit(diagnosticsListeners, payload);
  });

  N.bridge.listen('lsp:exit', (payload) => {
    if (payload && typeof payload.session_id === 'string') {
      sessions.delete(payload.session_id);
    }
    emit(exitListeners, payload);
  });

  function onDiagnostics(listener) {
    if (typeof listener === 'function') diagnosticsListeners.push(listener);
  }

  function onExit(listener) {
    if (typeof listener === 'function') exitListeners.push(listener);
  }

  async function ensure(root, language, file) {
    const info = await invoke('lsp_ensure', {
      root,
      language,
      file: file || null,
    });
    if (info && info.available && info.session_id) {
      sessions.set(info.session_id, info);
    }
    return info;
  }

  function open(session, path, text, version) {
    return invoke('lsp_open', { session, path, text, version });
  }

  function change(session, path, text, version) {
    return invoke('lsp_change', { session, path, text, version });
  }

  function save(session, path, text) {
    return invoke('lsp_save', { session, path, text });
  }

  function close(session, path) {
    return invoke('lsp_close', { session, path });
  }

  function filesChanged(session, paths) {
    return invoke('lsp_files_changed', { session, paths });
  }

  function complete(session, path, line, character) {
    return invoke('lsp_complete', { session, path, line, character });
  }

  function hover(session, path, line, character) {
    return invoke('lsp_hover', { session, path, line, character });
  }

  function definition(session, path, line, character) {
    return invoke('lsp_definition', { session, path, line, character });
  }

  function references(session, path, line, character, include) {
    return invoke('lsp_references', {
      session,
      path,
      line,
      character,
      include: !!include,
    });
  }

  function rename(session, path, line, character, name) {
    return invoke('lsp_rename', { session, path, line, character, name });
  }

  function format(session, path, tab, spaces) {
    return invoke('lsp_format', { session, path, tab, spaces: !!spaces });
  }

  async function shutdown(session) {
    if (!session) return;
    sessions.delete(session);
    try {
      await invoke('lsp_shutdown', { session });
    } catch (err) {
      // The session may already have stopped.
    }
  }

  N.lsp = {
    languageForPath: (path) => N.editorCore.lspLanguageForPath(path),
    languageIdForPath: (path) => N.editorCore.lspLanguageIdForPath(path),
    serverName: (language) => N.editorCore.lspServerName(language),
    ensure,
    open,
    change,
    save,
    close,
    filesChanged,
    complete,
    hover,
    definition,
    references,
    rename,
    format,
    shutdown,
    hasSession: (id) => sessions.has(id),
    onDiagnostics,
    onExit,
  };
})();
