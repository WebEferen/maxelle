import assert from 'node:assert/strict';
import test from 'node:test';
import { cycle, gridTargets, phaseAt, readDots } from './home-art.js';

test('dots come from stroked points and skip the filled body', () => {
  const svg =
    '<path fill="#1b1b1b" d="M1 2L3 4"/><path fill="none" stroke="#808080" stroke-width="1.26" d="M10.5 20h.01M30 40.5h.01"/>';
  assert.deepEqual(readDots(svg), [
    { x: 10.5, y: 20, size: 1.26, shade: 128 / 255 },
    { x: 30, y: 40.5, size: 1.26, shade: 128 / 255 },
  ]);
  assert.deepEqual(readDots('not an image'), []);
});

test('every cell of the grid is used and neighbours keep their order', () => {
  const points = Array.from({ length: 400 }, (_, i) => ({
    x: (i % 20) * 3,
    y: Math.floor(i / 20),
  }));
  const targets = gridTargets(points, { left: 0, top: 0, width: 100, height: 50 }, 10);
  assert.equal(new Set(targets.map(({ x, y }) => `${x},${y}`)).size, 50);
  assert.ok(targets.every(({ x, y }) => x > 0 && x < 100 && y > 0 && y < 50));
  for (let i = 1; i < 20; i++) assert.ok(targets[i].x >= targets[i - 1].x);
});

test('the cycle starts and ends as the shape and passes through the whole grid', () => {
  assert.equal(phaseAt(0), 0);
  assert.equal(phaseAt(cycle), 0);
  assert.equal(phaseAt(7.5), 1);
  let last = 0;
  for (let at = 0; at < cycle; at += 0.01) {
    assert.ok(Math.abs(phaseAt(at) - last) < 0.01, 'no jump at ' + at);
    last = phaseAt(at);
  }
});
