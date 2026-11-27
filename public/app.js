/* AI Command Centre — client */

const $ = (sel, root = document) => root.querySelector(sel);

const state = {
  integrations: [],
  catalog: { local: [], cloud: [], cli: [], customCli: {} },
  discovery: { local: {}, cli: {} },
  selected: new Map(),
  session: null,
  ui: {},
  /** true when this page was served by the hosted build (no local agents) */
  cloud: false,
  /** { loopback, port, urls } here, { loopback: false } on a paired phone */
  lan: null,
};

/** integrationId -> pane view state */
const panes = new Map();
/** integrationId -> { root, body, meta, dot } */
const paneEls = new Map();
/** integrationId -> runId (only while streaming) */
const activeRuns = new Map();

const SEEN_KEY = 'cc.selection.v1';
const KEYS_KEY = 'cc.keys.v1';
const THEME_KEY = 'cc.theme.v1';
const RAIL_KEY = 'cc.rail.v1';
const LAYOUT_KEY = 'cc.layout.v1';
let sawHello = false;

/* ------------------------------------------------------------------ */
/* utils                                                               */
/* ------------------------------------------------------------------ */

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function mdToHtml(text) {
  if (!text) return '';
  const escaped = escapeHtml(text);
  const segments = escaped.split('```');
  let html = '';
  segments.forEach((segment, index) => {
    if (index % 2 === 1) {
      const body = segment.replace(/^[a-zA-Z0-9+#-]*\n/, '').replace(/\n$/, '');
      html += `<pre><code>${body}</code></pre>`;
      return;
    }
    html += inlineBlocks(segment);
  });
  return html;
}

function inlineBlocks(block) {
  if (!block.trim()) return '';
  const withInlines = block
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  return withInlines
    .split(/\n{2,}/)
    .map((chunk) => {
      const trimmed = chunk.trim();
      if (!trimmed) return '';
      if (/^[-*] /m.test(trimmed) && !/[^\n]\n[^-\n*]/.test(trimmed)) {
        const items = trimmed
          .split('\n')
          .filter((line) => /^[-*] /.test(line))
          .map((line) => `<li>${line.slice(2)}</li>`)
          .join('');
        return `<ul>${items}</ul>`;
      }
      return `<p>${trimmed.replace(/\n/g, '<br>')}</p>`;
    })
    .join('');
}

function toast(message, kind = '') {
  const node = document.createElement('div');
  node.className = `toast ${kind}`;
  node.textContent = message;
  $('#toasts').append(node);
  setTimeout(() => node.remove(), 4200);
}

function fmtDuration(ms) {
  if (!ms || ms < 0) return '';
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function fmtCount(text) {
  const n = text ? text.length : 0;
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

function integrationById(id) {
  return state.integrations.find((i) => i.id === id) || null;
}

/* ------------------------------------------------------------------ */
/* data                                                                */
/* ------------------------------------------------------------------ */

async function loadState({ keepSelection = true } = {}) {
  const data = await api('/api/state');
  state.cloud = data.mode === 'cloud';
  state.integrations = data.integrations;
  state.catalog = data.catalog;
  state.discovery = data.discovery;
  state.ui = data.ui || {};
  state.lan = data.lan || null;
  if (state.cloud) applyCloudKeys();

  const saved = readSavedSelection();
  const next = new Map();
  for (const integration of state.integrations) {
    if (integration.enabled === false) continue;
    if (keepSelection && state.selected.has(integration.id)) {
      next.set(integration.id, pickModel(integration, state.selected.get(integration.id)));
    } else if (saved.has(integration.id)) {
      next.set(integration.id, pickModel(integration, saved.get(integration.id)));
    }
  }

  // Nothing chosen yet: start with a single agent, not the whole board.
  if (!next.size) {
    const preferred =
      state.integrations.find((i) => i.enabled !== false && i.online) ||
      state.integrations.find((i) => i.enabled !== false);
    if (preferred) next.set(preferred.id, pickModel(preferred, preferred.defaultModel));
  }

  state.selected = next;
  saveSelection();
  return data;
}

function readSavedSelection() {
  try {
    const raw = JSON.parse(localStorage.getItem(SEEN_KEY) || '[]');
    return new Map(Array.isArray(raw) ? raw : []);
  } catch {
    return new Map();
  }
}

function saveSelection() {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify([...state.selected]));
  } catch {
    /* storage may be unavailable */
  }
}

/** Keys kept in this browser (hosted build only — never sent anywhere but the model API). */
function readKeys() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEYS_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function saveKey(presetKey, value) {
  const keys = readKeys();
  if (value) keys[presetKey] = value;
  else delete keys[presetKey];
  try {
    localStorage.setItem(KEYS_KEY, JSON.stringify(keys));
  } catch {
    /* storage may be unavailable */
  }
}

/** The hosted build has no server-side store: merge browser keys into the state. */
function applyCloudKeys() {
  const keys = readKeys();
  const registered = new Set();

  for (const integration of state.integrations) {
    const key = keys[integration.preset];
    if (!key) continue;
    integration.hasKey = true;
    integration.keyHint = `••••${key.slice(-4)}`;
    integration.online = true;
    integration.statusError = '';
    registered.add(integration.preset);
  }

  for (const preset of state.catalog.cloud || []) {
    if (!keys[preset.key]) continue;
    registered.add(preset.key);
    if (state.integrations.some((i) => i.preset === preset.key)) continue;
    state.integrations.push({
      id: `int_${preset.key.replace(/[^a-z0-9]/gi, '')}`,
      preset: preset.key,
      name: preset.name,
      type: 'openai',
      category: 'cloud',
      baseUrl: preset.baseUrl,
      hasKey: true,
      keyHint: `••••${keys[preset.key].slice(-4)}`,
      online: true,
      models: [],
      defaultModel: '',
      enabled: true,
      source: 'key',
      statusError: '',
    });
  }

  state.catalog.cloud = (state.catalog.cloud || []).map((preset) => ({
    ...preset,
    registered: preset.registered || registered.has(preset.key),
  }));
}

/** Ask the hosted runtime for model lists; keys come from this browser. */
async function refreshCloudModels() {
  if (!state.cloud) return;
  const keys = readKeys();
  await Promise.all(
    state.integrations
      .filter((integration) => integration.hasKey && !(integration.models || []).length)
      .map(async (integration) => {
        const data = await api(`/api/models/${integration.id}`, {
          method: 'POST',
          body: { key: keys[integration.preset] || '' },
        }).catch(() => null);
        if (!data) return;
        integration.models = data.models || [];
        if (!integration.defaultModel) integration.defaultModel = integration.models[0] || '';
        integration.statusError = data.ok ? '' : data.error || '';
      }),
  );
  renderRail();
  renderPanes();
  renderComposer();
}

function pickModel(integration, wanted) {
  const models = integration.models || [];
  if (wanted && (!models.length || models.includes(wanted))) return wanted;
  if (integration.defaultModel) return integration.defaultModel;
  return models[0] || '';
}

/* ------------------------------------------------------------------ */
/* rail                                                                */
/* ------------------------------------------------------------------ */

function renderRail() {
  const list = $('#rail-list');
  list.textContent = '';
  const groups = [
    ['CLI agents', 'cli', 'No API keys — uses the login you already have'],
    ['Local runtimes', 'local', 'Free, private, on this machine'],
    ['Cloud', 'cloud', 'Connected once, shared by every pane'],
  ];

  for (const [label, category] of groups) {
    const items = state.integrations.filter((i) => i.category === category);
    if (!items.length) continue;
    const heading = document.createElement('div');
    heading.className = 'rail-group';
    heading.textContent = label;
    list.append(heading);
    for (const integration of items) list.append(agentRow(integration));
  }

  if (!state.integrations.length) {
    const empty = document.createElement('div');
    empty.className = 'card';
    empty.innerHTML = `<div class="card-name">Nothing connected yet</div>
      <div class="card-note">Run the app on a machine with Claude Code, Codex or LM Studio and they appear here automatically.</div>`;
    const button = document.createElement('button');
    button.className = 'btn tiny';
    button.textContent = 'Connect manually';
    button.onclick = openConnect;
    empty.querySelector('.card-row')?.remove();
    empty.append(button);
    list.append(empty);
  }

  $('#rail-count').textContent = `${state.selected.size}/${state.integrations.length}`;
  // Pairing details only make sense on the computer that is serving the app.
  const phoneButton = $('#btn-phone');
  if (phoneButton) phoneButton.hidden = state.cloud || !state.lan?.loopback;
  const ready = state.integrations.filter((i) => i.online).length;
  $('#statusline').innerHTML = '';
  const chip = (text, dotClass = '') => {
    const node = document.createElement('span');
    node.className = 'status-chip';
    node.innerHTML = `<span class="dot ${dotClass}"></span>${text}`;
    return node;
  };
  $('#statusline').append(chip(`<b>${ready}</b> of ${state.integrations.length} agents ready`, ready ? 'on' : 'warn'));
  const counts = { cli: 0, local: 0, cloud: 0 };
  for (const integration of state.integrations) {
    if (integration.online && counts[integration.category] !== undefined) counts[integration.category] += 1;
  }
  const parts = [
    counts.cli && `${counts.cli} CLI`,
    counts.local && `${counts.local} local`,
    counts.cloud && `${counts.cloud} cloud`,
  ].filter(Boolean);
  if (parts.length) $('#statusline').append(chip(parts.join(' · ')));
  if (counts.cli + counts.local > 0) $('#statusline').append(chip('Keyless', 'on'));
  const offline = state.integrations.length - ready;
  if (offline > 0) $('#statusline').append(chip(`${offline} offline`, 'warn'));
}

function agentRow(integration) {
  const row = document.createElement('div');
  row.setAttribute('role', 'button');
  row.tabIndex = 0;
  const on = state.selected.has(integration.id);
  row.className = `agent ${on ? 'on' : ''} ${integration.online ? '' : 'offline'}`;
  row.dataset.id = integration.id;
  row.title = 'Click to show only this agent · Ctrl/⌘-click to add another';

  const dot = document.createElement('span');
  dot.className = `dot ${integration.online ? 'on' : ''}`;

  const main = document.createElement('span');
  main.className = 'agent-main';
  const name = document.createElement('span');
  name.className = 'agent-name';
  name.textContent = integration.name;
  const meta = document.createElement('span');
  meta.className = 'agent-meta';
  meta.textContent = agentMeta(integration);
  main.append(name, meta);

  const check = document.createElement('span');
  check.className = 'agent-check';
  check.textContent = '✓';

  row.append(dot, main, check);

  const models = integration.models || [];
  if (models.length > 1) {
    const select = document.createElement('select');
    select.className = 'model-select';
    select.title = 'Model';
    for (const model of models) {
      const option = document.createElement('option');
      option.value = model;
      option.textContent = model;
      option.selected = pickModel(integration, state.selected.get(integration.id)) === model;
      select.append(option);
    }
    select.onclick = (event) => event.stopPropagation();
    select.onchange = (event) => {
      event.stopPropagation();
      state.selected.set(integration.id, select.value);
      const ps = panes.get(integration.id);
      if (ps) ps.model = select.value;
      saveSelection();
      renderPanes();
      renderComposer();
    };
    row.append(select);
  }

  // A plain click focuses one agent; Ctrl/Cmd/Shift-click adds or removes just
  // that agent, which is the only way to run several at once.
  const toggle = (event) => {
    // A phone has no modifier keys, so a tap there adds or removes an agent
  // rather than replacing the whole selection.
  const additive = Boolean(event?.ctrlKey || event?.metaKey || event?.shiftKey) || isNarrow();
    const model = pickModel(integration, integration.defaultModel);
    if (additive) {
      if (state.selected.has(integration.id)) state.selected.delete(integration.id);
      else state.selected.set(integration.id, model);
    } else if (state.selected.size === 1 && state.selected.has(integration.id)) {
      state.selected.clear();
    } else {
      state.selected.clear();
      state.selected.set(integration.id, model);
    }
    saveSelection();
    renderRail();
    renderPanes();
    renderComposer();
    // On a phone the list is a drawer: getting out of the way is the point.
    if (isNarrow()) setRailOpen(false);
  };
  row.onclick = (event) => toggle(event);
  row.onkeydown = (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      toggle(event);
    }
  };

  return row;
}

function agentMeta(integration) {
  if (!integration.online) {
    if (integration.type === 'cli') return `${integration.command} not found on PATH`;
    if (integration.category === 'local') return 'Not running — start it and rescan';
    return integration.hasKey ? 'Not reachable' : 'No key yet';
  }
  if (integration.type === 'cli') return `CLI · keyless${integration.source === 'auto' ? ' · auto-detected' : ''}`;
  if (integration.category === 'local') return `Local · ${(integration.models || []).length || '?'} models · keyless`;
  return `${integration.hasKey ? `key ${integration.keyHint}` : 'no key'} · ${(integration.models || []).length || '?'} models`;
}

/* ------------------------------------------------------------------ */
/* panes                                                               */
/* ------------------------------------------------------------------ */

function ensurePane(integration) {
  if (!panes.has(integration.id)) {
    panes.set(integration.id, {
      messages: [],
      status: 'idle',
      model: pickModel(integration, integration.defaultModel),
      text: '',
      trace: '',
      liveText: '',
      el: null,
      startedAt: 0,
      durationMs: 0,
      error: '',
      runId: '',
    });
  }
  return panes.get(integration.id);
}

/* ------------------------------------------------------------------ */
/* tile layout — a real grid the user can rearrange by dragging        */
/* ------------------------------------------------------------------ */

/** Gap and padding of .panes, used to turn pixels into whole grid cells. */
const TILE_GAP = 12;
const TILE_PAD = 14;
const layout = loadLayout();

function loadLayout() {
  const blank = { cols: 0, order: [], cells: {} };
  try {
    const raw = JSON.parse(localStorage.getItem(LAYOUT_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return blank;
    const cells = {};
    for (const [id, span] of Object.entries(raw.cells || {})) {
      const c = Number(span?.c);
      const r = Number(span?.r);
      if (!Number.isFinite(c) || !Number.isFinite(r)) continue;
      cells[id] = { c: Math.min(Math.max(Math.round(c), 1), 4), r: Math.min(Math.max(Math.round(r), 1), 6) };
    }
    return {
      cols: [0, 1, 2, 3, 4].includes(Number(raw.cols)) ? Number(raw.cols) : 0,
      order: Array.isArray(raw.order) ? raw.order.filter((id) => typeof id === 'string') : [],
      cells,
    };
  } catch {
    return blank;
  }
}

function saveLayout() {
  try {
    const live = new Set(state.selected.keys());
    layout.order = layout.order.filter((id) => live.has(id));
    for (const id of Object.keys(layout.cells)) {
      if (!live.has(id)) delete layout.cells[id];
    }
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    /* storage disabled — the layout just will not survive a reload */
  }
}

/** Columns for n agents: a clean block, never a ragged auto-fit. */
function autoCols(n) {
  if (n <= 1) return 1;
  if (n === 2) return 2;
  if (n <= 4) return 2;
  if (n <= 9) return 3;
  return 4;
}

/** Selection in the user's own order, then anything newly selected. */
function orderedIds() {
  const selected = state.integrations.filter((i) => state.selected.has(i.id)).map((i) => i.id);
  const known = layout.order.filter((id) => selected.includes(id));
  return [...known, ...selected.filter((id) => !known.includes(id))];
}

function spanOf(id) {
  return layout.cells[id] || { c: 1, r: 1 };
}

/** How many columns the board width can honestly carry.
 *  The 820px breakpoint matches the responsive layout in styles.css, which
 *  stacks the rail on top and pins the board to a single column. */
function fitCols(available) {
  if (window.innerWidth <= 820) return 1;
  if (available < 520) return 1;
  if (available < 880) return 2;
  return 4;
}

function tileCols(count) {
  const board = $('#panes');
  const available = board?.clientWidth || window.innerWidth || 1200;
  const wanted = layout.cols || autoCols(count);
  return Math.max(1, Math.min(wanted, fitCols(available), count));
}

/** Re-renders only when the column count actually changes. */
function refitGrid() {
  const grid = $('#panes');
  const count = orderedIds().length;
  if (!grid || !count) return;
  if (String(tileCols(count)) === grid.dataset.cols) return;
  renderPanes();
}

function renderPanes() {
  const grid = $('#panes');
  grid.textContent = '';
  paneEls.clear();

  const ids = orderedIds();
  const chosen = ids.map((id) => integrationById(id)).filter(Boolean);
  $('#empty').hidden = chosen.length > 0;

  const cols = tileCols(chosen.length);
  grid.dataset.cols = String(cols);
  grid.style.setProperty('--pane-cols', String(cols));

  const resetButton = $('#btn-reset-layout');
  if (resetButton) resetButton.hidden = chosen.length < 2;

  for (const integration of chosen) {
    const ps = ensurePane(integration);
    const model = state.selected.get(integration.id);
    if (model) ps.model = model;
    const root = buildPane(integration);
    const span = spanOf(integration.id);
    root.style.gridColumn = `span ${Math.min(span.c, cols)}`;
    root.style.gridRow = `span ${Math.min(span.r, 6)}`;
    grid.append(root);
    paintPane(integration.id);
  }
}

/** Cell size of the current grid, in pixels, for snapping a drag. */
function gridMetrics(pane, cols) {
  const grid = $('#panes');
  const rect = grid.getBoundingClientRect();
  const paneRect = pane.getBoundingClientRect();
  const span = spanOf(pane.dataset.id);
  const usable = rect.width - TILE_PAD * 2 - TILE_GAP * (cols - 1);
  return {
    stepW: Math.max(80, usable / cols) + TILE_GAP,
    stepH: Math.max(80, paneRect.height / Math.max(1, Math.min(span.r, 6))) + TILE_GAP,
  };
}

function startPaneResize(event, integration) {
  // On a phone the board is a single column: there is nothing to resize.
  if (event.button !== 0 || isNarrow()) return;
  const grid = $('#panes');
  const pane = paneEls.get(integration.id)?.root;
  if (!grid || !pane) return;
  event.preventDefault();
  event.stopPropagation();

  const cols = Number(grid.dataset.cols) || 1;
  const start = spanOf(integration.id);
  const { stepW, stepH } = gridMetrics(pane, cols);
  const x0 = event.clientX;
  const y0 = event.clientY;
  let next = { ...start };

  pane.classList.add('resizing');
  document.documentElement.classList.add('is-resizing');

  const move = (moveEvent) => {
    const c = start.c + Math.round((moveEvent.clientX - x0) / stepW);
    const r = start.r + Math.round((moveEvent.clientY - y0) / stepH);
    next = { c: Math.min(Math.max(c, 1), cols), r: Math.min(Math.max(r, 1), 6) };
    pane.style.gridColumn = `span ${next.c}`;
    pane.style.gridRow = `span ${next.r}`;
  };

  const finish = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', finish);
    window.removeEventListener('pointercancel', finish);
    pane.classList.remove('resizing');
    document.documentElement.classList.remove('is-resizing');
    layout.cells[integration.id] = next;
    saveLayout();
  };

  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', finish);
}

/** Arrow keys snap a tile to the grid; Enter puts it back to a single cell. */
function nudgeSpan(event, integration) {
  const grid = $('#panes');
  const cols = Number(grid?.dataset.cols) || 1;
  const next = { ...spanOf(integration.id) };
  if (event.key === 'ArrowRight') next.c = Math.min(next.c + 1, cols);
  else if (event.key === 'ArrowLeft') next.c = Math.max(next.c - 1, 1);
  else if (event.key === 'ArrowDown') next.r = Math.min(next.r + 1, 6);
  else if (event.key === 'ArrowUp') next.r = Math.max(next.r - 1, 1);
  else if (event.key === 'Enter' || event.key === ' ') {
    next.c = 1;
    next.r = 1;
  } else return;

  event.preventDefault();
  layout.cells[integration.id] = next;
  const pane = paneEls.get(integration.id)?.root;
  if (pane) {
    pane.style.gridColumn = `span ${next.c}`;
    pane.style.gridRow = `span ${next.r}`;
  }
  saveLayout();
}

/** Dragging anywhere on a pane header — grip included — swaps it with the tile you drop it on. */
function startPaneDrag(event, integration) {
  // A finger drag would fight the page scroll, and a single column has no order to change.
  if (event.button !== 0 || isNarrow()) return;
  // The whole header is the handle, but controls inside it keep their own clicks.
  if (event.target?.closest?.('button:not(.pane-grip), a, input, textarea, select, [role="button"]'))
    return;
  const grid = $('#panes');
  const pane = paneEls.get(integration.id)?.root;
  if (!grid || !pane) return;
  event.preventDefault();

  const x0 = event.clientX;
  const y0 = event.clientY;
  let active = false;
  let targetId = '';

  const clearTargets = () => {
    for (const node of grid.querySelectorAll('.pane.drop-target')) node.classList.remove('drop-target');
  };

  const move = (moveEvent) => {
    if (!active) {
      if (Math.hypot(moveEvent.clientX - x0, moveEvent.clientY - y0) < 5) return;
      active = true;
      pane.classList.add('lifted');
      document.documentElement.classList.add('is-dragging');
    }
    const hit = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY)?.closest?.('.pane') || null;
    clearTargets();
    targetId = hit && hit !== pane ? hit.dataset.id || '' : '';
    if (targetId) hit.classList.add('drop-target');
  };

  const finish = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', finish);
    window.removeEventListener('pointercancel', finish);
    clearTargets();
    pane.classList.remove('lifted');
    document.documentElement.classList.remove('is-dragging');
    if (!active || !targetId) return;

    const ids = orderedIds();
    const from = ids.indexOf(integration.id);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0 || from === to) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    layout.order = ids;
    saveLayout();
    renderPanes();
  };

  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', finish);
}

