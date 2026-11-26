/**
 * Tiny JSON store for integrations and session transcripts.
 * Lives in data/ (gitignored) so keys never leave this machine.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const EMPTY = { integrations: [], sessions: [], ui: {} };

export function createStore(root, dataDirOverride) {
  const dataDir = dataDirOverride || path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  const statePath = path.join(dataDir, 'state.json');
  let state = load();

  function load() {
    try {
      const raw = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      return {
        integrations: Array.isArray(raw.integrations) ? raw.integrations : [],
        sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
        ui: raw.ui && typeof raw.ui === 'object' ? raw.ui : {},
      };
    } catch {
      try {
        if (fs.existsSync(statePath)) {
          fs.renameSync(statePath, `${statePath}.corrupt-${Date.now()}`);
        }
      } catch {
        /* nothing to recover */
      }
      return structuredClone(EMPTY);
    }
  }

  let timer = null;
  function save() {
    clearTimeout(timer);
    timer = setTimeout(flush, 120);
    timer.unref?.();
  }

  function flush() {
    clearTimeout(timer);
    timer = null;
    const tmp = `${statePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, statePath);
  }

  function newId(prefix) {
    return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
  }

  return {
    root,
    dataDir,
    get state() {
      return state;
    },
    save,
    flush,
    newId,
    /* integrations */
    listIntegrations() {
      return state.integrations;
    },
    getIntegration(id) {
      return state.integrations.find((i) => i.id === id) || null;
    },
    addIntegration(integration) {
      state.integrations.push(integration);
      save();
      return integration;
    },
    removeIntegration(id) {
      const before = state.integrations.length;
      state.integrations = state.integrations.filter((i) => i.id !== id);
      if (state.integrations.length !== before) save();
      return state.integrations.length !== before;
    },
    /* sessions */
    listSessions() {
      return state.sessions;
    },
    getSession(id) {
      return state.sessions.find((s) => s.id === id) || null;
    },
    addSession(session) {
      state.sessions.unshift(session);
      if (state.sessions.length > 20) state.sessions.length = 20;
      save();
      return session;
    },
    removeSession(id) {
      state.sessions = state.sessions.filter((s) => s.id !== id);
      save();
    },
    /* ui prefs */
    setUi(patch) {
      state.ui = { ...state.ui, ...patch };
      save();
      return state.ui;
    },
  };
}
