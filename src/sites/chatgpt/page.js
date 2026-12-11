(function (root) {
  'use strict';

  const ns = (root.ChatOutline = root.ChatOutline || {});
  ns.sites = ns.sites || {};
  ns.sites.chatgpt = ns.sites.chatgpt || {};

  const USER_SELECTOR = [
    '[data-message-role="user"]',
    '[data-message-author-role="user"]',
    '[data-content-search-unit-key$=":user"]',
    '[data-content-search-unit-key$=":u"]',
  ].join(', ');
  const ASSISTANT_SELECTOR = [
    '[data-message-role="assistant"]',
    '[data-message-author-role="assistant"]',
    '[data-content-search-unit-key$=":assistant"]',
    '[data-chatgpt-assistant-response]',
  ].join(', ');
  const USER_TEXT_SELECTOR = '[data-user-message-copy], .whitespace-pre-wrap';
  const HEADING_SELECTOR = 'h1, h2, h3, h4, h5, h6';
  const SKIP_TEXT_SELECTOR = '.sr-only, .katex-mathml, button, script, style, [aria-hidden="true"]';
  const SURFACE_SELECTOR = 'main, [role="main"]';
  const MESSAGE_SELECTOR = '[data-message-role], [data-message-author-role], [data-turn-key], [data-turn-id-container]';
  const SCROLL_SELECTORS = [
    '.thread-scroll-container',
    '[data-app-action-timeline-scroll]',
    '[data-app-actiontimeline-scroll]',
    'div[role="main"][class*="overflow-y-auto"]',
    'main [class*="scrollbar-gutter"]',
  ];
  const STOP_SELECTORS = [
    '[data-testid="stop-button"]',
    'form button[aria-label*="Stop" i]',
    'form button[aria-label*="停止"]',
    '[data-chatgpt-composer] button[aria-label*="Stop" i]',
    '[data-chatgpt-composer] button[aria-label*="停止"]',
  ];
  const CONVERSATION_ID_RE = /\/c\/([A-Za-z0-9-]{8,})/;

  const userTextCache = new WeakMap();

  function matches(loc) {
    return /(^|\.)chatgpt\.com$|^chat\.openai\.com$/.test(loc.hostname);
  }

  function getConversationId(loc) {
    const m = CONVERSATION_ID_RE.exec(loc.pathname);
    return m ? m[1] : null;
  }

  function apiHeaders() {
    const headers = { 'oai-language': document.documentElement.lang || navigator.language || 'en-US' };
    try {
      const raw = localStorage.getItem('_account');
      const account = raw ? JSON.parse(raw) : null;
      if (typeof account === 'string' && account && account !== 'personal') headers['chatgpt-account-id'] = account;
    } catch (_) {
      // Missing or malformed workspace selection: use the personal account.
    }
    const did = /(?:^|;\s*)oai-did=([^;]+)/.exec(document.cookie);
    if (did) headers['oai-device-id'] = decodeURIComponent(did[1]);
    return headers;
  }

  function isDarkTheme() {
    const html = document.documentElement;
    if (html.classList.contains('dark')) return true;
    if (html.classList.contains('light')) return false;
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  function isGenerating() {
    return STOP_SELECTORS.some((sel) => document.querySelector(sel));
  }

  function innermost(selector) {
    return [...document.querySelectorAll(selector)].filter((el) => !el.querySelector(selector));
  }

  function makeSurfaceCheck() {
    const cache = new Map();
    return (el) => {
      if (el.closest('[hidden], [inert]')) return false;
      const surface = el.closest(SURFACE_SELECTOR);
      if (!surface) return true;
      if (!cache.has(surface)) {
        const rect = surface.getBoundingClientRect();
        cache.set(surface, rect.width > 0 && rect.height > 0);
      }
      return cache.get(surface);
    };
  }

  function visibleText(el) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const skipped = node.parentElement && node.parentElement.closest(SKIP_TEXT_SELECTOR);
        return skipped && el.contains(skipped) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
      },
    });
    let text = '';
    while (walker.nextNode()) text += walker.currentNode.nodeValue;
    return text.replace(/\s+/g, ' ').trim();
  }

  function userText(el) {
    const cached = userTextCache.get(el);
    if (cached) return cached;
    const blocks = el.querySelectorAll(USER_TEXT_SELECTOR);
    let text = blocks.length ? [...blocks].map(visibleText).join(' ').trim() : visibleText(el);
    if (!text) {
      const turn = el.closest('[data-turn-key]');
      const bubble = turn && turn.querySelector('[data-user-message-bubble]');
      if (bubble) text = visibleText(bubble);
    }
    if (text) userTextCache.set(el, text);
    return text;
  }

  function messageIds(el) {
    const list = el.closest('[data-chatgpt-search-message-ids]');
    if (list) {
      const ids = list.getAttribute('data-chatgpt-search-message-ids').split(/\s+/).filter(Boolean);
      if (ids.length) return ids;
    }
    const holder = el.closest('[data-message-id]');
    const id = (holder && holder.getAttribute('data-message-id')) || el.id;
    return id ? [id] : [];
  }

  /** Prompts, replies and reply headings currently rendered, in document order. */
  function snapshot() {
    const visible = makeSurfaceCheck();
    const entries = [];
    for (const el of innermost(USER_SELECTOR)) {
      if (!visible(el)) continue;
      const ids = messageIds(el);
      entries.push({ type: 'user', el, id: ids[0] || '', ids, text: userText(el) });
    }
    for (const reply of innermost(ASSISTANT_SELECTOR)) {
      if (!visible(reply)) continue;
      const ids = messageIds(reply);
      entries.push({ type: 'reply', el: reply, id: ids[0] || '', ids });
      for (const h of reply.querySelectorAll(HEADING_SELECTOR)) {
        if (h.closest('pre, code')) continue;
        const text = visibleText(h);
        if (text) entries.push({ type: 'heading', el: h, text, level: Number(h.tagName[1]) });
      }
    }
    entries.sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    return entries;
  }

  function isScrollable(el) {
    const style = getComputedStyle(el);
    return /(auto|scroll|overlay)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 10;
  }

  /**
   * ChatGPT pins the transcript to the bottom until it sees a wheel, touch or
   * key gesture inside it, and undoes programmatic scrolls while pinned. A
   * wheel event from inside the transcript releases the pin like a user would.
   */
  function releaseScrollLock() {
    const inside = document.querySelector(MESSAGE_SELECTOR);
    if (inside) inside.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -1 }));
  }

  let cachedScroller = null;

  function findScrollContainer(fromEl) {
    for (let el = fromEl && fromEl.parentElement; el && el !== document.body; el = el.parentElement) {
      if (isScrollable(el)) return el;
    }
    const root = document.scrollingElement || document.documentElement;
    if (root.scrollHeight > root.clientHeight + 10) return root;
    for (const sel of SCROLL_SELECTORS) {
      const el = [...document.querySelectorAll(sel)].find(isScrollable);
      if (el) return el;
    }
    return null;
  }

  function getScrollContainer(fromEl) {
    if (fromEl) {
      const found = findScrollContainer(fromEl);
      if (found) return (cachedScroller = found);
    }
    if (cachedScroller && cachedScroller.isConnected && cachedScroller.scrollHeight > cachedScroller.clientHeight + 10) {
      return cachedScroller;
    }
    cachedScroller = findScrollContainer(null);
    return cachedScroller || document.scrollingElement || document.documentElement;
  }

  ns.sites.chatgpt.page = {
    id: 'chatgpt',
    matches,
    getConversationId,
    apiHeaders,
    isDarkTheme,
    isGenerating,
    snapshot,
    getScrollContainer,
    releaseScrollLock,
  };
})(globalThis);
