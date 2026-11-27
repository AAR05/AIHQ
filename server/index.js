/**
 * AI Command Centre — local server.
 *
 * One prompt fans out to every selected agent at once:
 *  - CLI agents (Claude Code, Codex, ...) using the login they already have
 *  - local runtimes (LM Studio, Ollama, ...) which need no key at all
 *  - any OpenAI-compatible endpoint, connected once
 *
 * Binds to loopback only.
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import { createStore } from './config.js';
import { createSessions, compileCliPrompt } from './sessions.js';
import { runOpenAI, runOllama, runCli } from './runners.js';
import {
  findPreset,
  publicIntegration,
  LOCAL_PRESETS,
  CLOUD_PRESETS,
  CLI_PRESETS,
  CUSTOM_CLI_TEMPLATE,
} from './providers.js';
import {
  scanLocal,
  scanCli,
  listModels,
  detectEnvKeys,
  commandExists,
} from './discovery.js';

import { createLan } from './lan.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const HOST = '127.0.0.1';
const requestedPort = Number(process.env.PORT);
const PORT = Number.isInteger(requestedPort) && requestedPort > 0 ? requestedPort : 7717;
const MAX_RUNS = 10;
const RUN_TIMEOUT_MS = Number(process.env.RUN_TIMEOUT_MS) || 8 * 60 * 1000;
const IDLE_TIMEOUT_MS = Number(process.env.IDLE_TIMEOUT_MS) || 2 * 60 * 1000;

const DATA_DIR = process.env.CC_DATA_DIR ? path.resolve(process.env.CC_DATA_DIR) : path.join(ROOT, 'data');
const store = createStore(ROOT, DATA_DIR);
const sessions = createSessions(store);

/** iPhone / iPad companion — a paired listener on the local network. */
const LAN_PORT = Number(process.env.CC_LAN_PORT) || 8788;
const lan =
  process.env.CC_LAN === '0'
    ? null
    : createLan({ dataDir: store.dataDir, port: LAN_PORT, onRequest: lanRequest });

/** integrationId -> { online, checkedAt, error, models } */
const status = new Map();
/** presetKey -> { live, models, error } */
const discovery = { local: {}, cli: {}, scannedAt: 0 };
/** SSE subscribers */
const subscribers = new Set();
/** runId -> { controller, integrationId, sessionId, startedAt } */
const runs = new Map();

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function json(res, code, body) {
  const payload = JSON.stringify(body);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

function fail(res, code, message, { close = false } = {}) {
  const payload = JSON.stringify({ error: message });
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  };
  // A rejection sent before the request body is read must not leave a
  // keep-alive socket behind: pooled clients would reuse it and hang.
  if (close) headers.connection = 'close';
  res.writeHead(code, headers);
  res.end(payload);
}

async function readJson(req, limit = 2_000_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error('Request body too large');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    const error = new Error('Invalid JSON body');
    error.status = 400;
    throw error;
  }
}

function broadcast(type, payload = {}) {
  const frame = `data: ${JSON.stringify({ type, ...payload })}\n\n`;
  for (const res of subscribers) {
    try {
      res.write(frame);
    } catch {
      subscribers.delete(res);
    }
  }
}

/** True when an Origin header names the same host the request was sent to. */
function sameOrigin(origin, host) {
  try {
    return new URL(origin).host.toLowerCase() === host;
  } catch {
    return false;
  }
}

function setStatus(id, patch) {
  const current = status.get(id) || { online: false, checkedAt: 0, error: '', models: [] };
  status.set(id, { ...current, ...patch, checkedAt: Date.now() });
}

function effectiveKey(integration, envKeys) {
  if (integration.apiKey) return integration.apiKey;
  const preset = findPreset(integration.preset);
  if (preset?.env) {
    const hit = envKeys.find((e) => e.preset.key === preset.key);
    if (hit) return hit.apiKey;
  }
  return '';
}

function enrich(integration, envKeys) {
  const pub = publicIntegration(integration);
  const key = effectiveKey(integration, envKeys);
  const stat = status.get(integration.id);
  let online = stat ? stat.online : false;
  if (!stat) {
    if (integration.type === 'cli') online = true;
    else online = Boolean(key) || integration.category === 'local';
  }
  return {
    ...pub,
    hasKey: Boolean(key),
    keyHint: key ? `••••${String(key).slice(-4)}` : '',
    online,
    checkedAt: stat?.checkedAt || 0,
    statusError: stat?.error || '',
  };
}