function resetLayout() {
  layout.cols = 0;
  layout.cells = {};
  layout.order = [];
  saveLayout();
  renderPanes();
  toast('Layout reset');
}

function buildPane(integration) {
  const root = document.createElement('section');
  root.className = 'pane';
  root.dataset.id = integration.id;

  const head = document.createElement('header');
  head.className = 'pane-head';
  head.onpointerdown = (event) => {
    // The grip starts its own drag; letting it bubble would run two drags at once.
    if (event.target.closest?.('.pane-grip')) return;
    startPaneDrag(event, integration);
  };

  const dot = document.createElement('span');
  dot.className = 'dot on';

  const name = document.createElement('span');
  name.className = 'pane-name';
  name.textContent = integration.name;

  const model = document.createElement('span');
  model.className = 'pane-model';
  const ps = ensurePane(integration);
  model.textContent = ps.model || (integration.type === 'cli' ? 'agent' : '');
  model.title = ps.model || '';

  const meta = document.createElement('span');
  meta.className = 'pane-meta';

  const stop = document.createElement('button');
  stop.className = 'pane-stop';
  stop.textContent = 'Stop';
  stop.onclick = async () => {
    if (state.cloud) {
      stopCloud();
      return;
    }
    const runId = activeRuns.get(integration.id);
    if (!runId) return;
    try {
      await api(`/api/runs/${runId}/stop`, { method: 'POST' });
    } catch (error) {
      toast(error.message, 'err');
    }
  };

  const grip = document.createElement('button');
  grip.type = 'button';
  grip.className = 'pane-grip';
  grip.title = 'Drag the header to move this agent';
  grip.setAttribute('aria-label', `Move ${integration.name}`);
  grip.onpointerdown = (event) => startPaneDrag(event, integration);

  head.append(grip, dot, name, model, meta, stop);

  const body = document.createElement('div');
  body.className = 'pane-body';
  body.dataset.body = integration.id;

  const resizer = document.createElement('button');
  resizer.type = 'button';
  resizer.className = 'pane-resize';
  resizer.title = 'Drag to resize · arrow keys snap to the grid · Enter resets';
  resizer.setAttribute('aria-label', `Resize ${integration.name}`);
  resizer.onpointerdown = (event) => startPaneResize(event, integration);
  resizer.onkeydown = (event) => nudgeSpan(event, integration);

  root.append(head, body, resizer);
  paneEls.set(integration.id, { root, body, meta, dot, model, name, stop });
  return root;
}

