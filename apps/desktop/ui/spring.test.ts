import assert from 'node:assert/strict';
import test from 'node:test';
import { nearest, springAt, stepSpring, stretchAt } from './spring.js';

test('a spring overshoots a little, then rests exactly on its target', () => {
  const spring = { ...springAt(0), target: 100 };
  let highest = 0;
  let frames = 0;
  while (stepSpring(spring, 1 / 60) && frames < 200) {
    highest = Math.max(highest, spring.value);
    frames++;
  }
  assert.equal(spring.value, 100);
  assert.ok(highest > 100 && highest < 112, String(highest));
  assert.ok(frames < 60, 'settles within a second');
});

test('one very late frame cannot fling the spring away', () => {
  const spring = { ...springAt(0), target: 100 };
  stepSpring(spring, 30);
  assert.ok(spring.value >= 0 && spring.value < 120);
});

test('stretch is bounded and the closest item wins', () => {
  assert.equal(stretchAt(0), 1);
  assert.ok(stretchAt(-1e9) <= 1.32);
  assert.equal(nearest([10, 60, 110], 84), 1);
  assert.equal(nearest([10, 60, 110], 900), 2);
});
