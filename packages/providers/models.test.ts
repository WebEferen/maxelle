import assert from 'node:assert/strict';
import test from 'node:test';
import { chatModels, decodeCodexModels } from './models.js';
import { validateTurn } from './registry.js';

test('only models that can hold a conversation are offered, newest first', () => {
  const ids = chatModels([
    'gpt-4o',
    'text-embedding-3-large',
    'gpt-6',
    'gpt-4o-audio-preview',
    'gpt-image-1',
    'o4-mini',
    'whisper-1',
    'gpt-4o-transcribe',
  ]).map(({ id }) => id);
  assert.deepEqual(ids, ['o4-mini', 'gpt-6', 'gpt-4o']);
});

test('a Codex model list drops hidden and malformed entries', () => {
  const data = [
    { id: 'a', model: 'a', displayName: 'A', description: 'x', isDefault: true, hidden: false },
    { id: 'b', model: 'b', hidden: true },
    { model: 7 },
    null,
  ];
  assert.deepEqual(decodeCodexModels({ data }), [
    { id: 'a', name: 'A', description: 'x', isDefault: true },
  ]);
  assert.deepEqual(decodeCodexModels('nope'), []);
});

test('model names from the Claude list are valid', () => {
  const messages = [{ role: 'user' as const, content: 'Hi' }];
  assert.equal(
    validateTurn({ provider: 'claude-sdk', model: 'sonnet[1m]', messages }).model,
    'sonnet[1m]',
  );
  assert.throws(() => validateTurn({ provider: 'claude-sdk', model: 'a b', messages }));
});
