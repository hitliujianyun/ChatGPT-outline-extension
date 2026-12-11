(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.ChatOutline = root.ChatOutline || {}).outline = factory();
})(globalThis, function () {
  'use strict';

  const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
  const ATX_RE = /^ {0,3}(#{1,6})(?=[ \t]|$)(.*)$/;
  const BLOCKQUOTE_RE = /^ {0,3}(?:> ?)+/;
  const MATCH_PREFIX = 48;
  const MIN_PREFIX = 6;

  function parseMarkdownHeadings(markdown) {
    const headings = [];
    let fence = null;
    for (const rawLine of String(markdown || '').split(/\r?\n/)) {
      const line = rawLine.replace(BLOCKQUOTE_RE, '');
      const fenceMatch = FENCE_RE.exec(line);
      if (fence) {
        if (fenceMatch && fenceMatch[1][0] === fence.char && fenceMatch[1].length >= fence.length && !fenceMatch[2].trim()) {
          fence = null;
        }
        continue;
      }
      if (fenceMatch && !(fenceMatch[1][0] === '`' && fenceMatch[2].includes('`'))) {
        fence = { char: fenceMatch[1][0], length: fenceMatch[1].length };
        continue;
      }
      const atx = ATX_RE.exec(line);
      if (!atx) continue;
      const body = atx[2].replace(/(?:^|[ \t]+)#+[ \t]*$/, '');
      const text = stripInlineMarkdown(body);
      if (text) headings.push({ level: atx[1].length, text });
    }
    return headings;
  }

  function stripInlineMarkdown(input) {
    const codeSpans = [];
    let s = String(input || '')
      .replace(/\ue200[^\ue201]*\ue201/g, '')
      .replace(/[\ue000-\uf8ff]/g, '')
      .replace(/(`+)([\s\S]+?)\1/g, (_, __, code) => {
        codeSpans.push(code.trim());
        return `\u0000${codeSpans.length - 1}\u0000`;
      });
    s = s
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
      .replace(/<\/?[a-zA-Z][^>]*>/g, '')
      .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
      .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '$1')
      .replace(/\*(?=\S)([^*]*?\S)\*/g, '$1')
      .replace(/(^|[^\p{L}\p{N}_])_(?=\S)([^_]*?\S)_(?=[^\p{L}\p{N}_]|$)/gu, '$1$2')
      .replace(/\\\(([\s\S]*?)\\\)/g, '$1')
      .replace(/\$([^$\n]+)\$/g, '$1')
      .replace(/\\([\\`*_{}[\]()#+\-.!|~>])/g, '$1');
    s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => codeSpans[Number(i)]);
    return s.replace(/\s+/g, ' ').trim();
  }

  function buildOutline(turns) {
    const items = [];
    (turns || []).forEach((turn, t) => {
      const prompt = String(turn.prompt || '').replace(/\s+/g, ' ').trim();
      items.push({ id: `p:${t}`, kind: 'prompt', turnIndex: t, depth: 0, level: 0, text: prompt || '（无文字内容）' });
      const headings = turn.headings || [];
      const levels = [...new Set(headings.map((h) => h.level))].sort((a, b) => a - b);
      headings.forEach((h, j) => {
        items.push({
          id: `h:${t}:${j}`,
          kind: 'heading',
          turnIndex: t,
          headingIndex: j,
          headingCount: headings.length,
          level: h.level,
          depth: levels.indexOf(h.level) + 1,
          text: h.text,
        });
      });
    });
    return items;
  }

  /**
   * Rows to display. A child is shown when its parent is shown and either the
   * parent's toggle (overrides: id -> boolean) says so or, without a toggle,
   * the child's depth is within `level`. Returns [{ item, hasChildren, open }].
   */
  function visibleOutline(items, level, overrides) {
    const parentOf = new Map();
    const withChildren = new Set();
    let stack = [];
    for (const item of items) {
      if (item.kind === 'prompt') {
        stack = [item];
        continue;
      }
      while (stack.length > 1 && stack[stack.length - 1].depth >= item.depth) stack.pop();
      const parent = stack[stack.length - 1];
      if (parent) {
        parentOf.set(item.id, parent.id);
        withChildren.add(parent.id);
      }
      stack.push(item);
    }

    const shown = new Set();
    const open = new Set();
    for (const item of items) {
      const parentId = parentOf.get(item.id);
      let show = true;
      if (parentId) {
        const toggle = overrides.get(parentId);
        show = shown.has(parentId) && (toggle === undefined ? item.depth <= level : toggle);
      }
      if (!show) continue;
      shown.add(item.id);
      if (parentId) open.add(parentId);
    }
    return items
      .filter((item) => shown.has(item.id))
      .map((item) => ({ item, hasChildren: withChildren.has(item.id), open: open.has(item.id) }));
  }

  function normalizeForMatch(text) {
    return String(text || '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\s\u200b-\u200d\ufeff]+/g, '')
      .replace(/[*_`~#>|\\^{}$]/g, '');
  }

  function normalizedMatch(x, y) {
    if (!x || !y) return false;
    if (x === y) return true;
    const n = Math.min(x.length, y.length, MATCH_PREFIX);
    return n >= MIN_PREFIX && x.slice(0, n) === y.slice(0, n);
  }

  function textsMatch(a, b) {
    return normalizedMatch(normalizeForMatch(a), normalizeForMatch(b));
  }

  return {
    parseMarkdownHeadings,
    stripInlineMarkdown,
    buildOutline,
    visibleOutline,
    normalizeForMatch,
    normalizedMatch,
    textsMatch,
  };
});
