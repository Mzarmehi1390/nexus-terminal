'use strict';

// Draws the Nexus Terminal app icon — the agent room: a terminal pane linked to two
// agent panes with their status lights — and writes build/icon.png (256x256 RGBA) and
// build/icon.ico. Pure Node, no dependencies: the pixels are drawn by hand and the
// PNG and ICO containers are written here, so the build machine only runs this once.
// Run with: node scripts/make-icon.js

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const S = 256;
const px = Buffer.alloc(S * S * 4, 0); // RGBA, top-left origin

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
// Soft edge over about one and a half pixels.
const edge = (d) => clamp01(0.75 - d);

// One over operation: src over dst, straight alpha.
function put(x, y, c, a) {
  if (x < 0 || y < 0 || x >= S || y >= S || a <= 0) return;
  const i = (y * S + x) * 4;
  const da = px[i + 3] / 255;
  const oa = a + da * (1 - a);
  px[i] = Math.round((c[0] * a + px[i] * da * (1 - a)) / oa);
  px[i + 1] = Math.round((c[1] * a + px[i + 1] * da * (1 - a)) / oa);
  px[i + 2] = Math.round((c[2] * a + px[i + 2] * da * (1 - a)) / oa);
  px[i + 3] = Math.round(oa * 255);
}

// Signed distance to a rounded rectangle, negative inside.
function rrSDF(x, y, x0, y0, x1, y1, r) {
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const hw = (x1 - x0) / 2;
  const hh = (y1 - y0) / 2;
  const qx = Math.abs(x - cx) - (hw - r);
  const qy = Math.abs(y - cy) - (hh - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function fillRoundRect(x0, y0, x1, y1, r, color, tint) {
  for (let y = Math.floor(y0 - 2); y <= Math.ceil(y1 + 2); y++) {
    for (let x = Math.floor(x0 - 2); x <= Math.ceil(x1 + 2); x++) {
      put(x, y, tint ? tint(y) : color, edge(rrSDF(x, y, x0, y0, x1, y1, r)));
    }
  }
}

function strokeRoundRect(x0, y0, x1, y1, r, w, color) {
  for (let y = Math.floor(y0 - 2); y <= Math.ceil(y1 + 2); y++) {
    for (let x = Math.floor(x0 - 2); x <= Math.ceil(x1 + 2); x++) {
      const outer = edge(rrSDF(x, y, x0, y0, x1, y1, r));
      const inner = edge(rrSDF(x, y, x0 + w, y0 + w, x1 - w, y1 - w, Math.max(0, r - w)));
      put(x, y, color, Math.min(outer, 1 - inner));
    }
  }
}

function fillCircle(cx, cy, r, color) {
  for (let y = Math.floor(cy - r - 2); y <= Math.ceil(cy + r + 2); y++) {
    for (let x = Math.floor(cx - r - 2); x <= Math.ceil(cx + r + 2); x++) {
      put(x, y, color, edge(Math.hypot(x - cx, y - cy) - r));
    }
  }
}

const ACCENT = [122, 162, 255];
const PANEL = [30, 34, 44];
const PANEL_LINE = [62, 70, 88];
const GREEN = [85, 209, 153];
const AMBER = [230, 192, 95];
const BG_TOP = [26, 30, 40];
const BG_BOTTOM = [10, 12, 17];
const tint = (y) => {
  const t = y / S;
  return [
    Math.round(BG_TOP[0] + (BG_BOTTOM[0] - BG_TOP[0]) * t),
    Math.round(BG_TOP[1] + (BG_BOTTOM[1] - BG_TOP[1]) * t),
    Math.round(BG_TOP[2] + (BG_BOTTOM[2] - BG_TOP[2]) * t),
  ];
};

// The board
fillRoundRect(14, 14, 242, 242, 52, null, tint);

// Left: the terminal pane, with a cursor block inside
strokeRoundRect(46, 52, 118, 204, 16, 5, ACCENT);
fillRoundRect(60, 74, 68, 100, 4, ACCENT);
fillRoundRect(60, 110, 104, 118, 4, PANEL_LINE);

// The nexus: a link from the terminal to the agent column
fillRoundRect(112, 84, 140, 92, 4, ACCENT);

// Right: two agent cards with their status lights
fillRoundRect(140, 52, 208, 118, 14, PANEL);
strokeRoundRect(140, 52, 208, 118, 14, 2, PANEL_LINE);
fillCircle(178, 85, 11, GREEN);

fillRoundRect(140, 126, 208, 192, 14, PANEL);
strokeRoundRect(140, 126, 208, 192, 14, 2, PANEL_LINE);
fillCircle(178, 159, 11, AMBER);

// ---- PNG -----------------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0);
ihdr.writeUInt32BE(S, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // colour type: RGBA

const raw = Buffer.alloc(S * (1 + S * 4));
for (let y = 0; y < S; y++) {
  raw[y * (1 + S * 4)] = 0; // filter: none
  px.copy(raw, y * (1 + S * 4) + 1, y * S * 4, (y + 1) * S * 4);
}

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

// ---- ICO -----------------------------------------------------------------

// One directory entry holding the 256x256 PNG, which Windows Vista and later accept.
const head = Buffer.alloc(6);
head.writeUInt16LE(0, 0); // reserved
head.writeUInt16LE(1, 2); // type: icon
head.writeUInt16LE(1, 4); // one image

const entry = Buffer.alloc(16);
entry[0] = 0; // width 256
entry[1] = 0; // height 256
entry[4] = 1; // planes
entry[6] = 32; // bits per pixel
entry.writeUInt32LE(png.length, 8);
entry.writeUInt32LE(22, 12); // data starts after the header and the entry

const outDir = path.join(__dirname, '..', 'build');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon.png'), png);
fs.writeFileSync(path.join(outDir, 'icon.ico'), Buffer.concat([head, entry, png]));
console.log('Wrote build/icon.png and build/icon.ico');
