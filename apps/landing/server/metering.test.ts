import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { billingOf } from '../../../packages/sync/plan.js';
import type { Sql } from '../../../packages/sync/service.js';
import { schema } from '../../../packages/sync/testing.js';
import { withMetering } from './metering.js';

const billing = { open: false, subscribed: false, credits: 5 };

test('the account says what is on, and minutes only once something uses them', async () => {
  const db = new PGlite();
  await db.exec(schema);
  const sql: Sql = {
    query: async (text, values) => ({
      rows: (await db.query<Record<string, unknown>>(text, values)).rows,
    }),
  };
  const ask = (plan: 'premium' | 'ultimate', more: object) =>
    withMetering(sql, 'u1', plan, billing, more);
  assert.deepEqual(await ask('ultimate', { modelsKey: false }), billing);
  const now = Date.UTC(2026, 0, 1);
  const two = await ask('premium', { modelsKey: true, now });
  const quota = { left: 2_000_000, of: 2_000_000 };
  assert.deepEqual(two, { ...billing, credits: 2_000_000, quota, models: true });
  // Moving up in the middle of a month raises the quota of that month.
  const on = await ask('ultimate', { modelsKey: true, calls: true, now });
  assert.deepEqual(on, {
    ...billing,
    credits: 7_000_000,
    quota: { left: 7_000_000, of: 7_000_000 },
    models: true,
    minutes: { used: 0, included: 300 },
  });
  assert.deepEqual(billingOf(JSON.parse(JSON.stringify(on))), on);
});
