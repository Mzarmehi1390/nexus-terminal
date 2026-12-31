# Nexus Terminal

A desktop terminal for AI coding agents, rewritten in Rust and available for
Windows and Linux. It is a Tauri 2 application: the system side (terminals,
agents, git, files, browser, status) is Rust, and the interface is a static web
UI bundled into the executable — no Electron, no Node runtime, no
`node_modules`.

Version 2.0.4 — see [CHANGELOG.md](CHANGELOG.md) for what changed in the release.

## Layout

Rust backend (`src-tauri/src/`):

- `main.rs`: app start, window controls, theme events, the command list
- `conpty.rs`: unpacks the bundled Windows Terminal ConPTY host (`conpty.dll`
  and `OpenConsole.exe`, MIT) into the app's local data folder and loads it, so
  mouse-tracking modes reach TUI applications even on Windows 10 (a no-op on
  Linux, where portable-pty uses the native PTY)
- `sessions.rs`: terminal processes (portable-pty / ConPTY / the native PTY),
  streaming UTF-8 output, killing the whole process tree on close (taskkill /T
  on Windows, the session's process group on Linux)
- `profiles.rs`: the program each session starts, UTF-8 consoles, argument and
  command parsing, adding `--settings` for Claude Code hooks, and the shell
  profiles of each platform (PowerShell, Command Prompt and WSL on Windows; the
  login shell, Bash and Zsh on Linux)
- `detect.rs`: finds the AI CLIs installed on PATH and in installer folders, in
  parallel
- `hooks.rs`: Claude Code status hooks — one generated settings file and state
  file per session, with a background watcher that emits state changes
- `git.rs`: worktrees for agents, their changes and the full patch, plus review
  and selective merge of worktree results into the destination branch
- `runner.rs`: project run/build/test commands and Node debug launches with
  streamed output, exit codes and process-tree stop
- `watch.rs`: event-driven file change tracking for the project folder and
  agent worktrees — bounded text snapshots that emit before/after change
  batches
- `files.rs`: the editor's file service — UTF-8-safe chunked reads, page-by-page
  folder listing, quick-open index, project-wide search and replace, stat and
  atomic metadata for disk-change checks
- `lsp.rs`: local Language Server Protocol support for Rust (`rust-analyzer`) and
  JavaScript/TypeScript (`typescript-language-server`) over stdio JSON-RPC —
  lazy server start and stop, document sync, completions, hover, definitions,
  references, rename, formatting and published diagnostics
- `browser.rs`: the built-in browser — its own window with a toolbar webview and
  a page webview, navigation history kept in Rust
- `system.rs`: CPU, memory, uptime and host information, plus measured CPU,
  memory and process counts for each managed session and command process tree

Interface (`ui/`):

- `index.html`, `styles.css`, `project.css`, `editor.css`, `room.css`,
  `runner.css`, `reviewer.css`, `resources.css`: the main window (sidebar, tabs,
  split panes, room, project workspace, editor, run view, review view, resource
  settings, dialogs)
- `browser.html`, `browser.css`, `home.html`, `home.css`: the built-in browser's
  toolbar and home page
- `js/`: the interface modules (core helpers and inline SVG icons, Persian
  shaping and terminal screen overlay, resource helpers and store, theme,
  sessions, collaboration store and helpers, live change store and helpers, run
  store and helpers, review helpers, panes, room, runner, reviewer, agents,
  composer, search, editor, browser, status, CLIs, worktrees, SSH, diff,
  settings, shortcuts, persistence, app)
- `vendor/`: xterm.js, addon-fit and addon-search, and CodeMirror 5 with its
  search, folding, bracket, comment, mode and syntax modules (MIT)

## Features

- **AI planning**: "Plan with AI" sends a goal and constraints to a selected
  installed planner CLI in a live terminal. The planner writes a JSON draft to a
  temporary file inside the project; no board task starts until the draft is
  reviewed. The draft editor lets you change every subtask's title, description,
  priority, suggested agent, acceptance criteria, related files and dependency
  checkboxes (plus add or remove subtasks). Cyclic dependencies block approval;
  overlapping file scopes are listed as warnings, marking whether dependencies
  order the two tasks or they may run in parallel. Approved subtasks become
  queued tasks, independent roots start automatically, and dependents wait for
  each prerequisite to be approved as done. A failed task blocks only its
  transitive dependents. "Run limits" sets the global concurrent-task ceiling
  and each agent's capacity (default 2/2, range 1–8); queued work starts as
  slots free up. The planner is instructed to read only; its temporary file is
  removed afterward.
- **Project workspace**: Select Project → Open folder (native picker via
  `rfd` on Windows and Linux through the XDG desktop portal, or type a path).
  Enter a goal, then create tasks manually or click an installed agent to
  preselect it. Run sends the goal, task, priority and acceptance criteria to
  its interactive CLI. If startup asks for setup or readiness is unclear,
  finish setup in the terminal and click Send task now. Click a card for its
  full terminal, answer on the card, or stop and run again. Drag either divider
  or use its arrow keys. Git tasks use a separate worktree based on HEAD (not uncommitted files), preserving the selected subdirectory
  and reusing the same branch on retry. A non-Git folder has one active board
  writer; other requested tasks wait. This does not lock out external programs.
  Neither silence nor process exit closes a task: choose Review and approve it
  explicitly. Approval ends a live task without merging or deleting its files.
  Boards and recent output previews are saved locally by folder. On reopening,
  queued and live tasks are marked Interrupted and never restarted automatically.
- **Sessions**: on Windows PowerShell, Command Prompt and WSL; on Linux the
  login shell, Bash and Zsh. Every AI CLI found on PATH (Claude Code, Codex,
  Gemini CLI, Qwen Code, OpenCode, Crush, Aider, Goose, Amp, Copilot CLI,
  Cursor Agent) is listed automatically under "AI agents", including installs
  under nvm, Volta, fnm, asdf, Bun, pnpm and the native `~/.local/bin` folder
  that a desktop launcher's PATH often misses. Add anything else with "+ Add
  CLI". AI agents start through the platform shell (PowerShell on Windows, the
  login shell on Linux) so shims, aliases and profile PATH entries resolve the
  same way they do when typed by hand.
