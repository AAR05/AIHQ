/**
 * Signed Windows build.
 *
 * Uses a certificate from the environment (CSC_LINK / CSC_KEY_PASSWORD) when
 * one is set, otherwise the local certificate in build/signing/. Both the app
 * executable and the installer are signed, so Windows shows a real publisher
 * instead of an unknown one.
 *
 *   npm run dist
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const pfx = path.join(root, 'build', 'signing', 'selfsigned.pfx');
const passwordFile = path.join(root, 'build', 'signing', 'password.txt');
const env = { ...process.env };

if (env.CSC_LINK) {
  console.log('[build] signing with the certificate from CSC_LINK');
} else if (fs.existsSync(pfx) && fs.existsSync(passwordFile)) {
  env.CSC_LINK = pfx;
  env.CSC_KEY_PASSWORD = fs.readFileSync(passwordFile, 'utf8').trim();
  console.log('[build] signing with build/signing/selfsigned.pfx');
} else {
  console.warn('[build] no certificate found — the installer will be unsigned');
  console.warn('[build] add one with: npm run cert:new');
}

const cli = path.join(root, 'node_modules', 'electron-builder', 'cli.js');
if (!fs.existsSync(cli)) {
  console.error('[build] electron-builder is not installed — run npm install');
  process.exit(1);
}

const child = spawn(process.execPath, [cli, '--win', ...process.argv.slice(2)], {
  cwd: root,
  env,
  stdio: 'inherit',
});
child.on('exit', (code) => process.exit(code ?? 1));
