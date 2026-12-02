#!/usr/bin/env node
/**
 * Generates the images the Windows Store package and listing need.
 *
 *   build/appx/  – the tile, logo and splash assets baked into the .appx
 *   store/assets/store-logo-300.png – the 1:1 logo uploaded to Partner Center
 *
 * Every file is drawn from the same vector mark as the app icon, so the Store
 * art never drifts from the icon. No image dependencies.
 *
 *   node scripts/make-store-assets.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderCanvas, toPng } from './icon-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APPX_DIR = path.join(ROOT, 'build', 'appx');
const STORE_DIR = path.join(ROOT, 'store', 'assets');

// The window background the app paints before React-style first paint.
const INK = [8, 10, 15];

/*
 * Microsoft's asset set. Transparent marks on a transparent ground for tiles
 * (Windows supplies the tile colour), a filled ground for the splash screen.
 */
const ASSETS = [
  { name: 'StoreLogo.png', width: 50, height: 50, scale: 1 },
  { name: 'Square44x44Logo.png', width: 44, height: 44, scale: 1 },
  { name: 'Square71x71Logo.png', width: 71, height: 71, scale: 1 },
  { name: 'Square150x150Logo.png', width: 150, height: 150, scale: 1 },
  { name: 'Square310x310Logo.png', width: 310, height: 310, scale: 1 },
  { name: 'Wide310x150Logo.png', width: 310, height: 150, scale: 0.68 },
  { name: 'LockScreenLogo.png', width: 24, height: 24, scale: 1 },
  { name: 'SplashScreen.png', width: 620, height: 300, scale: 0.5, background: INK },
  { name: 'BadgeLogo.png', width: 24, height: 24, scale: 1 },
];

fs.mkdirSync(APPX_DIR, { recursive: true });
for (const asset of ASSETS) {
  const pixels = renderCanvas(asset.width, asset.height, {
    scale: asset.scale,
    background: asset.background || null,
  });
  fs.writeFileSync(path.join(APPX_DIR, asset.name), toPng(asset.width, asset.height, pixels));
}

// Partner Center wants its own 300×300 listing logo, drawn on the app's ink so
// it reads on the Store's light and dark backgrounds.
fs.mkdirSync(STORE_DIR, { recursive: true });
const LOGO = 300;
fs.writeFileSync(
  path.join(STORE_DIR, 'store-logo-300.png'),
  toPng(LOGO, LOGO, renderCanvas(LOGO, LOGO, { scale: 0.72, background: INK })),
);

console.log(`wrote ${ASSETS.length} appx assets to build/appx and the 300px Store logo to store/assets`);
