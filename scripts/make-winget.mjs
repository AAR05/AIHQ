#!/usr/bin/env node
/**
 * Writes the winget manifests for the current version from the built installer.
 *
 *   npm run dist            # produce and sign release/AI-Command-Centre-Setup-<version>.exe
 *   node scripts/make-winget.mjs
 *
 * The output is a ready-to-copy folder for a microsoft/winget-pkgs pull request:
 *   winget/manifests/a/AAR05/AICommandCentre/<version>/
 *
 * Re-run it after every release; nothing else in the repo needs to change.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version;
const identifier = 'AAR05.AICommandCentre';
const installerName = `AI-Command-Centre-Setup-${version}.exe`;
const installerPath = path.join(ROOT, 'release', installerName);

if (!fs.existsSync(installerPath)) {
  console.error(`[winget] ${installerName} not found — run "npm run dist" first.`);
  process.exit(1);
}

const sha256 = crypto.createHash('sha256').update(fs.readFileSync(installerPath)).digest('hex').toUpperCase();
const downloadUrl = `https://github.com/AAR05/AIHQ/releases/download/v${version}/${installerName}`;
const today = new Date().toISOString().slice(0, 10);

const outDir = path.join(ROOT, 'winget', 'manifests', 'a', 'AAR05', 'AICommandCentre', version);
fs.mkdirSync(outDir, { recursive: true });

const versionManifest = `# Created by scripts/make-winget.mjs — do not edit by hand.
PackageIdentifier: ${identifier}
PackageVersion: ${version}
DefaultLocale: en-US
ManifestType: version
ManifestVersion: 1.6.0
`;

const localeManifest = `# Created by scripts/make-winget.mjs — do not edit by hand.
PackageIdentifier: ${identifier}
PackageVersion: ${version}
PackageLocale: en-US
Publisher: AIHQ
PublisherUrl: https://github.com/AAR05
PublisherSupportUrl: https://github.com/AAR05/AIHQ/issues
PrivacyUrl: https://github.com/AAR05/AIHQ/blob/main/PRIVACY.md
Author: Aaryan
PackageName: AI Command Centre
PackageUrl: https://github.com/AAR05/AIHQ
License: Proprietary
LicenseUrl: https://github.com/AAR05/AIHQ/blob/main/build/eula.txt
Copyright: Copyright © 2026 Aaryan. All rights reserved.
ShortDescription: One prompt, every AI agent — see Codex, Claude and any model answer side by side.
Description: AI Command Centre asks every AI tool you already have the same question and shows the answers side by side, in one window. Pick agents, type once, press Send, and watch each answer stream into its own tile. Agent CLIs (Claude Code, Codex, Gemini CLI and more), local runtimes (LM Studio, Ollama) and cloud platforms (OpenRouter, OpenAI, Anthropic, Google, Groq, …) all connect with no key juggling. Everything — prompts, history, keys — stays on your computer.
Moniker: ai-command-centre
Tags:
  - ai
  - chat
  - llm
  - productivity
  - developer-tools
ReleaseNotesUrl: https://github.com/AAR05/AIHQ/releases/tag/v${version}
ManifestType: defaultLocale
ManifestVersion: 1.6.0
`;

const installerManifest = `# Created by scripts/make-winget.mjs — do not edit by hand.
PackageIdentifier: ${identifier}
PackageVersion: ${version}
MinimumOSVersion: 10.0.19041.0
InstallerType: nullsoft
Scope: user
InstallModes:
  - interactive
  - silent
  - silentWithProgress
UpgradeBehavior: install
ReleaseDate: ${today}
Installers:
  - Architecture: x64
    InstallerUrl: ${downloadUrl}
    InstallerSha256: ${sha256}
    InstallerSwitches:
      Silent: /S
      SilentWithProgress: /S
    ProductCode: AI Command Centre
ManifestType: installer
ManifestVersion: 1.6.0
`;

fs.writeFileSync(path.join(outDir, `${identifier}.yaml`), versionManifest);
fs.writeFileSync(path.join(outDir, `${identifier}.locale.en-US.yaml`), localeManifest);
fs.writeFileSync(path.join(outDir, `${identifier}.installer.yaml`), installerManifest);

// Keep the current version discoverable at the top of the folder.
fs.writeFileSync(
  path.join(ROOT, 'winget', 'CURRENT'),
  `${version}\nManifests: winget/manifests/a/AAR05/AICommandCentre/${version}/\nInstaller: ${installerName}\nSHA256: ${sha256}\n`,
);

console.log(`[winget] ${identifier} ${version} written to ${path.relative(ROOT, outDir)}`);
console.log(`[winget] installer SHA256 ${sha256}`);