function paintPane(id) {
  const refs = paneEls.get(id);
  const ps = panes.get(id);
  if (!refs || !ps) return;

  refs.body.textContent = '';
  ps.el = null;

  for (const message of ps.messages) {
    if (message.role === 'user') {
      const turn = document.createElement('div');
      turn.className = 'turn user';
      turn.textContent = message.text;
      refs.body.append(turn);
      continue;
    }
    const turn = document.createElement('div');
    turn.className = 'turn assistant md';
    turn.innerHTML = mdToHtml(message.text || '');
    refs.body.append(turn);
    if (message.error) refs.body.append(errorBox(message.error));
  }

  if (ps.status === 'running' || ps.status === 'queued') {
    const live = document.createElement('div');
    live.className = 'turn assistant';
    const dots = document.createElement('span');
    dots.className = 'typing';
    dots.innerHTML = '<i></i><i></i><i></i>';
    const label = document.createElement('span');
    label.style.color = 'var(--faint)';
    label.style.fontSize = '11.5px';
    label.textContent = ps.status === 'queued' ? ' queued…' : ' working…';
    live.append(dots, label);

    const text = document.createElement('div');
    text.className = 'live-text';
    text.style.whiteSpace = 'pre-wrap';
    text.style.marginTop = '6px';
    text.textContent = ps.liveText || '';
    live.append(text);

    refs.body.append(live);
    ps.el = text;
  }

  if (ps.trace) {
    const details = document.createElement('details');
    details.className = 'trace';
    const summary = document.createElement('summary');
    summary.textContent = 'Agent activity';
    const pre = document.createElement('pre');
    pre.textContent = ps.trace;
    if (ps.status === 'running') details.open = true;
    details.append(summary, pre);
    refs.body.append(details);
  }

  if (ps.error) refs.body.append(errorBox(ps.error));

  if (!ps.messages.length && ps.status === 'idle') {
    const hint = document.createElement('div');
    hint.className = 'pane-wait';
    hint.textContent =
      integrationById(id)?.type === 'cli'
        ? 'Ready — runs your local agent with its existing login.'
        : 'Ready — send a prompt to start.';
    refs.body.append(hint);
  }

  refs.root.classList.toggle('running', ps.status === 'running');
  const modelLabel = ps.model === 'agent default' ? '' : ps.model;
  refs.model.textContent = modelLabel;
  refs.model.title = modelLabel;
  refs.model.hidden = !modelLabel;
  refs.meta.textContent = ps.status === 'running'
    ? `${fmtDuration(Date.now() - ps.startedAt)} · ${fmtCount(ps.liveText)} ch`
    : ps.durationMs
      ? fmtDuration(ps.durationMs)
      : '';
  scrollPane(ps);
}

