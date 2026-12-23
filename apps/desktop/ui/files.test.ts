import assert from 'node:assert/strict';
import test from 'node:test';
import { addMessage, createRoom, createWorkspace, filesInProgress } from '@maxelle/core';
import { conversationContext } from './conversation-context.js';
import { decodeText } from './files.js';
import { visibleDraft } from './growing-reply.js';
import { csvRows, fileBody, fileCards, sizeText } from './views/file-card.js';

const file = { id: '11111111-2222-3333-4444-555555555555', name: 'a.pdf', size: 2048 };

test('text in Polish encodings is read, anything else is not taken for text', () => {
  assert.equal(decodeText(Uint8Array.from([0xb3, 0xf3, 0x64, 0x9f]), true), 'łódź');
  assert.equal(decodeText(new TextEncoder().encode('łódź'), false), 'łódź');
  assert.equal(decodeText(Uint8Array.from([0xb3, 0xf3]), false), undefined);
  assert.equal(decodeText(Uint8Array.from([1, 0, 2]), true), undefined);
});

test('a CSV file keeps quoted marks and finds its own separator', () => {
  assert.deepEqual(csvRows('a;b\r\n"x; ""y""";2\r\n'), [
    ['a', 'b'],
    ['x; "y"', '2'],
  ]);
  assert.deepEqual(csvRows('a,b\n1,"two\nlines"'), [
    ['a', 'b'],
    ['1', 'two\nlines'],
  ]);
});

test('what a file says never becomes markup', () => {
  const evil = '<img src=x onerror=alert(1)>';
  for (const name of ['a.txt', 'a.md', 'a.csv', 'a.xlsx', 'a.docx'])
    assert.doesNotMatch(fileBody({ ...file, name }, '', evil + '\n' + evil), /<img/, name);
  assert.match(
    fileCards([file], () => undefined),
    /a\.pdf/,
  );
  assert.match(
    fileCards([file], () => ({ thumb: '', text: '', missing: true })),
    /another computer/,
  );
  assert.equal(sizeText(1_572_864), '1.5 MB');
});

test('a message sends only the names of its files, and a file being written stays hidden', () => {
  let state = createRoom(createWorkspace(), { id: 'r', title: 'T', agentIds: ['maxelle'] });
  state = addMessage(state, 'r', { role: 'user', text: '', files: [file] });
  const context = conversationContext(state, state.rooms[0], state.agents[0]);
  assert.deepEqual(context.at(-1), {
    role: 'user',
    content: '',
    files: [{ id: file.id, name: file.name }],
  });
  assert.equal(visibleDraft('Ready.\n~~~~maxelle-file a.pdf\n# Se'), 'Ready.');
  assert.equal(visibleDraft('Ready.\n~~~~max'), 'Ready.');
});

test('a file shows while it is being written', () => {
  const draft = 'Here it comes.\n\n~~~~maxelle-file Trip plan.pdf\n# Trip plan\n\nPack boots';
  assert.deepEqual(filesInProgress(draft), [
    { name: 'Trip plan.pdf', words: 4, done: false, content: filesInProgress(draft)[0].content },
  ]);
  assert.equal(filesInProgress(draft + '\n~~~~')[0].done, true);
  assert.deepEqual(filesInProgress('Just words.'), []);
});
