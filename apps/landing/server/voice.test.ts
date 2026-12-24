import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import type { Sql } from '../../../packages/sync/service.js';
import { schema } from '../../../packages/sync/testing.js';
import { balance, minutesState, topUpMinutes } from './ledger.js';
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

test('a call gets two minutes at a time and is charged the time it took', async () => {
  const { clock, asked, call, left } = await service();
  const started = await call({ do: 'start' });
  assert.equal(started.ms, 120_000);
  assert.equal(started.left, 98);
  assert.equal(started.token, 'auth_tokens/t1');
  assert.equal(asked[0]!.body.uses, 1);
  assert.equal(asked[0]!.body.expireTime, new Date(clock.at + 120_000).toISOString());
  assert.equal(asked[0]!.headers['x-goog-api-key'], 'k'.repeat(20));
  assert.ok(!JSON.stringify(started).includes('k'.repeat(20)));
  await assert.rejects(call({ do: 'start' }), status(409));

  // For another voice the call gets no more time, only in the last seconds of its token.
  clock.at += 50_000;
  assert.equal((await call({ do: 'token', id: started.id })).ms, 70_000);
  for (let i = 0; i < 4; i++) {
    clock.at += i ? 110_000 : 60_000;
    assert.equal((await call({ do: 'token', id: started.id })).ms, 120_000);
  }
  clock.at += 100_000;
  // Nine minutes of talk. The overlaps and the change of voice stay within the slack.
  assert.deepEqual(await call({ do: 'end', id: started.id }), { charged: 9, left: 91 });
  assert.equal(await left(), 91);
  assert.deepEqual(await call({ do: 'end', id: started.id }), { charged: 0, left: 91 });
});

test('a call that is never ended costs what it held, and no more', async () => {
  const { sql, clock, call, left } = await service();
  await call({ do: 'start' });
  clock.at += 4 * minute;
  assert.deepEqual(await minutesState(sql, 'u1', 'premium', clock.at), { used: 2, included: 100 });
  assert.equal(await left(), 98);
});

test('never longer than what is left, and nothing when it is used up', async () => {
  const { sql, clock, asked, call } = await service();
  await minutesState(sql, 'u1', 'premium', clock.at);
  await sql.query(
    `insert into maxelle.minutes (user_id, source, amount, kind, drawn_from)
     values ('u1', 'use:earlier', -99, 'use', 'monthly:u1:2026-01')`,
  );
  const started = await call({ do: 'start' });
  assert.equal(started.ms, minute);
  clock.at += 50_000;
  assert.equal((await call({ do: 'token', id: started.id })).ms, 10_000);
  assert.equal(asked[1]!.body.expireTime, new Date(clock.at + 10_000).toISOString());
  clock.at += 15_000;
  await assert.rejects(call({ do: 'token', id: started.id }), status(402));
  assert.equal((await call({ do: 'end', id: started.id })).charged, 1);
  await assert.rejects(call({ do: 'start' }), status(402));
});

test('the day has a ceiling on what tokens allow', async () => {
  const { call } = await service({ limits: { ...voiceLimits({}), dayEach: 5 } });
  const { id } = await call({ do: 'start' });
  await call({ do: 'token', id });
  await assert.rejects(call({ do: 'token', id }), status(429));
});

/**
 * An app that was changed: it takes tokens, uses each in a session of its own for as long as Google
 * lets it, and says the call ended at once, or never. What it used is the sum of their lifetimes.
 */
test('a dishonest app gets at most the slack for free, in a day and in a month', async () => {
  const strategies = {
    'ends at once': { extra: 0, end: true },
    'hoards voices, then ends': { extra: 6, end: true },
    'never ends': { extra: 6, end: false },
  };
  for (const [name, { extra, end }] of Object.entries(strategies)) {
    const { sql, clock, call } = await service();
    // Plenty bought, so the ceilings and not the balance end each day.
    for (let i = 0; i < 20; i++) await topUpMinutes(sql, 'u1', 'pi_' + i);
    const lifetimes: number[] = [];
    const take = async (input: object) => {
      const answer = await call(input);
      lifetimes.push(answer.ms / 1000);
      return answer;
    };
    const charged = async () =>
      Number(
        (
          await sql.query(
            `select coalesce(sum(charged), 0) as n from maxelle.usage where unit = 'minutes'`,
          )
        ).rows[0]!.n,
      );
    let worstDay = 0;
    for (let day = 0; day < 31; day++) {
      clock.at = Date.UTC(2026, 0, 1 + day, 0, 1);
      const before = lifetimes.reduce((a, b) => a + b, 0);
      const paidBefore = await charged();
      for (let i = 0; i < 12; i++) {
        clock.at += 5 * minute;
        try {
          const { id } = await take({ do: 'start' });
          for (let j = 0; j < extra; j++) await take({ do: 'token', id });
          if (end) await call({ do: 'end', id });
        } catch {
          break;
        }
      }
      clock.at += 10 * minute;
      await minutesState(sql, 'u1', 'premium', clock.at);
      const free =
        lifetimes.reduce((a, b) => a + b, 0) - before - ((await charged()) - paidBefore) * 60;
      worstDay = Math.max(worstDay, free);
    }
    const total = lifetimes.reduce((a, b) => a + b, 0);
    const paid = await charged();
    assert.ok(worstDay <= 6 * 60, `${name}: ${worstDay} s free in a day`);
    assert.ok(total - paid * 60 <= 60 * 60, `${name}: ${total - paid * 60} s free in the month`);
    console.log(
      `${name}: ${(total / 60).toFixed(0)} token minutes for ${paid} charged, worst day ${(worstDay / 60).toFixed(1)} free`,
    );
  }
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