function errorBox(message) {
  const box = document.createElement('div');
  box.className = 'pane-error';
  box.textContent = message;
  return box;
}

const pendingPaints = new Map();

/** Coalesce bursts of CLI stderr into one repaint. */
function schedulePaint(id) {
  if (pendingPaints.has(id)) return;
  const timer = setTimeout(() => {
    pendingPaints.delete(id);
    paintPane(id);
  }, 140);
  pendingPaints.set(id, timer);
}

function resetAfterReconnect() {
  for (const [id] of activeRuns) {
    const ps = panes.get(id);
    if (!ps) continue;
    ps.status = 'error';
    ps.error = 'The local server restarted — send this prompt again.';
    ps.liveText = '';
    ps.el = null;
    paintPane(id);
  }
  activeRuns.clear();
  renderComposer();
}

/** One hosted send is one request, so stopping means dropping that stream. */
function stopCloud() {
  if (cloudAbort) cloudAbort.abort();
  cloudAbort = null;
  for (const id of [...activeRuns.keys()]) {
    const ps = panes.get(id);
    if (!ps) continue;
    if (ps.liveText.trim()) ps.messages.push({ role: 'assistant', text: ps.liveText.trim() });
    ps.status = 'done';
    ps.error = 'Stopped';
    ps.durationMs = Date.now() - ps.startedAt;
    ps.liveText = '';
    ps.el = null;
    ps.runId = '';
    activeRuns.delete(id);
    paintPane(id);
  }
  renderComposer();
}

function scrollPane(ps) {
  const id = [...panes.entries()].find(([, value]) => value === ps)?.[0];
  const refs = paneEls.get(id);
  if (!refs) return;
  const body = refs.body;
  const nearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 90;
  if (nearBottom) body.scrollTop = body.scrollHeight;
}

/* ------------------------------------------------------------------ */
/* composer                                                            */
/* ------------------------------------------------------------------ */

function renderComposer() {
  const chips = $('#target-chips');
  chips.textContent = '';
  if (!state.selected.size) {
    const none = document.createElement('span');
    none.className = 'none';
    none.textContent = 'No agents selected — pick some on the left';
    chips.append(none);
  } else {
    for (const id of state.selected.keys()) {
      const integration = integrationById(id);
      if (!integration) continue;
      const chip = document.createElement('button');
      chip.className = 'target-chip';
      chip.title = 'Remove from this send';
      chip.innerHTML = `<span class="dot ${integration.online ? 'on' : ''}"></span>${escapeHtml(integration.name)} <span aria-hidden="true">✕</span>`;
      chip.onclick = () => {
        state.selected.delete(id);
        saveSelection();
        renderRail();
        renderPanes();
        renderComposer();
      };
      chips.append(chip);
    }
  }
  $('#send-count').textContent = String(state.selected.size);
  updateSendState();
}

function updateSendState() {
  const hasText = $('#prompt').value.trim().length > 0;
  $('#btn-send').disabled = !hasText || state.selected.size === 0;
  $('#btn-stop-all').hidden = activeRuns.size === 0;
}

function autosize() {
  const ta = $('#prompt');
  ta.style.height = 'auto';
  ta.style.height = `${Math.min(ta.scrollHeight, window.innerHeight * 0.3)}px`;
}

let sending = false;
let cloudAbort = null;

