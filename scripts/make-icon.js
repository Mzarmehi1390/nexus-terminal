'use strict';

// Builds the app icon and the installer artwork.
//
// If assets/icon.png exists, it is used as the artwork (any PNG sharp can read),
// fitted to 256x256. Otherwise the icon is rendered from the vector drawing below:
// a dark rounded tile, a neon purple-to-blue ring, a bold gradient "N" and a light
// terminal prompt inside — the agent room with a terminal at heart.
//
// One icon goes everywhere: build/icon.png and build/icon.ico for the portable exe,
// the installed app and win-unpacked, plus the taskbar and the window; the NSIS
// installer carries the same artwork on its sidebar screens.
// Run with: node scripts/make-icon.js
//
// sharp renders the SVG and reads the user artwork; it ships prebuilt binaries.

const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');

const OUT = path.join(__dirname, '..', 'build');
const SOURCE = path.join(__dirname, '..', 'assets', 'icon.png');

// The icon, as a vector drawing so every edge stays crisp at any size.
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
  <defs>
    <linearGradient id="edge" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#a855f7"/>
      <stop offset="0.5" stop-color="#7c6cf6"/>
      <stop offset="1" stop-color="#38bdf8"/>
    </linearGradient>
    <linearGradient id="left" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#c084fc"/>
      <stop offset="0.5" stop-color="#8b5cf6"/>
      <stop offset="1" stop-color="#5b21b6"/>
    </linearGradient>
    <linearGradient id="diag" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#f5b8ff"/>
      <stop offset="0.35" stop-color="#a78bfa"/>
      <stop offset="0.7" stop-color="#38bdf8"/>
      <stop offset="1" stop-color="#2563eb"/>
    </linearGradient>
    <linearGradient id="right" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#7dd3fc"/>
      <stop offset="0.5" stop-color="#38bdf8"/>
      <stop offset="1" stop-color="#1d4ed8"/>
    </linearGradient>
    <linearGradient id="board" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#0a0a12"/>
      <stop offset="1" stop-color="#0e0c1a"/>
    </linearGradient>
    <filter id="glow" x="-60%" y="-60%" width="220%" height="220%">
      <feGaussianBlur stdDeviation="8"/>
    </filter>
    <filter id="glow2" x="-60%" y="-60%" width="220%" height="220%">
      <feGaussianBlur stdDeviation="3.5"/>
    </filter>
  </defs>

  <!-- the board and its neon border, filling the frame -->
  <rect x="5" y="5" width="246" height="246" rx="58" fill="url(#board)"/>
  <rect x="7" y="7" width="242" height="242" rx="56" fill="none" stroke="url(#edge)" stroke-width="9" opacity="0.45" filter="url(#glow)"/>
  <rect x="7" y="7" width="242" height="242" rx="56" fill="none" stroke="url(#edge)" stroke-width="3.5"/>

  <!-- the wide circle behind the mark -->
  <circle cx="128" cy="130" r="96" fill="none" stroke="url(#edge)" stroke-width="2.5" opacity="0.55" filter="url(#glow2)"/>

  <!-- the N ribbon: right bar, then the diagonal folded over it, then the left bar -->
  <g stroke-linecap="round" fill="none">
    <g filter="url(#glow)" opacity="0.6">
      <path d="M182 74 V186" stroke="url(#right)" stroke-width="32"/>
      <path d="M100 86 L182 184" stroke="url(#diag)" stroke-width="36"/>
      <path d="M98 80 V196" stroke="url(#left)" stroke-width="32"/>
    </g>
    <path d="M182 74 V186" stroke="url(#right)" stroke-width="32"/>
    <path d="M100 86 L182 184" stroke="url(#diag)" stroke-width="36"/>
    <path d="M98 80 V196" stroke="url(#left)" stroke-width="32"/>
  </g>

  <!-- the terminal prompt -->
  <g filter="url(#glow2)" opacity="0.9">
    <path d="M110 150 L129 169 L110 188" stroke="#bfdbfe" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
    <rect x="138" y="180" width="28" height="8" rx="4" fill="#bfdbfe"/>
  </g>
  <path d="M110 150 L129 169 L110 188" stroke="#e0f2fe" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
  <rect x="138" y="180" width="28" height="8" rx="4" fill="#e0f2fe"/>
