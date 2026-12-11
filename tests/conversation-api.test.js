const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeMessage,
  turnsFromMessages,
  pagesToMessages,
  mappingToMessages,
  createClient,
} = require('../src/sites/chatgpt/conversation-api.js');

const msg = (id, role, text, extra = {}) => ({
  id,
  author: { role },
  recipient: extra.recipient || 'all',
  content: { content_type: extra.type || 'text', parts: [text] },
  metadata: extra.metadata || {},
});

test('turnsFromMessages keeps visible prompts and assistant text only', () => {
  const turns = turnsFromMessages(
    [
      msg('s', 'system', ''),
      msg('ctx', 'user', '自定义指令', { type: 'user_editable_context' }),
      msg('hidden', 'user', '隐藏消息', { metadata: { is_visually_hidden_from_conversation: true } }),
      msg('u1', 'user', '  第一个\n问题 '),
      msg('think', 'assistant', '## 思考标题', { type: 'thoughts' }),
      msg('call', 'assistant', 'search("x")', { type: 'code', recipient: 'web' }),
      msg('tool', 'tool', '## 工具输出'),
      msg('a1', 'assistant', '## 回答一\n文字'),
      msg('a1b', 'assistant', '### 补充'),
      msg('u2', 'user', '第二个问题', { type: 'multimodal_text' }),
      msg('a2', 'assistant', '没有标题'),
    ].map(normalizeMessage),
  );
  assert.deepEqual(turns, [
    {
      prompt: '第一个 问题',
      ids: ['u1', 'think', 'call', 'tool', 'a1', 'a1b'],
      headings: [{ level: 2, text: '回答一' }, { level: 3, text: '补充' }],
    },
    { prompt: '第二个问题', ids: ['u2', 'a2'], headings: [] },
  ]);
});

test('pagesToMessages orders newest-first pages chronologically and drops duplicates', () => {
  const pages = [
    { messages: [msg('u2', 'user', 'B'), msg('a2', 'assistant', 'b')], page_info: {} },
    { messages: [msg('u1', 'user', 'A'), msg('a1', 'assistant', 'a'), msg('u2', 'user', 'B')], page_info: {} },
  ];
  assert.deepEqual(pagesToMessages(pages).map((m) => m.id), ['u1', 'a1', 'u2', 'a2']);
});

test('mappingToMessages follows the current branch only', () => {
  const payload = {
    current_node: 'a2',
    mapping: {
      root: { message: null, parent: null },
      u1: { message: msg('u1', 'user', 'A'), parent: 'root' },
      a1: { message: msg('a1', 'assistant', 'old'), parent: 'u1' },
      a2: { message: msg('a2', 'assistant', 'new'), parent: 'u1' },
    },
  };
  assert.deepEqual(mappingToMessages(payload).map((m) => m.id), ['u1', 'a2']);
});

function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, auth: init && init.headers && init.headers.authorization });
    const handler = routes.find(([pattern]) => pattern.test(url));
    if (!handler) return { ok: false, status: 404, json: async () => ({}) };
    const [status, body] = handler[1](url, calls);
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  fn.calls = calls;
  return fn;
}

test('client uses a complete first page of the conversation API', async () => {
  const fetch = fakeFetch([
    [/\/api\/auth\/session$/, () => [200, { accessToken: 'tok' }]],
    [
      /\/backend-api\/conversations\/abc/,
      () => [200, { messages: [msg('u1', 'user', '问题'), msg('a1', 'assistant', '# 标题')], page_info: { has_previous_page: false } }],
    ],
  ]);
  const client = createClient({ fetch, origin: 'https://chatgpt.com', extraHeaders: () => ({ 'oai-device-id': 'd' }) });
  const turns = await client.loadTurns('abc');
  assert.deepEqual(turns.map((t) => t.prompt), ['问题']);
  assert.equal(turns.partial, false);
  assert.equal(fetch.calls.length, 2);
  assert.equal(fetch.calls[1].auth, 'Bearer tok');
  assert.match(fetch.calls[1].url, /num_turns=100/);
});

const olderPagesRoute = [
  /\/backend-api\/conversations\/abc/,
  () => [200, { messages: [msg('u2', 'user', '新问题'), msg('a2', 'assistant', '# 新')], page_info: { has_previous_page: true, start_cursor: 'u2' } }],
];

test('client loads the whole tree when older pages exist', async () => {
  const fetch = fakeFetch([
    [/\/api\/auth\/session$/, () => [200, { accessToken: 'tok' }]],
    olderPagesRoute,
    [
      /\/backend-api\/conversation\/abc$/,
      () => [200, {
        current_node: 'a2',
        mapping: {
          u1: { message: msg('u1', 'user', '旧问题'), parent: null },
          a1: { message: msg('a1', 'assistant', '# 旧'), parent: 'u1' },
          u2: { message: msg('u2', 'user', '新问题'), parent: 'a1' },
          a2: { message: msg('a2', 'assistant', '# 新'), parent: 'u2' },
        },
      }],
    ],
  ]);
  const turns = await createClient({ fetch, origin: 'https://chatgpt.com' }).loadTurns('abc');
  assert.deepEqual(turns.map((t) => t.prompt), ['旧问题', '新问题']);
  assert.equal(turns.partial, false);
  assert.equal(fetch.calls.filter((c) => /conversations\/abc/.test(c.url)).length, 1);
});

test('client keeps the newest page when the whole tree is unavailable', async () => {
  const fetch = fakeFetch([[/\/api\/auth\/session$/, () => [200, { accessToken: 'tok' }]], olderPagesRoute]);
  const turns = await createClient({ fetch, origin: 'https://chatgpt.com' }).loadTurns('abc');
  assert.deepEqual(turns.map((t) => t.prompt), ['新问题']);
  assert.equal(turns.partial, true);
});

test('client falls back to the legacy conversation endpoint', async () => {
  const fetch = fakeFetch([
    [/\/api\/auth\/session$/, () => [200, { accessToken: 'tok' }]],
    [
      /\/backend-api\/conversation\/abc$/,
      () => [200, { current_node: 'a1', mapping: { u1: { message: msg('u1', 'user', '问题'), parent: null }, a1: { message: msg('a1', 'assistant', '## 标题'), parent: 'u1' } } }],
    ],
  ]);
  const turns = await createClient({ fetch, origin: 'https://chatgpt.com' }).loadTurns('abc');
  assert.deepEqual([...turns], [{ prompt: '问题', ids: ['u1', 'a1'], headings: [{ level: 2, text: '标题' }] }]);
});

test('client refreshes the token once after a 401', async () => {
  let sessions = 0;
  const fetch = fakeFetch([
    [/\/api\/auth\/session$/, () => [200, { accessToken: `tok${++sessions}` }]],
    [
      /\/backend-api\/conversations\/abc/,
      (url, calls) =>
        calls[calls.length - 1].auth === 'Bearer tok1'
          ? [401, {}]
          : [200, { messages: [msg('u1', 'user', '问题')], page_info: { has_previous_page: false } }],
    ],
  ]);
  const turns = await createClient({ fetch, origin: 'https://chatgpt.com' }).loadTurns('abc');
  assert.equal(turns.length, 1);
  assert.equal(sessions, 2);
});

test('client reports a missing login', async () => {
  const fetch = fakeFetch([[/\/api\/auth\/session$/, () => [200, {}]]]);
  await assert.rejects(createClient({ fetch, origin: 'https://chatgpt.com' }).loadTurns('abc'), /登录/);
});