function categoryOf(integration) {
  if (integration.type === 'cli') return 'cli';
  if (integration.category) return integration.category;
  const preset = findPreset(integration.preset);
  return preset?.category || (preset?.keyless ? 'local' : 'cloud');
}

/* ------------------------------------------------------------------ */
/* discovery + integration lifecycle                                   */
/* ------------------------------------------------------------------ */

async function rescan({ register = true } = {}) {
  const [local, cli, envKeys] = await Promise.all([
    scanLocal(),
    scanCli(),
    Promise.resolve(detectEnvKeys(ROOT)),
  ]);
  discovery.local = local;
  discovery.cli = cli;
  discovery.scannedAt = Date.now();

  const existing = store.listIntegrations();
  const byPreset = new Map(existing.map((i) => [i.preset, i]));

  if (register) {
    for (const preset of LOCAL_PRESETS) {
      const probe = local[preset.key];
      if (!probe?.live || byPreset.has(preset.key)) continue;
      const integration = {
        id: store.newId('int'),
        preset: preset.key,
        name: preset.name,
        type: preset.type,
        category: 'local',
        baseUrl: preset.baseUrl,
        apiKey: '',
        command: '',
        args: [],
        promptVia: 'arg',
        models: probe.models,
        defaultModel: probe.models[0] || '',
        enabled: true,
        source: 'auto',
        addedAt: Date.now(),
      };
      store.addIntegration(integration);
      byPreset.set(preset.key, integration);
      setStatus(integration.id, { online: true, models: probe.models });
    }

    for (const preset of CLI_PRESETS) {
      if (!cli[preset.key] || byPreset.has(preset.key)) continue;
      const integration = {
        id: store.newId('int'),
        preset: preset.key,
        name: preset.name,
        type: 'cli',
        category: 'cli',
        baseUrl: '',
        apiKey: '',
        command: preset.command,
        args: preset.args,
        format: preset.format || 'text',
        promptVia: preset.promptVia,
        models: ['agent default'],
        defaultModel: 'agent default',
        enabled: true,
        source: 'auto',
        addedAt: Date.now(),
      };
      store.addIntegration(integration);
      byPreset.set(preset.key, integration);
      setStatus(integration.id, { online: true });
    }

    for (const hit of envKeys) {
      if (byPreset.has(hit.preset.key)) {
        const existingOne = byPreset.get(hit.preset.key);
        if (!existingOne.apiKey) setStatus(existingOne.id, { online: true });
        continue;
      }
      const integration = {
        id: store.newId('int'),
        preset: hit.preset.key,
        name: hit.preset.name,
        type: 'openai',
        category: 'cloud',
        baseUrl: hit.preset.baseUrl,
        apiKey: '',
        command: '',
        args: [],
        promptVia: 'arg',
        models: [],
        defaultModel: '',
        enabled: true,
        source: hit.source,
        addedAt: Date.now(),
      };
      store.addIntegration(integration);
      byPreset.set(hit.preset.key, integration);
      setStatus(integration.id, { online: true });
    }
  }

  // refresh status for everything we know about
  for (const integration of store.listIntegrations()) {
    if (integration.type === 'cli') {
      setStatus(integration.id, { online: Boolean(cli[integration.preset]) });
      continue;
    }
    const probe = local[integration.preset];
    if (probe) {
      setStatus(integration.id, {
        online: probe.live,
        models: probe.live ? probe.models : status.get(integration.id)?.models || [],
        error: probe.live ? '' : probe.error || 'Not reachable',
      });
      if (probe.live && probe.models.length) {
        integration.models = probe.models;
        if (!integration.defaultModel) integration.defaultModel = probe.models[0];
      }
      continue;
    }
    setStatus(integration.id, {
      online: Boolean(effectiveKey(integration, envKeys)) || integration.category === 'local',
    });
  }
  store.save();
  return discovery;
}

async function refreshModels(integration) {
  const models = await listModels(integration);
  integration.models = models;
  if (!integration.defaultModel || !models.includes(integration.defaultModel)) {
    integration.defaultModel = models[0] || '';
  }
  setStatus(integration.id, { online: true, models, error: '' });
  store.save();
  return models;
}

/* ------------------------------------------------------------------ */
/* dispatch                                                            */
/* ------------------------------------------------------------------ */

