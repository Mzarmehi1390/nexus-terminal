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
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#a855f7"/>
      <stop offset="0.55" stop-color="#6d6cf6"/>
      <stop offset="1" stop-color="#3882f6"/>
    </linearGradient>
    <filter id="soft" x="-40%" y="-40%" width="180%" height="180%">
      <feGaussianBlur stdDeviation="7"/>
    </filter>
    <filter id="soft2" x="-40%" y="-40%" width="180%" height="180%">
      <feGaussianBlur stdDeviation="3"/>
    </filter>
  </defs>

  <!-- the board -->
  <rect x="10" y="10" width="236" height="236" rx="52" fill="#0a0a15"/>
  <rect x="10" y="10" width="236" height="236" rx="52" fill="none" stroke="url(#g)" stroke-width="3.5" opacity="0.95"/>
  <rect x="10" y="10" width="236" height="236" rx="52" fill="none" stroke="url(#g)" stroke-width="9" opacity="0.28" filter="url(#soft2)"/>

  <!-- the ring -->
  <rect x="37" y="37" width="182" height="182" rx="42" fill="none" stroke="url(#g)" stroke-width="2.5" opacity="0.6" filter="url(#soft2)"/>

  <!-- the N: right bar first, the diagonal folds over it, the left bar last -->
  <g stroke-linecap="round" stroke-linejoin="round" fill="none">
    <g filter="url(#soft)" opacity="0.55">
      <path d="M180 68 V188" stroke="url(#g)" stroke-width="30"/>
      <path d="M106 76 L182 184" stroke="url(#g)" stroke-width="30"/>
      <path d="M104 68 V188" stroke="url(#g)" stroke-width="30"/>
    </g>
    <path d="M180 68 V188" stroke="url(#g)" stroke-width="30"/>
    <path d="M106 76 L182 184" stroke="url(#g)" stroke-width="30"/>
    <path d="M104 68 V188" stroke="url(#g)" stroke-width="30"/>
  </g>

  <!-- the terminal prompt -->
  <g stroke="#eef2ff" stroke-width="8" stroke-linecap="round" stroke-linejoin="round" fill="none" opacity="0.96">
    <path d="M100 146 L118 164 L100 182"/>
  </g>
  <rect x="128" y="176" width="28" height="8" rx="4" fill="#eef2ff" opacity="0.96"/>
</svg>`;

async function main() {
  fs.mkdirSync(OUT, { recursive: true });

  // The icon: the user's artwork when it exists, otherwise the vector drawing.
  let iconPng;
  if (fs.existsSync(SOURCE)) {
    iconPng = await sharp(SOURCE).resize(256, 256, { fit: 'cover' }).png().toBuffer();
    console.log('Using assets/icon.png as the app icon.');
  } else {
    iconPng = await sharp(Buffer.from(SVG)).resize(256, 256).png().toBuffer();
    console.log('Using the drawn icon. Put your artwork at assets/icon.png to replace it.');
  }
  fs.writeFileSync(path.join(OUT, 'icon.png'), iconPng);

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
  entry.writeUInt32LE(iconPng.length, 8);
  entry.writeUInt32LE(22, 12); // data starts after the header and the entry
  fs.writeFileSync(path.join(OUT, 'icon.ico'), Buffer.concat([head, entry, iconPng]));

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
