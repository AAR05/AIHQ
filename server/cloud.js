/**
 * Stateless hosted runtime (Vercel).
 *
 * The desktop build can talk to CLIs and local runtimes because it runs on your
 * machine. A hosted deployment cannot: it gets the web-safe subset — every
 * OpenAI-compatible platform, keyed from the environment or from a key the
 * browser keeps locally, streamed inside the single request that started it.
 *
 * No filesystem, no child processes, no shared memory between requests.
 */
import { CLOUD_PRESETS } from './providers.js';
import { runOpenAI } from './runners.js';

const MAX_TARGETS = 6;
const RUN_TIMEOUT_MS = Number(process.env.RUN_TIMEOUT_MS) || 4 * 60 * 1000;
const IDLE_TIMEOUT_MS = Number(process.env.IDLE_TIMEOUT_MS) || 90 * 1000;
const MODEL_TTL = 10 * 60 * 1000;
const MAX_HISTORY = 16;

/** integrationId -> { at, models, error } */
const modelCache = new Map();

export function integrationId(presetKey) {
  return `int_${String(presetKey).replace(/[^a-z0-9]/gi, '')}`;
}

function presetForId(id) {
  return CLOUD_PRESETS.find((preset) => integrationId(preset.key) === id) || null;
}

function keyFor(preset, supplied) {
  // The browser stores keys by preset key; accept the integration id too so
  // either shape works.
  const fromBrowser =
    supplied && typeof supplied === 'object'
      ? supplied[preset.key] || supplied[integrationId(preset.key)]
      : '';
  return String(fromBrowser || process.env[preset.env] || '').trim();
}

function cached(preset) {
  const hit = modelCache.get(integrationId(preset.key));
  return hit && Date.now() - hit.at < MODEL_TTL ? hit : null;
}