function buildMessages(history, integration) {
  if (integration.type === 'cli') {
    return [{ role: 'user', content: compileCliPrompt(history) }];
  }
  return history;
}

async function executeRun({ runId, session, integration, model, history, controller }) {
  const startedAt = Date.now();
  const key = effectiveKey(integration, detectEnvKeys(ROOT));
  // Only network providers are judged by silence — a coding CLI can think for
  // minutes without printing anything, so it is governed by RUN_TIMEOUT only.
  const idleLimit = integration.type === 'cli' ? 0 : IDLE_TIMEOUT_MS;
  let idleTimer = idleLimit ? setTimeout(() => controller.abort('idle'), idleLimit) : null;
  const touch = () => {
    if (!idleLimit) return;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => controller.abort('idle'), idleLimit);
  };
  broadcast('run:start', {
    runId,
    sessionId: session.id,
    integrationId: integration.id,
    model,
    startedAt,
  });

  let text = '';
  let trace = '';
  let usage = null;

  try {
    const messages = buildMessages(history, integration);
    const iterator =
      integration.type === 'cli'
        ? runCli({
            command: integration.command,
            args: integration.args,
            format: integration.format || 'text',
            promptVia: integration.promptVia,
            prompt: messages[0]?.content || '',
            cwd: integration.workdir || ROOT,
            signal: controller.signal,
            env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1', TERM: 'dumb' },
          })
        : integration.type === 'ollama'
          ? runOllama({ baseUrl: integration.baseUrl, model, messages, signal: controller.signal })
          : runOpenAI({
              baseUrl: integration.baseUrl,
              apiKey: key,
              model,
              messages,
              signal: controller.signal,
            });

    for await (const event of iterator) {
      touch();
      if (event.type === 'delta') {
        text += event.text;
        broadcast('run:delta', { runId, text: event.text });
      } else if (event.type === 'trace') {
        trace = (trace + event.text).slice(-8000);
        broadcast('run:trace', { runId, text: event.text });
      } else if (event.type === 'usage') {
        usage = event.usage;
      }
    }

    setStatus(integration.id, { online: true, error: '' });
    sessions.addAssistant(session, integration.id, text.trim(), {
      model,
      durationMs: Date.now() - startedAt,
      usage,
    });
    trimSession(session);
    broadcast('run:done', {
      runId,
      sessionId: session.id,
      integrationId: integration.id,
      text: text.trim(),
      durationMs: Date.now() - startedAt,
      usage,
    });
  } catch (error) {
    const aborted = controller.signal.aborted;
    const reason = controller.signal.reason;
    const message = !aborted
      ? error.message || 'Run failed'
      : reason === 'timeout'
        ? `Timed out after ${Math.round(RUN_TIMEOUT_MS / 60_000)} min`
        : reason === 'idle'
          ? `No response for ${Math.round(IDLE_TIMEOUT_MS / 60_000)} min — stopped this run`
          : 'Stopped';
    if (!aborted && error.message && /HTTP (401|403)/.test(error.message)) {
      setStatus(integration.id, { error: 'Authentication failed — check the key' });
    }
    if (text.trim()) {
      sessions.addAssistant(session, integration.id, text.trim(), {
        model,
        durationMs: Date.now() - startedAt,
        error: message,
      });
    }
    broadcast('run:error', {
      runId,
      sessionId: session.id,
      integrationId: integration.id,
      message,
      trace: trace.slice(-1500),
      aborted: reason === 'stop',
    });
  } finally {
    clearTimeout(idleTimer);
    const entry = runs.get(runId);
    if (entry?.timer) clearTimeout(entry.timer);
    runs.delete(runId);
  }
}

function trimSession(session) {
  for (const [key, pane] of Object.entries(session.panes)) {
    if (pane.messages.length > 40) pane.messages = pane.messages.slice(-40);
    if (!pane.messages.length) delete session.panes[key];
  }
  store.save();
}

/* ------------------------------------------------------------------ */
/* routes                                                              */
/* ------------------------------------------------------------------ */