/** Hosted build: stream one send straight from the response body. */
async function sendCloud(prompt, targets, priorHistory) {
  const keys = readKeys();
  const history = {};
  for (const target of targets) {
    history[target.integrationId] = priorHistory.get(target.integrationId) || [];
  }

  cloudAbort = new AbortController();
  try {
    const res = await fetch('/api/dispatch-stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt, targets, keys, history }),
      signal: cloudAbort.signal,
    });
    if (!res.ok || !res.body) {
      const detail = await res.json().catch(() => ({}));
      throw new Error(detail.error || `Request failed (${res.status})`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let split;
      while ((split = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        for (const line of frame.split('\n')) {
          if (!line.startsWith('data:')) continue;
          try {
            const ev = JSON.parse(line.slice(5).trim());
            if (ev.type !== 'hello' && ev.type !== 'stream:end') handleEvent(ev);
          } catch {
            /* ignore malformed frames */
          }
        }
      }
    }
  } catch (error) {
    if (error.name === 'AbortError') return;
    for (const target of targets) {
      const ps = panes.get(target.integrationId);
      if (!ps || ps.status !== 'running' && ps.status !== 'queued') continue;
      ps.status = 'error';
      ps.error = error.message;
      ps.liveText = '';
      ps.el = null;
      activeRuns.delete(target.integrationId);
      paintPane(target.integrationId);
    }
    renderComposer();
    toast(error.message, 'err');
  } finally {
    cloudAbort = null;
  }
}

async function send() {
  if (sending) return;
  const ta = $('#prompt');
  const prompt = ta.value.trim();
  if (!prompt) return;
  if (!state.selected.size) {
    toast('Select at least one agent', 'err');
    return;
  }
  sending = true;

  // Snapshot what each pane already holds: a hosted send carries its own
  // conversation because there is no server-side session there.
  const priorHistory = new Map();
  for (const integrationId of state.selected.keys()) {
    const integration = integrationById(integrationId);
    if (!integration) continue;
    priorHistory.set(
      integrationId,
      ensurePane(integration)
        .messages.slice(-16)
        .map((message) => ({ role: message.role, text: message.text || '' })),
    );
  }

  const targets = [];
  for (const [integrationId, model] of state.selected) {
    if (activeRuns.has(integrationId)) {
      toast(`${integrationById(integrationId)?.name || 'Agent'} is still working — skipped`, 'err');
      continue;
    }
    const integration = integrationById(integrationId);
    if (!integration) continue;
    const ps = ensurePane(integration);
    ps.messages.push({ role: 'user', text: prompt });
    ps.status = 'queued';
    ps.error = '';
    ps.trace = '';
    ps.liveText = '';
    ps.durationMs = 0;
    targets.push({ integrationId, model: model || pickModel(integration, integration.defaultModel) });
    paintPane(integrationId);
  }
  if (!targets.length) {
    sending = false;
    return;
  }

  ta.value = '';
  autosize();
  updateSendState();

  try {
    if (state.cloud) {
      await sendCloud(prompt, targets, priorHistory);
      return;
    }
    const res = await api('/api/dispatch', {
      method: 'POST',
      body: { sessionId: state.session?.id, prompt, targets },
    });
    if (!state.session) state.session = { id: res.sessionId, panes: {} };
    else state.session.id = res.sessionId;
  } catch (error) {
    toast(error.message, 'err');
    for (const target of targets) {
      const ps = panes.get(target.integrationId);
      if (!ps) continue;
      ps.status = 'error';
      ps.error = error.message;
      paintPane(target.integrationId);
    }
  } finally {
    sending = false;
  }
}

/* ------------------------------------------------------------------ */
/* live events                                                         */
/* ------------------------------------------------------------------ */

function eventBelongsToView(ev) {
  return !ev.sessionId || !state.session?.id || ev.sessionId === state.session.id;
}

/**
 * Agent CLIs stream a trailing "thinking…" status line and never clear it, so a
 * finished pane would still read as busy in its activity log. Drop it on the
 * last line once the run is over.
 */
function tidyTrace(trace) {
  return (trace || '').replace(/(?:\s*thinking…\s*)+$/, '').trimEnd();
}

function handleEvent(ev) {
  switch (ev.type) {
    case 'run:start': {
      if (!eventBelongsToView(ev)) return;
      const ps = panes.get(ev.integrationId);
      if (!ps) return;
      ps.status = 'running';
      ps.runId = ev.runId;
      ps.startedAt = ev.startedAt || Date.now();
      ps.liveText = '';
      ps.trace = '';
      ps.error = '';
      ps.model = ev.model || ps.model;
      activeRuns.set(ev.integrationId, ev.runId);
      paintPane(ev.integrationId);
      renderComposer();
      break;
    }
    case 'run:delta': {
      const id = findIdByRun(ev.runId);
      if (!id) return;
      const ps = panes.get(id);
      ps.liveText += ev.text;
      if (!ps.el) paintPane(id);
      else {
        // append instead of re-setting the whole string: keeps 100k+ answers smooth
        ps.el.append(document.createTextNode(ev.text));
        const refs = paneEls.get(id);
        if (refs) refs.meta.textContent = `${fmtDuration(Date.now() - ps.startedAt)} · ${fmtCount(ps.liveText)} ch`;
        scrollPane(ps);
      }
      break;
    }
    case 'run:trace': {
      const id = findIdByRun(ev.runId);
      if (!id) return;
      const ps = panes.get(id);
      ps.trace = (ps.trace + ev.text).slice(-6000);
      schedulePaint(id);
      break;
    }
    case 'run:done': {
      const id = findIdByRun(ev.runId) || ev.integrationId;
      if (!id || !eventBelongsToView(ev)) return;
      const ps = panes.get(id);
      if (!ps) return;
      ps.status = 'done';
      ps.trace = tidyTrace(ps.trace);
      ps.durationMs = ev.durationMs || Date.now() - ps.startedAt;
      ps.messages.push({ role: 'assistant', text: ev.text || ps.liveText, usage: ev.usage });
      if (ps.messages.length > 40) ps.messages = ps.messages.slice(-40);
      ps.liveText = '';
      ps.el = null;
      ps.runId = '';
      activeRuns.delete(id);
      paintPane(id);
      renderComposer();
      break;
    }
    case 'run:error': {
      const id = ev.integrationId || findIdByRun(ev.runId);
      if (!id || !eventBelongsToView(ev)) return;
      const ps = panes.get(id);
      if (!ps) return;
      const refs = paneEls.get(id);
      if (ps.liveText.trim()) ps.messages.push({ role: 'assistant', text: ps.liveText });
      if (ev.trace && !ps.trace) ps.trace = ev.trace;
      ps.trace = tidyTrace(ps.trace);
      ps.status = ev.aborted ? 'done' : 'error';
      ps.durationMs = Date.now() - ps.startedAt;
      ps.error = ev.message || 'Run failed';
      ps.liveText = '';
      ps.el = null;
      ps.runId = '';
      activeRuns.delete(id);
      paintPane(id);
      if (refs) refs.root.classList.remove('running');
      renderComposer();
      break;
    }
    case 'discovery': {
      state.discovery = ev.discovery;
      loadState()
        .then(() => {
          renderRail();
          renderPanes();
          renderComposer();
          if ($('#connect-modal').open) renderConnect();
        })
        .catch(() => {});
      break;
    }
    default:
      break;
  }
}

function findIdByRun(runId) {
  for (const [id, activeRunId] of activeRuns) if (activeRunId === runId) return id;
  return null;
}

/* ------------------------------------------------------------------ */
/* connect modal                                                       */
/* ------------------------------------------------------------------ */

function openConnect() {
  renderConnect();
  const dialog = $('#connect-modal');
  if (!dialog.open) dialog.showModal();
}

/* ------------------------------------------------------------------ */
/* iPhone / iPad companion                                             */
/* ------------------------------------------------------------------ */

async function openPhone() {
  const dialog = $('#phone-modal');
  const body = $('#phone-body');
  if (!dialog || !body) return;
  if (!dialog.open) dialog.showModal();
  body.textContent = 'Reading the pairing code…';
  try {
    renderPhone(await api('/api/lan'));
  } catch (error) {
    body.textContent = '';
    const note = document.createElement('p');
    note.className = 'muted';
    note.textContent = `Could not read the pairing details: ${error.message}`;
    body.append(note);
  }
}

function renderPhone(info) {
  const body = $('#phone-body');
  body.textContent = '';

  const lead = document.createElement('p');
  lead.className = 'pair-lead';
  lead.textContent = info.enabled
    ? 'Open one of these addresses in Safari on your iPhone or iPad, then type the code below. Both devices must be on the same Wi-Fi.'
    : 'The phone companion is off. Start Command Centre without CC_LAN=0 to turn it back on.';
  body.append(lead);
  if (!info.enabled) return;

  const urls = document.createElement('div');
  urls.className = 'pair-urls';
  for (const address of info.urls || []) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'pair-url';
    button.title = 'Copy this address';
    button.innerHTML = `<span class="pair-url-text">${escapeHtml(address)}</span><span class="pair-copy">Copy</span>`;
    button.onclick = async () => {
      try {
        await navigator.clipboard.writeText(address);
        const tag = button.querySelector('.pair-copy');
        if (!tag) return;
        tag.textContent = 'Copied';
        setTimeout(() => {
          const again = button.querySelector('.pair-copy');
          if (again) again.textContent = 'Copy';
        }, 1600);
      } catch {
        toast('Copy failed — type the address by hand', 'err');
      }
    };
    urls.append(button);
  }
  if (!urls.children.length) {
    const note = document.createElement('p');
    note.className = 'muted';
    note.textContent = 'No network address found. Join a Wi-Fi network, then open this window again.';
    urls.append(note);
  }
  body.append(urls);

  const code = document.createElement('div');
  code.className = 'pair-code';
  code.textContent = info.display || '------';
  body.append(code);

  const steps = document.createElement('ol');
  steps.className = 'pair-steps';
  for (const text of [
    'Type the six-digit code on the phone. It stays valid until you rotate it.',
    'Tap Share → Add to Home Screen to keep Command Centre one tap away.',
    'Allow the firewall prompt the first time — without it the phone cannot reach this computer.',
  ]) {
    const item = document.createElement('li');
    item.textContent = text;
    steps.append(item);
  }
  body.append(steps);

  const row = document.createElement('div');
  row.className = 'pair-actions';
  const rotate = document.createElement('button');
  rotate.type = 'button';
  rotate.className = 'btn ghost';
  rotate.textContent = 'Rotate code';
  rotate.onclick = async () => {
    rotate.disabled = true;
    try {
      renderPhone(await api('/api/lan/rotate', { method: 'POST' }));
      toast('New code — every paired phone must pair again');
    } catch (error) {
      toast(error.message, 'err');
      rotate.disabled = false;
    }
  };
  const note = document.createElement('span');
  note.className = 'muted';
  note.textContent = 'Rotating signs out every paired phone.';
  row.append(rotate, note);
  body.append(row);
}

