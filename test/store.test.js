'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store } = require('../src/core/store');

function tmpFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'acm-store-')), 'state.json');
}

test('store: a damaged state file is kept as state.json.broken instead of being overwritten', () => {
  const file = tmpFile();
  fs.writeFileSync(file, '{"overrides": {"chat:a": {"pinned": true}}, "chats": [');
  const store = new Store(file);
  assert.deepEqual(store.data.overrides, {});
  store.setMark('chat:b', 'pinned');
  assert.equal(store.recoveredFrom, `${file}.broken`);
  assert.match(fs.readFileSync(`${file}.broken`, 'utf8'), /chat:a/, 'the old pins can still be recovered');
});

test('store: a missing file is a first run, not a damaged one', () => {
  const file = tmpFile();
  const store = new Store(file);
  assert.equal(store.recoveredFrom, undefined);
  assert.equal(fs.existsSync(`${file}.broken`), false);
});

test('store: reads a file saved with a byte-order mark and survives missing sections', () => {
  const file = tmpFile();
  fs.writeFileSync(file, '﻿' + JSON.stringify({ overrides: null, seen: [], chats: null, settings: { compact: true } }));
  const store = new Store(file);
  assert.equal(store.settings.compact, true);
  store.setMark('chat:x', 'done');
  store.markSeen(['chat:x']);
  store.setChats([{ id: 'chat:1', platform: 'claude' }], { file: 'x.zip' });
  assert.equal(store.data.chats.length, 1);
  assert.equal(store.override('chat:x').done, true);
});

test('chat export: picks a .jsonl file or a .json saved with a byte-order mark', async () => {
  const { readExportFile } = require('../src/core/chatExport');
  const dir = path.dirname(tmpFile());
  const chat = (id) => ({ uuid: id, name: `Chat ${id}`, created_at: '2026-11-01T10:00:00Z', chat_messages: [{ sender: 'human', text: 'hello', created_at: '2026-11-01T10:00:00Z' }] });
  const jsonl = path.join(dir, 'conversations.jsonl');
  fs.writeFileSync(jsonl, `${JSON.stringify(chat('a'))}\n${JSON.stringify(chat('b'))}\n`);
  const fromLines = await readExportFile(jsonl);
  assert.equal(fromLines.kind, 'chats');
  assert.deepEqual(fromLines.chats.map((c) => c.title).sort(), ['Chat a', 'Chat b']);
  const bom = path.join(dir, 'conversations.json');
  fs.writeFileSync(bom, `﻿${JSON.stringify([chat('c')])}`);
  assert.deepEqual((await readExportFile(bom)).chats.map((c) => c.title), ['Chat c']);
});