async function handle(req, res, url, ctx = {}) {
  const method = req.method || 'GET';
  const pathname = url.pathname;
  const isLan = Boolean(ctx.lan);

  const host = String(req.headers.host || '').toLowerCase();
  if (!host) {
    req.resume();
    return fail(res, 403, 'Missing host header', { close: true });
  }
  // The loopback listener answers only to this machine's own names; the phone
  // reaches the LAN listener by IP, so that one accepts whatever address it used.
  if (!isLan && !/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) {
    req.resume();
    return fail(res, 403, 'Invalid host header', { close: true });
  }

  if (method === 'POST' || method === 'PATCH' || method === 'DELETE') {
    const origin = req.headers.origin;
    const allowed = isLan
      ? !origin || sameOrigin(origin, host)
      : !origin || /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin);
    if (!allowed) {
      req.resume();
      return fail(res, 403, 'Cross-origin requests are not allowed', { close: true });
    }
  }

  /* streaming channel */
  if (pathname === '/api/stream' && method === 'GET') {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write(`data: ${JSON.stringify({ type: 'hello', at: Date.now() })}\n\n`);
    subscribers.add(res);
    const ping = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        /* ignore */
      }
    }, 20_000);
    const cleanup = () => {
      clearInterval(ping);
      subscribers.delete(res);
    };
    req.on('close', cleanup);
    req.on('error', cleanup);
    res.on('error', cleanup);
    return;
  }

  if (pathname === '/api/health') return json(res, 200, { ok: true, port: PORT });

  /* --- phone companion: code is readable from this machine only --- */
  if (pathname === '/api/lan') {
    if (isLan) return fail(res, 404, 'Not found');
    if (method !== 'GET') return fail(res, 405, 'Use GET');
    return json(
      res,
      200,
      lan ? lan.info() : { enabled: false, listening: false, port: 0, urls: [], code: '', display: '' },
    );
  }

  if (pathname === '/api/lan/rotate') {
    if (isLan) return fail(res, 404, 'Not found');
    if (method !== 'POST') return fail(res, 405, 'Use POST');
    if (!lan) return fail(res, 409, 'The phone companion is turned off');
    return json(res, 200, lan.rotate());
  }

  if (pathname === '/api/state' && method === 'GET') {
    const envKeys = detectEnvKeys(ROOT);
    const integrations = store.listIntegrations().map((i) => ({
      ...enrich(i, envKeys),
      category: categoryOf(i),
    }));
    const registered = new Set(store.listIntegrations().map((i) => i.preset));
    return json(res, 200, {
      integrations,
      sessions: sessions.list(),
      ui: store.state.ui,
      discovery: {
        scannedAt: discovery.scannedAt,
        local: discovery.local,
        cli: discovery.cli,
      },
      catalog: {
        local: LOCAL_PRESETS.map((p) => ({
          ...p,
          registered: registered.has(p.key),
          live: Boolean(discovery.local[p.key]?.live),
        })),
        cloud: CLOUD_PRESETS.map((p) => ({
          ...p,
          registered: registered.has(p.key),
          hasEnvKey: envKeys.some((e) => e.preset.key === p.key),
        })),
        cli: CLI_PRESETS.map((p) => ({
          ...p,
          registered: registered.has(p.key),
          installed: Boolean(discovery.cli[p.key]),
        })),
        customCli: CUSTOM_CLI_TEMPLATE,
      },
      lan: isLan
        ? { loopback: false }
        : lan
          ? { loopback: true, port: lan.port, urls: lan.urls() }
          : null,
      platform: process.platform,
    });
  }

  if (pathname === '/api/rescan' && method === 'POST') {
    await rescan();
    broadcast('discovery', { discovery: { local: discovery.local, cli: discovery.cli } });
    const envKeys = detectEnvKeys(ROOT);
    return json(res, 200, {
      discovery: { local: discovery.local, cli: discovery.cli, scannedAt: discovery.scannedAt },
      integrations: store.listIntegrations().map((i) => ({
        ...enrich(i, envKeys),
        category: categoryOf(i),
      })),
    });
  }

  /* --- integrations --- */
  if (pathname === '/api/integrations' && method === 'POST') {
    const body = await readJson(req);
    const envKeys = detectEnvKeys(ROOT);
    const preset = body.presetKey ? findPreset(body.presetKey) : null;

    let integration;
    if (preset) {
      if (store.listIntegrations().some((i) => i.preset === preset.key && i.type === preset.type)) {
        return fail(res, 409, `${preset.name} is already connected`);
      }
      const envHit = envKeys.find((e) => e.preset.key === preset.key);
      integration = {
        id: store.newId('int'),
        preset: preset.key,
        name: preset.name,
        type: preset.type,
        category: preset.category,
        baseUrl: preset.baseUrl || '',
        apiKey: String(body.apiKey || '').trim(),
        command: preset.command || '',
        args: preset.args || [],
        format: preset.format || 'text',
        promptVia: preset.promptVia || 'arg',
        models: preset.type === 'cli' ? ['agent default'] : [],
        defaultModel: preset.type === 'cli' ? 'agent default' : '',
        enabled: true,
        source: envHit && !body.apiKey ? envHit.source : 'preset',
        addedAt: Date.now(),
      };
    } else {
      const type = body.type === 'cli' || body.type === 'ollama' ? body.type : 'openai';
      const name = String(body.name || '').trim();
      if (!name) return fail(res, 400, 'Name is required');
      if (type !== 'cli') {
        const baseUrl = String(body.baseUrl || '').trim().replace(/\/+$/, '');
        if (!/^https?:\/\//.test(baseUrl)) return fail(res, 400, 'Base URL must start with http(s)://');
        integration = {
          id: store.newId('int'),
          preset: 'custom',
          name,
          type,
          category: /^https?:\/\/(127\.0\.0\.1|localhost)/.test(baseUrl) ? 'local' : 'cloud',
          baseUrl,
          apiKey: String(body.apiKey || '').trim(),
          command: '',
          args: [],
          promptVia: 'arg',
          models: [],
          defaultModel: '',
          enabled: true,
          source: 'manual',
          addedAt: Date.now(),
        };
      } else {
        const command = String(body.command || '').trim();
        if (!command) return fail(res, 400, 'Command is required');
        integration = {
          id: store.newId('int'),
          preset: 'custom-cli',
          name,
          type: 'cli',
          category: 'cli',
          baseUrl: '',
          apiKey: '',
          command,
          args: Array.isArray(body.args) ? body.args.map(String) : ['-p', '{prompt}'],
          format: ['text', 'codex'].includes(body.format) ? body.format : 'text',
          promptVia: body.promptVia === 'stdin' ? 'stdin' : 'arg',
          models: ['agent default'],
          defaultModel: 'agent default',
          enabled: true,
          source: 'manual',
          addedAt: Date.now(),
        };
      }
    }

    store.addIntegration(integration);

    if (integration.type === 'cli') {
      const installed = await commandExists(integration.command);
      setStatus(integration.id, {
        online: installed,
        error: installed ? '' : `\`${integration.command}\` not found on PATH`,
      });
    } else {
      try {
        await refreshModels(integration);
      } catch (error) {
        setStatus(integration.id, { online: false, error: error.message });
      }
    }

    return json(res, 201, {
      integration: { ...enrich(integration, envKeys), category: categoryOf(integration) },
    });
  }

  const integrationMatch = pathname.match(/^\/api\/integrations\/([\w-]+)(?:\/(test|models|probe))?$/);
  if (integrationMatch) {
    const integration = store.getIntegration(integrationMatch[1]);
    if (!integration) return fail(res, 404, 'Integration not found');
    const envKeys = detectEnvKeys(ROOT);
    const action = integrationMatch[2];

    if (method === 'PATCH' && !action) {
      const body = await readJson(req);
      const allowed = ['name', 'baseUrl', 'defaultModel', 'enabled', 'command', 'promptVia', 'workdir'];
      for (const field of allowed) {
        if (body[field] === undefined) continue;
        if (field === 'enabled') integration.enabled = Boolean(body.enabled);
        else if (field === 'promptVia') integration.promptVia = body.promptVia === 'stdin' ? 'stdin' : 'arg';
        else if (field === 'baseUrl') {
          const baseUrl = String(body.baseUrl || '').trim().replace(/\/+$/, '');
          if (!/^https?:\/\//.test(baseUrl)) return fail(res, 400, 'Base URL must start with http(s)://');
          integration.baseUrl = baseUrl;
        } else integration[field] = String(body[field] ?? '');
      }
      if (Array.isArray(body.args)) integration.args = body.args.map(String);
      if (typeof body.apiKey === 'string') {
        integration.apiKey = body.apiKey.trim();
        if (integration.apiKey) setStatus(integration.id, { online: true, error: '' });
      }
      if (integration.type !== 'cli' && body.refresh !== false) {
        try {
          await refreshModels(integration);
        } catch (error) {
          setStatus(integration.id, { online: false, error: error.message });
        }
      }
      store.save();
      return json(res, 200, {
        integration: { ...enrich(integration, envKeys), category: categoryOf(integration) },
      });
    }

    if (method === 'DELETE' && !action) {
      for (const run of runs.values()) {
        if (run.integrationId === integration.id) run.controller.abort('stop');
      }
      store.removeIntegration(integration.id);
      status.delete(integration.id);
      return json(res, 200, { ok: true });
    }

    if (action === 'test' || action === 'models') {
      const started = Date.now();
      if (integration.type === 'cli') {
        const installed = await commandExists(integration.command);
        setStatus(integration.id, {
          online: installed,
          error: installed ? '' : `\`${integration.command}\` not found on PATH`,
        });
        return json(res, 200, {
          ok: installed,
          models: ['agent default'],
          ms: Date.now() - started,
          error: installed ? '' : `\`${integration.command}\` not found on PATH`,
        });
      }
      try {
        const models = await refreshModels(integration);
        return json(res, 200, { ok: true, models, ms: Date.now() - started, error: '' });
      } catch (error) {
        setStatus(integration.id, { online: false, error: error.message });
        return json(res, 200, { ok: false, models: [], ms: Date.now() - started, error: error.message });
      }
    }

    if (method === 'PUT' && action === 'probe') {
      return fail(res, 405, 'Use POST');
    }
  }

  /* --- sessions --- */
  if (pathname === '/api/sessions' && method === 'POST') {
    const body = await readJson(req);
    const session = sessions.ensure(null);
    if (body.title) session.title = String(body.title).slice(0, 80);
    store.save();
    return json(res, 201, { session });
  }

  if (pathname === '/api/sessions' && method === 'GET') {
    return json(res, 200, { sessions: sessions.list() });
  }

  const sessionMatch = pathname.match(/^\/api\/sessions\/([\w-]+)$/);
  if (sessionMatch) {
    const session = sessions.get(sessionMatch[1]);
    if (!session) return fail(res, 404, 'Session not found');
    if (method === 'GET') return json(res, 200, { session });
    if (method === 'DELETE') {
      store.removeSession(session.id);
      return json(res, 200, { ok: true });
    }
  }

  /* --- dispatch --- */
  if (pathname === '/api/dispatch' && method === 'POST') {
    const body = await readJson(req);
    const prompt = String(body.prompt || '').trim();
    if (!prompt) return fail(res, 400, 'Prompt is empty');
    const targets = Array.isArray(body.targets) ? body.targets : [];
    if (!targets.length) return fail(res, 400, 'Select at least one target');

    const session = sessions.ensure(body.sessionId);
    const started = [];

    const seen = new Set();
    for (const target of targets) {
      const integrationId = String(target?.integrationId || '');
      if (!integrationId || seen.has(integrationId)) continue;
      seen.add(integrationId);

      const integration = store.getIntegration(integrationId);
      if (!integration || integration.enabled === false) {
        broadcast('run:error', {
          sessionId: session.id,
          integrationId,
          message: 'This agent is no longer connected. Reconnect it and try again.',
        });
        continue;
      }
      if (runs.size >= MAX_RUNS) {
        broadcast('run:error', {
          sessionId: session.id,
          integrationId,
          message: `Busy: ${MAX_RUNS} agents are already running. Stop one and resend.`,
        });
        continue;
      }

      const model = String(target.model || integration.defaultModel || integration.models?.[0] || '').trim();
      sessions.addUser(session, integration.id, prompt);
      const pane = sessions.pane(session, integration.id, model);
      broadcast('pane:user', {
        sessionId: session.id,
        integrationId: integration.id,
        model,
        text: prompt,
      });

      const history = pane.messages
        .filter((m) => m.text)
        .slice(-16)
        .map((m) => ({ role: m.role, content: m.text }));

      const runId = store.newId('run');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort('timeout'), RUN_TIMEOUT_MS);
      timer.unref?.();
      runs.set(runId, {
        controller,
        timer,
        integrationId: integration.id,
        sessionId: session.id,
        startedAt: Date.now(),
      });
      started.push({ runId, integrationId: integration.id, model });

      executeRun({ runId, session, integration, model, history, controller }).catch((error) => {
        broadcast('run:error', {
          runId,
          sessionId: session.id,
          integrationId: integration.id,
          message: error.message || 'Run failed',
        });
        runs.delete(runId);
      });
    }

    return json(res, 200, { sessionId: session.id, started });
  }

  if (pathname === '/api/runs/stop-all' && method === 'POST') {
    for (const [, run] of runs) run.controller.abort('stop');
    return json(res, 200, { stopped: runs.size });
  }

  const stopMatch = pathname.match(/^\/api\/runs\/([\w-]+)\/stop$/);
  if (stopMatch && method === 'POST') {
    const run = runs.get(stopMatch[1]);
    if (!run) return fail(res, 404, 'Run not found');
    run.controller.abort('stop');
    return json(res, 200, { ok: true });
  }

  if (pathname === '/api/ui' && method === 'PATCH') {
    const body = await readJson(req);
    return json(res, 200, { ui: store.setUi(body) });
  }

  return fail(res, 404, 'Not found');
}