function sectionTitle(text) {
  const node = document.createElement('div');
  node.className = 'section-title';
  node.textContent = text;
  return node;
}

function card({ name, note, tags = [], actions = [] }) {
  const node = document.createElement('div');
  node.className = 'card';
  const top = document.createElement('div');
  top.className = 'card-top';
  const title = document.createElement('span');
  title.className = 'card-name';
  title.textContent = name;
  top.append(title);
  for (const [text, kind] of tags) {
    const tag = document.createElement('span');
    tag.className = `tag ${kind || ''}`;
    tag.textContent = text;
    top.append(tag);
  }
  const desc = document.createElement('div');
  desc.className = 'card-note';
  desc.textContent = note || '';
  const row = document.createElement('div');
  row.className = 'card-row';
  for (const action of actions) {
    const button = document.createElement('button');
    button.className = `btn ${action.variant || 'ghost'}`;
    button.textContent = action.label;
    button.disabled = Boolean(action.disabled);
    if (action.title) button.title = action.title;
    button.onclick = action.onClick;
    row.append(button);
  }
  node.append(top, desc, row);
  return node;
}

function renderConnect() {
  const body = $('#connect-body');
  body.textContent = '';

  /* connected */
  body.append(sectionTitle(`Connected (${state.integrations.length})`));
  if (!state.integrations.length) {
    const none = document.createElement('p');
    none.className = 'muted';
    none.textContent = 'Nothing connected yet. Everything below is one click away.';
    body.append(none);
  }
  for (const integration of state.integrations) {
    const row = document.createElement('div');
    row.className = 'connected-row';

    const dot = document.createElement('span');
    dot.className = `dot ${integration.online ? 'on' : 'warn'}`;

    const name = document.createElement('span');
    name.className = 'card-name';
    name.textContent = integration.name;

    const tags = document.createElement('span');
    tags.style.display = 'flex';
    tags.style.gap = '5px';
    const kind = document.createElement('span');
    kind.className = 'tag';
    kind.textContent = integration.type === 'cli' ? 'CLI' : integration.type === 'ollama' ? 'Ollama' : 'API';
    tags.append(kind);
    if (integration.type === 'cli') {
      const keyless = document.createElement('span');
      keyless.className = 'tag mint';
      keyless.textContent = 'keyless';
      tags.append(keyless);
    } else if (integration.hasKey) {
      const keyTag = document.createElement('span');
      keyTag.className = 'tag mint';
      keyTag.textContent = integration.keyHint || 'key set';
      tags.append(keyTag);
    } else if (integration.category === 'local') {
      const localTag = document.createElement('span');
      localTag.className = 'tag mint';
      localTag.textContent = 'no key';
      tags.append(localTag);
    }

    const spacer = document.createElement('span');
    spacer.className = 'spacer';

    const count = document.createElement('span');
    count.className = 'model-count';
    count.textContent = integration.statusError
      ? integration.statusError
      : `${(integration.models || []).length} model${(integration.models || []).length === 1 ? '' : 's'}`;

    const test = document.createElement('button');
    test.className = 'btn tiny';
    test.textContent = 'Test';
    test.onclick = async () => {
      test.disabled = true;
      const result = await (state.cloud
        ? api(`/api/models/${integration.id}`, {
            method: 'POST',
            body: { key: readKeys()[integration.preset] || '' },
          })
        : api(`/api/integrations/${integration.id}/test`, { method: 'POST' })
      ).catch((error) => ({ ok: false, error: error.message }));
      test.disabled = false;
      toast(
        result.ok
          ? `${integration.name}: ${(result.models || []).length} models in ${result.ms}ms`
          : `${integration.name}: ${result.error || 'failed'}`,
        result.ok ? 'ok' : 'err',
      );
      await refreshAll();
    };

    const keyButton = document.createElement('button');
    keyButton.className = 'btn tiny';
    keyButton.textContent = integration.hasKey ? 'Key' : 'Add key';
    keyButton.onclick = async () => {
      const value = window.prompt(
        integration.hasKey
          ? `Replace the key for ${integration.name} (leave empty to remove):`
          : `API key for ${integration.name}:`,
      );
      if (value === null) return;
      if (state.cloud) {
        saveKey(integration.preset, value.trim());
        await refreshAll();
        await refreshCloudModels();
        return;
      }
      await api(`/api/integrations/${integration.id}`, { method: 'PATCH', body: { apiKey: value } })
        .then(() => refreshAll())
        .catch((error) => toast(error.message, 'err'));
    };

    const remove = document.createElement('button');
    remove.className = 'btn tiny danger';
    remove.textContent = 'Remove';
    remove.onclick = async () => {
      await api(`/api/integrations/${integration.id}`, { method: 'DELETE' })
        .then(async () => {
          state.selected.delete(integration.id);
          saveSelection();
          await refreshAll();
          toast(`${integration.name} disconnected`);
        })
        .catch((error) => toast(error.message, 'err'));
    };

    row.append(dot, name, tags, spacer, count);
    if (integration.type !== 'cli') row.append(keyButton);
    row.append(test);
    if (!state.cloud) row.append(remove);
    body.append(row);
  }

  /* CLI agents */
  const unregisteredClis = state.catalog.cli.filter((p) => !p.registered);
  if (unregisteredClis.length) {
    body.append(sectionTitle('Agent CLIs — no key needed'));
    const cards = document.createElement('div');
    cards.className = 'cards';
    for (const preset of unregisteredClis) {
      cards.append(
        card({
          name: preset.name,
          note: preset.installed ? `${preset.command} found · ${preset.note}` : `Not installed — ${preset.command}`,
          tags: [preset.installed ? ['installed', 'mint'] : ['missing', 'warn']],
          actions: [
            {
              label: 'Add',
              variant: 'primary',
              onClick: () => connectPreset(preset.key),
            },
          ],
        }),
      );
    }
    body.append(cards);
  }

  /* Local runtimes */
  const unregisteredLocal = state.catalog.local.filter((p) => !p.registered);
  if (unregisteredLocal.length) {
    body.append(sectionTitle('Local runtimes — no key, fully private'));
    const cards = document.createElement('div');
    cards.className = 'cards';
    for (const preset of unregisteredLocal) {
      cards.append(
        card({
          name: preset.name,
          note: preset.live ? `${preset.hint} · running now` : preset.hint,
          tags: [preset.live ? ['live', 'mint'] : ['offline', 'warn']],
          actions: [
            {
              label: preset.live ? 'Add' : 'Add anyway',
              variant: preset.live ? 'primary' : 'ghost',
              onClick: () => connectPreset(preset.key),
            },
          ],
        }),
      );
    }
    body.append(cards);
  }

  /* Cloud */
  const unregisteredCloud = state.catalog.cloud.filter((p) => !p.registered);
  if (unregisteredCloud.length) {
    body.append(sectionTitle('Cloud platforms — one key, any model'));
    const cards = document.createElement('div');
    cards.className = 'cards';
    for (const preset of unregisteredCloud) {
      const actions = preset.hasEnvKey
        ? [
            {
              label: 'Use existing key',
              variant: 'primary',
              onClick: () => connectPreset(preset.key),
            },
          ]
        : [
            {
              label: 'Add key',
              variant: 'primary',
              onClick: (event) => showKeyForm(event.currentTarget.closest('.card'), preset.key),
            },
          ];
      cards.append(
        card({
          name: preset.name,
          note: preset.hasEnvKey ? `${preset.env} found in your environment` : preset.note || preset.baseUrl,
          tags: preset.hasEnvKey
            ? [['env key', 'mint']]
            : preset.recommended
              ? [['1 key · many models', 'accent']]
              : [],
          actions,
        }),
      );
    }
    body.append(cards);
  }

  /* custom endpoints and arbitrary CLIs only exist on the desktop build */
  if (state.cloud) return;

  body.append(sectionTitle('Anything else'));
  const custom = document.createElement('div');
  custom.className = 'cards';

  const endpointCard = document.createElement('div');
  endpointCard.className = 'card';
  endpointCard.innerHTML = `<div class="card-top"><span class="card-name">OpenAI-compatible endpoint</span></div>
    <div class="card-note">vLLM, LM Studio on another port, a gateway, a proxy…</div>`;
  const endpointForm = document.createElement('div');
  endpointForm.className = 'form-grid';
  endpointForm.style.marginTop = '8px';
  endpointForm.innerHTML = `
    <label class="field">Name<input name="name" placeholder="My gateway" /></label>
    <label class="field">Base URL<input name="baseUrl" placeholder="http://127.0.0.1:8000/v1" /></label>
    <label class="field">Key (optional)<input name="apiKey" type="password" placeholder="sk-…" /></label>`;
  const endpointButton = document.createElement('button');
  endpointButton.className = 'btn primary';
  endpointButton.textContent = 'Connect';
  endpointButton.style.marginTop = '8px';
  endpointButton.onclick = async () => {
    const get = (name) => endpointForm.querySelector(`[name="${name}"]`).value.trim();
    endpointButton.disabled = true;
    await api('/api/integrations', {
      method: 'POST',
      body: { name: get('name') || 'Custom endpoint', baseUrl: get('baseUrl'), apiKey: get('apiKey'), type: 'openai' },
    })
      .then(async () => {
        toast('Endpoint connected', 'ok');
        await refreshAll();
      })
      .catch((error) => toast(error.message, 'err'));
    endpointButton.disabled = false;
  };
  endpointCard.append(endpointForm, endpointButton);
  custom.append(endpointCard);

  const cliCard = document.createElement('div');
  cliCard.className = 'card';
  cliCard.innerHTML = `<div class="card-top"><span class="card-name">Another agent CLI</span></div>
    <div class="card-note">Any command that accepts a prompt — use {prompt} in the args.</div>`;
  const cliForm = document.createElement('div');
  cliForm.className = 'form-grid';
  cliForm.style.marginTop = '8px';
  cliForm.innerHTML = `
    <label class="field">Name<input name="name" placeholder="My agent" /></label>
    <label class="field">Command<input name="command" placeholder="my-agent" /></label>
    <label class="field">Args<input name="args" placeholder="-p {prompt}" /></label>
    <label class="field">Prompt via<select name="promptVia"><option value="arg">args</option><option value="stdin">stdin</option></select></label>`;
  const cliButton = document.createElement('button');
  cliButton.className = 'btn primary';
  cliButton.textContent = 'Add agent';
  cliButton.style.marginTop = '8px';
  cliButton.onclick = async () => {
    const get = (name) => cliForm.querySelector(`[name="${name}"]`).value.trim();
    cliButton.disabled = true;
    await api('/api/integrations', {
      method: 'POST',
      body: {
        type: 'cli',
        name: get('name') || get('command'),
        command: get('command'),
        args: get('args') ? get('args').split(/\s+/) : ['-p', '{prompt}'],
        promptVia: get('promptVia') || 'arg',
      },
    })
      .then(async () => {
        toast('CLI agent added', 'ok');
        await refreshAll();
      })
      .catch((error) => toast(error.message, 'err'));
    cliButton.disabled = false;
  };
  cliCard.append(cliForm, cliButton);
  custom.append(cliCard);

  body.append(custom);
}

