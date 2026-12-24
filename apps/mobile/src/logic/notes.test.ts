import assert from 'node:assert/strict';
import test from 'node:test';
import { addMessage, askControl, createRoom, createWorkspace } from '@maxelle/core';
import { arrived } from './notes.js';

const wanted = { answers: true, waiting: true, hideTitles: false, viewing: '' };
const before = addMessage(
  createRoom(createWorkspace(), { id: 'r', title: 'Trip', agentIds: ['maxelle'] }),
  'r',
  { role: 'user', text: 'Book it' },
);
const reply = addMessage(before, 'r', {
  id: 'a',
  role: 'assistant',
  agentId: 'maxelle',
  text: 'Secret words.',
});

test('an answer and a waiting card are told once, without what they say', () => {
  assert.deepEqual(
    arrived(before, reply, wanted).map(({ kind, body }) => [kind, body]),
    [['answer', 'Trip']],
  );
  assert.deepEqual(arrived(reply, reply, wanted), []);
  const card = askControl(reply, 'r', 'a', { target: 'browser', task: 'Book' });
  assert.deepEqual(
    arrived(reply, card, wanted).map(({ kind }) => kind),
    ['waiting'],
  );
  assert.equal(
    arrived(before, card, { ...wanted, hideTitles: true })[0]!.body,
    'Open Maxelle to see it.',
  );
});

test('nothing is told when switched off, on screen, old or brought by a first sync', () => {
  assert.deepEqual(arrived(before, reply, { ...wanted, answers: false }), []);
  assert.deepEqual(arrived(before, reply, { ...wanted, viewing: 'r' }), []);
  assert.deepEqual(arrived(createWorkspace(), reply, wanted), []);
  assert.deepEqual(arrived(before, reply, wanted, new Date(Date.now() + 3_600_000)), []);
});
