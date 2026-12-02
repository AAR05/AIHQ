#!/usr/bin/env node
/**
 * Generates the app icon (build/icon.png + build/icon.ico) with no
 * dependencies: raw RGBA -> PNG (zlib) -> ICO container.
 *
 *   node scripts/make-icon.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderSquare, toIco, toPng } from './icon-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'build');
// Windows ICO tops out at 256; macOS wants ≥512 for the .icns it derives.
const SIZES = [16, 24, 32, 48, 64, 128, 256];
const PNG_SIZE = 1024;

fs.mkdirSync(OUT_DIR, { recursive: true });
const images = SIZES.map((size) => ({ size, png: toPng(size, size, renderSquare(size)) }));
fs.writeFileSync(path.join(OUT_DIR, 'icon.ico'), toIco(images));
// The big one is the source electron-builder turns into .icns/.png for macOS
// and Linux; 2×2 samples are plenty at this size.
fs.writeFileSync(path.join(OUT_DIR, 'icon.png'), toPng(PNG_SIZE, PNG_SIZE, renderSquare(PNG_SIZE, 2)));

// Home-screen icons for the iPhone/iPad companion, served straight from public/.
const ICON_DIR = path.join(ROOT, 'public', 'icons');
fs.mkdirSync(ICON_DIR, { recursive: true });
const TOUCH_SIZES = [180, 192, 512];
for (const size of TOUCH_SIZES) {
  fs.writeFileSync(path.join(ICON_DIR, `icon-${size}.png`), toPng(size, size, renderSquare(size, 3)));
}

console.log(
  `icon.ico (${SIZES.length} sizes) + icon.png (${PNG_SIZE}px) + home-screen icons (${TOUCH_SIZES.join(', ')}) written`,
);
