'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const { emptyWebState, applyWebEvents, combineChats } = require('../src/core/webChats');
const { startBridge } = require('../src/core/webBridge');
const { itemState } = require('../src/core/status');
const { ExtensionLink, CONNECTED_WINDOW } = require('../src/core/extensionLink');

const A = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
const B = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
const T = Date.parse('2026-09-29T10:00:00Z');

// What claude.ai's chat list and a single chat look like (only the fields that matter).
const listBody = [
  { uuid: A, name: 'Robot arm kinematics', created_at: '2026-09-28T08:00:00Z', updated_at: '2026-09-29T09:00:00Z' },
  { uuid: B, name: '', created_at: '2026-09-29T09:59:00Z', updated_at: '2026-09-29T09:59:00Z' },
];
const chatBody = {
  uuid: A,
  name: 'Robot arm kinematics',
  created_at: '2026-09-28T08:00:00Z',
  updated_at: '2026-09-29T09:00:00Z',
  chat_messages: [
    { sender: 'human', text: 'How do I solve **inverse** kinematics?', created_at: '2026-09-28T08:00:00Z' },
    { sender: 'assistant', text: '## Short answer\nUse the Jacobian.', created_at: '2026-09-28T08:00:20Z' },
  ],
};

test('web chats: list and chat data give titles, dates and messages', () => {
  const state = emptyWebState();
  applyWebEvents(state, [
    { type: 'data', url: '/api/organizations/o/chat_conversations?limit=30', at: T, body: listBody },
    { type: 'data', url: `/api/organizations/o/chat_conversations/${A}?tree=True`, at: T + 1, body: chatBody },
  ], T + 5);

  const chat = state.chats[`chat:${A}`];
  assert.equal(chat.title, 'Robot arm kinematics');
  assert.equal(chat.createdAt, Date.parse('2026-09-28T08:00:00Z'));
  assert.equal(chat.updatedAt, Date.parse('2026-09-29T09:00:00Z'));
  assert.deepEqual(chat.questions.map((q) => q.text), ['How do I solve inverse kinematics?']);
  assert.equal(chat.lastMessage.text, 'Short answer\nUse the Jacobian.'.replace(/\s+/g, ' '));
  assert.equal(state.chats[`chat:${B}`], undefined, 'an untitled chat with no messages waits until it has a title');

  // a later list refresh (no messages) keeps the messages we already have
  applyWebEvents(state, [{ type: 'data', url: '/api/x/chat_conversations', at: T + 10, body: listBody }], T + 10);
  assert.equal(state.chats[`chat:${A}`].questions.length, 1);
});

test('web chats: replying, new reply, and seen while watching', () => {
  const state = emptyWebState();
  applyWebEvents(state, [{ type: 'reply-started', uuid: B, at: T }], T + 1);
  assert.equal(state.chats[`chat:${B}`].title, null, 'no title yet');
  assert.equal(state.chats[`chat:${B}`].activity.pending, true);

  let [chat] = combineChats([], state);
  assert.equal(itemState(chat, { now: T + 2000 }), 'responding');

  applyWebEvents(state, [{ type: 'reply-finished', uuid: B, at: T + 30000 }], T + 30001);
  [chat] = combineChats([], state);
  assert.equal(itemState(chat, { now: T + 31000, seenAt: 0 }), 'new-reply');

  const { seen } = applyWebEvents(state, [{ type: 'viewing', uuid: B, at: T + 40000 }], T + 40001);
  assert.deepEqual(seen, [{ id: `chat:${B}`, at: T + 40000 }]);
  assert.equal(itemState(chat, { now: T + 41000, seenAt: seen[0].at }), 'recent');
});

test('web chats: your message and the reply text arrive live; a reply ending in a question is flagged', () => {
  const state = emptyWebState();
  applyWebEvents(state, [
    { type: 'data', url: '/list', at: T, body: listBody },
    { type: 'reply-started', uuid: A, at: T + 1000, prompt: 'Now do it for **3** links' },
    { type: 'reply-finished', uuid: A, at: T + 9000, text: '## Three links\nAdd a third angle.', tail: 'Should I also handle joint limits?' },
  ], T + 10000);
  const chat = state.chats[`chat:${A}`];
  assert.equal(chat.questions[chat.questions.length - 1].text, 'Now do it for 3 links');
  assert.equal(chat.lastMessage.role, 'assistant');
  assert.equal(chat.lastMessage.text, 'Three links Add a third angle.');
  assert.equal(chat.activity.asks, true);
});

