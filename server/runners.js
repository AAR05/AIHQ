/**
 * Runners turn one prompt into a live stream of events for one target.
 * Every runner is an async generator yielding:
 *   { type: 'delta', text }  -> answer text
 *   { type: 'trace', text }  -> what the agent is doing (stderr, reasoning)
 *   { type: 'usage', usage } -> optional token counts
 */
import { spawn, execFile } from 'node:child_process';
import { resolveCommandPath } from './discovery.js';

const IS_WIN = process.platform === 'win32';
const decoder = new TextDecoder();

function trim(text, max = 600) {
  const value = String(text || '').trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function joinUrl(baseUrl, suffix) {
  return `${String(baseUrl).replace(/\/+$/, '')}${suffix}`;
}

async function readError(res) {
  const text = await res.text().catch(() => '');
  try {
    const json = JSON.parse(text);
    const message =
      json?.error?.message || json?.message || json?.error || json?.detail || text;
    return trim(typeof message === 'string' ? message : JSON.stringify(message));
  } catch {
    return trim(text) || `HTTP ${res.status}`;
  }
}

function friendlyFetchError(error) {
  if (error?.name === 'AbortError' || error?.name === 'TimeoutError') return 'Request aborted';
  const code = error?.cause?.code || error?.code || '';
  if (code === 'ECONNREFUSED') return 'Cannot reach the endpoint — connection refused. Is the server running?';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'Cannot resolve the endpoint hostname.';
  if (/CERT|TLS|SSL/i.test(code)) return 'TLS/certificate error talking to the endpoint.';
  return error?.message || 'Network error';
}

export async function* runOpenAI({ baseUrl, apiKey, model, messages, signal }) {
  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  let res;
  try {
    res = await fetch(joinUrl(baseUrl, '/chat/completions'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ model, messages, stream: true }),
      signal,
    });
  } catch (error) {
    throw new Error(friendlyFetchError(error));
  }

  if (!res.ok) throw new Error(await readError(res));
  if (!res.body) throw new Error('The endpoint returned an empty response.');

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('event-stream')) {
    // Some gateways answer with plain JSON even when stream is requested.
    const json = await res.json().catch(() => null);
    const text = json?.choices?.[0]?.message?.content;
    if (typeof text === 'string' && text) yield { type: 'delta', text };
    if (json?.usage) yield { type: 'usage', usage: json.usage };
    return;
  }

  let buffer = '';
  let usage = null;
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      let json;
      try {
        json = JSON.parse(data);
      } catch {
        continue;
      }
      if (json.usage) usage = json.usage;
      const delta = json?.choices?.[0]?.delta;
      if (!delta) continue;
      if (typeof delta.content === 'string' && delta.content) {
        yield { type: 'delta', text: delta.content };
      } else if (Array.isArray(delta.content)) {
        for (const part of delta.content) {
          if (typeof part?.text === 'string' && part.text) yield { type: 'delta', text: part.text };
        }
      }
      const reasoning = delta.reasoning_content || delta.reasoning;
      if (typeof reasoning === 'string' && reasoning) yield { type: 'trace', text: reasoning };
    }
  }
  if (usage) yield { type: 'usage', usage };
}

export async function* runOllama({ baseUrl, model, messages, signal }) {
  const base = String(baseUrl).replace(/\/v1\/?$/, '').replace(/\/+$/, '');
  let res;
  try {
    res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, messages, stream: true }),
      signal,
    });
  } catch (error) {
    throw new Error(friendlyFetchError(error));
  }
  if (!res.ok) throw new Error(await readError(res));
  if (!res.body) throw new Error('The runtime returned an empty response.');

  let buffer = '';
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let json;
      try {
        json = JSON.parse(line);
      } catch {
        continue;
      }
      if (json.error) throw new Error(trim(json.error));
      const text = json?.message?.content;
      if (text) yield { type: 'delta', text };
      const thinking = json?.message?.thinking;
      if (thinking) yield { type: 'trace', text: thinking };
      if (json.done && (json.eval_count || json.prompt_eval_count)) {
        yield {
          type: 'usage',
          usage: { completion_tokens: json.eval_count, prompt_tokens: json.prompt_eval_count },
        };
      }
    }
  }
}

