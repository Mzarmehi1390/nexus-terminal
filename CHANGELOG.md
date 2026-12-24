# Changelog

## 2.0.0 — the Rust rewrite

Nexus Terminal was rewritten from Electron and Node into a Tauri 2 application:
the whole system side is Rust, and the interface is a static web UI bundled into
one executable. The rewrite keeps every feature of 1.0.0 and fixes the logical
and visual problems found in it.

**Backend (Rust)**

- Terminal sessions through `portable-pty` (ConPTY on Windows) with a streaming
  UTF-8 decoder, so multi-byte Persian characters split across reads stay
  intact; closing a session kills the whole process tree (`taskkill /T`).
- Claude Code status hooks generated with the hook schema Claude Code reads — a
  generated `hook.js` invoked with a single command string per event, wired in
  with `--settings` as a real argument. A background watcher emits `hook:state`
  events; exact hook states no longer expire after 30 seconds.
- AI CLI detection in parallel threads, checking PATH plus installer folders
  (`~/.local/bin`, `%APPDATA%\npm`, `%LOCALAPPDATA%\Programs`, Node's folder)
  and resolving `node` for hooks.
- Git worktrees, changes and patches without a shell; repositories with no
  commits yet are reported correctly.
- Built-in browser as its own window with a toolbar webview and a page webview
  (Tauri multiwebview). Navigation history is kept in Rust, new-window links go
  to the system browser, and the page webview is excluded from every capability.
- Top bar window controls (minimize, maximize/restore, close, drag) for the
  undecorated window; theme events from Windows reach the interface and the
  browser toolbar.
- Desktop notifications, clipboard, host/CPU/memory status, file read/write,
  single-instance lock.

**Interface**

- Inline SVG icons replace the icon font (the remove buttons show an × again).
- The Persian ⇆ toggle and input-bar keyboard toggle are in the top bar, as the
  README always said; settings uses the same segmented theme control.
- The Persian shaper covers more letters (Urdu/Persian variants), converts
  copied text back to logical order, shapes search queries, and no longer loops
  a timer on a stuck escape sequence.
- Disabled primary buttons remain readable; the find bar no longer covers pane
  headers; the find counter works; find works on exited sessions.
- Prompts are queued per session (paste, pause, Enter) so broadcasts never
  interleave; Enter in the Add CLI and Add SSH dialogs submits instead of
  cancelling; auto-generated session names alone are renumbered.
- Room cards and panes no longer replay their entry animation on every render;
  the layout is rendered once when restoring instead of once per session.
- Browser toolbar and home page follow the theme; `localhost` opens over http;
  clicking the sidebar Browser button closes the browser window.

**Packaging**

- `cargo build --release` produces one portable executable with the UI embedded.
  `build.rs` generates `icons/icon.png` and a multi-size `icons/icon.ico` from
  `assets/icon.png`.
- `cargo tauri build --bundles nsis` produces the installer; the GitHub workflow
  uploads both artifacts on every push to `main`.
