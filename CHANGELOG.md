# Changelog

## 2.0.4 — Linux release and fixes

- Added a Linux build alongside Windows. The interface offers the login shell,
  Bash and Zsh on Linux while PowerShell, Command Prompt and WSL stay on
  Windows; saved layouts keep opening on either platform. Linux windows keep
  the desktop title bar and resize frame, and the top bar hides its own window
  buttons there. The native folder picker works on Linux through the XDG
  desktop portal, project commands run in `sh` with each run in its own process
  group, and stopping a command or closing a terminal ends the whole process
  tree it started.
- AI CLIs and language servers installed by nvm, Volta, fnm, asdf, Bun, pnpm or
  the native installer are found even when a desktop launcher starts the app
  with a minimal PATH. Claude Code hook state files live in the per-user runtime
  folder when the desktop provides one.
- Fixed Claude Code status hooks on Linux: the `claude` profile now runs through
  the login shell as a shell command, so `--settings` reaches Claude Code instead
  of becoming an argument to the shell.
- Fixed path handling on Linux: paths are compared case-sensitively in the
  resource panel, review targets, editor, change tracking and run error parsing,
  and project keys drop trailing slashes on Linux as they already did on
  Windows.
- Added a GitHub release pipeline for both platforms: the `Build` workflow runs
  the interface and Rust tests and builds Windows and Linux artifacts on every
  push, and a `v*` tag publishes them as a GitHub release. The release contains
  the Windows portable executable, the NSIS installer, the `.deb`, the
  `.AppImage` and the portable Linux archive, with SHA-256 checksum lists. The
  binaries are not code-signed.
- Moved platform bundle settings to `tauri.windows.conf.json` (NSIS installer)
  and `tauri.linux.conf.json` (`deb` and `appimage` bundles with the WebKitGTK
  runtime dependency), set the application category, and generated the separate
  PNG icon sizes Linux bundles install.

## 2.0.3 — live Persian typing

- Persian and Arabic text is now shaped and laid out live as it is typed.
  Each terminal session keeps a logical model of its screen, and every output
  chunk updates the rows that contain RTL text: letters join and words reorder
  as each character arrives, including one-character echoes from the shell and
  cell-by-cell redraws from full-screen TUI programs. Backspace re-joins the
  remaining letters.
- Shaping keeps one terminal cell per letter, so prompts, borders, cursor
  positions and mixed English text stay aligned; copied text and search still
  map between visual and logical Persian.
- Turning the Persian toggle back on reshapes the RTL text already on screen.

## 2.0.2 — mouse clicks in TUI apps and clean uninstall

- Bundled the Windows Terminal console host (`conpty.dll` and
  `OpenConsole.exe` from Microsoft Terminal, MIT) and load it for new terminal
  sessions. The in-box Windows 10 ConPTY drops the mouse-tracking sequences
  (`?1000h`, `?1006h`) that TUI programs write, so they never enabled mouse
  reporting in the terminal. Buttons, menus and other mouse interactions in TUI
  apps now work; SGR and X10 mouse reports both reach the program unchanged.
- Uninstalling now always removes the app's cache and local data
  (`%LOCALAPPDATA%\app.nexus.terminal`, `%APPDATA%\app.nexus.terminal`) and
  the temporary Claude Code hook files, even when the uninstaller's "Delete app
  data" checkbox was left unchecked. Updates keep the data.

## 2.0.1 — terminal mouse support

- Terminals now forward binary mouse reports as raw bytes to the running
  program, so TUI buttons, menus and checkboxes can be clicked with the mouse
  even when an application uses the legacy X10 mouse encoding. SGR mouse
  reports keep using the normal data channel; both reach the PTY unchanged.
- Added the raw-byte terminal write command needed so bytes above 127 are not
  re-encoded as UTF-8.

## 2.0.0 — Rust rewrite release

The 2.0.0 release brings the Rust rewrite and everything built on it: terminal
sessions with Claude Code hooks and split panes, the Agent Room collaboration
hub, the project workspace with AI planning and scheduling, the multi-file
editor with live agent changes and language intelligence, Run & Debug with
Node.js debugging, Git review and selective merge, mutex worktrees, the
built-in browser, and per-project resource and capacity management with queued
runs.

Fixes in the 2.0.0 release cycle:

- Stopping a selected command in the run queue targets that run, and selecting
  a finished run no longer gets replaced by another task's report.
- Breakpoints resolve against the active debug run folder while other commands
  run at the same time; queued debug sessions report the right status hint.
- The virtualized run output keeps the last line visible and scrolls correctly.
- Hidden panels stop redrawing while keeping their state and pending input:
  the board, live changes, tab/leaf status dots and polling loops slow down or
  skip when the view or window is hidden.
- The Resources & capacity bar hides when no project is active, and changing a
  project's cap or low-resource mode reschedules every matching board.
