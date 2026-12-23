import assert from 'node:assert/strict';
import test from 'node:test';
import { yielding } from './cloud.js';
import type { PageView } from './page.js';

test('the agent waits for the person and must look again afterwards', async () => {
  const done: string[] = [];
  const view = {
    click: async () => void done.push('click'),
    evaluate: async () => void done.push('look'),
  } as unknown as PageView;
  let taken = 0;
  let free = Promise.resolve();
  const page = yielding(view, { free: () => free, taken: () => taken });
  await page.click(1, 1);
  let give = () => {};
  free = new Promise<void>((resolve) => (give = resolve));
  taken++;
  const waiting = page.click(2, 2);
  assert.deepEqual(done, ['click']);
  give();
  await assert.rejects(waiting, /Look again/);
  await page.evaluate('look');
  assert.deepEqual(done, ['click', 'look']);
});
