import assert from 'node:assert/strict';
import test from 'node:test';
import { awayAfter, Presence } from './presence.js';

test('away is a window behind others, or no input for some minutes', () => {
  let now = 0;
  let focused = true;
  const presence = new Presence(
    () => focused,
    () => now,
  );
  assert.equal(presence.away(), false);
  focused = false;
  assert.equal(presence.away(), true);
  focused = true;
  now = awayAfter;
  assert.equal(presence.away(), true);
  presence.touched();
  assert.equal(presence.away(), false);
});
