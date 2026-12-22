import assert from 'node:assert/strict';
import test from 'node:test';
import { shimmer, waitingPhrase } from './waiting.js';

test('the words change while waiting and settle at the end', () => {
  const started = 1_700_000_000_000;
  const seen = Array.from({ length: 11 }, (_, step) =>
    waitingPhrase(started, started + step * 3200),
  );
  assert.equal(new Set(seen).size, 11);
  assert.equal(seen[9], 'Almost there');
  assert.equal(waitingPhrase(started, started + 10 * 60_000), 'Still on it');
  assert.equal(waitingPhrase(started, started - 5000), seen[0]);
});

test('letters are numbered across words', () => {
  assert.equal(
    shimmer('A bc'),
    '<span><i style="--i:0">A</i></span> <span><i style="--i:1">b</i><i style="--i:2">c</i></span>',
  );
});
