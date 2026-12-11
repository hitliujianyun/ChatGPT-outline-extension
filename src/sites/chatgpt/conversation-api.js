(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../../core/outline.js'));
  else {
    const ns = (root.ChatOutline = root.ChatOutline || {});
    ns.sites = ns.sites || {};
    ns.sites.chatgpt = ns.sites.chatgpt || {};
    ns.sites.chatgpt.api = factory(ns.outline);
  }
})(globalThis, function (outline) {
  'use strict';

  const TEXT_TYPES = new Set(['text', 'multimodal_text']);
  const PAGE_TURNS = 100;
  const REQUEST_TIMEOUT_MS = 45000;
  const TOKEN_FALLBACK_TTL = 5 * 60 * 1000;
  const TOKEN_EXPIRY_MARGIN = 5 * 60 * 1000;

  function normalizeMessage(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const content = raw.content || {};
    const metadata = raw.metadata || {};
    let text = '';
    if (Array.isArray(content.parts)) text = content.parts.filter((p) => typeof p === 'string').join('\n\n');
    else if (typeof content.text === 'string') text = content.text;
    return {
      id: raw.id || '',
      role: (raw.author && raw.author.role) || '',
      contentType: content.content_type || '',
      recipient: raw.recipient || 'all',
      hidden: Boolean(metadata.is_visually_hidden_from_conversation),
      text,
    };
  }

  function turnsFromMessages(messages) {
    const turns = [];
    let current = null;
    for (const m of messages) {
      if (!m || m.hidden) continue;
      if (m.role === 'user' && TEXT_TYPES.has(m.contentType)) {
        current = { prompt: m.text.replace(/\s+/g, ' ').trim(), ids: m.id ? [m.id] : [], parts: [] };
        turns.push(current);
      } else if (current && m.role !== 'user' && m.role !== 'system') {
        if (m.id) current.ids.push(m.id);
        if (m.role === 'assistant' && TEXT_TYPES.has(m.contentType) && m.recipient === 'all' && m.text) {
          current.parts.push(m.text);
        }
      }
    }
    return turns.map((t) => ({
      prompt: t.prompt,
      ids: t.ids,
      headings: outline.parseMarkdownHeadings(t.parts.join('\n\n')),
    }));
  }

  /** Pages arrive newest first; returns normalized messages oldest first. */
  function pagesToMessages(pages) {
    const seen = new Set();
    const result = [];
    for (const page of [...pages].reverse()) {
      for (const raw of page.messages || []) {
        const m = normalizeMessage(raw);
        if (!m) continue;
        if (m.id) {
          if (seen.has(m.id)) continue;
          seen.add(m.id);
        }
        result.push(m);
      }
    }
    return result;
  }

  function mappingToMessages(payload) {
    const mapping = (payload && payload.mapping) || {};
    const chain = [];
    const visited = new Set();
    let id = payload && payload.current_node;
    while (id && mapping[id] && !visited.has(id)) {
      visited.add(id);
      if (mapping[id].message) chain.push(normalizeMessage(mapping[id].message));
      id = mapping[id].parent;
    }
    return chain.reverse().filter(Boolean);
  }

  function withPartial(turns, partial) {
    turns.partial = partial;
    return turns;
  }

  function isPagedPayload(data) {
    return Boolean(data && Array.isArray(data.messages) && data.page_info && typeof data.page_info === 'object');
  }

  function tokenExpiry(token) {
    try {
      const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      const exp = JSON.parse(atob(payload.padEnd(Math.ceil(payload.length / 4) * 4, '='))).exp;
      if (typeof exp === 'number') return exp * 1000 - TOKEN_EXPIRY_MARGIN;
    } catch (_) {
      // Not a JWT; use the fallback lifetime.
    }
    return Date.now() + TOKEN_FALLBACK_TTL;
  }

  function createClient({ fetch, origin, extraHeaders = () => ({}) }) {
    let token = null;
    let tokenExpiresAt = 0;

    async function getToken(force) {
      if (token && !force && Date.now() < tokenExpiresAt) return token;
      const res = await fetch(`${origin}/api/auth/session`, { credentials: 'include' });
      const data = res.ok ? await res.json() : null;
      const value = data && (data.accessToken || data.access_token || data.token || (data.user && data.user.accessToken));
      if (!value) {
        const error = new Error('未登录 ChatGPT 或无法获取访问令牌');
        error.code = 'auth';
        throw error;
      }
      token = value;
      tokenExpiresAt = tokenExpiry(value);
      return token;
    }

    async function getJson(path) {
      for (let attempt = 0; ; attempt++) {
        const auth = await getToken(attempt > 0);
        const res = await fetch(origin + path, {
          credentials: 'include',
          headers: { accept: '*/*', authorization: `Bearer ${auth}`, ...extraHeaders() },
          signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(REQUEST_TIMEOUT_MS) : undefined,
        });
        if ((res.status === 401 || res.status === 403) && attempt === 0) continue;
        if (!res.ok) {
          const error = new Error(`会话接口返回 HTTP ${res.status}`);
          error.status = res.status;
          throw error;
        }
        return res.json();
      }
    }

    /**
     * The paged endpoint returns the newest turns and ignores cursors for
     * older ones, so longer conversations come from the full-tree endpoint.
     * Resolves to turns with `partial` set when only the newest page loaded.
     */
    async function loadTurns(conversationId) {
      const id = encodeURIComponent(conversationId);
      const params = new URLSearchParams({ num_turns: String(PAGE_TURNS), include_has_versions: 'true' });
      let page = null;
      let pageError = null;
      try {
        page = await getJson(`/backend-api/conversations/${id}?${params}`);
        if (!isPagedPayload(page)) throw new Error('会话分页数据格式无法识别');
      } catch (error) {
        if (error.code === 'auth') throw error;
        page = null;
        pageError = error;
      }
      if (page && !page.page_info.has_previous_page) return withPartial(turnsFromMessages(pagesToMessages([page])), false);

      const legacy = await getJson(`/backend-api/conversation/${id}`).catch(() => null);
      if (legacy && legacy.mapping) return withPartial(turnsFromMessages(mappingToMessages(legacy)), false);
      if (page) return withPartial(turnsFromMessages(pagesToMessages([page])), true);
      throw pageError;
    }

    return { loadTurns };
  }

  return { normalizeMessage, turnsFromMessages, pagesToMessages, mappingToMessages, createClient };
});
