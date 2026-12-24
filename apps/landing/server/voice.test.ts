import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import type { Sql } from '../../../packages/sync/service.js';
import { schema } from '../../../packages/sync/testing.js';
import { balance, minutesState } from './ledger.js';
import { voice, voiceLimits, type VoiceParts } from './voice.js';

const minute = 60_000;

async function service(over: Partial<VoiceParts> = {}) {
  const db = new PGlite();
  await db.exec(schema);
  const sql: Sql = {
    query: async (text, values) => ({
      rows: (await db.query<Record<string, unknown>>(text, values)).rows,
    }),
  };
  const clock = { at: Date.UTC(2026, 0, 10, 12) };
  const asked: { headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  const google = { status: 200 };
  const parts: VoiceParts = {
    key: 'k'.repeat(20),
    database: (work) => work(sql),
    plan: async () => 'premium',
    limits: voiceLimits({}),
    calls: true,
    now: () => clock.at,
    request: (async (_url: string, init: RequestInit) => {
      asked.push({
        headers: init.headers as Record<string, string>,
        body: JSON.parse(String(init.body)) as Record<string, unknown>,
      });
      return Response.json({ name: 'auth_tokens/t' + asked.length }, { status: google.status });
    }) as typeof fetch,
    ...over,
  };
  const call = (input: object, user = 'u1') =>
    voice(parts, user, input) as unknown as Promise<{
      id: string;
      token: string;
      ms: number;
      left: number;
      charged: number;
    }>;
  const left = () => balance(sql, 'minutes', 'u1', clock.at);
  return { sql, clock, asked, google, parts, call, left };
}
const status = (wanted: number) => (error: { status?: number }) => error.status === wanted;

test('a call is held five minutes at a time and charged the time it took', async () => {
  const { clock, asked, call, left } = await service();
  const started = await call({ do: 'start' });
  assert.equal(started.ms, 5 * minute);
  assert.equal(started.left, 95);
  assert.equal(started.token, 'auth_tokens/t1');
  assert.equal(asked[0]!.body.uses, 1);
  assert.equal(asked[0]!.body.expireTime, new Date(clock.at + 5 * minute).toISOString());
  assert.equal(asked[0]!.headers['x-goog-api-key'], 'k'.repeat(20));
  assert.ok(!JSON.stringify(started).includes('k'.repeat(20)));
  await assert.rejects(call({ do: 'start' }), status(409));

  clock.at += 4 * minute;
  const more = await call({ do: 'token', id: started.id });
  assert.equal(more.ms, 6 * minute);
  clock.at += 2.5 * minute;
  assert.deepEqual(await call({ do: 'end', id: started.id }), { charged: 7, left: 93 });
  assert.equal(await left(), 93);
  assert.deepEqual(await call({ do: 'end', id: started.id }), { charged: 0, left: 93 });
});

test('a call that is never ended costs what it held, and no more', async () => {
  const { sql, clock, call, left } = await service();
  await call({ do: 'start' });
  clock.at += 7 * minute;
  assert.deepEqual(await minutesState(sql, 'u1', 'premium', clock.at), { used: 5, included: 100 });
  assert.equal(await left(), 95);
});

test('many tokens of one call are charged even when it is ended at once', async () => {
  const { call } = await service();
  const { id } = await call({ do: 'start' });
  for (let i = 0; i < 9; i++) await call({ do: 'token', id });
  assert.equal((await call({ do: 'end', id })).charged, 5);
});

test('never longer than what is left, and nothing when it is used up', async () => {
  const { sql, clock, asked, call } = await service();
  await minutesState(sql, 'u1', 'premium', clock.at);
  await sql.query(
    `insert into maxelle.minutes (user_id, source, amount, kind, drawn_from)
     values ('u1', 'use:earlier', -97, 'use', 'monthly:u1:2026-01')`,
  );
  const started = await call({ do: 'start' });
  assert.equal(started.ms, 3 * minute);
  clock.at += 2.5 * minute;
  assert.equal((await call({ do: 'token', id: started.id })).ms, 0.5 * minute);
  assert.equal(asked[1]!.body.expireTime, new Date(clock.at + 0.5 * minute).toISOString());
  clock.at += minute;
  await assert.rejects(call({ do: 'token', id: started.id }), status(402));
  clock.at += minute;
  await assert.rejects(call({ do: 'start' }), status(402));
});

test('the day has a ceiling on what tokens allow', async () => {
  const { call } = await service({ limits: { ...voiceLimits({}), dayEach: 12 } });
  const { id } = await call({ do: 'start' });
  await call({ do: 'token', id });
  await assert.rejects(call({ do: 'token', id }), status(429));
});

test('closed, without a plan, or with another person’s call, there is no token', async () => {
  const closed = await service({ calls: undefined });
  await assert.rejects(closed.call({ do: 'start' }), status(403));
  const basic = await service({ plan: async () => 'basic' });
  await assert.rejects(basic.call({ do: 'start' }), status(402));
  const { asked, call } = await service();
  const { id } = await call({ do: 'start' });
  await assert.rejects(call({ do: 'token', id }, 'u2'), status(402));
  assert.equal((await call({ do: 'end', id }, 'u2')).charged, 0);
  assert.equal(asked.length, 1);
  await assert.rejects(call({ do: 'token', id: "' or 1=1" }), status(400));
});

test('a call Google does not take costs nothing', async () => {
  const { google, call, left } = await service();
  google.status = 500;
  await assert.rejects(call({ do: 'start' }), status(502));
  assert.equal(await left(), 100);
  google.status = 200;
  await call({ do: 'start' });
});
