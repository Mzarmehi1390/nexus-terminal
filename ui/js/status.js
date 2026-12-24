(() => {
  'use strict';

  const N = window.Nexus;
  const { $, h } = N.util;
  const el = $('#status');

  const gb = (n) => (n / 1024 ** 3).toFixed(1) + ' GB';

  function uptime(sec) {
    const d = Math.floor(sec / 86400);
    const hr = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    return (d ? d + 'd ' : '') + hr + 'h ' + m + 'm';
  }

  function meter(label, pct, text) {
    const m = h('div', 'meter');
    const row = h('div', 'row');
    row.append(h('span', '', label), h('span', '', text));
    const bar = h('div', 'bar');
    const fill = h('i');
    fill.style.width = Math.max(0, Math.min(100, pct)) + '%';
    bar.append(fill);
    m.append(row, bar);
    return m;
  }

  function render(s) {
    el.replaceChildren();
    if (!s) return;
    const mem = s.memTotal > 0 ? Math.round((s.memUsed / s.memTotal) * 100) : 0;
    el.append(
      h('div', 'host', s.host || ''),
      h('div', 'platform', s.platform || ''),
      meter('CPU', s.cpu, s.cpu + '%'),
      meter('Memory', mem, `${gb(s.memUsed)} / ${gb(s.memTotal)}`),
      h('div', 'uptime', `Uptime ${uptime(s.uptime)} · ${s.sessions} open`),
    );
  }

  async function poll() {
    try {
      render(await N.bridge.invoke('sys_status'));
    } catch {
      // Keep the last reading.
    }
  }

  poll();
  setInterval(poll, 2000);
})();
