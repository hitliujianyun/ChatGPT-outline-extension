const test = require('node:test');
const assert = require('node:assert/strict');
const { alignAnchors, mapSnapshot, turnsFromSnapshot, estimateScrollTop, bracketFraction } = require('../src/core/alignment.js');

test('alignAnchors maps a mounted window in the middle of the conversation', () => {
  const turns = ['问题0', '问题1', '问题2', '问题3', '问题4'].map((p) => `${p}，这里有足够长的文字`);
  assert.deepEqual(alignAnchors(turns, [turns[2], turns[3]]), [2, 3]);
});

test('alignAnchors places duplicate prompts before a unique anchor backwards', () => {
  const turns = ['开始一个长任务吧', '继续', '中间的问题内容', '继续', '继续', '最后一个独特问题'];
  assert.deepEqual(alignAnchors(turns, ['继续', '继续', '最后一个独特问题']), [3, 4, 5]);
});

test('alignAnchors places duplicates after an anchor forwards and leaves unknown text unmatched', () => {
  const turns = ['第一个独特的问题', '继续', '继续', '第二个独特的问题'];
  assert.deepEqual(alignAnchors(turns, ['第一个独特的问题', '继续', '页面里多出来的新问题', '继续']), [0, 1, -1, 2]);
});

test('alignAnchors falls back to order when nothing is unique', () => {
  assert.deepEqual(alignAnchors(['继续', '继续', '继续'], ['继续', '继续']), [0, 1]);
});

const turns = [
  { prompt: '第一个问题的完整文字', headings: [{ level: 2, text: '背景' }, { level: 2, text: '方案' }] },
  { prompt: '第二个问题的完整文字', headings: [{ level: 2, text: '总结' }, { level: 3, text: '细节' }] },
  { prompt: '第三个问题的完整文字', headings: [{ level: 2, text: '附录' }] },
];

test('mapSnapshot maps mounted prompts and headings to outline ids', () => {
  const entries = [
    { type: 'heading', el: 'h-fangan', text: '方案', level: 2 },
    { type: 'user', el: 'u1', text: '第二个问题的完整文字' },
    { type: 'heading', el: 'h-zongjie', text: '总结', level: 2 },
    { type: 'heading', el: 'h-xijie', text: '细节', level: 3 },
    { type: 'user', el: 'u2', text: '第三个问题的完整文字' },
  ];
  const { elements, anchors } = mapSnapshot(turns, entries);
  assert.deepEqual([...elements.entries()], [
    ['h:0:1', 'h-fangan'],
    ['p:1', 'u1'],
    ['h:1:0', 'h-zongjie'],
    ['h:1:1', 'h-xijie'],
    ['p:2', 'u2'],
  ]);
  assert.deepEqual(anchors, [{ turnIndex: 1, el: 'u1' }, { turnIndex: 2, el: 'u2' }]);
});

test('mapSnapshot uses unique heading text when no prompt is mounted', () => {
  const entries = [
    { type: 'heading', el: 'h-zongjie', text: '总结', level: 2 },
    { type: 'heading', el: 'h-xijie', text: '细节', level: 3 },
  ];
  const { elements, anchors } = mapSnapshot(turns, entries);
  assert.deepEqual([...elements.keys()], ['h:1:0', 'h:1:1']);
  assert.deepEqual(anchors, []);
});

test('mapSnapshot skips headings that follow an unknown prompt', () => {
  const entries = [
    { type: 'user', el: 'u0', text: '第一个问题的完整文字' },
    { type: 'user', el: 'ux', text: '不在接口数据里的提问' },
    { type: 'heading', el: 'h-bg', text: '背景', level: 2 },
  ];
  assert.deepEqual([...mapSnapshot(turns, entries).elements.keys()], ['p:0']);
});

test('mapSnapshot prefers message ids over text', () => {
  const withIds = [
    { prompt: '继续', ids: ['u0', 'a0'], headings: [{ level: 2, text: '总结' }] },
    { prompt: '继续', ids: ['u1', 'a1'], headings: [{ level: 2, text: '总结' }] },
  ];
  const entries = [
    { type: 'user', el: 'U1', id: 'u1', text: '继续（页面上的文字略有不同）' },
    { type: 'reply', el: 'A1', id: 'a1' },
    { type: 'heading', el: 'H1', text: '总结', level: 2 },
  ];
  const { elements, anchors } = mapSnapshot(withIds, entries);
  assert.deepEqual([...elements.entries()], [['p:1', 'U1'], ['h:1:0', 'H1']]);
  assert.deepEqual(anchors, [{ turnIndex: 1, el: 'U1' }]);
});

test('mapSnapshot uses the reply id when its prompt is not mounted', () => {
  const withIds = [
    { prompt: '问题甲的完整文字', ids: ['u0', 'a0'], headings: [{ level: 2, text: '总结' }] },
    { prompt: '问题乙的完整文字', ids: ['u1', 'a1', 'a1b'], headings: [{ level: 2, text: '总结' }, { level: 2, text: '附录' }] },
  ];
  const entries = [
    { type: 'reply', el: 'A1', id: 'a1' },
    { type: 'heading', el: 'H1', text: '总结', level: 2 },
    { type: 'reply', el: 'A1b', id: 'a1b' },
    { type: 'heading', el: 'H2', text: '附录', level: 2 },
  ];
  const { elements, anchors } = mapSnapshot(withIds, entries);
  assert.deepEqual([...elements.entries()], [['h:1:0', 'H1'], ['h:1:1', 'H2']]);
  assert.deepEqual(anchors, [{ turnIndex: 1, el: 'A1' }]);
});

