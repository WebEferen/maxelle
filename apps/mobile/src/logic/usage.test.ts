import assert from 'node:assert/strict';
import test from 'node:test';
import { planDates, usageTiles } from './usage.js';

const now = new Date('2026-12-24T12:00:00Z');

test('tiles show what the service said, and only that', () => {
  assert.deepEqual(usageTiles({ plan: 'basic' }, now), []);
  const billing = {
    open: true,
    subscribed: true,
    renewsAt: '2027-01-12T12:00:00Z',
    credits: 4_200_000,
    spent: 800_000,
    minutes: { used: 40, included: 300 },
  };
  assert.deepEqual(
    usageTiles({ plan: 'premium', billing, computerSeconds: 3600 * 12 + 60 }, now).map(
      ({ title, value }) => [title, value],
    ),
    [
      ['Cloud computer', '12 h 1 min left'],
      ['Call and meeting minutes', '260 left'],
      ['Model credits', '$4.20 left'],
    ],
  );
  assert.equal(usageTiles({ plan: 'premium' }, now)[0]!.note, 'A month in your plan');
  assert.equal(planDates(billing), 'Your plan renews on January 12.');
  assert.equal(planDates(undefined), '');
});