- Switch events from the changes pane no longer keep the editor marked dirty
  after the hidden panel was refreshed.
- The Review & merge view clears its selection when a worktree changes, and
  worktree removal waits while a review is loading.
- Session restore renders and saves whatever was created even if a later step
  fails.

## 2.0.0 — resources and capacity management

- Added per-project resource measurement: a Rust command aggregates CPU,
  memory and process counts over the descendant process tree of each managed
  session and run, and the interface maps them to project folders and worktrees.
- Added a project resource bar in the Project workspace and a Resources &
  capacity dialog showing active processes, queue length and measured CPU and
  memory for every project plus host totals.
- Added per-project low-resource mode and configurable parallel task and
  command caps (1–8). New work queues at the limit and starts in FIFO order as
  capacity frees up; lowering a limit or enabling low-resource mode never
  interrupts active tasks or commands.
- The Run view now supports multiple running commands with a visible queue,
  bounded output history per run and pruned finished-run history.
- Long lists are kept responsive: the run output console renders only the
  visible line window, and change events, review files, run errors and run list
  rows skip off-screen layout.
- Hidden panels stop continuous redraws while preserving their state and
  pending input requests: the Agent Room skips DOM updates outside the room,
  the project board skips DOM paints outside the project view, and change,
  worktree, status and resource polling slows or pauses when hidden.
- Added pure helper tests for resource formatting, settings and effective
  limits, project path matching, usage aggregation, output trimming and
  virtual windows, plus a run queue test and markup checks.

## 2.0.0 — review and merge worktree results

- Added Git review and merge commands: a worktree's changes against the
  destination branch are listed with modified, new and deleted files, per-file
  patches, committed/uncommitted state, test results and conflicts where the
  destination branch changed the same files.
- Added a Review & merge view with target selection for task worktrees and
  worktree agents, a changed-file list with selection and diff preview, the
  related task's last run report, and a fix-request box that sends selected
  files and conflicts to the running task agent or session.
- Merging copies only the selected files into the checked-out destination
  branch as one commit after an explicit confirmation dialog. Local changes on
  the destination stop the merge safely and can be stashed before retrying;
  files that also changed on the destination need an explicit conflict
  confirmation before the worktree versions replace them.
- Added confirmed worktree cleanup: removing a worktree and optionally its
  branch requires a dialog confirmation, never forces a dirty worktree, and
  nothing is deleted automatically by a merge.
- Added Rust tests for review, selective merge, local-change blocking and
  stashing, conflict handling and confirmed cleanup, plus pure helper tests for
  diff rows, prompts, messages and risk overlaps.

## 2.0.0 — run and debug integration

- Added a Rust command runner that starts project run/build/test commands in a
  chosen working folder, streams output as events, reports the exit code and
  stops the whole process tree on request.
- Added a Run & Debug view that detects commands from `package.json` and Cargo
  projects, lets the user review and edit the commands, pick the project,
  worktree or another folder, and link each run report to a project task card.
- Run output is parsed into errors across compiler, TypeScript, GCC/Go, linter,
  Python traceback and Node stack formats; each error opens its file and line in
  the editor and can be sent to the running task agent or a live Agent Room
  session for fixing.
- Local service addresses printed by dev servers are detected, opened in the
  built-in browser and can be reopened from the report.
- Added Node.js debugging for JavaScript projects: start with the detected Node
  executable, set and remove breakpoints, continue, step over/into/out, view
  call frames and inspect local variables and nested objects over the Node
  inspector protocol.
- Added tests for error parsing, service detection, command detection, run
  reports, error prompts, saved commands, task-linked runs and the debugger
  protocol flow.

## 2.0.0 — live agent changes in the editor

- Added a backend file watcher for the project folder and every agent worktree
  that emits batched before/after change events with the file text, independent
  of Git and bounded by file, size and payload limits.
- Added a change store that attributes edits to an exclusive live agent worktree,
  a board task worktree or a recent editor save, and marks shared folders,
  stopped agents and ambiguous roots as unknown or manual origin instead of
  guessing an agent.
- The board task cards and Agent Room task threads now list their changed files
  live; selecting a file opens its before/after comparison in the editor.
- Added an editor Changes pane with the event history, an optional Follow mode
  that updates the comparison without taking typing focus, and line selection
  in the comparison to send feedback or request a fix from the live agent or
  board task assigned to that change.
- Added tests for change normalization, origin attribution, changed-file
  grouping, line feedback prompts, the change store, watcher snapshots and the
  new interface markup.

## 2.0.0 — Agent Room collaboration hub

- Agent cards now show role, responsibility scope, current task, last event and
  exact or estimated status next to the live terminal; roles, scopes and fallback
  tasks are editable and saved locally.