/* ------------------------------------------------------------------ */
/* static files                                                        */
/* ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

/**
 * Requests that arrive over Wi-Fi from a paired phone: exactly the same routes,
 * flagged so that state never discloses the pairing code.
 */
async function lanRequest(req, res, url) {
  if (url.pathname.startsWith('/api/')) return handle(req, res, url, { lan: true });
  return serveStatic(req, res, url);
}

async function serveStatic(req, res, url) {
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  const filePath = path.join(PUBLIC_DIR, pathname);
  const relative = path.relative(PUBLIC_DIR, filePath);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return fail(res, 403, 'Forbidden');
  try {
    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) throw new Error('not a file');
    const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'content-type': type,
      'content-length': stat.size,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy':
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'",
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(filePath).pipe(res);
  } catch {
    fail(res, 404, 'Not found');
  }
}

/* ------------------------------------------------------------------ */
/* boot                                                                */
/* ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || `${HOST}:${PORT}`}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      await handle(req, res, url);
    } else {
      await serveStatic(req, res, url);
    }
  } catch (error) {
    if (!res.headersSent) {
      if (error.status) req.resume();
      fail(res, error.status || 500, error.message || 'Server error', {
        close: Boolean(error.status),
      });
    } else {
      res.end();
    }
  }
});

// Browsers and fetch pools reuse sockets: let the client close first so a
// request is never sent onto a socket the server is tearing down.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

server.on('clientError', (error, socket) => {
  try {
    socket.destroy();
  } catch {
    /* already gone */
  }
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`\n  Port ${PORT} is already in use. Try: PORT=7718 npm start\n`);
  } else {
    console.error(error);
  }
  process.exit(1);
});

