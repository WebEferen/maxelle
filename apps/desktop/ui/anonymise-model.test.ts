import assert from 'node:assert/strict';
import test from 'node:test';
import { modelSpans } from './anonymise-model.js';

test('a long document goes to the model in parts and the places come back right', async () => {
  const sent: { texts: string[]; more: boolean }[] = [];
  const request = async (method: string, _: string, body?: Record<string, unknown>) => {
    if (method === 'GET') return { models: [{ id: 'privacy', state: 'ready' }] };
    const { texts, more } = body as { texts: string[]; more: boolean };
    sent.push({ texts, more });
    return { found: texts.map(() => [{ start: 1, end: 3, label: 'PERSON_NAME' }]) };
  };
  const units = [{ text: 'a'.repeat(15_000) }, { text: '' }, { text: 'b'.repeat(25_000) }];
  const spans = await modelSpans(request, units, () => true);
  assert.deepEqual(
    sent.map(({ texts, more }) => [texts.map((text) => text.length), more]),
    [
      [[15_000], true],
      [[20_000], true],
      [[5000], false],
    ],
  );
  assert.deepEqual(
    spans!.map((list) => list.map(({ start }) => start)),
    [[1], [], [1, 20_001]],
  );
  assert.equal(await modelSpans(request, units, () => false), undefined);
});

test('without the model, or without the desktop app, only the rules read', async () => {
  const missing = async () => ({ models: [{ id: 'privacy', state: 'paused' }] });
  const browser = async () => {
    throw new Error('Open the desktop app.');
  };
  for (const request of [missing, browser])
    assert.equal(await modelSpans(request, [{ text: 'Jan' }], () => true), undefined);
});