test("web chats: Claude's unread marker from chat data or the sidebar", () => {
  const state = emptyWebState();
  applyWebEvents(state, [{ type: 'data', url: '/list', at: T, body: [
    { uuid: A, name: 'Unread one', updated_at: '2026-09-29T09:00:00Z', is_unread: true },
    { uuid: B, name: 'Read one', updated_at: '2026-09-29T09:00:00Z', is_unread: false },
  ] }], T);
  assert.equal(state.chats[`chat:${A}`].claudeUnread, true);
  assert.equal(state.chats[`chat:${B}`].claudeUnread, false);
  assert.ok(state.fields.claude.includes('is_unread'), 'field names are kept for the Testing panel');

  let [a, b] = combineChats([], state);
  assert.equal(itemState(a, { now: T }), 'new-reply');
  assert.equal(itemState(b, { now: T }), 'recent');

  // the sidebar can mark B unread; when its dot goes away, it's read
  applyWebEvents(state, [{ type: 'sidebar', at: T + 1, visible: [A, B], unread: [B], sample: '<a href="/chat/x"><span>…</span></a>' }], T + 1);
  assert.equal(state.chats[`chat:${B}`].claudeUnread, true);
  assert.ok(state.sidebarSample.claude.startsWith('<a'));
  applyWebEvents(state, [{ type: 'sidebar', at: T + 2, visible: [A, B], unread: [] }], T + 2);
  assert.equal(state.chats[`chat:${B}`].claudeUnread, null);
  assert.equal(state.chats[`chat:${A}`].claudeUnread, true, 'a missing dot never overrides the chat data');

  // a new reply clears an old "read" flag so it can show as new
  applyWebEvents(state, [{ type: 'reply-finished', uuid: A, at: T + 3, text: 'Done.' }], T + 3);
  [a] = combineChats([], state);
  assert.equal(itemState(a, { now: T + 4, seenAt: 0 }), 'new-reply');
});

test('web chats: events are applied in time order and bad ones are ignored', () => {
  const state = emptyWebState();
  const { applied } = applyWebEvents(state, [
    { type: 'reply-finished', uuid: A, at: T + 5 },
    { type: 'reply-started', uuid: A, at: T },
    { type: 'reply-started', uuid: 'not-a-uuid', at: T },
    { type: 'delete-everything', uuid: A, at: T },
    { type: 'data', url: '/x', at: T, body: { nothing: 'here' } },
    null,
  ], T + 10);
  assert.equal(applied, 3);
  assert.equal(state.chats[`chat:${A}`].activity.pending, false, 'finished comes after started, whatever order they arrived in');
  assert.equal(Object.keys(state.chats).length, 1);

  applyWebEvents(state, [{ type: 'reply-started', uuid: A, at: T + 10 ** 9 }], T + 20);
  assert.equal(state.chats[`chat:${A}`].activity.lastWriteAt, T + 20, 'times in the future are clamped to now');
});

test('web chats: combined with the export, live data wins where newer', () => {
  const state = emptyWebState();
  applyWebEvents(state, [
    { type: 'data', url: '/list', at: T, body: [{ uuid: A, name: 'Renamed in the browser', created_at: '2026-09-28T08:00:00Z', updated_at: '2026-09-29T09:30:00Z' }] },
    { type: 'reply-finished', uuid: A, at: T },
  ], T);
  const exported = [{
    id: `chat:${A}`, uuid: A, title: 'Old title', createdAt: Date.parse('2026-09-28T08:00:00Z'), updatedAt: Date.parse('2026-09-28T09:00:00Z'),
    questions: [{ role: 'user', text: 'From the export', at: 1 }], firstMessage: { role: 'user', text: 'From the export', at: 1 }, lastMessage: null,
  }];
  const [chat] = combineChats(exported, state);
  assert.equal(chat.title, 'Renamed in the browser');
  assert.equal(chat.updatedAt, T);
  assert.equal(chat.questions[0].text, 'From the export', 'export messages are kept when the browser only saw the list');
  assert.equal(chat.activity.finishedAt, T);
});

test('web chats: opening a chat moves updatedAt but not changedAt, so "done" stays done', () => {
  const state = emptyWebState();
  const doneAt = T + 60000;
  applyWebEvents(state, [
    { platform: 'gemini', type: 'page', uuid: '3f1a2b4c5d6e7f80', at: T, title: 'Rain', questions: ['Will it rain?'], reply: 'Probably.' },
  ], T + 1000);
  const id = 'gemini:chat:3f1a2b4c5d6e7f80';
  assert.equal(state.chats[id].changedAt, null, 'the first read of a chat is not a change');

  // Marked done, then looked at again: same questions, same reply.
  applyWebEvents(state, [{ platform: 'gemini', type: 'page', uuid: '3f1a2b4c5d6e7f80', at: T + 120000, title: 'Rain', questions: ['Will it rain?'], reply: 'Probably.' }], T + 121000);
  const chat = state.chats[id];
  assert.equal(chat.updatedAt, T + 120000, 'still counts as recently opened');
  assert.equal(itemState(chat, { now: T + 130000, override: { done: true, at: doneAt } }), 'done');

  // Something new on the page brings it back.
  applyWebEvents(state, [{ platform: 'gemini', type: 'page', uuid: '3f1a2b4c5d6e7f80', at: T + 180000, title: 'Rain', questions: ['Will it rain?', 'And tomorrow?'], reply: 'Sunny.' }], T + 181000);
  assert.equal(state.chats[id].changedAt, T + 180000);
  assert.equal(itemState(state.chats[id], { now: T + 190000, override: { done: true, at: doneAt } }), 'recent');

  // A reply always counts.
  const replied = emptyWebState();
  applyWebEvents(replied, [{ type: 'reply-finished', uuid: A, at: T }], T);
  assert.equal(replied.chats[`chat:${A}`].changedAt, T);
});

