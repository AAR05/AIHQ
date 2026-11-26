#!/usr/bin/env node
/**
 * Stress + fault-injection suite for the AI Command Centre.
 * Runs against a live server and a local mock provider, so it never spends
 * tokens on real agents.
 *
 *   node scripts/stress.mjs
 *   BASE_URL=http://127.0.0.1:7717 node scripts/stress.mjs
 */
import http from 'node:http';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:7717';
const MOCK_PORT = Number(process.env.MOCK_PORT || 8899);
const MOCK = `http://127.0.0.1:${MOCK_PORT}`;

let passed = 0;
const failures = [];

function ok(cond, message) {
  if (!cond) throw new Error(message || 'assertion failed');
}
function eq(actual, expected, label) {
  if (actual !== expected) throw new Error(`${label}: expected ${expected}, got ${actual}`);
}

async function test(name, fn) {
  const start = Date.now();
  try {
    await fn();
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name} \x1b[90m(${Date.now() - start}ms)\x1b[0m`);
  } catch (error) {
    failures.push({ name, message: error.message });
    console.log(`  \x1b[31m✗ ${name}\x1b[0m — ${error.message}`);
  }
}

async function req(path, { method = 'GET', body, rawBody, headers = {} } = {}) {
  const hasBody = body !== undefined || rawBody !== undefined;
  const res = await fetch(BASE + path, {
    method,
    headers: hasBody ? { 'content-type': 'application/json', ...headers } : headers,
    body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not json */
  }
  return { status: res.status, json, text, headers: res.headers };
}

/* ------------------------------------------------------------------ */
/* mock provider                                                       */
/* ------------------------------------------------------------------ */

function jsonReply(res, code, value) {
  const payload = JSON.stringify(value);
  res.writeHead(code, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) });
  res.end(payload);
}

function startMock() {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url || '/', 'http://mock');
    if (url.pathname === '/v1/models') {
      return jsonReply(response, 200, {
        data: ['mock-fast', 'mock-slow', 'mock-big', 'mock-json', 'mock-401', 'mock-xss'].map((id) => ({ id })),
      });
    }
    if (!url.pathname.endsWith('/chat/completions')) {
      return jsonReply(response, 404, { error: { message: 'not found' } });
    }

    let raw = '';
    request.on('data', (chunk) => {
      raw += chunk;
    });
    request.on('end', () => {
      let payload = {};
      try {
        payload = JSON.parse(raw);
      } catch {
        /* ignore */
      }
      const model = String(payload.model || '');
      if (model === 'mock-401') {
        return jsonReply(response, 401, { error: { message: 'invalid api key' } });
      }
      if (model === 'mock-json') {
        return jsonReply(response, 200, {
          choices: [{ message: { content: 'JSON-OK' } }],
          usage: { prompt_tokens: 3, completion_tokens: 2 },
        });
      }

      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      const send = (delta) =>
        response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: delta } }] })}\n\n`);
      const finish = () => {
        response.write('data: [DONE]\n\n');
        response.end();
      };

      if (model === 'mock-slow') {
        let i = 0;
        const timer = setInterval(() => {
          if (i < 40) {
            send(`chunk${i} `);
            i += 1;
          } else {
            clearInterval(timer);
            finish();
          }
        }, 120);
        response.on('close', () => clearInterval(timer));
        return;
      }
      if (model === 'mock-big') {
        const piece = 'lorem ipsum dolor sit amet consectetur adipiscing elit '.repeat(6);
        for (let i = 0; i < 120; i += 1) send(piece);
        finish();
        return;
      }
      if (model === 'mock-xss') {
        send('<img src=x onerror="window.__xss=1"> <b>bold</b> `code` **strong**\n\n```js\nconst a = 1;\n```');
        finish();
        return;
      }
      send('MOCK-OK');
      finish();
    });
  });
  return new Promise((resolve) => server.listen(MOCK_PORT, '127.0.0.1', () => resolve(server)));
}

/* ------------------------------------------------------------------ */
/* event stream helper                                                 */
/* ------------------------------------------------------------------ */

