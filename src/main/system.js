'use strict';

const os = require('node:os');

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const c of os.cpus()) {
    for (const v of Object.values(c.times)) total += v;
    idle += c.times.idle;
  }
  return { idle, total };
}

let last = cpuTimes();

// CPU use is measured between two calls, so each reading covers the time since the previous one.
function snapshot(sessionCount) {
  const now = cpuTimes();
  const dt = now.total - last.total;
  const di = now.idle - last.idle;
  last = now;
  const memTotal = os.totalmem();
  return {
    host: os.hostname(),
    platform: `${os.type()} ${os.release()} · ${os.arch()}`,
    uptime: Math.round(os.uptime()),
    cpu: dt > 0 ? Math.round((1 - di / dt) * 100) : 0,
    memTotal,
    memUsed: memTotal - os.freemem(),
    sessions: sessionCount,
  };
}

module.exports = { snapshot };
