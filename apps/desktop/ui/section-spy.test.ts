import assert from 'node:assert/strict';
import test from 'node:test';
import { sectionAt } from './section-spy.js';

test('the marked section follows the page, down to the short ones at its end', () => {
  const starts = [100, 500, 1200, 1800, 1900, 2000];
  const [height, whole] = [800, 2100];
  const at = (y: number) =>
    sectionAt(
      starts.map((start) => start - y),
      height,
      whole - height - y,
    );
  assert.equal(at(0), 0);
  assert.equal(at(476), 1);
  assert.equal(at(whole - height), 5);
  const seen = new Set(Array.from({ length: whole - height + 1 }, (_, y) => at(y)));
  assert.deepEqual([...seen], [0, 1, 2, 3, 4, 5]);
});

test('a page that fits the window keeps its first section', () => {
  assert.equal(sectionAt([200, 300], 100, 0), 0);
});
