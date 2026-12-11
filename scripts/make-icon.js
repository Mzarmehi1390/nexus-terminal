'use strict';

// Builds the app icon and the installer artwork.
//
// If assets/icon.png exists (any standard 8-bit PNG, RGB or RGBA, not interlaced), it is
// used as the app icon: decoded, fitted to 256x256 and written as build/icon.png and
// build/icon.ico. Put your own artwork there and every output carries it.
// Without one, a fallback icon is drawn here: a dark tile with a neon purple-to-blue
// "N" and a terminal prompt inside.
//
// Both versions also draw the NSIS installer sidebar (164x314) so the setup screens
// carry the same artwork. Pure Node, no dependencies.
// Run with: node scripts/make-icon.js

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const S = 256;
const OUT = path.join(__dirname, '..', 'build');
const SOURCE = path.join(__dirname, '..', 'assets', 'icon.png');

// ---- PNG decoding (for the user-supplied artwork) ------------------------

function decodePng(buf) {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG file');
  let pos = 8;
  let ihdr = null;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.slice(pos + 8, pos + 8 + len);
    if (type === 'IHDR') ihdr = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (!ihdr || !idat.length) throw new Error('PNG has no image data');
  const w = ihdr.readUInt32BE(0);
  const h = ihdr.readUInt32BE(4);
  const depth = ihdr[8];
  const ctype = ihdr[9];
  if (depth !== 8 || ihdr[12] !== 0 || (ctype !== 6 && ctype !== 2)) {
    throw new Error('only 8-bit RGB or RGBA PNGs without interlacing are supported');
  }
  const bpp = ctype === 6 ? 4 : 3;
  const stride = w * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  if (raw.length < h * (stride + 1)) throw new Error('PNG image data is truncated');
  const out = Buffer.alloc(w * h * 4, 255);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const cur = Buffer.from(raw.slice(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      if (f === 1) cur[i] = (cur[i] + a) & 0xff;
      else if (f === 2) cur[i] = (cur[i] + b) & 0xff;
      else if (f === 3) cur[i] = (cur[i] + ((a + b) >> 1)) & 0xff;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        const pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        cur[i] = (cur[i] + pred) & 0xff;
      }
    }
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (bpp === 4) {
        out[o] = cur[x * 4];
        out[o + 1] = cur[x * 4 + 1];
        out[o + 2] = cur[x * 4 + 2];
        out[o + 3] = cur[x * 4 + 3];
      } else {
        out[o] = cur[x * 3];
        out[o + 1] = cur[x * 3 + 1];
        out[o + 2] = cur[x * 3 + 2];
      }
    }
    prev = cur;
  }
  return { w, h, data: out };
}

// Fits any image to 256x256: averaging when shrinking, nearest when growing.
function fit256(img) {
  if (img.w === S && img.h === S) return img.data;
  const out = Buffer.alloc(S * S * 4);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const o = (y * S + x) * 4;
      if (img.w >= S && img.h >= S) {
        const x0 = Math.floor((x * img.w) / S);
        const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * img.w) / S));
        const y0 = Math.floor((y * img.h) / S);
        const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * img.h) / S));
        let r = 0, g = 0, b = 0, a = 0, n = 0;
        for (let sy = y0; sy < y1 && sy < img.h; sy++) {
          for (let sx = x0; sx < x1 && sx < img.w; sx++) {
            const s = (sy * img.w + sx) * 4;
            r += img.data[s]; g += img.data[s + 1]; b += img.data[s + 2]; a += img.data[s + 3];
            n++;
          }
        }
        out[o] = Math.round(r / n); out[o + 1] = Math.round(g / n);
        out[o + 2] = Math.round(b / n); out[o + 3] = Math.round(a / n);
      } else {
        const s = (Math.min(img.h - 1, Math.floor((y * img.h) / S)) * img.w
          + Math.min(img.w - 1, Math.floor((x * img.w) / S))) * 4;
        out[o] = img.data[s]; out[o + 1] = img.data[s + 1];
        out[o + 2] = img.data[s + 2]; out[o + 3] = img.data[s + 3];
      }
    }
  }
  return out;
}

// ---- the fallback drawing ------------------------------------------------

let px = Buffer.alloc(S * S * 4, 0); // RGBA, top-left origin
let usedSource = false;

if (fs.existsSync(SOURCE)) {
  try {
    px = fit256(decodePng(fs.readFileSync(SOURCE)));
    usedSource = true;
    console.log('Using assets/icon.png as the app icon.');
  } catch (err) {
    console.warn(`Could not use assets/icon.png (${err.message}); drawing the fallback icon.`);
  }
}