- **Input bar**: the field above the terminal accepts Persian and English as
  normal text and sends it into the active session as a UTF-8 paste, then Enter.
  Enter sends, Shift+Enter adds a line, Up/Down recalls history. The keyboard
  button in the top bar hides the bar.
- **Split panes**: split right or down from the pane header or with
  Ctrl+Shift+ArrowRight / ArrowDown; dividers drag to resize and the layout is
  restored on the next start. Closing a session collapses its pane.
- **Agent Room**: every session as a card with its live terminal, a status
  (Working, Needs input, Idle, Exited) marked exact (Claude Code hooks or process
  exit) or estimated from terminal activity, plus role, responsibility scope,
  current assigned task, last event and prompts sent. Cards expand to full size;
  Stop selected sends Ctrl+C. The room includes a collaboration sidebar:
  task threads keep a conversation per task with files and summaries and support
  handing the result off to the next agent with the summary and file list;
  direct messages go to one agent, group messages go only to the checked selected
  agents, and @mentions can address one or several agents in a thread. Decision
  requests and errors are collected in a filterable Inbox (type, status, agent)
  where a reply is sent to the exact session that raised the item. Agent roles,
  scopes and task threads are saved locally with the chat history.
- **Exact status for Claude Code**: sessions run `claude --settings` with a
  generated settings file whose hooks write the real state. The user's own
  settings are never touched. "Claude status hooks" in the sidebar turns this off.
- **Worktree agents**: "New agent in worktree" gives an agent its own branch
  (`nexus/NAME`) and folder next to the repository, so agents never edit the same
  files. Cards show the changes against the last commit and the full patch.
- **Built-in browser**: its own window with back, forward, reload, home, address
  and close. Its first page is a home page with a search box and quick links. The
  page webview is outside every Tauri capability, so pages never get the IPC
  bridge.
