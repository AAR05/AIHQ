/**
 * iPhone / iPad companion.
 *
 * A second listener bound to the local network so a phone on the same Wi-Fi can
 * drive the agents running on this computer. Nothing is reachable without
 * pairing: the six-digit code is readable only from the desktop (loopback), and
 * a correct entry sets an HttpOnly cookie that is the HMAC of that code with a
 * secret kept in the data folder. Rotating the code therefore signs out every
 * paired phone at once.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';

const COOKIE = 'cc_lan';
const COOKIE_MAX_AGE = 60 * 60 * 24 * 30;
const MAX_TRIES = 10;
const TRY_WINDOW_MS = 60_000;
const MAX_BODY = 4096;

function newCode() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (char) => {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char];
  });
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res, status, body, headers = {}) {
  const payload = Buffer.from(body);
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': payload.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    ...headers,
  });
  res.end(payload);
}

/** Every non-loopback IPv4 address, real LAN first. */
function addresses() {
  const found = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const info of list || []) {
      const isV4 = info.family === 'IPv4' || info.family === 4;
      if (!isV4 || info.internal) continue;
      if (info.address.startsWith('169.254.')) continue;
      found.push({ name, address: info.address });
    }
  }
  const rank = (address) => {
    if (address.startsWith('192.168.')) return 0;
    if (address.startsWith('10.')) return 1;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(address)) return 2;
    return 3;
  };
  found.sort((a, b) => rank(a.address) - rank(b.address));
  return found;
}

