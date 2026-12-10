# Nexus Terminal

A Windows terminal for AI coding agents such as Claude Code. It is an Electron
app: PowerShell, Command Prompt and Claude Code run in real terminals (node-pty),
with an Agent Room, a built-in browser and system status in one window.

## Layout

- `src/main/main.js`: window, terminal processes (node-pty), system status, clipboard
- `src/main/preload.js`: the only bridge between the interface and the system
- `src/renderer/`: interface (`index.html`, `app.js`, `styles.css`)

## Features

- Sessions: Claude Code, PowerShell and Command Prompt, as tabs
- Agent Room: every session as a card with its live terminal, a status and a footer
  (prompts sent, time of last output):
  - Working: output in the last few seconds
  - Needs input: a permission or yes/no prompt is waiting for an answer (highlighted in amber)
  - Idle, Exited
- Room header: counts per status, Select all, Stop selected (sends Ctrl+C to checked agents)
- Broadcast bar: one prompt to every checked agent. Enter sends, Shift+Enter adds a line,
  Up recalls earlier prompts. Multi-line prompts are sent as a paste.
- Expand any card to see it full size; "All agents" returns to the grid.
- Desktop notifications when an agent needs input or ends while the window is in the background.
- Persian and other right-to-left text: prompt fields follow the direction of the text,
  the console runs in UTF-8 (code page 65001), and the Persian keyboard works in the prompt field.
- Built-in browser: side panel with its own persistent session
- System status: host, CPU, memory and uptime

## Run it from source

1. Install Node.js 20 or newer, and Visual Studio Build Tools with the "Desktop development with C++" workload (node-pty compiles against Electron).
2. Install the Claude Code CLI (`claude`) so the Claude Code session can start it.
3. In this folder:

   ```sh
   npm install
   npm start
   ```

## Build the Windows installer

- Locally: `npm run build` writes an installer to `dist/`.
- In GitHub: the workflow `Build Windows` builds on every push to `main` and
  uploads the installer as an artifact of the run.

## Shortcuts

- Ctrl+Shift+T: new PowerShell
- Ctrl+Shift+W: close the current session
- Ctrl+Tab / Ctrl+Shift+Tab: next / previous session
- Ctrl+Shift+A: show or hide the Agent Room
- Ctrl+Shift+B: show or hide the browser
- Ctrl+Shift+C or Ctrl+C with a selection: copy
- Ctrl+V: paste

## Notes

- Sessions run as your Windows user with full access to your files, the same as a terminal you open yourself.
- Some sites refuse to load in the built-in browser; use a normal browser for those.