if (!usedSource) {
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const edge = (d) => clamp01(0.75 - d);

  const brand = (t) => {
    const k = clamp01(t);
    return [
      Math.round(168 + (56 - 168) * k),
      Math.round(85 + (130 - 85) * k),
      Math.round(247 + (246 - 247) * k),
    ];
  };

  const put = (x, y, c, a) => {
    if (x < 0 || y < 0 || x >= S || y >= S || a <= 0) return;
    const i = (y * S + x) * 4;
    const da = px[i + 3] / 255;
    const oa = a + da * (1 - a);
    if (oa <= 0) return;
    px[i] = Math.round((c[0] * a + px[i] * da * (1 - a)) / oa);
    px[i + 1] = Math.round((c[1] * a + px[i + 1] * da * (1 - a)) / oa);
    px[i + 2] = Math.round((c[2] * a + px[i + 2] * da * (1 - a)) / oa);
    px[i + 3] = Math.round(oa * 255);
  };

  const rrSDF = (x, y, x0, y0, x1, y1, r) => {
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const hw = (x1 - x0) / 2;
    const hh = (y1 - y0) / 2;
    const qx = Math.abs(x - cx) - (hw - r);
    const qy = Math.abs(y - cy) - (hh - r);
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  };

  const segSDF = (x, y, ax, ay, bx, by) => {
    const abx = bx - ax;
    const aby = by - ay;
    const t = clamp01(((x - ax) * abx + (y - ay) * aby) / (abx * abx + aby * aby));
    return Math.hypot(x - (ax + abx * t), y - (ay + aby * t));
  };

  const shapeN = (x, y) => Math.min(
    rrSDF(x, y, 88, 66, 120, 196, 13),
    rrSDF(x, y, 168, 66, 200, 196, 13),
    segSDF(x, y, 96, 76, 192, 186) - 15,
  );

  const promptAt = (x, y) => Math.min(
    segSDF(x, y, 100, 148, 118, 166) - 4,
    segSDF(x, y, 118, 166, 100, 184) - 4,
    rrSDF(x, y, 126, 174, 152, 182, 4),
  );

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const g = brand((x - 40) / 176);
      const board = rrSDF(x, y, 12, 12, 244, 244, 54);
      if (board <= 0) {
        const t = y / S;
        put(x, y, [
          Math.round(11 + (17 - 11) * t),
          Math.round(10 + (15 - 10) * t),
          Math.round(22 + (32 - 22) * t),
        ], 1);
      }
      put(x, y, g, clamp01(edge(Math.abs(board + 2) - 2) * 0.9));
      const ring = Math.abs(rrSDF(x, y, 38, 38, 218, 218, 44)) - 1.6;
      if (ring <= 0) put(x, y, g, 0.85);
      else put(x, y, g, 0.3 * Math.exp(-ring / 8));
      const n = shapeN(x, y);
      if (n > 0) put(x, y, g, 0.30 * Math.exp(-n / 10));
      else put(x, y, g, 1);
      const p = promptAt(x, y);
      if (p <= 0) put(x, y, [238, 242, 255], 1);
      else if (p < 9) put(x, y, [238, 242, 255], 0.22 * Math.exp(-p / 5));
    }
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

// ---- the NSIS installer sidebar ------------------------------------------

// 164x314, the size the NSIS MUI2 sidebar expects. The artwork sits on a dark
// vertical gradient between the two brand colours.
const SW = 164;
const SH = 314;
const side = Buffer.alloc(SW * SH * 4);
for (let y = 0; y < SH; y++) {
  for (let x = 0; x < SW; x++) {
    const t = y / SH;
    const o = (y * SW + x) * 4;
    side[o] = Math.round(13 + (22 - 13) * t);
    side[o + 1] = Math.round(11 + (16 - 11) * t);
    side[o + 2] = Math.round(26 + (44 - 26) * t);
    side[o + 3] = 255;
  }
}

// The icon scaled to 120x120, centred near the top.
{
  const D = 120;
  const ox = Math.floor((SW - D) / 2);
  const oy = 64;
  for (let y = 0; y < D; y++) {
    for (let x = 0; x < D; x++) {
      const sx = Math.min(S - 1, Math.floor((x * S) / D));
      const sy = Math.min(S - 1, Math.floor((y * S) / D));
      const s = (sy * S + sx) * 4;
      const a = px[s + 3] / 255;
      if (a <= 0) continue;
      const o = ((oy + y) * SW + ox + x) * 4;
      const da = side[o + 3] / 255;
      const oa = a + da * (1 - a);
      side[o] = Math.round((px[s] * a + side[o] * da * (1 - a)) / oa);
      side[o + 1] = Math.round((px[s + 1] * a + side[o + 1] * da * (1 - a)) / oa);
      side[o + 2] = Math.round((px[s + 2] * a + side[o + 2] * da * (1 - a)) / oa);
      side[o + 3] = 255;
    }
  }
}

function bmp(w, h, rgba) {
  const rowSize = w * 4; // 32-bit rows are always aligned
  const data = Buffer.alloc(54 + rowSize * h);
  data.write('BM', 0, 'ascii');
  data.writeUInt32LE(54 + rowSize * h, 2);
  data.writeUInt32LE(54, 10); // pixel data offset
  data.writeUInt32LE(40, 14); // BITMAPINFOHEADER
  data.writeInt32LE(w, 18);
  data.writeInt32LE(h, 22);
  data.writeUInt16LE(1, 26); // planes
  data.writeUInt16LE(32, 28); // bits per pixel
  data.writeUInt32LE(rowSize * h, 34);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = ((h - 1 - y) * w + x) * 4; // BMP rows run bottom-up
      const d = 54 + y * rowSize + x * 4;
      data[d] = rgba[s + 2];
      data[d + 1] = rgba[s + 1];
      data[d + 2] = rgba[s];
      data[d + 3] = 255;
    }
  }
  return data;
}

// ---- write ---------------------------------------------------------------

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'icon.png'), png);
fs.writeFileSync(path.join(OUT, 'icon.ico'), Buffer.concat([head, entry, png]));
fs.writeFileSync(path.join(OUT, 'installerSidebar.bmp'), bmp(SW, SH, side));
fs.writeFileSync(path.join(OUT, 'uninstallerSidebar.bmp'), bmp(SW, SH, side));
console.log('Wrote build/icon.png, build/icon.ico and the installer sidebars');
