'use strict';

// Draws the Nexus Terminal app icon: a dark rounded square with a neon purple-to-blue
// gradient border and ring, a large gradient "N" whose diagonal flows purple into blue,
// and a light terminal prompt ">_" inside — the agent room with a terminal at heart.
// It writes build/icon.png (256x256 RGBA) and build/icon.ico. Pure Node, no
// dependencies: the pixels are drawn by hand and the containers are written here.
// Run with: node scripts/make-icon.js

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const S = 256;
const px = Buffer.alloc(S * S * 4, 0); // RGBA, top-left origin

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const edge = (d) => clamp01(0.75 - d); // soft antialiased edge

// Linear blend of the brand gradient at t (0 purple, 1 blue).
function brand(t) {
  const k = clamp01(t);
  return [
    Math.round(168 + (56 - 168) * k),
    Math.round(85 + (130 - 85) * k),
    Math.round(247 + (246 - 247) * k),
  ];
}

// One over operation: src over dst, straight alpha.
function put(x, y, c, a) {
  if (x < 0 || y < 0 || x >= S || y >= S || a <= 0) return;
  const i = (y * S + x) * 4;
  const da = px[i + 3] / 255;
  const oa = a + da * (1 - a);
  if (oa <= 0) return;
  px[i] = Math.round((c[0] * a + px[i] * da * (1 - a)) / oa);
  px[i + 1] = Math.round((c[1] * a + px[i + 1] * da * (1 - a)) / oa);
  px[i + 2] = Math.round((c[2] * a + px[i + 2] * da * (1 - a)) / oa);
  px[i + 3] = Math.round(oa * 255);
}

function rrSDF(x, y, x0, y0, x1, y1, r) {
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const hw = (x1 - x0) / 2;
  const hh = (y1 - y0) / 2;
  const qx = Math.abs(x - cx) - (hw - r);
  const qy = Math.abs(y - cy) - (hh - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

// Distance to a line segment.
function segSDF(x, y, ax, ay, bx, by) {
  const abx = bx - ax;
  const aby = by - ay;
  const t = clamp01(((x - ax) * abx + (y - ay) * aby) / (abx * abx + aby * aby));
  return Math.hypot(x - (ax + abx * t), y - (ay + aby * t));
}

// ---- the drawing ---------------------------------------------------------

// Palette
const BG_A = [11, 10, 22];
const BG_B = [17, 15, 32];
const WHITE = [238, 242, 255];

// The three strokes of the N and the prompt, as rounded shapes. Each entry carries a
// signed distance function and a colour picked by where the pixel sits.
function shapeN(x, y) {
  const d1 = rrSDF(x, y, 88, 66, 120, 196, 13); // left bar
  const d2 = rrSDF(x, y, 168, 66, 200, 196, 13); // right bar
  const d3 = segSDF(x, y, 96, 76, 192, 186) - 15; // diagonal
  return Math.min(d1, d2, d3);
}

function promptAt(x, y) {
  const c1 = segSDF(x, y, 100, 148, 118, 166); // the >
  const c2 = segSDF(x, y, 118, 166, 100, 184);
  const bar = rrSDF(x, y, 126, 174, 152, 182, 4); // the _
  return Math.min(c1 - 4, c2 - 4, bar);
}

for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    const g = brand((x - 40) / 176);

    // The board with a dark vertical gradient, and its neon outer border.
    const board = rrSDF(x, y, 12, 12, 244, 244, 54);
    if (board <= 0) {
      const t = y / S;
      put(x, y, [
        Math.round(BG_A[0] + (BG_B[0] - BG_A[0]) * t),
        Math.round(BG_A[1] + (BG_B[1] - BG_A[1]) * t),
        Math.round(BG_A[2] + (BG_B[2] - BG_A[2]) * t),
      ], 1);
    }
    const border = Math.abs(board + 2.5) - 2.5;
    put(x, y, g, clamp01(edge(Math.abs(board + 2) - 2) * 0.9));
    if (border > 0) put(x, y, g, 0.35 * Math.exp(-border / 7));

    // The ring inside the board.
    const ring = Math.abs(rrSDF(x, y, 38, 38, 218, 218, 44)) - 1.6;
    if (ring <= 0) put(x, y, g, 0.85);
    else put(x, y, g, 0.3 * Math.exp(-ring / 8));

    // The N: a soft neon glow first, then the gradient stroke itself.
    const n = shapeN(x, y);
    if (n > 0) put(x, y, g, 0.30 * Math.exp(-n / 10));
    if (n <= 0) put(x, y, g, 1);

    // The prompt, lit light blue-white.
    const p = promptAt(x, y);
    if (p <= 0) put(x, y, WHITE, 1);
    else if (p < 9) put(x, y, WHITE, 0.22 * Math.exp(-p / 5));
  }
}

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