function showKeyForm(cardNode, presetKey) {
  const existing = cardNode.querySelector('.key-form');
  if (existing) {
    existing.querySelector('input').focus();
    return;
  }
  const form = document.createElement('div');
  form.className = 'key-form';
  const input = document.createElement('input');
  input.type = 'password';
  input.placeholder = 'Paste API key';
  input.autocomplete = 'off';
  const save = document.createElement('button');
  save.className = 'btn primary';
  save.textContent = 'Save';
  const submit = async () => {
    if (!input.value.trim()) {
      input.focus();
      return;
    }
    save.disabled = true;
    save.textContent = '…';
    await connectPreset(presetKey, input.value.trim(), { quiet: true });
    input.value = '';
    save.disabled = false;
    save.textContent = 'Save';
    form.remove();
  };
  save.onclick = submit;
  input.onkeydown = (event) => {
    if (event.key === 'Enter') submit();
  };
  form.append(input, save);
  cardNode.append(form);
  input.focus();
}

async function connectPreset(presetKey, apiKey = '', { quiet = false } = {}) {
  if (state.cloud) {
    saveKey(presetKey, apiKey);
    await refreshAll();
    const added = state.integrations.find((i) => i.preset === presetKey);
    if (added) {
      if (!state.selected.has(added.id)) {
        state.selected.set(added.id, pickModel(added, added.defaultModel));
        saveSelection();
      }
      if (!quiet) toast(`${added.name} ready`, 'ok');
      renderRail();
      renderPanes();
      renderComposer();
      await refreshCloudModels();
    }
    return;
  }
  try {
    const result = await api('/api/integrations', {
      method: 'POST',
      body: { presetKey, apiKey },
    });
    const integration = result.integration;
    if (integration?.online) {
      if (!state.selected.has(integration.id)) {
        state.selected.set(integration.id, pickModel(integration, integration.defaultModel));
        saveSelection();
      }
      if (!quiet) toast(`${integration.name} connected`, 'ok');
    } else {
      toast(
        `${integration?.name || 'Integration'} added${integration?.statusError ? ` — ${integration.statusError}` : ''}`,
        'err',
      );
    }
    await refreshAll();
  } catch (error) {
    toast(error.message, 'err');
  }
}

async function refreshAll() {
  await loadState();
  renderRail();
  renderPanes();
  renderComposer();
  if ($('#connect-modal').open) renderConnect();
}

/* ------------------------------------------------------------------ */
/* boot                                                                */
/* ------------------------------------------------------------------ */

async function loadLatestSession(latest) {
  if (!latest) return null;
  const res = await api(`/api/sessions/${latest.id}`).catch(() => null);
  return res?.session || null;
}

function applySession(session) {
  state.session = session;
  panes.clear();
  activeRuns.clear();
  if (session?.panes) {
    for (const [id, pane] of Object.entries(session.panes)) {
      panes.set(id, {
        messages: (pane.messages || []).map((m) => ({ role: m.role, text: m.text, error: m.error || '' })),
        status: 'idle',
        model: pane.model || '',
        text: '',
        trace: '',
        liveText: '',
        el: null,
        startedAt: 0,
        durationMs: 0,
        error: '',
        runId: '',
      });
    }
  }
}

