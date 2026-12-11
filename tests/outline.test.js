const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseMarkdownHeadings,
  stripInlineMarkdown,
  buildOutline,
  visibleOutline,
  textsMatch,
} = require('../src/core/outline.js');

test('parseMarkdownHeadings reads ATX headings with levels', () => {
  const md = '# 总览\n正文\n## 第一步 ##\n### 细节\n#### 更深';
  assert.deepEqual(parseMarkdownHeadings(md), [
    { level: 1, text: '总览' },
    { level: 2, text: '第一步' },
    { level: 3, text: '细节' },
    { level: 4, text: '更深' },
  ]);
});

test('parseMarkdownHeadings ignores fenced code, hashtags and empty headings', () => {
  const md = [
    '## 真标题',
    '```bash',
    '# 这是注释',
    '```',
    '~~~',
    '## 也是代码',
    '~~~',
    '#hashtag',
    '##',
    '    ## 缩进代码',
    '### 结尾标题',
  ].join('\n');
  assert.deepEqual(parseMarkdownHeadings(md), [
    { level: 2, text: '真标题' },
    { level: 3, text: '结尾标题' },
  ]);
});

test('parseMarkdownHeadings keeps fence open until a matching closing fence', () => {
  const md = '````\n```\n## 仍在代码里\n````\n## 代码外';
  assert.deepEqual(parseMarkdownHeadings(md), [{ level: 2, text: '代码外' }]);
});

test('parseMarkdownHeadings reads headings inside blockquotes', () => {
  assert.deepEqual(parseMarkdownHeadings('> ## 引用标题'), [{ level: 2, text: '引用标题' }]);
});

test('stripInlineMarkdown removes inline formatting but keeps code and identifiers', () => {
  assert.equal(stripInlineMarkdown('**Step 1:** 安装 `npm_pkg`'), 'Step 1: 安装 npm_pkg');
  assert.equal(stripInlineMarkdown('[文档](https://a.b) 与 ![图](x.png)'), '文档 与 图');
  assert.equal(stripInlineMarkdown('my_var 和 _强调_ 与 *斜体*'), 'my_var 和 强调 与 斜体');
  assert.equal(stripInlineMarkdown('`<div>` 标签'), '<div> 标签');
  assert.equal(stripInlineMarkdown('能量 \\(E=mc^2\\)'), '能量 E=mc^2');
  assert.equal(stripInlineMarkdown('结论\ue200cite\ue202turn0search1\ue201'), '结论');
});

test('buildOutline normalizes heading depth per reply', () => {
  const items = buildOutline([
    { prompt: '问题一', headings: [{ level: 2, text: 'A' }, { level: 4, text: 'B' }, { level: 2, text: 'C' }] },
    { prompt: '问题二', headings: [{ level: 1, text: 'D' }, { level: 3, text: 'E' }] },
  ]);
  assert.deepEqual(
    items.map((i) => [i.id, i.kind, i.depth, i.text]),
    [
      ['p:0', 'prompt', 0, '问题一'],
      ['h:0:0', 'heading', 1, 'A'],
      ['h:0:1', 'heading', 2, 'B'],
      ['h:0:2', 'heading', 1, 'C'],
      ['p:1', 'prompt', 0, '问题二'],
      ['h:1:0', 'heading', 1, 'D'],
      ['h:1:1', 'heading', 2, 'E'],
    ],
  );
  assert.equal(items[2].turnIndex, 0);
  assert.equal(items[2].headingIndex, 1);
});

test('buildOutline gives prompts without text a placeholder', () => {
  const [item] = buildOutline([{ prompt: '  ', headings: [] }]);
  assert.equal(item.text, '（无文字内容）');
});

test('visibleOutline follows the level and per-item toggles', () => {
  const items = buildOutline([
    { prompt: 'Q1', headings: [{ level: 2, text: 'A' }, { level: 3, text: 'A1' }, { level: 2, text: 'B' }] },
    { prompt: 'Q2', headings: [{ level: 2, text: 'C' }] },
  ]);
  const view = (level, overrides) =>
    visibleOutline(items, level, new Map(overrides)).map(({ item, open, hasChildren }) => `${item.text}${hasChildren ? (open ? '-' : '+') : ''}`);

  assert.deepEqual(view(0, []), ['Q1+', 'Q2+']);
  assert.deepEqual(view(1, []), ['Q1-', 'A+', 'B', 'Q2-', 'C']);
  assert.deepEqual(view(6, []), ['Q1-', 'A-', 'A1', 'B', 'Q2-', 'C']);
  assert.deepEqual(view(0, [['p:0', true]]), ['Q1-', 'A+', 'B', 'Q2+']);
  assert.deepEqual(view(0, [['p:0', true], ['h:0:0', true]]), ['Q1-', 'A-', 'A1', 'B', 'Q2+']);
  assert.deepEqual(view(6, [['p:1', false]]), ['Q1-', 'A-', 'A1', 'B', 'Q2+']);
});

test('visibleOutline attaches skipped-level headings to the nearest shallower heading', () => {
  const items = buildOutline([
    { prompt: 'Q', headings: [{ level: 2, text: 'A' }, { level: 4, text: 'deep' }, { level: 3, text: 'mid' }] },
  ]);
  const texts = (level) => visibleOutline(items, level, new Map()).map((v) => v.item.text);
  assert.deepEqual(texts(1), ['Q', 'A']);
  assert.deepEqual(texts(2), ['Q', 'A', 'mid']);
  assert.deepEqual(texts(3), ['Q', 'A', 'deep', 'mid']);
});

test('textsMatch tolerates whitespace, case and rendered math differences', () => {
  assert.ok(textsMatch('Hello  World', 'hello world'));
  assert.ok(textsMatch('能量 E=mc^2', '能量 E=mc2'));
  assert.ok(textsMatch('这是一个很长的问题，后面还有很多内容', '这是一个很长的问题，后面还有很多内容……被截断'));
  assert.ok(!textsMatch('继续', '继续写'));
  assert.ok(!textsMatch('', ''));
  assert.ok(!textsMatch('问题一', '问题二'));
});
