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
  assert.deepEqual(await ask('premium', { modelsKey: true }), billing);
  const on = await ask('ultimate', { modelsKey: true, calls: true, now: Date.UTC(2026, 0, 1) });
  assert.deepEqual(on, { ...billing, models: true, minutes: { used: 0, included: 300 } });
  assert.deepEqual(billingOf(JSON.parse(JSON.stringify(on))), on);
});