test('mapSnapshot matches a reply by any of its message ids', () => {
  const withIds = [
    { prompt: '问题甲的完整文字', ids: ['u0', 'a0'], headings: [] },
    { prompt: '问题乙的完整文字', ids: ['u1', 'a1'], headings: [{ level: 2, text: '总结' }] },
  ];
  const entries = [
    { type: 'reply', el: 'A1', id: 'thought', ids: ['thought', 'a1'] },
    { type: 'heading', el: 'H1', text: '总结', level: 2 },
  ];
  const { elements, anchors } = mapSnapshot(withIds, entries);
  assert.deepEqual([...elements.entries()], [['h:1:0', 'H1']]);
  assert.deepEqual(anchors, [{ turnIndex: 1, el: 'A1' }]);
});

test('turnsFromSnapshot builds turns from mounted page content', () => {
  const entries = [
    { type: 'heading', el: 'orphan', text: '孤立标题', level: 2 },
    { type: 'user', el: 'u0', id: 'm0', text: '问题A' },
    { type: 'reply', el: 'a0', id: 'r0' },
    { type: 'heading', el: 'h1', text: '回答标题', level: 3 },
    { type: 'user', el: 'u1', text: '问题B' },
  ];
  assert.deepEqual(turnsFromSnapshot(entries), [
    { prompt: '问题A', ids: ['m0', 'r0'], headings: [{ level: 3, text: '回答标题' }] },
    { prompt: '问题B', ids: [], headings: [] },
  ]);
});

test('estimateScrollTop interpolates between mounted anchors', () => {
  const anchors = [{ index: 10, top: 1000 }, { index: 20, top: 3000 }];
  assert.equal(estimateScrollTop(15, anchors, 40, 8000), 2000);
  assert.equal(estimateScrollTop(10.5, anchors, 40, 8000), 1100);
});

test('estimateScrollTop extrapolates outside the mounted window and clamps', () => {
  const anchors = [{ index: 10, top: 1000 }, { index: 20, top: 3000 }];
  assert.equal(estimateScrollTop(5, anchors, 40, 8000), 0);
  assert.equal(estimateScrollTop(8, anchors, 40, 8000), 600);
  assert.equal(estimateScrollTop(25, anchors, 40, 8000), 4000);
  assert.equal(estimateScrollTop(39, anchors, 40, 5000), 5000);
});

test('estimateScrollTop uses proportional position without anchors', () => {
  assert.equal(estimateScrollTop(25, [], 100, 10000), 2500);
  assert.equal(estimateScrollTop(4, [{ index: 2, top: 400 }], 10, 2000), 800);
  assert.equal(estimateScrollTop(1, [{ index: 0, top: 0 }], 5, 2000), 400);
});

test('bracketFraction interpolates by turn index between the known bounds', () => {
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
  near(bracketFraction(43, { f: 0, index: 0 }, { f: 1, index: 80 }), 43 / 80);
  near(bracketFraction(30, { f: 0.2, index: 20 }, { f: 0.6, index: 40 }), 0.4);
});

test('bracketFraction always moves strictly inside the bounds', () => {
  const next = bracketFraction(21, { f: 0.2, index: 20.9 }, { f: 0.6, index: 40 });
  assert.ok(next > 0.2 && next < 0.6);
  assert.ok(next >= 0.2 + 0.4 * 0.1 - 1e-9);
  const high = bracketFraction(39.9, { f: 0.2, index: 20 }, { f: 0.6, index: 40 });
  assert.ok(high <= 0.6 - 0.4 * 0.1 + 1e-9);
});

test('bracketFraction goes straight to the page edge when that edge is the bound', () => {
  assert.equal(bracketFraction(0, { f: 0, index: 0 }, { f: 0.9, index: 77 }), 0);
  assert.equal(bracketFraction(80, { f: 0.3, index: 50 }, { f: 1, index: 80 }), 1);
});

test('bracketFraction converges on uneven turn heights', () => {
  // Turn i ends at height(i); turns 40+ are ten times taller than earlier ones.
  const ends = [];
  for (let i = 0, y = 0; i < 80; i++) ends.push((y += i < 40 ? 200 : 2000));
  const total = ends[ends.length - 1];
  const turnAt = (f) => ends.findIndex((end) => end > f * total);
  const target = 25;
  let above = { f: 0, index: 0 };
  let below = { f: 1, index: 80 };
  let steps = 0;
  for (let f = bracketFraction(target, above, below); turnAt(f) !== target; f = bracketFraction(target, above, below)) {
    if (turnAt(f) < target) above = { f, index: turnAt(f) + 0.5 };
    else below = { f, index: turnAt(f) + 0.5 };
    assert.ok(++steps < 20, 'search should converge');
  }
  assert.ok(steps <= 12);
});