/* ------------------------------------------------------------------ */
/* theme + layout preferences                                          */
/* ------------------------------------------------------------------ */

/**
 * Light/dark. The first choice follows the OS, after that the user's pick
 * wins — a fixed theme is easier on the eyes than one that flips at dusk.
 */
function applyTheme(theme, { persist = true } = {}) {
  const resolved = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = resolved;
  if (persist) {
    try {
      localStorage.setItem(THEME_KEY, resolved);
    } catch {
      /* private mode / storage disabled */
    }
  }

  const other = resolved === 'light' ? 'dark' : 'light';
  const button = $('#btn-theme');
  if (button) {
    button.title = `Switch to ${other} theme`;
    button.setAttribute('aria-label', `Switch to ${other} theme`);
  }
  const glyph = $('#theme-glyph');
  if (glyph) glyph.textContent = resolved === 'light' ? '☾' : '☀';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = resolved === 'light' ? '#f4f1e9' : '#12151a';
}

function preferredTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    /* private mode / storage disabled */
  }
  return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

/** Collapses the agent rail to give the answer panes the full width. */
function setRailCollapsed(collapsed, { persist = true } = {}) {
  document.documentElement.classList.toggle('rail-collapsed', collapsed);
  if (persist) {
    try {
      localStorage.setItem(RAIL_KEY, collapsed ? 'collapsed' : 'open');
    } catch {
      /* private mode / storage disabled */
    }
  }
  const button = $('#btn-rail');
  if (button) {
    const label = collapsed ? 'Show agent list' : 'Hide agent list';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-expanded', String(!collapsed));
  }
}

/** Phones and narrow windows show the agent list as a drawer over the board. */
const narrowQuery = window.matchMedia('(max-width: 820px)');

function isNarrow() {
  return narrowQuery.matches;
}

function setRailOpen(open) {
  document.documentElement.classList.toggle('rail-open', open);
  const button = $('#btn-rail');
  if (!button) return;
  const label = open ? 'Hide agent list' : 'Show agent list';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.setAttribute('aria-expanded', String(open));
}

async function boot() {
  // The inline <head> script already set these before paint; this only syncs
  // the button labels and the meta colour to whatever it decided.
  applyTheme(preferredTheme(), { persist: false });
  setRailCollapsed(document.documentElement.classList.contains('rail-collapsed'), {
    persist: false,
  });

  const data = await loadState({ keepSelection: false }).catch((error) => {
    toast(error.message, 'err');
    return null;
  });
  if (!data) return;

  const session = await loadLatestSession(data.sessions?.[0]);
  applySession(session);

  renderRail();
  renderPanes();
  renderComposer();

  // The hosted build streams inside each send, so it needs no event channel.
  const es = state.cloud ? null : new EventSource('/api/stream');
  if (es) {
    es.onmessage = (event) => {
      try {
        const ev = JSON.parse(event.data);
        if (ev.type === 'hello') {
          if (sawHello) resetAfterReconnect();
          sawHello = true;
          return;
        }
        handleEvent(ev);
      } catch {
        /* ignore malformed frames */
      }
    };
    es.onerror = () => {
      /* EventSource reconnects on its own */
    };
  }

  setInterval(() => {
    for (const [id, runId] of activeRuns) {
      const ps = panes.get(id);
      const refs = paneEls.get(id);
      if (!ps || !refs || ps.status !== 'running') continue;
      refs.meta.textContent = `${fmtDuration(Date.now() - ps.startedAt)} · ${fmtCount(ps.liveText)} ch`;
      void runId;
    }
  }, 500);

  $('#btn-send').onclick = send;
  $('#btn-stop-all').onclick = async () => {
    if (state.cloud) {
      stopCloud();
      return;
    }
    await api('/api/runs/stop-all', { method: 'POST' }).catch((error) => toast(error.message, 'err'));
  };
  if (state.cloud) $('#btn-rescan').hidden = true;
  $('#btn-rescan').onclick = async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    await api('/api/rescan', { method: 'POST' })
      .then(async () => {
        await refreshAll();
        toast('Rescanned local runtimes and CLIs');
      })
      .catch((error) => toast(error.message, 'err'));
    button.disabled = false;
  };
  $('#btn-connect').onclick = openConnect;
  $('#empty-connect').onclick = openConnect;
  $('#btn-theme').onclick = () =>
    applyTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
  $('#btn-rail').onclick = () => {
    if (isNarrow()) {
      setRailOpen(!document.documentElement.classList.contains('rail-open'));
      return;
    }
    setRailCollapsed(!document.documentElement.classList.contains('rail-collapsed'));
  };
  $('#modal-close').onclick = () => $('#connect-modal').close();
  $('#connect-modal').addEventListener('click', (event) => {
    if (event.target === $('#connect-modal')) $('#connect-modal').close();
  });

  const phoneModal = $('#phone-modal');
  if (phoneModal) {
    $('#phone-close').onclick = () => phoneModal.close();
    phoneModal.addEventListener('click', (event) => {
      if (event.target === phoneModal) phoneModal.close();
    });
  }
  const phoneButton = $('#btn-phone');
  if (phoneButton) phoneButton.onclick = openPhone;

  const scrim = $('#rail-scrim');
  if (scrim) scrim.onclick = () => setRailOpen(false);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') setRailOpen(false);
  });
  narrowQuery.addEventListener?.('change', () => setRailOpen(false));

  // File → Use on iPhone or iPad… opens this same window at ?phone=1.
  if (new URLSearchParams(location.search).get('phone') === '1') {
    history.replaceState(null, '', '/');
    openPhone();
  }
  $('#btn-select-ready').onclick = () => {
    for (const integration of state.integrations) {
      if (integration.online) state.selected.set(integration.id, pickModel(integration, integration.defaultModel));
    }
    saveSelection();
    renderRail();
    renderPanes();
    renderComposer();
  };
  $('#btn-clear').onclick = () => {
    state.selected.clear();
    saveSelection();
    renderRail();
    renderPanes();
    renderComposer();
  };
  $('#btn-new').onclick = async () => {
    if (state.cloud) {
      applySession(null);
      renderPanes();
      renderComposer();
      toast('New session — transcripts cleared');
      return;
    }
    await api('/api/sessions', { method: 'POST' })
      .then((res) => {
        applySession(res.session);
        renderPanes();
        toast('New session — transcripts cleared');
      })
      .catch((error) => toast(error.message, 'err'));
  };

  const resetButton = $('#btn-reset-layout');
  if (resetButton) resetButton.onclick = resetLayout;

  // Re-fit the grid whenever the board itself changes width — a window resize,
  // the rail collapsing, or a zoom change all land here.
  let fitTimer = 0;
  const queueRefit = () => {
    clearTimeout(fitTimer);
    fitTimer = setTimeout(refitGrid, 140);
  };
  const board = $('#board');
  if (board && typeof ResizeObserver === 'function') {
    let lastWidth = board.clientWidth;
    new ResizeObserver(() => {
      if (Math.abs(board.clientWidth - lastWidth) < 8) return;
      lastWidth = board.clientWidth;
      queueRefit();
    }).observe(board);
  } else {
    window.addEventListener('resize', queueRefit);
  }

  const ta = $('#prompt');
  ta.addEventListener('input', () => {
    autosize();
    updateSendState();
  });
  ta.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      send();
    }
  });
  autosize();
  ta.focus();

  if (state.cloud) {
    await refreshCloudModels();
    if (!state.integrations.length) openConnect();
  }

  // The server may still be scanning for agents when the page loads.
  if (!state.integrations.length) {
    setTimeout(() => {
      refreshAll().catch(() => {});
    }, 2500);
  }

  if (!state.integrations.length) openConnect();
}

boot();