- Added direct messages to a single agent and kept group messages restricted to
  the checked, running recipients. Mention suggestions insert `@Agent` names.
- Added a task thread per task: conversation messages, mentioned agents, files,
  summaries, assignee and status, with replies routed to all mentioned live
  agents or otherwise to the assigned agent.
- Added result handoff to the next agent with a summary and file list (including
  collecting changed files from the previous agent's worktree); the task thread
  records the handoff and the next agent receives a complete prompt.
- Added a filterable Inbox gathering decision requests (when an agent needs
  input) and errors (failed commands, output errors, non-zero exits, start
  failures), with replies sent back to the exact session and automatic resolution
  when a decision is answered in the terminal.
- Added collaboration store and pure helper tests for mentions, recipient rules,
  inbox filters, handoffs, error detection, changed-file extraction and data
  normalization.

## 2.0.0 — language intelligence (LSP)

- Added a local Language Server Protocol backend in Rust for `rust-analyzer`
  (Rust) and `typescript-language-server` (JavaScript/TypeScript) with stdio
  JSON-RPC framing, request/response correlation, automatic server-request
  replies, stderr capture and Tauri events for diagnostics and server exits.
- Servers are resolved lazily only when a supported file is active (including
  project-local npm installs and common Windows install folders) and are shut
  down when no open tab uses them; app exit stops every remaining server.
- Added editor integration: completion popup (Ctrl+Space and trigger characters),
  hover documentation, go to definition, find references, rename symbol with a
  dialog, document formatting delegated to the language server/project tool, and
  inline diagnostics as wavy underlines with gutter markers.
- Added a Problems panel with clickable errors and warnings that jump to the
  exact file and line, and setup guide cards with install commands and Retry when
  a language server is not installed; the editor stays fully usable without one.
- Added pure helper tests for LSP paths, URI decoding, locations, hover
  sanitization, completions, diagnostics, workspace edits and UTF-16 text edits,
  plus Rust tests for framing, URIs, workspace roots and language IDs.

## 2.0.0 — multi-file project editor

- Replaced the single-file editor panel with a full project editor view: lazy file
  tree with paged folders, quick open with a bounded project file index, tabs in
  one or two resizable columns, and per-tab unsaved and disk-change markers.
- Added CodeMirror editing with line numbers, syntax highlighting for common
  languages, code folding, bracket matching, comment toggling and multiple
  cursors, plus in-file find and replace.
- Added project-wide find and replace (match case, whole word) with grouped
  results that jump to the exact line and column, and bounded background walking
  that skips build folders and binary/huge files.
- Code files keep a left-to-right base direction while Persian text inside them
  renders correctly; prose defaults to RTL based on its content, and the
  direction control cycles Auto/LTR/RTL for the active file.
- Large files load in UTF-8-safe chunks with Load more / Load all and automatic
  full loading before saving; folders list 200 entries at a time with Show more.
- Disk changes are polled and checked again before saving. A file changed on disk
  with unsaved edits shows a banner and a line-by-line comparison with Reload from
  disk, Keep my edits, and Save mine over disk.
- Added "Attach to task": the selected text (or current line), file path and line
  range can be attached directly to a new or existing project task, updating its
  description and related files.
- Added Rust tests for chunked UTF-8 reading, paged directory listing, file index
  limits, project search/replace and file metadata, plus Node tests for the editor
  helpers, task attachment, asset references and UI script syntax.

## 2.0.0 — AI planning and scheduling

- Added "Plan with AI": a selected installed planner runs in the project folder
  and writes a JSON draft. Draft editing covers subtasks, related files,
  dependencies, acceptance criteria and suggested agent. Nothing is queued for
  execution before approval.
- Draft validation shows dependency cycles (blocking approval) and file-scope
  overlaps. Approved tasks start automatically when independent, within a global
  concurrency ceiling and per-agent capacities editable under Run limits.
- Dependencies wait for approval-as-done; a failed task blocks only its transitive
  dependents, and independent queued work keeps running.
- Added bounded project file listing and temporary plan-file commands in Rust,
  plus read-only planning sessions that do not take the shared writer lock.

## 2.0.0 — project workspace

- Added a per-folder project workspace: board, resizable task/agents/terminal
  panels, installed-agent assignments, priorities, descriptions, acceptance
  criteria and a project goal. Each board is saved separately by folder.
- Tasks run on the selected installed CLI in the project folder. Git projects
  use an idempotent worktree per task that preserves the selected subfolder;
  non-Git folders allow one active board writer, with queued tasks promoted in
  priority order.
- Card controls: live output and full terminal, reply/input prompt, stop, Run
  again, and explicit Review → Approve & close. Process exit is never treated as
  approval; silence is not completion.
- Reopening the app marks queued/running tasks as Interrupted and never starts
  them automatically. Native folder selection uses `rfd` on Windows.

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
