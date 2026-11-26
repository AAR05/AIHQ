/**
 * Sessions hold one transcript per integration, so every follow-up prompt
 * continues each agent's own thread without leaving the board.
 */
import crypto from 'node:crypto';

export function createSessions(store) {
  function paneKey(integrationId) {
    return integrationId;
  }

  return {
    list() {
      return store.listSessions().map((s) => ({
        id: s.id,
        title: s.title,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
        panes: Object.keys(s.panes || {}).length,
      }));
    },

    get(id) {
      return store.getSession(id);
    },

    ensure(id) {
      const existing = id ? store.getSession(id) : null;
      if (existing) return existing;
      const session = {
        id: store.newId('ses'),
        title: 'Untitled session',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        panes: {},
      };
      store.addSession(session);
      return session;
    },

    pane(session, integrationId, model) {
      const key = paneKey(integrationId);
      if (!session.panes[key]) {
        session.panes[key] = { integrationId, model: model || '', messages: [] };
      }
      session.panes[key].model = model || session.panes[key].model || '';
      return session.panes[key];
    },

    addUser(session, integrationId, text) {
      const pane = this.pane(session, integrationId);
      pane.messages.push({ role: 'user', text, at: Date.now() });
      this.touch(session, text);
      store.save();
    },

    addAssistant(session, integrationId, text, meta = {}) {
      const pane = this.pane(session, integrationId);
      pane.messages.push({ role: 'assistant', text, at: Date.now(), ...meta });
      this.touch(session);
      store.save();
    },

    history(session, integrationId, limit = 16) {
      const pane = session.panes[paneKey(integrationId)];
      if (!pane) return [];
      return pane.messages
        .filter((m) => m.text)
        .slice(-limit)
        .map((m) => ({ role: m.role, content: m.text }));
    },

    touch(session, seed) {
      session.updatedAt = Date.now();
      if (seed && (session.title === 'Untitled session' || !session.title)) {
        session.title = seed.replace(/\s+/g, ' ').trim().slice(0, 70) || 'Untitled session';
      }
    },

    id() {
      return crypto.randomBytes(6).toString('hex');
    },
  };
}

/** CLI agents are stateless per call, so hand them the transcript inline. */
export function compileCliPrompt(messages) {
  if (!messages.length) return '';
  if (messages.length === 1) return messages[0].content;
  const last = messages[messages.length - 1];
  const prior = messages
    .slice(0, -1)
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`)
    .join('\n\n');
  return `Earlier in this conversation:\n\n${prior}\n\n---\n\nUser: ${last.content}`;
}
