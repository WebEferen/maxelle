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
    quota: { left: 1_500_000, of: 2_000_000 },
    minutes: { used: 40, included: 300 },
  };
  assert.deepEqual(
    usageTiles({ plan: 'premium', billing, computerSeconds: 3600 * 12 + 60 }, now).map(
      ({ title, value }) => [title, value],
    ),
    [
      ['Cloud computer', '12 h 1 min left'],
      ['Call and meeting minutes', '260 left'],
      ['Plan credits', '1,500 left'],
      ['Extra credits', '2,700 left'],
    ],
  );
  assert.equal(usageTiles({ plan: 'premium' }, now)[0]!.note, 'A month in your plan');
  const space = usageTiles(
    { plan: 'basic', documents: { used: 300 * 2 ** 20, space: 5 * 2 ** 30 } },
    now,
  );
  assert.deepEqual([space[0]!.value, space[0]!.note], ['4.7 GB left', '300 MB of 5 GB used']);
  assert.equal(planDates(billing), 'Your plan renews on January 12.');
  assert.equal(planDates(undefined), '');
});