- **Editor**: a full project editor. The explorer loads folders lazily page by
  page and large files in UTF-8-safe chunks; quick open (Ctrl+P) indexes the
  project (skipping build folders) and ranks files by name. Open files get tabs in
  one or two resizable columns, line numbers, syntax highlighting for common
  languages, code folding, bracket matching, comment toggling and multiple cursors
  (Ctrl+Alt+Up/Down, Ctrl+D). Find and replace works in the active file (Ctrl+F /
  Ctrl+H) and across the project (Ctrl+Shift+F) with match-case and whole-word
  options. Code stays left-to-right while Persian text inside it keeps its
  right-to-left shaping and order; prose and plain-text files default to RTL when
  Persian dominates, and the direction button cycles Auto/LTR/RTL per file. If a
  file changes on disk while it has unsaved edits, a banner and save-time check
  open a line-by-line comparison of the disk version against your edits before
  anything is overwritten or discarded. "Attach to task" adds the selected text
  (or current line), file path and line range straight to a project task's
  description and related files, either as a new task or an existing one.
- **Live agent changes**: a background watcher follows the project folder and
  every agent worktree and reports file changes with their before and after
  text. Changed files appear live on the related task card and in the Agent Room
  task thread; clicking one opens its before/after comparison in the editor.
  The editor Changes pane keeps the event history and offers an optional Follow
  mode that updates the comparison without taking typing focus. Changed lines
  in the comparison can be selected to send feedback or request a fix from the
  running agent or board task; edits saved from the editor, shared folders and
  roots without one clear live owner are marked manual or unknown instead of
  being attributed to the wrong agent.
- **Run & Debug**: the Run view detects commands from `package.json` and Cargo
  projects, keeps editable Run/Build/Test commands per project, and lets you
  pick the project folder, a task worktree or another folder before running.
  Commands stream their output and exit result into a report that can be linked
  to a project task card; the card keeps the latest run status and opens its
  report. Compiler, test runner, linter and runtime output is parsed into error
  locations: each error can open its file and line in the editor or be sent to
  the running task agent or a live Agent Room session for fixing. Local service
  addresses printed by dev servers open in the built-in browser. For JavaScript
  projects with Node.js installed, the debugger starts the entry script with
  `--inspect-brk`, applies breakpoints added from a file and line or the editor
  cursor, supports continue and step over/into/out, and shows call frames and
  local variables that can be expanded to inspect nested objects.
- **Resources & capacity**: the Project workspace shows the active process
  count, queue length and measured CPU and memory for the open project, and the
  Resources & capacity dialog lists these for every project folder together
  with host totals. Each project has a low-resource mode and configurable
  parallel task and command caps (1–8). Lowering a cap or turning on
  low-resource mode never stops running tasks or commands; new work waits in a
  FIFO queue and starts as capacity frees up, and the Run view lists running and
  queued commands. Run output history is bounded per run (smaller in
  low-resource mode), finished runs are pruned, and long lists use windowed
  rendering or off-screen skipping. Hidden panels stop redrawing while keeping
  their state, selections and pending input requests.
- **Review & merge**: each task worktree or worktree agent can be reviewed
  against the project repository's current destination branch. The view lists
  modified, new and deleted files with committed/uncommitted state, shows
  conflicts when the destination branch changed the same files, previews each
  file's patch and shows the related task's last test result. Files are chosen
  with checkboxes and merged into the destination branch as one commit only
  after an explicit confirmation dialog. Local changes on the destination stop
  the merge safely and can be stashed before retrying; conflicting files need a
  second explicit confirmation before the worktree version replaces the
  destination version. A fix-request box sends the selected files, conflicts
  and feedback to the running task agent or worktree session. Worktree cleanup
  requires a confirmation dialog; a dirty worktree is never forced and the
  branch is deleted only when explicitly chosen.