</svg>`;

async function main() {
  fs.mkdirSync(OUT, { recursive: true });

  // The icon: the user's artwork when it exists, otherwise the vector drawing.
  // The artwork is zoomed in first (7% cut from every edge), because the source has
  // wide dark margins that made the tile look small in the taskbar.
  let iconPng;
  if (fs.existsSync(SOURCE)) {
    const meta = await sharp(SOURCE).metadata();
    const cut = Math.round(Math.min(meta.width, meta.height) * 0.07);
    iconPng = await sharp(SOURCE)
      .extract({ left: cut, top: cut, width: meta.width - 2 * cut, height: meta.height - 2 * cut })
      .resize(256, 256, { fit: 'cover' })
      .png()
      .toBuffer();
    console.log('Using assets/icon.png as the app icon, zoomed to fill the frame.');
  } else {
    iconPng = await sharp(Buffer.from(SVG)).resize(256, 256).png().toBuffer();
    console.log('Using the drawn icon. Put your artwork at assets/icon.png to replace it.');
  }
  fs.writeFileSync(path.join(OUT, 'icon.png'), iconPng);

  // A multi-size ICO: Windows picks the exact size for the taskbar, desktop, title bar
  // and file lists, so small sizes stay crisp instead of being scaled down from 256.
  const SIZES = [256, 128, 64, 48, 32, 16];
  const pngs = [];
  for (const size of SIZES) {
    pngs.push(await sharp(iconPng).resize(size, size).png().toBuffer());
  }

  const entries = pngs.length;
  const head = Buffer.alloc(6);
  head.writeUInt16LE(0, 0); // reserved
  head.writeUInt16LE(1, 2); // type: icon
  head.writeUInt16LE(entries, 4); // image count
  const dir = Buffer.alloc(16 * entries);
  let offset = 6 + 16 * entries;
  for (let i = 0; i < entries; i++) {
    const size = SIZES[i];
    const e = i * 16;
    dir[e] = size === 256 ? 0 : size; // 0 means 256
    dir[e + 1] = size === 256 ? 0 : size;
    dir[e + 4] = 1; // planes
    dir[e + 6] = 32; // bits per pixel
    dir.writeUInt32LE(pngs[i].length, e + 8);
    dir.writeUInt32LE(offset, e + 12);
    offset += pngs[i].length;
  }
  fs.writeFileSync(path.join(OUT, 'icon.ico'), Buffer.concat([head, dir, ...pngs]));

  // The NSIS installer sidebar: 164x314, the size MUI2 expects. The artwork sits on a
  // dark gradient between the two brand colours.
  const sidePng = await sharp({
    create: { width: 164, height: 314, channels: 4, background: '#0d0b1c' },
  })
    .composite([
      { input: await sharp(iconPng).resize(120, 120).png().toBuffer(), left: 22, top: 62 },
    ])
    .png()
    .toBuffer();

  // BMP rows run bottom-up in BGRA; the sidebar is opaque.
  const { data, info } = await sharp(sidePng).raw().toBuffer({ resolveWithObject: true });
  const w = info.width;
  const h = info.height;
  const rowSize = w * 4;
  const bmp = Buffer.alloc(54 + rowSize * h);
  bmp.write('BM', 0, 'ascii');
  bmp.writeUInt32LE(54 + rowSize * h, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(w, 18);
  bmp.writeInt32LE(h, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(32, 28);
  bmp.writeUInt32LE(rowSize * h, 34);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = ((h - 1 - y) * w + x) * 4;
      const d = 54 + y * rowSize + x * 4;
      bmp[d] = data[s + 2];
      bmp[d + 1] = data[s + 1];
      bmp[d + 2] = data[s];
      bmp[d + 3] = 255;
    }
  }
  fs.writeFileSync(path.join(OUT, 'installerSidebar.bmp'), bmp);
  fs.writeFileSync(path.join(OUT, 'uninstallerSidebar.bmp'), bmp);
  console.log('Wrote build/icon.png, build/icon.ico and the installer sidebars');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