async function dispatchEvents(prompt, targets, { sessionId, timeout = 25_000, onDelta } = {}) {
  const controller = new AbortController();
  const stream = await fetch(`${BASE}/api/stream`, { signal: controller.signal });
  const reader = stream.body.getReader();
  const decoder = new TextDecoder();

  const response = await req('/api/dispatch', { method: 'POST', body: { prompt, targets, sessionId } });
  const started = response.json?.started || [];
  const ids = new Set(started.map((s) => s.runId));
  const events = [];
  let buffer = '';
  let stopped = false;
  const deadline = Date.now() + timeout;
  let finishedIds = new Set();

  try {
    while (Date.now() < deadline) {
      const remaining = deadline - Date.now();
      const chunk = await Promise.race([
        reader.read(),
        new Promise((resolve) => setTimeout(() => resolve({ timedOut: true }), Math.min(remaining, 1500))),
      ]);
      if (chunk.timedOut) {
        if (!ids.size) break;
        continue;
      }
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value);
      let index;
      while ((index = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const line = frame.split('\n').find((l) => l.startsWith('data: '));
        if (!line) continue;
        let event;
        try {
          event = JSON.parse(line.slice(6));
        } catch {
          continue;
        }
        events.push(event);
        if (event.type === 'run:done' || event.type === 'run:error') {
          if (!ids.size || ids.has(event.runId)) finishedIds.add(event.runId);
        }
        if (!stopped && onDelta && event.type === 'run:delta') {
          stopped = true;
          await onDelta(event, { started, events });
        }
      }
      if (ids.size && finishedIds.size >= ids.size) break;
    }
  } finally {
    controller.abort();
  }
  return { events, started, response, finished: finishedIds.size };
}

const textOf = (events, type) =>
  events.filter((e) => e.type === type).map((e) => e.text || e.message || '').join('');

/* ------------------------------------------------------------------ */
/* suite                                                               */
/* ------------------------------------------------------------------ */

