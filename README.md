# Nexus Terminal

A Windows terminal for AI coding agents. It is an Electron app: real terminals
(node-pty) for any AI CLI, with split panes, an Agent Room, a built-in browser, an
input bar for Persian and English prompts, and system status in one window.

Version 1.0.0 — see [CHANGELOG.md](CHANGELOG.md) for what shipped.

## Layout

Main process (`src/main/`):

- `main.js`: app start, single instance, lifecycle
- `window.js`: the window and its security settings
- `ipc.js`: the only channels the interface can use
- `sessions.js`: terminal processes (node-pty)
- `profiles.js`: the program each session starts
- `detect.js`: finds the AI CLIs installed on PATH
- `system.js`: CPU, memory and uptime
- `hooks.js`: Claude Code status hooks: a settings file per session and the state files they write
- `git.js`: worktrees for agents, their changes and the full patch
- `files.js`: the editor's read and write (plain text, up to 2 MB)
- `preload.js`: the only bridge between the interface and the system

Interface (`src/renderer/`): `index.html` and `styles.css`, plus `js/`:

- `icons.js`: the drawn SVG icons (Lucide style) every button uses
- `core.js`: shared namespace, settings and helpers (every other file adds to `window.Nexus`)
- `theme.js`: dark / light themes: the Windows preference, per-theme terminal palettes
- `settings.js`: the settings dialog — theme, text fix, input bar — opened by the gear in the top bar
- `sessions.js`: start, fit and close terminals
- `keys.js`: keyboard shortcuts
- `view.js`: tabs, split panes and the switch between terminal and room
- `agents.js`: working, needs input, idle and exited states
- `room.js`: Agent Room cards and broadcast
- `browser.js`: built-in browser
- `status.js`: system status
- `clis-detect.js`: the AI agents found on PATH, as sidebar buttons
- `composer.js`: the input bar that sends Persian or English text into a session
- `worktrees.js`: new worktree agents and refreshing their changes
- `search.js`: Ctrl+Shift+F search inside the terminal scrollback
- `ssh.js`: saved SSH connections, started through the Windows OpenSSH client
- `diff.js`: a worktree agent's full patch
- `editor.js`: a plain-text file editor
- `persistence.js`: restores the session list and pane layout on the next start
- `app.js`: wiring and start

## Features

- Sessions: PowerShell, Command Prompt and WSL, plus every AI CLI found on PATH (Claude Code,
  Codex, Gemini CLI, Qwen Code, OpenCode, Crush, Aider, Goose, Amp, Copilot CLI, Cursor Agent)
  listed automatically under "AI agents". "+ Add CLI" runs anything else by command.
  An AI agent starts through PowerShell, so .cmd and .ps1 shims and aliases resolve the
  same way they do when you type the command yourself, and a CLI that is installed but
  missing from the app's PATH is looked up in the folders installers use
  (~/.local/bin and %APPDATA%\npm) and started by its full path.
- Input bar: the field above the terminal accepts Persian and English as normal text and sends
  it into the active session as a UTF-8 paste, then Enter. This is the reliable way to type a
  Persian prompt into a terminal UI: the browser shapes the text, the terminal only forwards it.
  Enter sends, Shift+Enter adds a line, and the keyboard button in the top bar hides the bar.
- Built-in browser: "Browser" opens its own window with a toolbar (back, forward, reload,
  home, address, close). Its first page is the app's own home — a Google search box and
  quick links from `home.html` — and it keeps its own session (cookies and logins). The
  window is driven by the main process with a WebContentsView, so it renders reliably;
  links that want their own window go to the system browser.
- Worktree agents: "New agent in worktree" gives an agent its own branch (`nexus/NAME`) and
  folder next to the repository, so agents never edit the same files. Its card shows the
  changes against its last commit, refreshed every 5 seconds. Git must be installed and on PATH.
  Worktrees stay on disk after an agent closes; remove them with `git worktree remove`.
- Agent Room: every session as a card with its live terminal, a status and a footer
  (prompts sent, time of last output):
  - Working, Needs input, Idle, Exited
- Exact status for Claude Code: sessions run claude --settings with a generated settings file
  whose hooks write the real state (UserPromptSubmit and tool events are "Working", Stop is
  "Idle", Notification and PermissionRequest are "Needs input", SessionEnd is "Exited"). The
  user's own settings are untouched; node only needs to be on PATH for the hook to run.
  "Agent status: hooks" in the sidebar turns this off, and the status then comes from the
  last lines of the terminal, as it does for every other CLI.
- Room header: counts per status, Select all, Stop selected (sends Ctrl+C to checked agents)
- Broadcast bar: one prompt to every checked agent. Enter sends, Shift+Enter adds a line,
  Up recalls earlier prompts. Multi-line prompts are sent as a paste.
- Expand any card to see it full size; "All agents" returns to the grid.
- Desktop notifications when an agent needs input or ends while the window is in the background.
- Persian and other right-to-left text: prompt fields follow the direction of the text,
  the console runs in UTF-8 (code page 65001), and the Persian keyboard works in the prompt field.
