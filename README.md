# Nexus Terminal

A minimal terminal for working with AI coding agents such as the Claude Code CLI.
Sessions, a built-in browser and system status live in one window.

The web app (`index.html`, `app.js`, `styles.css`) is the interface. The small
companion server in `server/` runs on your computer and starts the shells and the
`claude` command for it.

## Run it

1. Install Node.js 18 or newer, and the Claude Code CLI (`claude`) if you want Claude tabs.
2. Start the server:

   ```sh
   cd server
   npm install
   npm start
   ```

   It prints a token. The server listens on `127.0.0.1` only.
3. Open the web app (the project's preview link, or `index.html` through any static server).
4. Open Settings, keep the server address `http://localhost:7681`, paste the token, and save.
5. Click Claude or Shell in the sidebar, or press Ctrl+Shift+T for a new shell.

## Options (environment variables)

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `7681` | Port the server listens on |
| `HOST` | `127.0.0.1` | Address to listen on |
| `NEXUS_TOKEN` | random per start | Fixed token, so you do not paste a new one each time |
| `CLAUDE_BIN` | `claude` | Path to the Claude Code CLI |
| `SHELL` | `/bin/bash` | Shell used by Shell tabs on macOS and Linux |

## Shortcuts

- Ctrl+Shift+T: new shell
- Ctrl+Shift+W: close tab
- Ctrl+Shift+B: show or hide the browser

## Notes

- The server gives full shell access to your computer. Keep the token private, and keep `HOST` on localhost.
- Some sites refuse to load inside the built-in browser. Use the arrow button to open them in a new tab.