async function main() {
  console.log(`\nStress testing ${BASE}\n`);
  const mock = await startMock();
  let mockId = null;

  try {
    await test('health endpoint responds', async () => {
      const res = await req('/api/health');
      eq(res.status, 200, 'status');
      ok(res.json.ok, 'ok flag');
    });

    await test('state has integrations + catalog', async () => {
      const res = await req('/api/state');
      eq(res.status, 200, 'status');
      ok(Array.isArray(res.json.integrations), 'integrations array');
      ok(Array.isArray(res.json.catalog.local), 'local catalog');
      ok(Array.isArray(res.json.catalog.cloud), 'cloud catalog');
      ok(res.json.integrations.every((i) => !('apiKey' in i)), 'keys never serialized');
    });

    await test('unknown API route is 404', async () => {
      const res = await req('/api/does-not-exist');
      eq(res.status, 404, 'status');
    });

    await test('path traversal is refused', async () => {
      const a = await req('/../server/config.js');
      const b = await req('/%2e%2e%2fserver%2fconfig.js');
      ok([403, 404].includes(a.status), `status ${a.status}`);
      ok([403, 404].includes(b.status), `encoded status ${b.status}`);
    });

    await test('index is served with security headers', async () => {
      const res = await req('/');
      eq(res.status, 200, 'status');
      ok(res.text.includes('<title>AI Command Centre</title>'), 'html body');
      eq(res.headers.get('x-content-type-options'), 'nosniff', 'nosniff');
      ok(res.headers.get('content-security-policy'), 'csp present');
    });

    await test('HEAD is answered without a body', async () => {
      const res = await fetch(`${BASE}/`, { method: 'HEAD' });
      eq(res.status, 200, 'status');
      eq(await res.text(), '', 'empty body');
    });

    await test('malformed JSON is a 400', async () => {
      const res = await req('/api/dispatch', { method: 'POST', rawBody: '{not json' });
      eq(res.status, 400, 'status');
      ok(/invalid json/i.test(res.json.error || ''), 'message');
    });

    await test('oversized body is refused cleanly', async () => {
      const big = JSON.stringify({ prompt: 'x'.repeat(3_000_000) });
      const res = await req('/api/dispatch', { method: 'POST', rawBody: big });
      ok([400, 413].includes(res.status), `status ${res.status}`);
    });

    await test('foreign Origin is blocked', async () => {
      const res = await req('/api/dispatch', {
        method: 'POST',
        body: { prompt: 'x', targets: [] },
        headers: { origin: 'https://evil.example' },
      });
      eq(res.status, 403, 'status');
    });

    await test('foreign Host header is blocked', async () => {
      const target = new URL(BASE);
      const status = await new Promise((resolve, reject) => {
        const request = http.request(
          { host: target.hostname, port: target.port, path: '/api/state', headers: { host: 'evil.example' } },
          (response) => {
            response.resume();
            resolve(response.statusCode);
          },
        );
        request.on('error', reject);
        request.end();
      });
      eq(status, 403, 'status');
    });

    await test('loopback Origin is allowed', async () => {
      const target = new URL(BASE);
      const { status, body } = await new Promise((resolve, reject) => {
        const payload = JSON.stringify({ prompt: '', targets: [] });
        const request = http.request(
          {
            host: target.hostname,
            port: target.port,
            path: '/api/dispatch',
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'content-length': Buffer.byteLength(payload),
              origin: BASE,
            },
          },
          (response) => {
            let text = '';
            response.on('data', (chunk) => {
              text += chunk;
            });
            response.on('end', () => resolve({ status: response.statusCode, body: text }));
          },
        );
        request.on('error', reject);
        request.end(payload);
      });
      eq(status, 400, `reaches validation (${body})`);
    });

    await test('empty prompt / no targets are rejected', async () => {
      const a = await req('/api/dispatch', { method: 'POST', body: { prompt: '', targets: [] } });
      const b = await req('/api/dispatch', { method: 'POST', body: { prompt: 'hi', targets: [] } });
      eq(a.status, 400, 'empty prompt');
      eq(b.status, 400, 'no targets');
    });

    await test('bad base URL is rejected', async () => {
      const res = await req('/api/integrations', {
        method: 'POST',
        body: { name: 'bad', baseUrl: 'ftp://nope' },
      });
      eq(res.status, 400, 'status');
    });

    await test('mock provider connects and lists models', async () => {
      const created = await req('/api/integrations', {
        method: 'POST',
        body: { name: 'Mock Lab', baseUrl: `${MOCK}/v1`, type: 'openai' },
      });
      eq(created.status, 201, 'status');
      mockId = created.json.integration.id;
      eq(created.json.integration.models.length, 6, 'model count');
      ok(created.json.integration.online, 'online');
    });

    await test('duplicate preset is rejected', async () => {
      const res = await req('/api/integrations', { method: 'POST', body: { presetKey: 'lmstudio' } });
      const second = await req('/api/integrations', { method: 'POST', body: { presetKey: 'lmstudio' } });
      ok([201, 409].includes(res.status), `first ${res.status}`);
      eq(second.status, 409, 'second status');
      if (res.status === 201) await req(`/api/integrations/${res.json.integration.id}`, { method: 'DELETE' });
    });

    await test('connection test reports failure for a dead endpoint', async () => {
      const created = await req('/api/integrations', {
        method: 'POST',
        body: { name: 'Dead', baseUrl: 'http://127.0.0.1:9/v1', type: 'openai' },
      });
      const id = created.json.integration.id;
      const tested = await req(`/api/integrations/${id}/test`, { method: 'POST' });
      eq(tested.status, 200, 'status');
      eq(tested.json.ok, false, 'ok is false');
      await req(`/api/integrations/${id}`, { method: 'DELETE' });
    });

    await test('streaming completion produces deltas + done', async () => {
      const { events, finished } = await dispatchEvents('hello', [
        { integrationId: mockId, model: 'mock-fast' },
      ]);
      eq(finished, 1, 'finished runs');
      ok(textOf(events, 'run:delta').includes('MOCK-OK'), 'delta text');
      const done = events.find((e) => e.type === 'run:done');
      eq(done?.text, 'MOCK-OK', 'final text');
    });

    await test('non-streaming JSON answer is parsed', async () => {
      const { events } = await dispatchEvents('hello', [{ integrationId: mockId, model: 'mock-json' }]);
      eq(events.find((e) => e.type === 'run:done')?.text, 'JSON-OK', 'text');
    });

    await test('401 surfaces as a readable error', async () => {
      const { events } = await dispatchEvents('hello', [{ integrationId: mockId, model: 'mock-401' }]);
      const error = events.find((e) => e.type === 'run:error');
      ok(error, 'error event');
      ok(/401|api key/i.test(error.message), `message: ${error.message}`);
    });

    await test('a running agent can be stopped mid-stream', async () => {
      const { events } = await dispatchEvents(
        'long one',
        [{ integrationId: mockId, model: 'mock-slow' }],
        {
          timeout: 12_000,
          onDelta: async (event, ctx) => {
            await req(`/api/runs/${ctx.started[0].runId}/stop`, { method: 'POST' });
          },
        },
      );
      const end = events.find((e) => e.type === 'run:error' || e.type === 'run:done');
      ok(end, 'run ended');
      ok(
        (end.type === 'run:error' && (end.aborted || /stop/i.test(end.message))) ||
          (end.type === 'run:done' && end.durationMs < 5000),
        `ended as ${end.type}/${end.message || ''}`,
      );
      eq(events.find((e) => e.type === 'run:error')?.aborted ?? true, true, 'marked aborted');
    });

    await test('large 100k response streams to completion', async () => {
      const { events } = await dispatchEvents(
        'big',
        [{ integrationId: mockId, model: 'mock-big' }],
        { timeout: 25_000 },
      );
      const done = events.find((e) => e.type === 'run:done');
      ok(done, 'completed');
      const streamed = textOf(events, 'run:delta');
      ok(done.text.length > 30_000, `length ${done.text?.length}`);
      ok(
        Math.abs(done.text.length - streamed.length) <= 2,
        `streamed ${streamed.length} vs final ${done.text.length}`,
      );
    });

    await test('unicode + emoji prompts survive', async () => {
      const { events } = await dispatchEvents('héllo 🌍 日本語 <script>alert(1)</script>', [
        { integrationId: mockId, model: 'mock-fast' },
      ]);
      ok(events.find((e) => e.type === 'run:done'), 'completed');
    });

    await test('duplicate targets are de-duplicated', async () => {
      const { started } = await dispatchEvents('dupe', [
        { integrationId: mockId, model: 'mock-fast' },
        { integrationId: mockId, model: 'mock-fast' },
      ]);
      eq(started.length, 1, 'started count');
    });

    await test('unknown integration ids do not wedge the UI', async () => {
      const { events } = await dispatchEvents('ghost', [{ integrationId: 'int_nope', model: 'x' }]);
      ok(events.some((e) => e.type === 'run:error'), 'error event emitted');
    });

    await test('concurrency cap holds under a burst', async () => {
      const targets = Array.from({ length: 12 }, () => ({ integrationId: mockId, model: 'mock-slow' }));
      const controller = new AbortController();
      const stream = await fetch(`${BASE}/api/stream`, { signal: controller.signal });
      const reader = stream.body.getReader();
      const decoder = new TextDecoder();
      const response = await req('/api/dispatch', { method: 'POST', body: { prompt: 'burst', targets } });
      eq(response.status, 200, 'dispatch status');
      ok(response.json.started.length <= 10, `started ${response.json.started.length}`);
      ok(response.json.started.length >= 1, 'at least one started');
      const health = await req('/api/health');
      eq(health.status, 200, 'server alive');
      controller.abort();
      await req('/api/runs/stop-all', { method: 'POST' });
      void reader;
      void decoder;
    });

    await test('server survives an SSE client disconnecting mid-run', async () => {
      const controller = new AbortController();
      const stream = await fetch(`${BASE}/api/stream`, { signal: controller.signal });
      const reader = stream.body.getReader();
      const response = await req('/api/dispatch', {
        method: 'POST',
        body: { prompt: 'drop', targets: [{ integrationId: mockId, model: 'mock-slow' }] },
      });
      eq(response.status, 200, 'dispatch');
      await reader.read();
      controller.abort();
      await new Promise((r) => setTimeout(r, 300));
      const health = await req('/api/health');
      eq(health.status, 200, 'alive after disconnect');
      await req('/api/runs/stop-all', { method: 'POST' });
    });

    await test('custom CLI with a missing binary fails gracefully', async () => {
      const created = await req('/api/integrations', {
        method: 'POST',
        body: { type: 'cli', name: 'Ghost CLI', command: 'definitely-not-a-real-cli-xyz', args: ['{prompt}'] },
      });
      eq(created.status, 201, 'created');
      const id = created.json.integration.id;
      const tested = await req(`/api/integrations/${id}/test`, { method: 'POST' });
      eq(tested.json.ok, false, 'reports missing');
      const { events } = await dispatchEvents('hi', [{ integrationId: id, model: 'agent default' }]);
      const error = events.find((e) => e.type === 'run:error');
      ok(error && /not found|exited|ENOENT/i.test(error.message), `message: ${error?.message}`);
      await req(`/api/integrations/${id}`, { method: 'DELETE' });
    });

    await test('oversized prompt to an arg-mode CLI is refused, not crashed', async () => {
      const created = await req('/api/integrations', {
        method: 'POST',
        body: {
          type: 'cli',
          name: 'Arg Mode',
          command: 'node',
          args: ['-e', 'process.stdout.write("{prompt}")'],
          promptVia: 'arg',
        },
      });
      const id = created.json.integration.id;
      const { events } = await dispatchEvents('y'.repeat(9000), [{ integrationId: id, model: 'agent default' }]);
      const error = events.find((e) => e.type === 'run:error');
      ok(error, 'error emitted');
      ok(/too long|argument/i.test(error.message), `message: ${error?.message}`);
      await req(`/api/integrations/${id}`, { method: 'DELETE' });
    });

    await test('parallel rescans do not corrupt state', async () => {
      const results = await Promise.all([1, 2, 3, 4].map(() => req('/api/rescan', { method: 'POST' })));
      ok(results.every((r) => r.status === 200), 'all 200');
      const health = await req('/api/health');
      eq(health.status, 200, 'alive');
    });

    await test('session history is capped and retrievable', async () => {
      for (let i = 0; i < 24; i += 1) {
        await req('/api/sessions', { method: 'POST', body: {} });
      }
      const list = await req('/api/sessions');
      ok(list.json.sessions.length <= 20, `sessions ${list.json.sessions.length}`);
      const first = list.json.sessions[0];
      const one = await req(`/api/sessions/${first.id}`);
      eq(one.status, 200, 'fetch session');
      ok(one.json.session.id === first.id, 'id matches');
    });

    await test('invalid patches are rejected without breaking the record', async () => {
      const bad = await req(`/api/integrations/${mockId}`, { method: 'PATCH', body: { baseUrl: 'javascript:1' } });
      eq(bad.status, 400, 'bad url');
      const good = await req(`/api/integrations/${mockId}`, { method: 'PATCH', body: { name: 'Mock Lab 2' } });
      eq(good.json.integration.name, 'Mock Lab 2', 'renamed');
    });

    await test('state file on disk is valid JSON', async () => {
      const { readFileSync } = await import('node:fs');
      const raw = readFileSync(new URL('../data/state.json', import.meta.url), 'utf8');
      const parsed = JSON.parse(raw);
      ok(Array.isArray(parsed.integrations), 'integrations persisted');
    });
  } finally {
    if (mockId) await req(`/api/integrations/${mockId}`, { method: 'DELETE' }).catch(() => {});
    if (failures.length) {
      for (const failure of failures) await req(`/api/integrations/${failure.id}`, { method: 'DELETE' }).catch(() => {});
    }
    await req('/api/runs/stop-all', { method: 'POST' }).catch(() => {});
    mock.close();
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    for (const failure of failures) console.log(`  - ${failure.name}: ${failure.message}`);
    process.exitCode = 1;
  }
  console.log();
  return failures.length === 0;
}

main().catch((error) => {
  console.error('Stress suite crashed:', error);
  process.exitCode = 1;
});