- **Language intelligence (LSP)**: Rust files use `rust-analyzer`; JavaScript and
  TypeScript files use `typescript-language-server` from the project's
  `node_modules` or the global npm folder. Servers start lazily only when a
  supported file needs them and stop when the last tab using them closes. The
  editor offers completion (Ctrl+Space and trigger characters such as `.`),
  symbol hover on the mouse, go to definition (F12), find references (Shift+F12),
  rename symbol (F2), document formatting (Shift+Alt+F, delegated to the
  project's language tool via the server) and inline diagnostics. Errors and
  warnings appear as wavy underlines with gutter markers and in the Problems
  panel (Ctrl+Shift+M); clicking an entry jumps straight to its file and line.
  If a server is not installed, a banner, the status-bar LSP button and the
  Problems panel show setup steps with the exact commands, and the editor keeps
  working normally.
- **SSH**: saved connections started through the system OpenSSH client.
  Credentials stay in ssh-agent or the key file.
- **Persian and right-to-left text**: output is shaped and ordered before it
  reaches the terminal, and the current row is laid out again as characters
  arrive — typing Persian letter by letter joins and orders the word live,
  without toggling the feature. The ⇆ button in the top bar (and a checkbox in
  Settings) turns it off for full-screen programs that draw their own frames;
  turning it on reshapes the Persian text already on screen. Copied text is
  converted back to logical order and search shapes its query to match.
- **Themes**: System, Dark and Light, with tuned terminal palettes per theme.
  The window is undecorated and draws its own controls in the top bar.
- **System status**: host, CPU, memory and uptime.
- **Notifications**: a desktop notification when an agent needs input or ends
  while the window is in the background.

## Problems fixed in the rewrite

Logical:

- Claude Code hooks now use the hook schema Claude Code actually reads (one
  command string per hook, run through a generated `hook.js`), and the
  `--settings` flag is passed as a real argument instead of being glued into a
  quoted string. Hook state no longer expires after 30 seconds, so long-running
  tools stop flipping to "Idle".
- Output is decoded with a streaming UTF-8 decoder: a Persian character split
  across two reads is no longer mangled.
- Closing a session kills the whole process tree on Windows, not only the shell
  that was started.
- Sending a prompt and submitting it is queued per session, so paste and Enter
  from two prompts can never interleave.
- CLI detection runs in parallel (11 sequential 4-second timeouts are gone) and
  looks for `node` too, so hooks work when the app's PATH differs from the
  shell's.
- `renumber` only touches auto-generated names; a user-chosen name ending in a
  number ("server 2", "fix-2") is left alone.
- The find counter works again (the old callback called an undefined `$`), find
  works on exited sessions, and opening a dialog no longer closes it.
- Enter in the Add CLI and Add SSH dialogs now submits the form instead of
  triggering the first (Cancel) button.
- The hooks toggle is shown for Claude Code found by full path (checked by id,
  not by command string).
- SSH fields are validated and quoted, and worktree commands can be longer than
  300 characters.
- Worktrees with no commits yet report their files instead of "changes
  unavailable"; pane sizes from a corrupted layout are clamped.
- The browser's sidebar button now really closes the browser, and the toolbar
  follows the app theme.

Visual:

- Disabled primary buttons stay readable (the old stylesheet removed the accent
  background, leaving dark ink on a dark panel).
- The top bar has the Persian ⇆ toggle and the input-bar keyboard toggle the
  README promised; the settings theme control uses the same segmented style as
  the rest of the app.
- Inline SVG icons replace the icon font, so the remove buttons of the CLI and
  SSH lists show an × instead of a square.
- The find bar sits below the pane header instead of covering its buttons.
- Room cards and panes no longer re-run the entry animation on every render,
  which removed the flicker when switching views or splitting.
- The browser toolbar has dark and light colours that follow the app theme, and
  the home page opens `localhost` over http instead of https.
- Responsive layout: the sidebar becomes a drawer under 980px, the room and
  dialogs reflow under 760px, and the pane folder label hides when space is tight.

## Build

Requirements: Rust (stable), Git on PATH for worktree agents, and the platform
runtime:

- **Windows 10/11**: the WebView2 runtime (included in Windows 11) and the
  Microsoft C++ Build Tools.
- **Linux**: GTK 3 and WebKitGTK 4.1 development packages. On Debian/Ubuntu:

  ```sh
  sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev \
    libayatana-appindicator3-dev librsvg2-dev libxdo-dev libssl-dev \
    patchelf build-essential curl wget file
  ```

The portable executable needs no bookkeeping:

```sh
cargo build --release --manifest-path src-tauri/Cargo.toml
```

It is `src-tauri/target/release/nexus-terminal.exe` on Windows and
`src-tauri/target/release/nexus-terminal` on Linux; the UI and the window icon
are embedded. `build.rs` generates the PNG and ICO icon set from
`assets/icon.png`, so no binary icon files live in the repository.

Installers come from the Tauri CLI. The platform bundle settings live in
`src-tauri/tauri.windows.conf.json` (NSIS installer and WebView2 install mode)
and `src-tauri/tauri.linux.conf.json` (`deb` and `appimage` bundles), which Tauri
merges automatically:

```sh
cargo install tauri-cli --version "^2" --locked
# Windows
cargo tauri build --bundles nsis
# Linux
cargo tauri build --bundles deb,appimage
```

The `.deb`, `.AppImage` and NSIS installer are written below
`src-tauri/target/release/bundle/`.

### CI and releases

The GitHub workflow `Build` runs the interface and Rust tests and builds both
platforms on every push to `main`. A `v*` tag publishes the artifacts as a
GitHub release. The binaries are not code-signed, so Windows may show a
SmartScreen warning on first run. The release contains:

- `Nexus-Terminal-<version>-windows-x64-portable.exe` and
  `Nexus-Terminal-<version>-windows-x64-setup.exe` (NSIS installer), with
  `SHA256SUMS-windows-x64.txt`
- `nexus-terminal_<version>_amd64.deb`,
  `Nexus-Terminal-<version>-linux-x86_64.AppImage` and the portable
  `Nexus-Terminal-<version>-linux-x86_64.tar.gz`, with `SHA256SUMS`

The checksum lists can be verified with `sha256sum -c SHA256SUMS` on Linux and
`Get-FileHash` or `certutil -hashfile` on Windows.

## Shortcuts

- Ctrl+Shift+T: new terminal
- Ctrl+Shift+W: close the current session
- Ctrl+Tab / Ctrl+Shift+Tab: next / previous session
- Ctrl+Shift+A: show or hide the Agent Room
- Ctrl+Shift+B: show or hide the browser
- Ctrl+Shift+F: find in the active terminal
- Ctrl+Shift+ArrowRight / ArrowDown: split the active pane right / down
- Ctrl+Shift+C or Ctrl+C with a selection: copy
- Ctrl+V / Ctrl+Shift+V: paste
- In the editor: Ctrl+S / Ctrl+Shift+S save the active file / all files; Ctrl+P
  opens quick open; Ctrl+F / Ctrl+H find and replace in the file; Ctrl+Shift+F
  finds in the project; Ctrl+D adds the next occurrence as a cursor; Ctrl+Alt+Up
  and Ctrl+Alt+Down add cursors on the line above or below; Esc returns to one
  cursor or closes find/quick open; Alt+Z toggles line wrapping; Ctrl+W closes the
  active tab; Ctrl+PageUp / Ctrl+PageDown switch tabs; Ctrl+/ toggles a comment
- Language intelligence in the editor: Ctrl+Space suggests completions; F12 goes
  to definition; Shift+F12 finds references; F2 renames the symbol; Shift+Alt+F
  formats the document with the project language tool; Ctrl+Shift+M opens the
  Problems panel; the same actions are in the editor's right-click menu

## Notes

- Sessions run as your user with full access to your files, the same as a
  terminal you open yourself.
- Session restore starts fresh shells, not the old running processes.
- On Linux the clipboard uses the X11 display, which Wayland desktops provide
  through XWayland.
- Copying text out of a terminal converts shaped Persian back to base letters
  and reverses lines that were laid out right to left; in a mixed line that
  starts left to right, only the Persian runs are reversed back. Persian typed
  in a normal shell or a full-screen TUI is joined and ordered live as you type.
- Some sites refuse to load in the built-in browser; use a normal browser for
  those.
- Uninstalling the Windows app deletes its cache and local data from
  `%LOCALAPPDATA%\app.nexus.terminal` and `%APPDATA%\app.nexus.terminal`, along
  with the temporary Claude hook files. To clear the cache while the app stays
  installed, close it and delete `%LOCALAPPDATA%\app.nexus.terminal`; saved
  layouts, settings and project boards are removed with it.
- On Linux the app keeps its data in `~/.local/share/app.nexus.terminal` and
  `~/.cache/app.nexus.terminal`; `sudo apt remove nexus-terminal` removes the
  installed files, and deleting those folders clears saved layouts, settings and
  project boards.