export function createLan({ dataDir, port, onRequest }) {
  const statePath = path.join(dataDir, 'lan.json');
  const state = loadState();
  /** remoteAddress -> { count, resetAt } */
  const tries = new Map();
  let server = null;
  let livePort = port;
  let listening = false;

  function loadState() {
    try {
      const raw = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      const secret = typeof raw?.secret === 'string' && /^[a-f0-9]{64}$/.test(raw.secret) ? raw.secret : '';
      const code = typeof raw?.code === 'string' && /^\d{6}$/.test(raw.code) ? raw.code : '';
      if (secret && code) return { secret, code };
    } catch {
      /* first run, or unreadable: start fresh below */
    }
    const fresh = { secret: crypto.randomBytes(32).toString('hex'), code: newCode() };
    persist(fresh);
    return fresh;
  }

  function persist(next) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const tmp = `${statePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
      fs.renameSync(tmp, statePath);
    } catch {
      /* the pairing still works for this run */
    }
  }

  function token() {
    return crypto.createHmac('sha256', state.secret).update(state.code).digest('hex');
  }

  function cookieValue(req) {
    const header = String(req.headers.cookie || '');
    for (const part of header.split(';')) {
      const trimmed = part.trim();
      if (trimmed.startsWith(`${COOKIE}=`)) {
        try {
          return decodeURIComponent(trimmed.slice(COOKIE.length + 1));
        } catch {
          return '';
        }
      }
    }
    return '';
  }

  function paired(req) {
    const value = cookieValue(req);
    return Boolean(value) && safeEqual(value, token());
  }

  function clientIp(req) {
    return String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '') || 'unknown';
  }

  function blocked(ip) {
    const entry = tries.get(ip);
    if (!entry) return 0;
    if (Date.now() > entry.resetAt) {
      tries.delete(ip);
      return 0;
    }
    return entry.count >= MAX_TRIES ? Math.ceil((entry.resetAt - Date.now()) / 1000) : 0;
  }

  function noteFailure(ip) {
    const entry = tries.get(ip);
    if (!entry || Date.now() > entry.resetAt) tries.set(ip, { count: 1, resetAt: Date.now() + TRY_WINDOW_MS });
    else entry.count += 1;
    if (tries.size > 512) tries.clear();
  }

  function pairPage({ error = '', wait = 0 } = {}) {
    const problem = error
      ? `<p class="err" role="alert">${escapeHtml(error)}</p>`
      : '';
    const retry = wait
      ? `<p class="err" role="alert">Too many attempts. Try again in ${wait}s.</p>`
      : problem;
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<meta name="theme-color" content="#12151a" />
<meta name="robots" content="noindex" />
<title>Pair this device · AI Command Centre</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100dvh;
    display: grid;
    place-items: center;
    padding: max(24px, env(safe-area-inset-top)) 20px max(24px, env(safe-area-inset-bottom));
    background:
      radial-gradient(900px 480px at 18% -12%, rgba(224, 176, 114, 0.1), transparent 70%),
      radial-gradient(700px 380px at 92% 8%, rgba(96, 160, 175, 0.08), transparent 70%),
      #12151a;
    color: #cdd4e0;
    font: 16px/1.6 "Segoe UI Variable Text", "Segoe UI", -apple-system, system-ui, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .card {
    width: 100%;
    max-width: 380px;
    background: #191d24;
    border: 1px solid #2b323c;
    border-radius: 18px;
    padding: 26px 22px 20px;
    box-shadow: 0 26px 60px -32px #000;
  }
  .logo { width: 38px; height: 38px; border-radius: 12px; background: linear-gradient(135deg, #e0b072, #7fc4a4); position: relative; margin-bottom: 16px; }
  .logo::before, .logo::after { content: ""; position: absolute; background: #12151a; border-radius: 2px; }
  .logo::before { inset: 16px 8px; }
  .logo::after { inset: 8px 16px; }
  h1 { margin: 0 0 6px; font-size: 20px; letter-spacing: -0.2px; }
  p { margin: 0 0 18px; color: #9ba6b6; font-size: 14px; line-height: 1.55; }
  input {
    width: 100%;
    padding: 16px 12px;
    font: 600 28px/1 ui-monospace, "SF Mono", Menlo, monospace;
    letter-spacing: 0.26em;
    text-align: center;
    color: #f0c98f;
    background: #0f1218;
    border: 1px solid #3a434f;
    border-radius: 12px;
    outline: none;
    -webkit-appearance: none;
  }
  input:focus { border-color: rgba(224, 176, 114, 0.55); box-shadow: 0 0 0 3px rgba(224, 176, 114, 0.12); }
  button {
    width: 100%;
    margin-top: 12px;
    padding: 14px;
    border: 0;
    border-radius: 12px;
    background: linear-gradient(180deg, #f0c98f, #e0b072);
    color: #191308;
    font: 650 15px/1 inherit;
    cursor: pointer;
  }
  button:active { transform: translateY(1px); }
  .err { margin: 14px 0 0; color: #e0868f; font-size: 13.5px; }
  footer { margin-top: 18px; color: #838e9d; font-size: 12px; line-height: 1.5; }
</style>
</head>
<body>
  <main class="card">
    <div class="logo" aria-hidden="true"></div>
    <h1>Pair this device</h1>
    <p>Type the six-digit code shown in AI Command Centre on your computer.</p>
    <form method="post" action="/pair" autocomplete="off">
      <input
        name="code"
        inputmode="numeric"
        pattern="[0-9 ]*"
        maxlength="9"
        autocomplete="one-time-code"
        aria-label="Six-digit pairing code"
        placeholder="000 000"
        autofocus
        required
      />
      <button type="submit">Pair</button>
      ${retry}
    </form>
    <footer>Both devices need to be on the same Wi-Fi, and the computer must stay awake with Command Centre open.</footer>
  </main>
</body>
</html>`;
  }

  async function pairRoute(req, res, url) {
    const ip = clientIp(req);
    const wait = blocked(ip);

    if (req.method === 'GET' || req.method === 'HEAD') {
      if (paired(req)) {
        res.writeHead(303, { location: '/', 'cache-control': 'no-store' });
        return res.end();
      }
      return send(res, wait ? 429 : 200, pairPage({ wait }), {
        'content-security-policy':
          "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'self'",
        ...(wait ? { 'retry-after': String(wait) } : {}),
      });
    }

    if (req.method !== 'POST') {
      return send(res, 405, pairPage({ error: 'Use the form on this page.' }), { allow: 'GET, POST' });
    }

    if (wait) {
      return send(res, 429, pairPage({ wait }), { 'retry-after': String(wait) });
    }

    let body = '';
    try {
      body = await readBody(req);
    } catch {
      return send(res, 400, pairPage({ error: 'That request was too large.' }));
    }
    const typed = String(new URLSearchParams(body).get('code') || '').replace(/\D/g, '');

    if (!safeEqual(typed, state.code)) {
      noteFailure(ip);
      const left = blocked(ip);
      if (left) return send(res, 429, pairPage({ wait: left }), { 'retry-after': String(left) });
      return send(res, 401, pairPage({ error: 'That code did not match. Check the code on your computer.' }));
    }

    tries.delete(ip);
    res.writeHead(303, {
      location: '/',
      'cache-control': 'no-store',
      'set-cookie': `${COOKIE}=${token()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE}`,
    });
    res.end();
  }

  async function handle(req, res) {
    const url = new URL(req.url || '/', 'http://lan');
    const pathname = url.pathname;

    if (pathname === '/pair') return pairRoute(req, res, url);

    // The manifest and its icons carry no data and are read before the cookie
    // is always available (e.g. when iOS saves the home-screen icon).
    const openAsset =
      pathname === '/manifest.webmanifest' ||
      pathname === '/favicon.ico' ||
      pathname.startsWith('/icons/');
    if (!openAsset && !paired(req)) {
      if (req.method === 'GET' || req.method === 'HEAD') {
        res.writeHead(303, { location: '/pair', 'cache-control': 'no-store' });
        return res.end();
      }
      req.resume();
      const payload = Buffer.from(JSON.stringify({ error: 'Pair this device first' }));
      res.writeHead(401, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': payload.length,
        'cache-control': 'no-store',
        connection: 'close',
      });
      return res.end(payload);
    }

    return onRequest(req, res, url);
  }

  const httpServer = http.createServer((req, res) => {
    handle(req, res).catch(() => {
      try {
        if (!res.headersSent) send(res, 500, pairPage({ error: 'Something went wrong. Reopen the page.' }));
        else res.end();
      } catch {
        /* socket already gone */
      }
    });
  });

  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;
  httpServer.on('clientError', (_error, socket) => {
    try {
      socket.destroy();
    } catch {
      /* already closed */
    }
  });

  function start() {
    if (server) return Promise.resolve({ port: livePort });
    return new Promise((resolve, reject) => {
      const attempt = (candidate) => {
        httpServer.once('error', (error) => {
          if (error.code === 'EADDRINUSE' && candidate < port + 4) return attempt(candidate + 1);
          reject(error);
        });
        httpServer.listen(candidate, '0.0.0.0', () => {
          livePort = candidate;
          listening = true;
          server = httpServer;
          resolve({ port: livePort });
        });
      };
      attempt(port);
    });
  }

  function stop() {
    if (!server) return;
    server = null;
    listening = false;
    try {
      httpServer.close();
    } catch {
      /* already closed */
    }
  }

  return {
    start,
    stop,
    get port() {
      return livePort;
    },
    get listening() {
      return listening;
    },
    get code() {
      return state.code;
    },
    display() {
      return `${state.code.slice(0, 3)} ${state.code.slice(3)}`;
    },
    urls() {
      return addresses().map((entry) => `http://${entry.address}:${livePort}`);
    },
    info() {
      return {
        enabled: true,
        listening,
        port: livePort,
        urls: this.urls(),
        code: state.code,
        display: this.display(),
      };
    },
    rotate() {
      state.code = newCode();
      persist({ secret: state.secret, code: state.code });
      tries.clear();
      return this.info();
    },
  };
}
