import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import type { Sql } from '../packages/sync/service.js';
import { schema } from '../packages/sync/testing.js';
import { usageReport } from './usage-report.js';

test('a month in totals, without saying who', async () => {
  const db = new PGlite();
  await db.exec(schema);
  const sql: Sql = {
    query: async (text, values) => ({
      rows: (await db.query<Record<string, unknown>>(text, values)).rows,
    }),
  };
  await db.exec(`
    insert into maxelle.usage (id, user_id, unit, model, held, charged, cost, input_tokens,
      output_tokens, started_at, expires_at, ended_at) values
      ('1', 'ann@x', 'models', 'm', 9000000, 1500000, 1500000, 10, 20, '2026-01-02Z', '2026-01-02Z', '2026-01-02Z'),
      ('2', 'bob', 'models', 'm', 500000, 0, 500000, null, null, '2026-01-03Z', '2026-01-03Z', '2026-01-03Z'),
      ('3', 'bob', 'minutes', null, 40, 12, null, null, null, '2026-01-03Z', '2026-01-03Z', '2026-01-03Z'),
      ('4', 'bob', 'models', 'm', 7, 7, 7, 1, 1, '2026-02-01Z', '2026-02-01Z', '2026-02-01Z');
    insert into maxelle.computer_sessions (id, user_id, started_at, deadline, ended_at) values
      ('c', 'bob', '2025-12-31T23:00Z', '2026-01-01T01:30Z', '2026-01-01T01:30Z');
    insert into maxelle.credits (user_id, source, amount, kind, at) values
      ('bob', 'pi', 6000000, 'topup', '2026-01-02Z')`);
  const report = await usageReport(sql, '2026-01');
  assert.match(report, /Models: 2 people, charged \$1\.50, cost us up to \$2\.00/);
  assert.match(report, /m: 2 requests, 2 people, 10 tokens in, 20 out/);
  assert.match(report, /Minutes: 12 by 1 people/);
  assert.match(report, /Cloud computer: 1\.5 h in 1 sessions/);
  assert.match(report, /topup \$6\.00/);
  assert.doesNotMatch(report, /ann|bob|@/);
  await assert.rejects(usageReport(sql, '2026-13'), /2026-12/);
});
