/**
 * Microsoft Store package.
 *
 * Builds the app as an AppX (the package format the Store accepts) with the
 * Store tiles from build/appx, signed with the local certificate or the one in
 * CSC_LINK. Identity values come from package.json → build.appx and can be
 * overridden for the real submission, because the Store reserves the identity
 * name and publisher for your account:
 *
 *   APPX_IDENTITY_NAME=1234ABCD.AICommandCentre \
 *   APPX_PUBLISHER="CN=8B1A...-...-..." \
 *   APPX_PUBLISHER_DISPLAY_NAME="AIHQ" \
 *   npm run dist:store
 *
 * Everything lands in release/, including the .appx you upload to Partner
 * Center. See store/README.md for the submission checklist.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const pfx = path.join(root, 'build', 'signing', 'selfsigned.pfx');
const passwordFile = path.join(root, 'build', 'signing', 'password.txt');
const env = { ...process.env };

const identityName = env.APPX_IDENTITY_NAME || 'AIHQ.CommandCentre';
// The publisher must equal the signing certificate's subject character for
// character (spaces and order included), or Windows rejects the package. The
// default in package.json matches the self-signed certificate from
// `npm run cert:new`; a Store upload uses Partner Center's publisher instead.
const publisher = env.APPX_PUBLISHER || null;
const publisherDisplayName = env.APPX_PUBLISHER_DISPLAY_NAME || 'AIHQ';

if (env.CSC_LINK) {
  console.log('[store] signing with the certificate from CSC_LINK');
} else if (fs.existsSync(pfx) && fs.existsSync(passwordFile)) {
  env.CSC_LINK = pfx;
  env.CSC_KEY_PASSWORD = fs.readFileSync(passwordFile, 'utf8').trim();
  console.log('[store] signing with build/signing/selfsigned.pfx');
} else {
  console.warn('[store] no certificate found — the package will be unsigned');
}

/*
 * electron-builder's bundled signtool predates AppX signing and fails with
 * "A required function is not present" on Windows 11. Prefer the copy that
 * ships with the installed Windows SDK, which signs both .exe and .appx.
 */
function sdkSigntool() {
  if (process.platform !== 'win32') return null;
  const kits = path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Windows Kits', '10', 'bin');
  try {
    const versions = fs
      .readdirSync(kits)
      .filter((entry) => /^10\./.test(entry))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .reverse();
    for (const version of versions) {
      for (const arch of ['x64', 'x86']) {
        const candidate = path.join(kits, version, arch, 'signtool.exe');
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  } catch {
    /* no Windows SDK installed */
  }
  return null;
}

if (!env.SIGNTOOL_PATH) {
  const signtool = sdkSigntool();
  if (signtool) {
    env.SIGNTOOL_PATH = signtool;
    console.log(`[store] signing with the Windows SDK signtool: ${signtool}`);
  } else {
    console.warn('[store] no Windows SDK signtool found — AppX signing may fail');
  }
}

console.log(`[store] identity ${identityName} · publisher ${publisher || 'CN=AIHQ, O=AIHQ, C=IN (local certificate)'}`);
if (identityName === 'AIHQ.CommandCentre') {
  console.log('[store] using the placeholder identity: fine for local testing,');
  console.log('[store] but a Store upload needs the values from Partner Center.');
}

// Tiles and logos are generated from the same mark as the app icon.
const assets = spawnSync(process.execPath, [path.join(root, 'scripts', 'make-store-assets.mjs')], {
  cwd: root,
  stdio: 'inherit',
});
if (assets.status !== 0) process.exit(assets.status ?? 1);

const cli = path.join(root, 'node_modules', 'electron-builder', 'cli.js');
if (!fs.existsSync(cli)) {
  console.error('[store] electron-builder is not installed — run npm install');
  process.exit(1);
}

const child = spawn(
  process.execPath,
  [
    cli,
    '--win',
    'appx',
    `-c.appx.identityName=${identityName}`,
    `-c.appx.applicationId=${identityName}`,
    ...(publisher ? [`-c.appx.publisher=${publisher}`] : []),
    `-c.appx.publisherDisplayName=${publisherDisplayName}`,
    ...process.argv.slice(2),
  ],
  { cwd: root, env, stdio: 'inherit' },
);
child.on('exit', (code) => process.exit(code ?? 1));
