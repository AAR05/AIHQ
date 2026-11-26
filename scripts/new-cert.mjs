/**
 * Creates a local code-signing certificate so builds are actually signed.
 *
 * This is a self-signed certificate: the binaries carry a signature and a real
 * publisher name, but Windows SmartScreen keeps warning until the certificate
 * is issued by a recognised CA (or the build earns reputation). To sign with a
 * real certificate, buy an OV/EV code-signing cert and set CSC_LINK and
 * CSC_KEY_PASSWORD instead — the build picks those up automatically.
 *
 *   npm run cert:new
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

if (process.platform !== 'win32') {
  console.error('This helper creates a Windows certificate. On other platforms set CSC_LINK/CSC_KEY_PASSWORD.');
  process.exit(1);
}

const outDir = path.join(process.cwd(), 'build', 'signing');
fs.mkdirSync(outDir, { recursive: true });
const pfx = path.join(outDir, 'selfsigned.pfx');
const passwordFile = path.join(outDir, 'password.txt');

const password = crypto.randomBytes(18).toString('base64url');
const subject = process.argv[2] || 'CN=AIHQ, O=AIHQ, C=IN';

const script = `
$ErrorActionPreference = "Stop"
$existing = Get-ChildItem Cert:\\CurrentUser\\My | Where-Object { $_.Subject -eq "${subject}" } | Select-Object -First 1
if ($existing) { $cert = $existing } else {
  $cert = New-SelfSignedCertificate -Subject "${subject}" -Type CodeSigningCert -CertStoreLocation Cert:\\CurrentUser\\My -KeyExportPolicy Exportable -KeyLength 3072 -HashAlgorithm SHA256 -NotAfter (Get-Date).AddYears(5)
}
$sec = ConvertTo-SecureString -String "${password}" -Force -AsPlainText
Export-PfxCertificate -Cert $cert -FilePath "${pfx.replace(/\\/g, '\\\\')}" -Password $sec | Out-Null
Write-Output $cert.Thumbprint
`;

const result = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
  encoding: 'utf8',
});

if (result.status !== 0) {
  console.error(result.stderr || result.stdout || 'Could not create the certificate');
  process.exit(result.status || 1);
}

fs.writeFileSync(passwordFile, password);
console.log(`Certificate ${result.stdout.trim()} written to build/signing/`);
console.log('Both files are gitignored. Run `npm run dist` to build a signed installer.');
