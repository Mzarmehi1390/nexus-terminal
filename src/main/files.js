'use strict';

const fs = require('node:fs');

const MAX_BYTES = 2 * 1024 * 1024;

// Reads a text file for the built-in editor. Only plain text, and only up to 2 MB.
function readFile(p) {
  if (typeof p !== 'string' || !p.trim()) throw new Error('Invalid path');
  let stat;
  try {
    stat = fs.statSync(p);
  } catch {
    throw new Error('File not found');
  }
  if (!stat.isFile()) throw new Error('Not a file');
  if (stat.size > MAX_BYTES) throw new Error('File is larger than 2 MB');
  return { content: fs.readFileSync(p, 'utf8'), size: stat.size };
}

// Writes a text file the editor has open. Creates the file when it does not exist yet.
function writeFile(p, text) {
  if (typeof p !== 'string' || !p.trim()) throw new Error('Invalid path');
  if (typeof text !== 'string') throw new Error('Invalid content');
  fs.writeFileSync(p, text, 'utf8');
}

module.exports = { readFile, writeFile };