test('web chats: chats saved by older versions (no changedAt) keep their date as the last change', () => {
  const state = { ...emptyWebState(), chats: { [`chat:${A}`]: { id: `chat:${A}`, uuid: A, platform: 'claude', title: 'Old', createdAt: T - 5000, updatedAt: T - 1000, questions: [{ role: 'user', text: 'Hi', at: null }], firstMessage: null, lastMessage: null, activity: null } } };
  applyWebEvents(state, [{ type: 'page', uuid: A, at: T, title: 'Old', questions: ['Hi'] }], T);
  assert.equal(state.chats[`chat:${A}`].changedAt, T - 1000);
  const [combined] = combineChats([], state);
  assert.equal(combined.changedAt, T - 1000);
});

// ---- the local bridge the extension talks to ----

function request(port, { method = 'POST', path = '/v1/events', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null, headers: res.headers }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('bridge: accepts the extension, rejects websites', async () => {
  const received = [];
  let server;
  let lastClient = null;
  const port = await new Promise((resolve) => {
    server = startBridge({
      port: 0,
      onEvents: (events, { client }) => {
        received.push(...events);
        lastClient = client;
        if (client.paused) return { paused: true, requests: [] };
        return { requests: ['resync'] };
      },
      onStatus: (s) => s.listening && resolve(s.port),
    });
  });
  const host = `127.0.0.1:${port}`;
  const payload = JSON.stringify({ client: { version: '0.3.0', browser: 'Microsoft Edge' }, events: [{ type: 'viewing', uuid: A, at: T }] });
  const good = { Host: host, 'Content-Type': 'application/json', 'X-AI-Chat-Manager': '1' };

  try {
    const fromExtension = await request(port, { headers: { ...good, Origin: 'chrome-extension://abcdefghijklmnop' }, body: payload });
    assert.equal(fromExtension.status, 200);
    assert.equal(fromExtension.headers['access-control-allow-origin'], 'chrome-extension://abcdefghijklmnop');
    assert.deepEqual(fromExtension.body.requests, ['resync'], "the app's requests travel back in the answer");
    assert.equal(lastClient.browser, 'Microsoft Edge');

    assert.equal((await request(port, { headers: { ...good, Origin: 'moz-extension://1234-abcd' }, body: payload })).status, 200);
    assert.equal(received.length, 2);
    const paused = await request(port, { headers: { ...good, Origin: 'chrome-extension://abc' }, body: JSON.stringify({ client: { paused: true }, events: [] }) });
    assert.equal(paused.status, 423, 'paused (Testing switch): the extension keeps its updates');
    received.length = 2;

    assert.equal((await request(port, { headers: { ...good, Origin: 'https://evil.example' }, body: payload })).status, 403, 'websites are refused');
    assert.equal((await request(port, { headers: { ...good, Host: 'evil.example:80' }, body: payload })).status, 403, 'DNS rebinding is refused');
    assert.equal((await request(port, { headers: { Host: host, 'Content-Type': 'text/plain' }, body: payload })).status, 403, 'the extension header is required');
    assert.equal((await request(port, { method: 'OPTIONS', headers: { Host: host, Origin: 'https://evil.example' } })).status, 403, 'no CORS permission for websites');
    assert.equal((await request(port, { headers: good, body: '{not json' })).status, 400);
    assert.equal((await request(port, { method: 'GET', path: '/v1/ping', headers: { Host: host } })).body.app, 'ai-chat-manager');
    assert.equal(received.length, 2);
  } finally {
    server.close();
  }
});

test('extension link: connected status, and one "send everything" request per app start', () => {
  const link = new ExtensionLink();
  assert.equal(link.status(T).connected, false);
  assert.equal(link.status(T).everConnected, false);

  assert.deepEqual(link.contact({ version: '0.3.0', browser: 'Microsoft Edge' }, T), { requests: ['resync'] });
  assert.deepEqual(link.contact({}, T + 60000), { requests: [] }, 'only asked once');
  const status = link.status(T + 60000);
  assert.equal(status.connected, true);
  assert.equal(status.browser, 'Microsoft Edge', 'kept from the earlier check-in');

  assert.equal(link.status(T + 60000 + CONNECTED_WINDOW + 1).connected, false, 'no check-ins for 3 minutes: disconnected');

  link.requestResync(); // the "Get everything again" button
  assert.deepEqual(link.contact({}, T + 120000).requests, ['resync']);

  link.requestClear(); // Testing: delete all stored data, including the extension's copy
  assert.deepEqual(link.contact({}, T + 121000).requests, ['clear'], 'clear, and no resync that would bring it back');

  const restarted = new ExtensionLink(link.info); // saved info survives an app restart
  assert.equal(restarted.status(T + 120000).everConnected, true);
  assert.deepEqual(restarted.contact({}, T + 130000).requests, ['resync'], 'a new app start asks again');
});
