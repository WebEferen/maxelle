import assert from 'node:assert/strict';
import test from 'node:test';
import { nextLength, visibleDraft } from './growing-reply.js';

test('blocks for the app never show, not even while they arrive', () => {
  const whole = 'Done.\n\n```maxelle-plan\n[{"kind":"task"}]\n```';
  for (let size = 8; size <= whole.length; size++)
    assert.equal(
      visibleDraft(whole.slice(0, size)),
      'Done.' + (size < 8 ? whole.slice(5, size) : ''),
    );
});

test('ordinary code stays visible', () => {
  assert.equal(visibleDraft('Run:\n```sh\nls'), 'Run:\n```sh\nls');
});

test('the text catches up and never runs ahead', () => {
  let shown = 0;
  for (let frame = 0; frame < 200; frame++) shown = nextLength(shown, 900);
  assert.equal(shown, 900);
  assert.equal(nextLength(4, 5), 5);
});
