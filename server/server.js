'use strict';

// Nexus Terminal server: runs on your computer and gives the web app a shell,
// the Claude Code CLI and system status over a token-protected connection.

const http = require('node:http');
const os = require('node:os');
const crypto = require('node:crypto');
const { WebSocketServer } = require('ws');
const pty = require('node-pty');

const PORT = Number(process.env.PORT) || 7681;
const HOST = process.env.HOST || '127.0.0.1';
const TOKEN = process.env.NEXUS_TOKEN || crypto.randomBytes(18).toString('base64url');
const IS_WIN = process.platform === 'win32';

const sessions = new Set();

// The command a tab starts: a login shell, or the Claude Code CLI.
function profileCommand(profile) {
  if (profile === 'claude') {
    const bin = process.env.CLAUDE_BIN || 'claude';
    return IS_WIN ? { file: 'cmd.exe', args: ['/c', bin] } : { file: bin, args: [] };
  }
  if (IS_WIN) return { file: 'powershell.exe', args: [] };
  return { file: process.env.SHELL || '/bin/bash', args: ['-l'] };
}

function validToken(given) {
  const a = Buffer.from(String(given || ''));
  const b = Buffer.from(TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function authorized(header) {
  return validToken(String(header || '').replace(/^Bearer\s+/i, ''));
}

// CPU usage is the change in idle time between two samples.
function sampleCpu() {
  let idle = 0;
  let total = 0;
  for (const c of os.cpus()) {
    for (const v of Object.values(c.times)) total += v;
    idle += c.times.idle;
  }
  return { idle, total };
}

let lastCpu = sampleCpu();

function cpuPercent() {
  const now = sampleCpu();
  const dt = now.total - lastCpu.total;
  const di = now.idle - lastCpu.idle;
  lastCpu = now;
  return dt > 0 ? Math.round((1 - di / dt) * 100) : 0;
}

function status() {
  const memTotal = os.totalmem();
  return {
    host: os.hostname(),
    platform: `${os.type()} ${os.release()} · ${os.arch()}`,
    uptime: Math.round(os.uptime()),
    cpu: cpuPercent(),
    memTotal,
    memUsed: memTotal - os.freemem(),
    sessions: sessions.size,
  };
}

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/api/status') {
    res.writeHead(404);
    return res.end();
  }
  if (!authorized(req.headers.authorization)) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    return res.end('{"error":"unauthorized"}');
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(status()));
});

const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/term' || !validToken(url.searchParams.get('token'))) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    return socket.destroy();
  }
  const profile = url.searchParams.get('profile');
  wss.handleUpgrade(req, socket, head, (ws) => openTerminal(ws, profile));
});

function openTerminal(ws, profile) {
  const cmd = profileCommand(profile);
  let proc;
  try {
    proc = pty.spawn(cmd.file, cmd.args, {
      name: 'xterm-256color',
      cols: 80,
      rows: 24,
      cwd: os.homedir(),
      env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
    });
  } catch (err) {
    ws.send(`\r\n[could not start ${cmd.file}: ${err.message}]\r\n`);
    return ws.close();
  }

  sessions.add(proc);

  proc.onData((data) => {
    if (ws.readyState === ws.OPEN) ws.send(data);
  });

  proc.onExit(({ exitCode }) => {
    sessions.delete(proc);
    if (ws.readyState === ws.OPEN) {
      ws.send(`\r\n[process exited with code ${exitCode}]\r\n`);
      ws.close();
    }
  });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    try {
      if (msg.t === 'i' && typeof msg.d === 'string') {
        proc.write(msg.d);
      } else if (msg.t === 'r') {
        const c = Math.min(500, Math.max(2, Number(msg.c) || 80));
        const r = Math.min(200, Math.max(2, Number(msg.r) || 24));
        proc.resize(c, r);
      }
    } catch {
      // The process has already exited.
    }
  });

  ws.on('close', () => {
    sessions.delete(proc);
    try {
      proc.kill();
    } catch {
      // Already gone.
    }
  });
}

server.listen(PORT, HOST, () => {
  console.log(`Nexus Terminal server: http://${HOST}:${PORT}`);
  if (!process.env.NEXUS_TOKEN) {
    console.log(`Token (paste it in Settings): ${TOKEN}`);
  }
});
