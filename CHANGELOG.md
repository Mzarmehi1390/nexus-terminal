# Changelog

## 1.0.0 — the first release

A Windows terminal for AI coding agents, built on Electron and node-pty.

**Terminals and agents**

- Real terminal sessions (node-pty) for PowerShell, Command Prompt and WSL, in tabs with
  split panes (Ctrl+Shift+ArrowRight / ArrowDown), draggable dividers and a restore of the
  session list and pane layout on the next start.
- Every AI CLI found on the machine appears under "AI agents" automatically: Claude Code,
  Codex, Gemini CLI, Qwen Code, OpenCode, Crush, Aider, Goose, Amp, Copilot CLI and
  Cursor Agent. CLIs start through PowerShell, so npm shims and aliases resolve exactly
  as they do when typed by hand; a CLI missing from the app's PATH is looked up in
  `~/.local/bin` and `%APPDATA%\npm` and started by full path. Anything else can be added
  with "+ Add CLI".
- Agent Room: every session as a card with its live terminal, status (Working, Needs
  input, Idle, Exited), per-agent change counts, and one prompt broadcast to every
  selected agent. Claude Code reports its exact state through generated hook settings,
  without touching the user's own.
- Worktree agents: each agent gets its own branch and folder, so parallel agents never
  write over each other; a card shows the changes against the last commit and the full
  patch in one dialog.

**Persian and Arabic**

- Output is shaped and laid out before it reaches the terminal, so Persian reads right to
  left and joins correctly next to English lines; prompt marks keep their place. A switch
  in Settings turns it off for full-screen programs that draw their own frames.
- The input bar above the terminal accepts Persian and English as normal text and sends
  it to the active session as a UTF-8 paste, so prompts reach TUIs intact. Consoles run
  in UTF-8 (code page 65001).

**Around the terminals**

- Built-in browser in its own window with a toolbar (back, forward, reload, home,
  address, close), a home page with a Google search box, and its own cookies.
- Editor as a side panel for plain text up to 2 MB, openable next to a terminal.
- SSH connections saved locally and started through the Windows OpenSSH client.
- Settings (the gear in the top bar): theme — System follows Windows, Dark or Light can
  be forced, including the window caption buttons — the text fix and the input bar.
- System status: host, CPU, memory, uptime.
- Find in terminal (Ctrl+Shift+F), Ctrl+C/V copy-paste, desktop notifications when an
  agent needs input or ends in the background.
- Dark and light themes tuned separately for the interface and the terminal palette.

**Packaging**

- One build produces `NexusTerminal.exe` (portable), `Nexus Terminal Setup` (installer
  with a Start menu entry and an uninstaller) and `win-unpacked/`. All three carry the
  same app icon, in every Windows size from 16 to 256, and the installer screens carry
  the same artwork.

**Known limitations**

- Inside a full-screen TUI (Claude Code and friends) a Persian word split across a
  redraw may still show out of order; the text-fix switch exists for that case.
- The NSIS installer's own buttons are the classic Windows ones; only the sidebar
  artwork is the app's.
- The interface text is English; Persian input and output are fully supported.