server.listen(PORT, HOST, async () => {
  console.log(`\n  AI Command Centre → http://${HOST}:${PORT}\n`);
  await rescan().catch((error) => console.warn('Discovery failed:', error.message));
  const envKeys = detectEnvKeys(ROOT);
  const ready = store
    .listIntegrations()
    .filter((i) => i.enabled !== false)
    .map((i) => enrich(i, envKeys));
  console.log(
    `  ${ready.length} agent${ready.length === 1 ? '' : 's'} connected` +
      (ready.length ? `: ${ready.map((i) => i.name).join(', ')}` : ''),
  );
  console.log(`  Data: ${store.dataDir}\n`);

  if (lan) {
    lan
      .start()
      .then(() => {
        const urls = lan.urls();
        console.log(`  iPhone / iPad → ${urls[0] || `http://<this-computer>:${lan.port}`}`);
        console.log(`  Pairing code: ${lan.display()}  (File → Use on iPhone or iPad…)\n`);
      })
      .catch((error) => {
        const reason = error.code === 'EADDRINUSE' ? `port ${LAN_PORT} is already in use` : error.message;
        console.warn(`  Phone companion off: ${reason}\n`);
      });
  }

  // A window may already be open: tell it what was just discovered.
  broadcast('discovery', {
    discovery: { local: discovery.local, cli: discovery.cli, scannedAt: discovery.scannedAt },
  });

  // Keep local runtimes fresh so "start LM Studio" is picked up automatically.
  const timer = setInterval(async () => {
    try {
      const before = JSON.stringify(discovery.local);
      await rescan();
      if (JSON.stringify(discovery.local) !== before) {
        broadcast('discovery', {
          discovery: { local: discovery.local, cli: discovery.cli, scannedAt: discovery.scannedAt },
        });
      }
    } catch {
      /* keep the timer alive */
    }
  }, 20_000);
  timer.unref?.();
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    store.flush();
    lan?.stop();
    for (const [, run] of runs) run.controller.abort('stop');
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 800).unref?.();
  });
}
