# Nexus Terminal

A Windows terminal for AI coding agents such as Claude Code. It is an Electron
app: PowerShell, Command Prompt and Claude Code run in real terminals (node-pty),
with an Agent Room, a built-in browser and system status in one window.

## Layout

Main process (`src/main/`):

- `main.js`: app start, single instance, lifecycle
- `window.js`: the window and its security settings
- `ipc.js`: the only channels the interface can use
- `sessions.js`: terminal processes (node-pty)
- `profiles.js`: the program each session starts
- `system.js`: CPU, memory and uptime
- `hooks.js`: Claude Code status hooks: a settings file per session and the state files they write
- `git.js`: worktrees for agents, their changes and the full patch
- `files.js`: the editor's read and write (plain text, up to 2 MB)
- `preload.js`: the only bridge between the interface and the system

Interface (`src/renderer/`): `index.html` and `styles.css`, plus `js/`:

- `core.js`: shared namespace, settings and helpers (every other file adds to `window.Nexus`)
- `theme.js`: dark / light themes: the Windows preference, per-theme terminal palettes
- `sessions.js`: start, fit and close terminals
- `keys.js`: keyboard shortcuts
- `view.js`: tabs, split panes and the switch between terminal and room
- `agents.js`: working, needs input, idle and exited states
- `room.js`: Agent Room cards and broadcast
- `browser.js`: built-in browser
- `status.js`: system status
- `worktrees.js`: new worktree agents and refreshing their changes
- `search.js`: Ctrl+Shift+F search inside the terminal scrollback
- `ssh.js`: saved SSH connections, started through the Windows OpenSSH client
- `diff.js`: a worktree agent's full patch
- `editor.js`: a plain-text file editor
- `persistence.js`: restores the session list and pane layout on the next start
- `app.js`: wiring and start

## Features

- Sessions: Claude Code, PowerShell, Command Prompt and WSL, as tabs
- Your CLIs: add any command from the sidebar's "+ Add CLI" (for example `codex`, `gemini`
  or `aider`). It runs in a Windows console with UTF-8 on, so it must be on your PATH.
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
- Split panes: each pane header has split-right and split-down buttons, or Ctrl+Shift+ArrowRight / Ctrl+Shift+ArrowDown. Dividers drag to resize; the layout is restored on the next start.
- Find in terminal: Ctrl+Shift+F searches the whole scrollback of the active terminal, with a match counter.
- SSH: "+ Add SSH" saves a connection (host, user, port, key). Starting one runs the Windows OpenSSH client in a tab. Credentials stay in your key file or ssh-agent; none are stored.
- Editor: "Editor" opens a plain-text file (up to 2 MB) for reading and saving.
- Built-in browser: side panel with its own persistent session
- System status: host, CPU, memory and uptime
- Themes: the interface follows the Windows dark or light setting, and "Theme" in the sidebar
  cycles System / Dark / Light. Terminal colours are a tuned pair per theme, not a swap of the
  UI surfaces, and the window caption follows the Windows theme live.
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
- `Nexus Terminal Setup 0.1.0.exe`: an installer with a Start menu entry and an uninstaller.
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
- Right-to-left text inside the terminal is limited by xterm.js: Persian text in the prompt field is correct, but terminal output is a character grid. A fix needs a plugin or a fork of the terminal renderer.
- Session restore starts fresh shells, not the old running processes. Worktree agents are re-created in the same folder, but their command has to be started again.
