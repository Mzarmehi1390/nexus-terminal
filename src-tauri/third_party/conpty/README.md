# Bundled ConPTY host

`win10-x64/conpty.dll` and `win10-x64/OpenConsole.exe` are the Windows
Terminal console host shipped by Microsoft in the `node-pty` repository:

- Source: https://github.com/microsoft/node-pty/tree/main/third_party/conpty/1.25.260303002/win10-x64
- Upstream: https://github.com/microsoft/terminal
- License: MIT (Microsoft Corporation)

The application embeds these files so Windows 10 terminals use a ConPTY that
forwards mouse-tracking modes and input to TUI programs instead of the older
in-box host.
