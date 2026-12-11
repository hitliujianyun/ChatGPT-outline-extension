(function (root) {
  'use strict';

  if (root.__chatOutlineStarted) return;
  root.__chatOutlineStarted = true;

  const { outline, alignment, sites, Navigator, Panel } = root.ChatOutline;
  const site = Object.values(sites).map((s) => s.page).find((page) => page.matches(location));
  if (!site) return;
  const api = sites[site.id].api.createClient({
    fetch: (...args) => fetch(...args),
    origin: location.origin,
    extraHeaders: site.apiHeaders,
  });

  const TICK_MS = 1000;
  const RELOAD_AFTER_REPLY_MS = 1200;
  const MIN_AUTO_RELOAD_GAP_MS = 8000;
  const DEFAULT_LEVEL = 2;

  const state = {
    path: location.pathname,
    toggles: new Map(),
    conversationId: site.getConversationId(location),
    turns: [],
    items: [],
    order: new Map(),
    source: 'none',
    level: DEFAULT_LEVEL,
    collapsed: false,
    loadSeq: 0,
    generating: false,
    lastAutoReload: 0,
    lastUnknownPrompt: null,
    domDirty: false,
    tick: 0,
    status: ['', false],
  };

  const storage = root.chrome && chrome.storage && chrome.storage.local;
  const navigator_ = new Navigator(site);
  const panel = new Panel({
    onJump(item) {
      panel.setActive(item.id, state.order);
      navigator_.jumpTo(item, (text) => panel.setStatus(text)).then(() => {
        panel.setStatus(...state.status);
        updateActive();
      });
    },
    onToggle(item) {
      const row = outline.visibleOutline(state.items, state.level, state.toggles).find((r) => r.item.id === item.id);
      state.toggles.set(item.id, !(row && row.open));
      render();
    },
    onLevelChange(level) {
      state.level = level;
      state.toggles.clear();
      panel.setLevel(level);
      render();
      if (storage) storage.set({ level });
    },
    onRefresh: () => reload(),
    onCollapsedChange(collapsed) {
      state.collapsed = collapsed;
      panel.setCollapsed(collapsed);
      if (storage) storage.set({ collapsed });
      if (!collapsed) updateActive();
    },
  });

  function render() {
    panel.setItems(outline.visibleOutline(state.items, state.level, state.toggles), state.turns.length, state.source === 'api');
  }

  function setModel(turns, source) {
    state.turns = turns;
    state.source = source;
    state.items = outline.buildOutline(turns);
    state.order = new Map(state.items.map((item, i) => [item.id, i]));
    navigator_.setTurns(turns);
    render();
    if (source === 'api' && turns.partial) setStatus(`会话较长，仅读取到最近 ${turns.length} 轮`, true);
    else if (source === 'api') setStatus('已读取完整会话');
    else if (state.conversationId) setStatus('会话接口不可用，仅显示页面已加载的内容', true);
    else setStatus('显示页面中的内容');
    updateActive();
  }

  function setStatus(text, warn = false) {
    state.status = [text, warn];
    panel.setStatus(text, warn);
  }

  function useDomModel(force) {
    state.domDirty = false;
    const turns = alignment.turnsFromSnapshot(site.snapshot());
    if (!force && state.source === 'dom' && JSON.stringify(turns) === JSON.stringify(state.turns)) return;
    setModel(turns, 'dom');
  }

  async function reload() {
    const seq = ++state.loadSeq;
    state.conversationId = site.getConversationId(location);
    if (!state.conversationId) {
      useDomModel(true);
      return;
    }
    setStatus('正在读取会话…');
    try {
      const turns = await api.loadTurns(state.conversationId);
      if (seq === state.loadSeq) setModel(turns, 'api');
    } catch (error) {
      if (seq !== state.loadSeq) return;
      console.warn('[会话大纲] 读取会话接口失败，改用页面内容：', error);
      useDomModel(true);
    }
  }

  function autoReload() {
    const now = Date.now();
    if (now - state.lastAutoReload < MIN_AUTO_RELOAD_GAP_MS) return;
    state.lastAutoReload = now;
    reload();
  }

  function updateActive() {
    if (state.collapsed || navigator_.jumping || !state.turns.length) return;
    const id = navigator_.activeId();
    if (id) panel.setActive(id, state.order);
  }

  /**
   * True when the newest rendered prompt is missing from the outline, e.g. a
   * reply finished without the stop button being detected. Each unknown
   * prompt triggers at most one reload.
   */
  function hasUnknownLatestPrompt() {
    const users = site.snapshot().filter((e) => e.type === 'user' && (e.text || e.id));
    if (!users.length) return false;
    const latest = users[users.length - 1];
    const key = latest.id || latest.text;
    if (key === state.lastUnknownPrompt) return false;
    const known = latest.id
      ? state.turns.some((t) => t.ids && t.ids.includes(latest.id))
      : alignment.alignAnchors(state.turns.map((t) => t.prompt), [latest.text])[0] >= 0;
    if (!known) state.lastUnknownPrompt = key;
    return !known;
  }

  function tick() {
    state.tick++;
    panel.attach();
    panel.setTheme(site.isDarkTheme());

    if (location.pathname !== state.path) {
      state.path = location.pathname;
      state.toggles.clear();
      panel.setActive(null);
      reload();
      return;
    }

    const generating = site.isGenerating();
    if (state.generating && !generating) setTimeout(reload, RELOAD_AFTER_REPLY_MS);
    state.generating = generating;
    if (generating) return;

    if (state.source === 'dom' && state.domDirty) useDomModel();
    else if (state.source === 'api' && state.tick % 3 === 0 && hasUnknownLatestPrompt()) autoReload();
  }

  let scrollTimer = null;
  function onScroll() {
    if (scrollTimer) return;
    scrollTimer = setTimeout(() => {
      scrollTimer = null;
      updateActive();
    }, 200);
  }

  async function start() {
    if (storage) {
      const saved = await storage.get(['level', 'collapsed']);
      if (Number.isInteger(saved.level) && saved.level >= 0 && saved.level <= 6) state.level = saved.level;
      state.collapsed = saved.collapsed === true;
    }
    panel.setLevel(state.level);
    panel.setCollapsed(state.collapsed);
    panel.setTheme(site.isDarkTheme());
    panel.attach();

    new MutationObserver(() => (state.domDirty = true)).observe(document.body, { childList: true, subtree: true });
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    setInterval(tick, TICK_MS);
    reload();
  }

  start();
})(globalThis);
