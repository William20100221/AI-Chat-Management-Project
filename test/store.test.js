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

test('store: a state file another program holds for a moment is read, not replaced', () => {
  const file = tmpFile();
  fs.writeFileSync(file, JSON.stringify({ overrides: { 'chat:a': { pinned: true } } }));
  const real = fs.readFileSync;
  let busy = 2;
  fs.readFileSync = function (p, ...rest) {
    if (p === file && busy > 0) {
      busy--;
      throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    }
    return real.call(this, p, ...rest);
  };
  try {
    const store = new Store(file);
    assert.equal(store.override('chat:a').pinned, true, 'read once the other program let go');
  } finally {
    fs.readFileSync = real;
  }
});

test('store: a state file that stays locked is copied aside before it is ever overwritten', () => {
  const file = tmpFile();
  fs.writeFileSync(file, JSON.stringify({ overrides: { 'chat:a': { pinned: true } } }));
  const realRead = fs.readFileSync;
  const realCopy = fs.copyFileSync;
  let locked = true;
  fs.readFileSync = function (p, ...rest) {
    if (p === file && locked) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
    return realRead.call(this, p, ...rest);
  };
  fs.copyFileSync = function (from, ...rest) {
    if (from === file && locked) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
    return realCopy.call(this, from, ...rest);
  };
  try {
    const store = new Store(file);
    store.setMark('chat:b', 'pinned'); // still locked: nothing is written
    assert.match(realRead(file, 'utf8'), /chat:a/);
    locked = false;
    store.setMark('chat:c', 'pinned'); // free again: the old file is kept, then saved over
    assert.match(realRead(`${file}.broken`, 'utf8'), /chat:a/);
    assert.match(realRead(file, 'utf8'), /chat:c/);
  } finally {
    fs.readFileSync = realRead;
    fs.copyFileSync = realCopy;
  }
});
