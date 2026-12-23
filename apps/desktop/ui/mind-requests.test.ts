import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from '@maxelle/core';
import { applyMindRequest } from './mind-requests.js';

const state = core.saveMemory(core.createWorkspace(), {
  id: 'n',
  text: 'Keep answers short.',
  scope: { kind: 'user' },
});

test('a request from another device corrects or forgets one note', () => {
  const corrected = applyMindRequest(state, {
    kind: 'correct',
    node: 'note:n',
    text: 'Longer is fine.',
  });
  assert.equal(corrected.assistant?.memory[0]?.text, 'Longer is fine.');
  const forgotten = applyMindRequest(state, { kind: 'forget', node: 'note:n' });
  assert.deepEqual(forgotten.assistant?.memory, []);
});

test('a request for something unknown changes nothing', () => {
  assert.equal(applyMindRequest(state, { kind: 'forget', node: 'note:gone' }), state);
});
