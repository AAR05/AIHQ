/**
 * Zero-config discovery: finds local model servers that are already running
 * and agent CLIs that are already installed (and therefore already signed in).
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LOCAL_PRESETS, CLOUD_PRESETS, CLI_PRESETS } from './providers.js';

const IS_WIN = process.platform === 'win32';
const commandCache = new Map();

/** Places tools land that a GUI launch may not have on PATH. */
function extraBinDirs() {
  const home = os.homedir();
  if (IS_WIN) {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return [
      path.join(appData, 'npm'),
      path.join(home, '.local', 'bin'),
      path.join(localAppData, 'Programs'),
      path.join(localAppData, 'Microsoft', 'WindowsApps'),
      path.join(home, '.bun', 'bin'),
      path.join(localAppData, 'pnpm'),
    ];
  }
  return ['/usr/local/bin', '/opt/homebrew/bin', path.join(home, '.local', 'bin'), path.join(home, '.bun', 'bin')];
}

function which(command) {
  return new Promise((resolve) => {
    const finder = IS_WIN ? 'where' : 'which';
    execFile(finder, [command], { timeout: 4000, windowsHide: true }, (err, stdout) => {
      if (err) return resolve(null);
      const first = String(stdout).split(/\r?\n/).map((l) => l.trim()).find(Boolean);
      resolve(first || null);
    });
  });
}

/** Full path to a runnable binary, checking PATH and common install folders. */
export async function resolveCommandPath(command) {
  if (!command) return null;
  if (command.includes('/') || command.includes('\\')) {
    return fs.existsSync(command) ? command : null;
  }
  const found = await which(command);
  if (found) return found;
  const extensions = IS_WIN ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of extraBinDirs()) {
    for (const ext of extensions) {
      const candidate = path.join(dir, command + ext);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        /* keep looking */
      }
    }
  }
  return null;
}

export function commandExists(command, ttlMs = 60_000) {
  if (!command) return Promise.resolve(false);
  const cached = commandCache.get(command);
  if (cached && Date.now() - cached.at < ttlMs) return Promise.resolve(cached.value);

  return resolveCommandPath(command).then((found) => {
    const value = Boolean(found);
    commandCache.set(command, { value, at: Date.now() });
    return value;
  });
}

function withTimeout(ms) {
  return AbortSignal.timeout(ms);
}

export function normalizeModels(payload) {
  if (!payload) return [];
  if (Array.isArray(payload)) {
    return payload
      .map((m) => (typeof m === 'string' ? m : m?.id || m?.name || m?.model))
      .filter(Boolean);
  }
  const list = payload.data || payload.models || [];
  if (!Array.isArray(list)) return [];
  return list.map((m) => (typeof m === 'string' ? m : m?.id || m?.name || m?.model)).filter(Boolean);
}

export async function listModels(integration, timeoutMs = 8000) {
  if (integration.type === 'cli') {
    return integration.models?.length ? integration.models : ['agent default'];
  }
  const headers = {};
  if (integration.apiKey) headers.Authorization = `Bearer ${integration.apiKey}`;
  try {
    if (integration.type === 'ollama') {
      const base = integration.baseUrl.replace(/\/v1\/?$/, '');
      const res = await fetch(`${base}/api/tags`, { headers, signal: withTimeout(timeoutMs) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return normalizeModels(await res.json());
    }
    const base = integration.baseUrl.replace(/\/+$/, '');
    const res = await fetch(`${base}/models`, { headers, signal: withTimeout(timeoutMs) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return normalizeModels(await res.json());
  } catch (error) {
    throw new Error(error?.name === 'TimeoutError' ? 'Timed out' : error.message);
  }
}

/** Probe a local runtime. Never throws. */
export async function probeLocal(preset, timeoutMs = 1200) {
  try {
    const models = await listModels(
      { type: preset.type, baseUrl: preset.baseUrl, apiKey: '' },
      timeoutMs,
    );
    return { key: preset.key, live: true, models };
  } catch (error) {
    return { key: preset.key, live: false, models: [], error: error.message };
  }
}

/** Read KEY=value pairs from an optional .env in the project root. */
let dotenvCache = { root: '', at: 0, value: {} };

export function readDotEnv(root) {
  if (dotenvCache.root === root && Date.now() - dotenvCache.at < 3000) return dotenvCache.value;
  const file = path.join(root, '.env');
  const out = {};
  try {
    const raw = fs.readFileSync(file, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!match) continue;
      let value = match[2].trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (value && !value.startsWith('#')) out[match[1]] = value;
    }
  } catch {
    /* no .env is fine */
  }
  dotenvCache = { root, at: Date.now(), value: out };
  return out;
}

/** Which cloud keys are already present in the environment or .env? */
export function detectEnvKeys(root) {
  const dotenv = readDotEnv(root);
  const found = [];
  for (const preset of CLOUD_PRESETS) {
    const value = process.env[preset.env] || dotenv[preset.env];
    if (value) found.push({ preset, apiKey: value, source: process.env[preset.env] ? 'env' : '.env' });
  }
  return found;
}

export async function scanLocal({ timeoutMs = 1200 } = {}) {
  const results = await Promise.all(LOCAL_PRESETS.map((p) => probeLocal(p, timeoutMs)));
  const map = {};
  for (const r of results) map[r.key] = r;
  return map;
}

export async function scanCli() {
  const entries = await Promise.all(
    CLI_PRESETS.map(async (preset) => {
      const installed = await commandExists(preset.command);
      return [preset.key, installed];
    }),
  );
  return Object.fromEntries(entries);
}