- Persian and Arabic output is shaped and ordered: `rtl.js` rewrites the stream before it
  reaches the terminal, so Persian words come out joined and read right to left, mixed with
  English lines that stay untouched. Marks that lead a line — the ❯ of a TUI prompt, a shell
  prompt — keep their place on the left; only the Persian after them is reordered. The ⇆
  button in the top bar turns the fix off, for the rare full-screen program that draws its
  own frames.
- Split panes: each pane header has split-right and split-down buttons, or Ctrl+Shift+ArrowRight / Ctrl+Shift+ArrowDown. Dividers drag to resize; the layout is restored on the next start.
- Find in terminal: Ctrl+Shift+F searches the whole scrollback of the active terminal, with a match counter.
- SSH: "+ Add SSH" saves a connection (host, user, port, key). Starting one runs the Windows OpenSSH client in a tab. Credentials stay in your key file or ssh-agent; none are stored.
- Editor: "Editor" opens a side panel (like the browser) for reading and saving plain-text
  files up to 2 MB; it can stay open next to a terminal while an agent works.
- System status: host, CPU, memory and uptime
- The built-in browser runs in a `<webview>`, so the app window itself is not sandboxed
  (Node stays out of the renderer and pages in the webview stay sandboxed and isolated).
- Themes: Settings (the gear in the top bar) has the theme choice — System follows the
  Windows dark or light setting, or Dark and Light can be forced. Terminal colours are a
  tuned pair per theme, not a swap of the UI surfaces, and the window caption follows the
  Windows theme live.
- Icons: the interface uses Font Awesome Free icons. The app icon is `assets/icon.png` when
  that artwork is there, otherwise it is rendered from a vector drawing (a dark tile with a
  neon purple-to-blue "N" and a terminal prompt) by `scripts/make-icon.js` with sharp. Either
  way one `build/icon.ico` goes to the portable exe, the installed app and `win-unpacked`,
  plus the taskbar and the window, and the same artwork is drawn onto the NSIS installer's
  sidebar screens.
- Session names stay dense: when "PowerShell 2" of two open sessions closes, the remaining
  one becomes "PowerShell 1"; names the user chose (worktree agents, SSH labels) are untouched.

## What "stable" means here

Every push to `main` is checked on GitHub against this list:

- The syntax of every source file parses, the packaged Windows build succeeds, and the
  prebuilt terminal module is present.
- The split-pane layout is depth-limited and self-pruning, so a corrupted or restored
  layout can never hang the interface or blank the window; anything that cannot be
  decoded or rendered falls back to a single pane.
- Closing a session kills its process (also on quit), disposes its terminal and clears
  its timers, so nothing stays behind in memory.
- Every request from the interface is validated in the main process; commands are
  length-limited and run without a shell reading them; no secrets are stored.
- The settings, theme and session list survive a restart; a failed restore degrades to a
  fresh layout instead of failing the start.
- Layout: the sidebar collapses on a wide window and becomes a drawer below 980px; the room
  grid, dialogs, find bar and terminal panes reflow down to 760px without clipping.

## Run it from source

1. Install Node.js 20 or newer. Visual Studio Build Tools are not needed: node-pty 1.1
   ships ready-built Windows binaries (Node-API), so nothing is compiled on install.
2. Install the Claude Code CLI (`claude`) so the Claude Code session can start it.
3. In this folder:

   ```sh
   npm install
   npm start
   ```

## Build the Windows installer

Running `npm run build` writes three outputs to `dist/`:

- `NexusTerminal.exe`: a portable single file. Put it anywhere and run it, no install.
- `Nexus Terminal Setup 1.0.0.exe`: an installer with a Start menu entry and an uninstaller.
- `win-unpacked/`: the app as a folder with `Nexus Terminal.exe` inside. Add this folder to the Windows PATH if you want to start it from any terminal.

In GitHub, the workflow `Build Windows` runs on every push to `main` and uploads the
portable exe, the installer and the `win-unpacked` folder as one artifact of the run.


## Shortcuts

- Ctrl+Shift+T: new PowerShell
- Ctrl+Shift+W: close the current session
- Ctrl+Tab / Ctrl+Shift+Tab: next / previous session
- Ctrl+Shift+A: show or hide the Agent Room
- Ctrl+Shift+B: show or hide the browser
- Ctrl+Shift+F: find in the active terminal
- Ctrl+Shift+ArrowRight / ArrowDown: split the active pane right / down
- Ctrl+Shift+C or Ctrl+C with a selection: copy
- Ctrl+V: paste

## Notes

- Sessions run as your Windows user with full access to your files, the same as a terminal you open yourself.
- Some sites refuse to load in the built-in browser; use a normal browser for those.
- Closing a session removes its pane and collapses the split, so no empty space stays behind.
  Every render also prunes stray empty panes, so they can never pile up. A pane split on
  purpose keeps its "New PowerShell" placeholder until a session fills it, and its × removes it.
- Persian and Arabic output is shaped and ordered by `rtl.js` before it reaches the terminal;
  the ⇆ button in the top bar turns it off. A Persian word split across a redraw of a
  full-screen program (Claude Code and other TUIs) may still come out wrong — the toggle is there for that.
- Session restore starts fresh shells, not the old running processes. Worktree agents are re-created in the same folder, but their command has to be started again.