/** Windows command line quoting (cmd.exe + MSVCRT rules). */
function winQuote(value) {
  const text = String(value);
  if (!text) return '""';
  if (!/[\s"&|<>^()%!]/.test(text)) return text;
  return `"${text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

const ANSI = /\u001b\[[0-9;?]*[a-zA-Z]/g;

function stripAnsi(text) {
  return String(text).replace(ANSI, '');
}

/** Codex CLI `--json` emits one JSON object per line. */
function parseCodexLine(line) {
  let json;
  try {
    json = JSON.parse(line);
  } catch {
    return [];
  }
  const events = [];
  const item = json.item;
  switch (json.type) {
    case 'thread.started':
      events.push({ type: 'trace', text: `session ${json.thread_id || ''}\n` });
      break;
    case 'turn.started':
      events.push({ type: 'trace', text: 'thinking…\n' });
      break;
    case 'item.completed':
      if (!item) break;
      if (item.type === 'agent_message' && item.text) events.push({ type: 'delta', text: item.text });
      else if (item.type === 'reasoning' && item.text) events.push({ type: 'trace', text: `${item.text}\n` });
      else if (item.type === 'command_execution') {
        events.push({ type: 'trace', text: `$ ${item.command || 'command'}\n` });
      } else if (item.type === 'file_change') {
        const paths = (item.changes || []).map((change) => change.path).filter(Boolean);
        events.push({ type: 'trace', text: `edited ${paths.join(', ') || 'workspace'}\n` });
      } else if (item.type === 'error') {
        events.push({ type: 'trace', text: `${item.message || 'error'}\n` });
      }
      break;
    case 'turn.completed':
      if (json.usage) {
        events.push({
          type: 'usage',
          usage: {
            prompt_tokens: json.usage.input_tokens,
            completion_tokens: json.usage.output_tokens,
          },
        });
      }
      break;
    case 'turn.failed':
    case 'error':
      events.push({ type: 'trace', text: `${json.message || json.error?.message || 'run failed'}\n` });
      break;
    default:
      break;
  }
  return events;
}

function killTree(child) {
  if (!child || child.killed || child.exitCode !== null) return;
  try {
    if (IS_WIN && child.pid) {
      execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    } else {
      child.kill('SIGTERM');
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* already gone */
        }
      }, 1500).unref?.();
    }
  } catch {
    /* already gone */
  }
}

export async function* runCli({
  command,
  args = [],
  promptVia = 'stdin',
  format = 'text',
  prompt,
  cwd,
  signal,
  env,
}) {
  if (promptVia === 'arg' && prompt.length > 6000) {
    throw new Error(
      'This prompt is too long for a CLI that takes its prompt as an argument (~6000 character limit). Switch it to "prompt via stdin" in Connect agents.',
    );
  }

  const finalArgs =
    promptVia === 'arg'
      ? args.map((arg) => (arg.includes('{prompt}') ? arg.split('{prompt}').join(prompt) : arg))
      : args.filter((arg) => arg !== '{prompt}');

  const resolved = await resolveCommandPath(command);
  const needsShell = IS_WIN && (!resolved || !/\.exe$/i.test(resolved));

  let child;
  if (needsShell) {
    const line = [resolved || command, ...finalArgs].map(winQuote).join(' ');
    child = spawn(line, { shell: true, cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  } else {
    child = spawn(resolved || command, finalArgs, {
      cwd,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  }

  const queue = [];
  let notify = null;
  let finished = false;
  let exitCode = null;
  let spawnError = null;

  const wake = () => {
    if (notify) {
      const fn = notify;
      notify = null;
      fn();
    }
  };
  const push = (event) => {
    queue.push(event);
    wake();
  };

  let lineBuffer = '';
  const onStdout = (text) => {
    if (format !== 'codex') {
      const clean = stripAnsi(text);
      if (clean) push({ type: 'delta', text: clean });
      return;
    }
    lineBuffer += text;
    if (lineBuffer.length > 1_000_000) lineBuffer = lineBuffer.slice(-500_000);
    let newline;
    while ((newline = lineBuffer.indexOf('\n')) !== -1) {
      const line = lineBuffer.slice(0, newline).trim();
      lineBuffer = lineBuffer.slice(newline + 1);
      if (!line) continue;
      for (const event of parseCodexLine(line)) push(event);
    }
  };

  child.stdout.on('data', (chunk) => onStdout(decoder.decode(chunk)));
  child.stderr.on('data', (chunk) => {
    const clean = stripAnsi(decoder.decode(chunk));
    if (clean) push({ type: 'trace', text: clean });
  });
  child.stdin.on('error', () => {
    /* the process may exit before we finish writing */
  });
  child.on('error', (error) => {
    spawnError = error;
    finished = true;
    wake();
  });
  child.on('close', (code) => {
    exitCode = code;
    finished = true;
    wake();
  });

  if (signal) {
    if (signal.aborted) killTree(child);
    else signal.addEventListener('abort', () => killTree(child), { once: true });
  }

  if (promptVia === 'stdin') {
    try {
      child.stdin.write(prompt);
      child.stdin.end();
    } catch {
      /* process may have exited immediately */
    }
  } else {
    try {
      child.stdin.end();
    } catch {
      /* ignore */
    }
  }

  try {
    while (true) {
      while (queue.length) yield queue.shift();
      if (finished) break;
      await new Promise((resolve) => {
        notify = resolve;
      });
    }
    while (queue.length) yield queue.shift();
    if (format === 'codex' && lineBuffer.trim()) {
      for (const event of parseCodexLine(lineBuffer.trim())) yield event;
      lineBuffer = '';
    }
  } finally {
    killTree(child);
  }

  if (spawnError) {
    throw new Error(
      spawnError.code === 'ENOENT'
        ? `\`${command}\` was not found on PATH.`
        : trim(spawnError.message),
    );
  }
  if (exitCode && exitCode !== 0) {
    throw new Error(`${command} exited with code ${exitCode}`);
  }
}
