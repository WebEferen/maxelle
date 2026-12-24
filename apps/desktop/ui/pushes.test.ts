import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from '@maxelle/core';
import { Pushes, type Push } from './pushes.js';

test('a new card is told once, an old one never, and a failed send stays quiet', async () => {
  let state = core.createRoom(core.createWorkspace(), {
    id: 'r',
    title: 'Table',
    agentIds: ['maxelle'],
  });
  for (const [id, createdAt] of [
    ['old', '2026-01-01T00:00:00.000Z'],
    ['new', new Date(Date.now() + 1000).toISOString()],
  ] as const) {
    state = core.addMessage(state, 'r', {
      id,
      role: 'assistant',
      agentId: 'maxelle',
      text: 'May I?',
      createdAt,
    });
    state = core.askControl(state, 'r', id, { target: 'browser', task: 'Book' });
  }
  const sent: Push[] = [];
  const pushes = new Pushes(async (push) => {
    sent.push(push);
    throw new Error('Not set up.');
  });
  await pushes.waiting(state);
  await pushes.waiting(state);
  assert.deepEqual(sent, [{ id: 'new', roomId: 'r', kind: 'waiting' }]);
});

test('a card the person looks at rings only after they leave it', async () => {
  let state = core.createRoom(core.createWorkspace(), {
    id: 'r',
    title: 'Table',
    agentIds: ['maxelle'],
  });
  state = core.addMessage(state, 'r', {
    id: 'm',
    role: 'assistant',
    agentId: 'maxelle',
    text: 'May I?',
    createdAt: new Date(Date.now() + 1000).toISOString(),
  });
  state = core.askControl(state, 'r', 'm', { target: 'browser', task: 'Book' });
  const sent: Push[] = [];
  const pushes = new Pushes(async (push) => void sent.push(push));
  await pushes.waiting(state, (roomId) => roomId === 'r');
  assert.equal(sent.length, 0);
  await pushes.waiting(state);
  assert.equal(sent.length, 1);
});
