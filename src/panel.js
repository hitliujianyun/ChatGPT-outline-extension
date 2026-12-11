(function (root) {
  'use strict';

  const ns = (root.ChatOutline = root.ChatOutline || {});
  const MAX_LEVEL = 6;

  const STYLE = `
    :host { all: initial; }
    .root {
      --bg: #ffffff; --fg: #1f2328; --muted: #6b7280; --border: rgba(0, 0, 0, 0.1);
      --hover: rgba(0, 0, 0, 0.05); --accent: #10a37f; --active: rgba(16, 163, 127, 0.12);
      position: fixed; top: 72px; right: 16px; z-index: 2147483000;
      font: 13px/1.45 system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      color: var(--fg);
    }
    .root.dark {
      --bg: #212121; --fg: #ececec; --muted: #a3a3a3; --border: rgba(255, 255, 255, 0.12);
      --hover: rgba(255, 255, 255, 0.06); --active: rgba(16, 163, 127, 0.22);
    }
    .panel {
      width: 288px; max-height: calc(100vh - 150px); display: flex; flex-direction: column;
      background: var(--bg); border: 1px solid var(--border); border-radius: 12px;
      box-shadow: 0 6px 24px rgba(0, 0, 0, 0.12); overflow: hidden;
    }
    .root.collapsed .panel { display: none; }
    .fab {
      display: none; writing-mode: vertical-rl; letter-spacing: 2px; padding: 10px 6px;
      background: var(--bg); color: var(--fg); border: 1px solid var(--border); border-radius: 10px;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.12); cursor: pointer; font: inherit;
    }
    .root.collapsed .fab { display: block; }
    .header { display: flex; align-items: center; gap: 6px; padding: 10px 10px 6px 14px; }
    .title { font-weight: 600; font-size: 14px; flex: 1; }
    .count { color: var(--muted); font-weight: 400; font-size: 12px; margin-left: 6px; }
    .icon {
      width: 26px; height: 26px; border: 0; border-radius: 6px; background: transparent; color: var(--muted);
      cursor: pointer; font-size: 15px; line-height: 26px; padding: 0;
    }
    .icon:hover { background: var(--hover); color: var(--fg); }
    .levels { display: flex; align-items: center; gap: 4px; padding: 0 14px 8px; }
    .levels-label { color: var(--muted); font-size: 12px; margin-right: 4px; }
    .level {
      flex: 1; height: 22px; border: 1px solid var(--border); border-radius: 6px; background: transparent;
      color: var(--fg); cursor: pointer; font: inherit; font-size: 12px; padding: 0;
    }
    .level:hover { background: var(--hover); }
    .level[aria-pressed="true"] { background: var(--accent); border-color: var(--accent); color: #fff; }
    .list { overflow-y: auto; padding: 4px 6px 8px; border-top: 1px solid var(--border); flex: 1; overscroll-behavior: contain; }
    .item {
      display: flex; gap: 6px; width: 100%; border: 0; background: transparent; color: var(--fg); text-align: left;
      font: inherit; padding: 4px 8px; border-radius: 6px; cursor: pointer; border-left: 2px solid transparent;
    }
    .item:hover { background: var(--hover); }
    .item.active { background: var(--active); border-left-color: var(--accent); }
    .item { gap: 2px; align-items: center; }
    .caret {
      flex: none; width: 16px; height: 18px; line-height: 18px; text-align: center; border-radius: 4px;
      color: var(--muted); font-size: 11px;
    }
    .caret:not(.none):hover { background: var(--hover); color: var(--fg); }
    .item .num { margin-right: 4px; }
    .item .text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; flex: 1; }
    .item.prompt { font-weight: 600; margin-top: 4px; }
    .item.prompt .num { color: var(--accent); font-variant-numeric: tabular-nums; min-width: 18px; }
    .item.heading { color: var(--muted); font-size: 12.5px; }
    .item.heading.d1 { color: var(--fg); }
    .empty { color: var(--muted); padding: 16px 10px; text-align: center; }
    .status { color: var(--muted); font-size: 11.5px; padding: 6px 14px 8px; border-top: 1px solid var(--border); }
    .status.warn { color: #b45309; }
    .root.dark .status.warn { color: #f59e0b; }
  `;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  class Panel {
    constructor({ onJump, onToggle, onLevelChange, onRefresh, onCollapsedChange }) {
      this.handlers = { onJump, onToggle, onLevelChange, onRefresh, onCollapsedChange };
      this.items = [];
      this.rows = new Map();
      this.activeId = null;
      this.hovering = false;
      this.build();
    }

    build() {
      this.host = el('div');
      this.host.id = 'chat-outline-host';
      const shadow = this.host.attachShadow({ mode: 'open' });
      shadow.appendChild(el('style', '', STYLE));

      this.root = el('div', 'root');
      const panel = el('div', 'panel');

      const header = el('div', 'header');
      const title = el('div', 'title', '会话大纲');
      this.countEl = el('span', 'count');
      title.appendChild(this.countEl);
      const refresh = el('button', 'icon', '↻');
      refresh.title = '重新读取大纲';
      refresh.addEventListener('click', () => this.handlers.onRefresh());
      const collapse = el('button', 'icon', '⇥');
      collapse.title = '收起';
      collapse.addEventListener('click', () => this.handlers.onCollapsedChange(true));
      header.append(title, refresh, collapse);

      const levels = el('div', 'levels');
      levels.title = '0：只显示提问；1–6：显示到回答中的第 N 级标题';
      levels.appendChild(el('span', 'levels-label', '展开'));
      this.levelButtons = [];
      for (let level = 0; level <= MAX_LEVEL; level++) {
        const button = el('button', 'level', String(level));
        button.addEventListener('click', () => this.handlers.onLevelChange(level));
        this.levelButtons.push(button);
        levels.appendChild(button);
      }

      this.list = el('div', 'list');
      this.list.addEventListener('mouseenter', () => (this.hovering = true));
      this.list.addEventListener('mouseleave', () => (this.hovering = false));
      this.list.addEventListener('click', (event) => {
        const row = event.target.closest('.item');
        const item = row && this.items[Number(row.dataset.index)];
        if (!item) return;
        if (event.target.closest('.caret:not(.none)')) this.handlers.onToggle(item);
        else this.handlers.onJump(item);
      });

      this.statusEl = el('div', 'status');
      panel.append(header, levels, this.list, this.statusEl);

      const fab = el('button', 'fab', '大纲');
      fab.title = '展开会话大纲';
      fab.addEventListener('click', () => this.handlers.onCollapsedChange(false));

      this.root.append(panel, fab);
      shadow.appendChild(this.root);
    }

    attach() {
      if (!this.host.isConnected) document.documentElement.appendChild(this.host);
    }

    setTheme(dark) {
      this.root.classList.toggle('dark', dark);
    }

    setCollapsed(collapsed) {
      this.root.classList.toggle('collapsed', collapsed);
    }

    setLevel(level) {
      this.levelButtons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === level)));
    }

    setStatus(text, warn = false) {
      this.statusEl.textContent = text;
      this.statusEl.classList.toggle('warn', warn);
    }

    /**
     * rows: [{ item, hasChildren, open }] to display; promptCount: number of turns.
     * numbered: false when turn numbers are not absolute (page-only data).
     */
    setItems(rows, promptCount, numbered) {
      const items = rows.map((r) => r.item);
      this.items = items;
      this.rows.clear();
      this.countEl.textContent = promptCount ? `${promptCount} 问` : '';
      const fragment = document.createDocumentFragment();
      rows.forEach(({ item, hasChildren, open }, index) => {
        const row = el('button', `item ${item.kind} d${item.depth}`);
        row.dataset.index = String(index);
        row.title = item.text.length > 300 ? `${item.text.slice(0, 300)}…` : item.text;
        row.style.paddingLeft = `${2 + item.depth * 14}px`;
        const caret = el('span', hasChildren ? 'caret' : 'caret none', hasChildren ? (open ? '▾' : '▸') : '');
        if (hasChildren) caret.title = open ? '折叠' : '展开下一层';
        row.appendChild(caret);
        if (item.kind === 'prompt') row.appendChild(el('span', 'num', numbered ? String(item.turnIndex + 1) : '•'));
        row.appendChild(el('span', 'text', item.text));
        this.rows.set(item.id, row);
        fragment.appendChild(row);
      });
      this.list.replaceChildren(fragment);
      if (!items.length) this.list.appendChild(el('div', 'empty', '当前页面还没有对话内容'));
      this.activeRow = null;
      this.setActive(this.activeId, this.activeOrder);
    }

    /**
     * Highlights the row for `id`; if that row is hidden by the level filter,
     * highlights the nearest visible row before it. `order` maps ids to their
     * position in the full outline.
     */
    setActive(id, order) {
      this.activeOrder = order;
      let rowId = id;
      if (id && !this.rows.has(id) && order && order.has(id)) {
        const position = order.get(id);
        rowId = null;
        for (const item of this.items) {
          if (order.get(item.id) <= position) rowId = item.id;
          else break;
        }
      }
      if (this.activeRow) this.activeRow.classList.remove('active');
      this.activeId = id;
      const row = rowId && this.rows.get(rowId);
      this.activeRow = row || null;
      if (!row) return;
      row.classList.add('active');
      if (!this.hovering) {
        const listRect = this.list.getBoundingClientRect();
        const rowRect = row.getBoundingClientRect();
        if (rowRect.top < listRect.top || rowRect.bottom > listRect.bottom) {
          this.list.scrollTop += rowRect.top - listRect.top - listRect.height / 3;
        }
      }
    }
  }

  ns.Panel = Panel;
})(globalThis);
