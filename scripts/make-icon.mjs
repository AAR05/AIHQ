#!/usr/bin/env node
/**
 * Generates the app icon (build/icon.png + build/icon.ico) with no
 * dependencies: raw RGBA -> PNG (zlib) -> ICO container.
 *
 *   node scripts/make-icon.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'build');
// Windows ICO tops out at 256; macOS wants ≥512 for the .icns it derives.
const SIZES = [16, 24, 32, 48, 64, 128, 256];
const PNG_SIZE = 1024;
const SS = 4; // supersamples per axis

const INDIGO = [124, 140, 255];
const MINT = [78, 225, 176];
const MARK = [10, 13, 20];

function sdRoundRect(x, y, cx, cy, hw, hh, r) {
  const qx = Math.abs(x - cx) - hw + r;
  const qy = Math.abs(y - cy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function sample(x, y) {
  if (sdRoundRect(x, y, 0.5, 0.5, 0.5, 0.5, 0.235) > 0) return [0, 0, 0, 0];
  const t = Math.min(1, Math.max(0, (x * 0.35 + y * 0.65 - 0.05) / 0.9));
  const bg = [
    INDIGO[0] + (MINT[0] - INDIGO[0]) * t,
    INDIGO[1] + (MINT[1] - INDIGO[1]) * t,
    INDIGO[2] + (MINT[2] - INDIGO[2]) * t,
  ];
  const vertical = sdRoundRect(x, y, 0.5, 0.5, 0.078, 0.295, 0.078);
  const horizontal = sdRoundRect(x, y, 0.5, 0.5, 0.295, 0.078, 0.078);
  if (Math.min(vertical, horizontal) <= 0) return [...MARK, 1];
  return [bg[0], bg[1], bg[2], 1];
}

function render(size, samples = SS) {
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const px = (x + (sx + 0.5) / samples) / size;
          const py = (y + (sy + 0.5) / samples) / size;
          const [cr, cg, cb, ca] = sample(px, py);
          r += cr * ca;
          g += cg * ca;
          b += cb * ca;
          a += ca;
        }
      }
      const index = (y * size + x) * 4;
      if (a > 0) {
        pixels[index] = Math.round(r / a);
        pixels[index + 1] = Math.round(g / a);
        pixels[index + 2] = Math.round(b / a);
      }
      pixels[index + 3] = Math.round((a / (samples * samples)) * 255);
    }
  }
  return pixels;
}

/* --- minimal PNG encoder --- */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData), 0);
  return Buffer.concat([length, typeAndData, crc]);
}

function toPng(size, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function toIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // icon
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = 6 + images.length * 16;
  for (const { size, png } of images) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    entries.push(entry);
  }
  return Buffer.concat([header, ...entries, ...images.map((image) => image.png)]);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const images = SIZES.map((size) => ({ size, png: toPng(size, render(size)) }));
fs.writeFileSync(path.join(OUT_DIR, 'icon.ico'), toIco(images));
// The big one is the source electron-builder turns into .icns/.png for macOS
// and Linux; 2×2 samples are plenty at this size.
fs.writeFileSync(path.join(OUT_DIR, 'icon.png'), toPng(PNG_SIZE, render(PNG_SIZE, 2)));

// Home-screen icons for the iPhone/iPad companion, served straight from public/.
const ICON_DIR = path.join(ROOT, 'public', 'icons');
fs.mkdirSync(ICON_DIR, { recursive: true });
const TOUCH_SIZES = [180, 192, 512];
for (const size of TOUCH_SIZES) {
  fs.writeFileSync(path.join(ICON_DIR, `icon-${size}.png`), toPng(size, render(size, 3)));
}

console.log(
  `icon.ico (${SIZES.length} sizes) + icon.png (${PNG_SIZE}px) + home-screen icons (${TOUCH_SIZES.join(', ')}) written`,
);