async function fetchModels(preset, key) {
  const res = await fetch(`${String(preset.baseUrl).replace(/\/+$/, '')}/models`, {
    headers: key ? { authorization: `Bearer ${key}` } : {},
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json().catch(() => null);
  const models = (json?.data || json?.models || [])
    .map((model) => model?.id || model?.name)
    .filter(Boolean);
  if (!models.length) throw new Error('No models returned');
  return models.slice(0, 400);
}

async function getModels(preset, key, { refresh = false } = {}) {
  const hit = cached(preset);
  if (!refresh && hit) {
    if (hit.error) throw new Error(hit.error);
    return hit.models;
  }
  try {
    const models = await fetchModels(preset, key);
    modelCache.set(integrationId(preset.key), { at: Date.now(), models, error: '' });
    return models;
  } catch (error) {
    const message =
      error?.name === 'TimeoutError'
        ? 'Timed out listing models'
        : error?.message || 'Could not list models';
    modelCache.set(integrationId(preset.key), {
      at: Date.now(),
      models: hit?.models || [],
      error: message,
    });
    throw new Error(message);
  }
}

function summarise(preset, supplied) {
  const key = keyFor(preset, supplied);
  const hit = cached(preset);
  return {
    id: integrationId(preset.key),
    preset: preset.key,
    name: preset.name,
    type: 'openai',
    category: 'cloud',
    baseUrl: preset.baseUrl,
    enabled: true,
    source: process.env[preset.env] ? 'env' : 'key',
    hasKey: Boolean(key),
    keyHint: key ? `••••${key.slice(-4)}` : '',
    online: Boolean(key) && !hit?.error,
    models: hit?.models || [],
    defaultModel: (hit?.models || [])[0] || '',
    statusError: hit?.error || '',
    note: preset.note || '',
    keyUrl: preset.keyUrl || '',
  };
}

export function stateBody({ supplied } = {}) {
  // Only platforms that have a key are "connected"; the catalog below offers
  // the rest, exactly like the desktop rail only lists detected agents.
  const integrations = CLOUD_PRESETS.map((preset) => summarise(preset, supplied)).filter(
    (integration) => integration.hasKey,
  );
  return {
    mode: 'cloud',
    integrations,
    sessions: [],
    ui: {},
    discovery: { scannedAt: Date.now(), local: {}, cli: {} },
    catalog: {
      local: [],
      cli: [],
      customCli: {},
      cloud: CLOUD_PRESETS.map((preset) => ({
        key: preset.key,
        name: preset.name,
        baseUrl: preset.baseUrl,
        env: preset.env,
        keyUrl: preset.keyUrl || '',
        note: preset.note || '',
        recommended: Boolean(preset.recommended),
        registered: Boolean(process.env[preset.env]),
        hasEnvKey: Boolean(process.env[preset.env]),
      })),
    },
    platform: 'cloud',
    limits: { maxTargets: MAX_TARGETS },
  };
}

/* ------------------------------------------------------------------ */
/* plumbing                                                            */
/* ------------------------------------------------------------------ */

function json(res, code, body) {
  const payload = JSON.stringify(body);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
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

/* ------------------------------------------------------------------ */
/* one send = one request = one stream                                 */
/* ------------------------------------------------------------------ */

async function runOne(job, prompt, history, write, controllers) {
  const { preset, id, key, integrationId: targetId } = job;
  const runId = `run_${Math.random().toString(36).slice(2, 10)}`;
  const controller = new AbortController();
  controllers.add(controller);
  const startedAt = Date.now();

  let idle = setTimeout(() => controller.abort('idle'), IDLE_TIMEOUT_MS);
  const touch = () => {
    clearTimeout(idle);
    idle = setTimeout(() => controller.abort('idle'), IDLE_TIMEOUT_MS);
  };
  const deadline = setTimeout(() => controller.abort('timeout'), RUN_TIMEOUT_MS);

  const messages = [
    ...history.slice(-MAX_HISTORY).map((message) => ({
      role: message.role === 'assistant' ? 'assistant' : 'user',
      content: String(message.text || ''),
    })),
    { role: 'user', content: prompt },
  ];

  try {
    const model = job.model || (await getModels(preset, key))[0];
    write('run:start', { runId, integrationId: targetId, model, startedAt });
    let text = '';
    let usage = null;
    for await (const event of runOpenAI({
      baseUrl: preset.baseUrl,
      apiKey: key,
      model,
      messages,
      signal: controller.signal,
    })) {
      touch();
      if (event.type === 'delta') {
        text += event.text;
        write('run:delta', { runId, integrationId: targetId, text: event.text });
      } else if (event.type === 'trace') {
        write('run:trace', { runId, integrationId: targetId, text: event.text });
      } else if (event.type === 'usage') {
        usage = event.usage;
      }
    }
    write('run:done', {
      runId,
      integrationId: targetId,
      text: text.trim(),
      durationMs: Date.now() - startedAt,
      usage,
      model,
    });
  } catch (error) {
    const aborted = controller.signal.aborted;
    const message = !aborted
      ? error.message || 'Run failed'
      : controller.signal.reason === 'timeout'
        ? `Timed out after ${Math.round(RUN_TIMEOUT_MS / 60_000)} min`
        : controller.signal.reason === 'idle'
          ? `No response for ${Math.round(IDLE_TIMEOUT_MS / 60_000)}s — stopped`
          : 'Stopped';
    write('run:error', {
      runId,
      integrationId: targetId,
      message,
      aborted: controller.signal.reason === 'client' || controller.signal.reason === 'stop',
    });
  } finally {
    clearTimeout(idle);
    clearTimeout(deadline);
    controllers.delete(controller);
  }
}

async function streamDispatch(req, res) {
  const body = await readJson(req);
  const prompt = String(body.prompt || '').trim();
  if (!prompt) return json(res, 400, { error: 'Prompt is empty' });
  if (prompt.length > 40_000) return json(res, 413, { error: 'Prompt is too long (40k characters max)' });

  const supplied = body.keys && typeof body.keys === 'object' ? body.keys : {};
  const requested = (Array.isArray(body.targets) ? body.targets : []).slice(0, MAX_TARGETS);
  if (!requested.length) return json(res, 400, { error: 'Select at least one target' });

  const history = body.history && typeof body.history === 'object' ? body.history : {};

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });

  let closed = false;
  const controllers = new Set();
  const write = (type, payload = {}) => {
    if (closed) return;
    const frame = `data: ${JSON.stringify({ type, ...payload })}\n\n`;
    try {
      res.write(frame);
    } catch {
      closed = true;
    }
  };
  const stop = () => {
    closed = true;
    for (const controller of controllers) controller.abort('client');
  };
  req.on('close', stop);
  req.on('error', stop);
  res.on('error', stop);

  write('hello', { at: Date.now(), mode: 'cloud' });

  const jobs = [];
  for (const target of requested) {
    const id = String(target?.integrationId || '');
    const preset = presetForId(id);
    if (!preset) {
      write('run:error', { integrationId: id, message: 'Unknown agent — reconnect it' });
      continue;
    }
    const key = keyFor(preset, supplied);
    if (!key) {
      write('run:error', {
        integrationId: id,
        message: `${preset.name} needs a key — add one under Connect agents`,
      });
      continue;
    }
    jobs.push({
      preset,
      id: preset.key,
      integrationId: id,
      key,
      model: String(target.model || '').trim(),
    });
  }

  await Promise.all(
    jobs.map((job) =>
      runOne(job, prompt, Array.isArray(history[job.integrationId]) ? history[job.integrationId] : [], write, controllers),
    ),
  );

  write('stream:end', { at: Date.now() });
  closed = true;
  try {
    res.end();
  } catch {
    /* client already gone */
  }
}

/* ------------------------------------------------------------------ */
/* routes                                                              */
/* ------------------------------------------------------------------ */

export async function handleCloud(req, res, url) {
  const method = req.method || 'GET';
  const pathname = url.pathname;

  if (pathname === '/api/health') return json(res, 200, { ok: true, mode: 'cloud' });

  if (pathname === '/api/state' && method === 'GET') return json(res, 200, stateBody());

  if (pathname === '/api/dispatch-stream' && method === 'POST') return streamDispatch(req, res);

  const modelsMatch = pathname.match(/^\/api\/models\/([\w-]+)$/);
  if (modelsMatch) {
    const preset = presetForId(modelsMatch[1]);
    if (!preset) return json(res, 404, { error: 'Unknown agent' });
    let suppliedKey = '';
    if (method === 'POST') {
      const body = await readJson(req).catch(() => ({}));
      suppliedKey = String(body.key || '');
    }
    const key = suppliedKey.trim() || keyFor(preset, null);
    if (!key) return json(res, 200, { ok: false, models: [], error: `${preset.name} needs a key` });
    const started = Date.now();
    try {
      const models = await getModels(preset, key, { refresh: true });
      return json(res, 200, { ok: true, models, ms: Date.now() - started, error: '' });
    } catch (error) {
      return json(res, 200, { ok: false, models: [], ms: Date.now() - started, error: error.message });
    }
  }

  if (pathname === '/api/rescan' && method === 'POST') {
    return json(res, 200, { mode: 'cloud', discovery: { scannedAt: Date.now(), local: {}, cli: {} } });
  }

  return json(res, 404, {
    error: 'The hosted build only runs cloud models. Install the desktop app for local CLIs and runtimes.',
  });
}
