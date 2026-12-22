import assert from 'node:assert/strict';
import test from 'node:test';
import { edgeScroll, startsDrag } from './drag-math.js';

test('a drag starts only after real movement', () => {
  assert.equal(startsDrag(3, 4), false);
  assert.equal(startsDrag(6, 0), true);
});

test('scrolling speeds up toward an edge and rests in the middle', () => {
  assert.equal(edgeScroll(300, 600), 0);
  assert.equal(edgeScroll(0, 600), -14);
  assert.equal(edgeScroll(600, 600), 14);
  assert.ok(edgeScroll(40, 600) > -14 && edgeScroll(40, 600) < 0);
});
