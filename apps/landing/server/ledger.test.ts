import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { dollar } from '../../../packages/sync/plan.js';
import type { Sql } from '../../../packages/sync/service.js';
import { roles, schema } from '../../../packages/sync/testing.js';
import {
  balance,
  minutesState,
  release,
  reserve,
  reserveMinutes,
  settle,
  spentThisMonth,
  topUpMinutes,
  type Limits,
  type Reservation,
} from './ledger.js';

const now = Date.UTC(2026, 0, 10, 12);
const later = Date.UTC(2026, 2, 1);
const limits: Limits = { atOnce: 2, perMinute: 30, dayEach: 100 * dollar, dayAll: 1000 * dollar };

async function book() {
  const db = new PGlite();
  await db.exec(schema);
  const sql: Sql = {
    query: async (text, values) => ({
      rows: (await db.query<Record<string, unknown>>(text, values)).rows,
    }),
  };
  const grant = (source: string, amount: number, expires?: number, user = 'u1') =>
    db.query(
      `insert into maxelle.credits (user_id, source, amount, kind, expires_at)
       values ($1, $2, $3, $4, $5)`,
      [
        user,
        source,
        amount,
        expires ? 'monthly' : 'topup',
        expires ? new Date(expires).toISOString() : null,
      ],
    );
  const take = (most: number, more: object = {}) =>
    reserve(sql, {
      user: 'u1',
      unit: 'models',
      most,
      least: 1,
      ms: 60_000,
      now,
      limits,
      ...more,
    });
  const left = (at = now) => balance(sql, 'models', 'u1', at);
  return { db, sql, grant, take, left };
}
const held = (reservation: Reservation) => {
  assert.ok('id' in reservation, JSON.stringify(reservation));
  return reservation;
};

test('a reservation holds money, settling takes what was used, releasing takes nothing', async () => {
  const { sql, grant, take, left } = await book();
  await grant('pi_1', 1000);
  const first = held(await take(600));
  const second = held(await take(600));
  assert.equal(second.held, 400);
  assert.deepEqual(await take(1, { limits: { ...limits, atOnce: 3 } }), { refused: 'balance' });
  assert.equal(await settle(sql, first.id, { amount: 250 }, now), 250);
  assert.equal(await settle(sql, first.id, { amount: 250 }, now), 0);
  await release(sql, second.id, now);
  assert.equal(await left(), 750);
  assert.equal(await spentThisMonth(sql, 'models', 'u1', now), 250);
});

test('never more than was reserved is charged', async () => {
  const { sql, grant, take, left } = await book();
  await grant('pi_1', 1000);
  const { id } = held(await take(100));
  assert.equal(await settle(sql, id, { amount: 900, cost: 900 }, now), 100);
  assert.equal(await left(), 900);
});

test('the monthly part is spent first and ends with its period, bought credits stay', async () => {
  const { sql, grant, take, left } = await book();
  await grant('pi_1', 1000);
  await grant('models:sub:1', 700, Date.UTC(2026, 1, 1));
  await settle(sql, held(await take(800)).id, { amount: 800 }, now);
  assert.equal(await left(), 900);
  assert.equal(await left(later), 900);
  await grant('models:sub:2', 700, Date.UTC(2026, 1, 1));
  await settle(sql, held(await take(200)).id, { amount: 200 }, now);
  assert.equal(await left(), 1400);
  assert.equal(await left(later), 900);
});

test('what was reserved before a period ended is still paid from it', async () => {
  const { sql, grant, take, left } = await book();
  const end = now + 1000;
  await grant('models:sub:1', 700, end);
  const { id } = held(await take(500));
  await settle(sql, id, { amount: 500 }, end + 5000);
  assert.equal(await left(end + 5000), 0);
});

test('a refund after spending leaves a debt', async () => {
  const { db, sql, grant, take, left } = await book();
  await grant('pi_1', 1000);
  await settle(sql, held(await take(800)).id, { amount: 800 }, now);
  await db.query(
    `insert into maxelle.credits (user_id, source, amount, kind, drawn_from)
     values ('u1', 'refund:pi_1', -1000, 'refund', 'pi_1')`,
  );
  assert.equal(await left(), -800);
  await grant('pi_2', 500);
  assert.deepEqual(await take(1), { refused: 'balance' });
});

test('a request that never ends is given up, charged nothing and still counted for the ceiling', async () => {
  const { db, sql, grant, take, left } = await book();
  await grant('pi_1', 1000);
  const lost = held(await take(1000));
  assert.deepEqual(await take(1), { refused: 'balance' });
  held(await take(1000, { now: now + 61_000 }));
  assert.equal(await settle(sql, lost.id, { amount: 1000 }, now + 62_000), 0);
  assert.equal(await left(), 1000);
  const { rows } = await db.query<{ charged: string; cost: string }>(
    'select charged, cost from maxelle.usage where id = $1',
    [lost.id],
  );
  assert.deepEqual([Number(rows[0]!.charged), Number(rows[0]!.cost)], [0, 1000]);
});

test('requests at once, requests a minute and the ceilings of a day', async () => {
  const { sql, grant, take } = await book();
  await grant('pi_1', 1000);
  await grant('pi_2', 1000, undefined, 'u2');
  const first = held(await take(10));
  // Different models share one limit.
  held(await take(10, { model: 'other' }));
  assert.deepEqual(await take(10), { refused: 'at-once' });
  await settle(sql, first.id, { amount: 10, cost: 10 }, now);
  held(await take(10));

  const few = { limits: { ...limits, atOnce: 99, perMinute: 3 } };
  assert.deepEqual(await take(10, few), { refused: 'rate' });
  held(await take(10, { ...few, now: now + 61_000 }));

  const day = { limits: { ...limits, atOnce: 99, dayEach: 50 }, now: now + 61_000 };
  assert.equal(held(await take(100, day)).held, 10);
  assert.deepEqual(await take(1, day), { refused: 'day-each' });
  const all = { limits: { ...limits, atOnce: 99, dayAll: 50 }, user: 'u2', now: now + 61_000 };
  assert.deepEqual(await take(1, all), { refused: 'day-all' });
  held(await take(10, { ...day, now: now + 86_400_000 }));
});

test('minutes are reserved and settled from the month first, then from bought ones', async () => {
  const { sql } = await book();
  const user = 'u1';
  const call = (minutes: number, plan: 'basic' | 'premium' | 'ultimate' = 'premium') =>
    reserveMinutes(sql, { user, plan, minutes, now });
  assert.deepEqual(await call(5, 'basic'), { refused: 'balance' });
  assert.equal(await minutesState(sql, user, 'basic', now), undefined);
  assert.deepEqual(await minutesState(sql, user, 'premium', now), { used: 0, included: 100 });
  await topUpMinutes(sql, user, 'pi_m');
  await topUpMinutes(sql, user, 'pi_m');
  assert.deepEqual(await minutesState(sql, user, 'premium', now), { used: 0, included: 300 });
  const long = held(await call(150));
  assert.equal(held(await call(500)).held, 150);
  assert.deepEqual(await call(1), { refused: 'balance' });
  assert.equal(await settle(sql, long.id, { amount: 130.2 }, now), 131);
  // Bought ones last, the month's do not.
  assert.equal(await balance(sql, 'minutes', user, now), 169);
  assert.equal(await balance(sql, 'minutes', user, later), 169);
  assert.equal((await minutesState(sql, user, 'ultimate', now))!.included, 500);
  assert.deepEqual(await minutesState(sql, user, 'premium', later), { used: 0, included: 269 });
});

/** PGlite has one connection, so only a real server shows that the locks hold. */
const server = process.env.MAXELLE_TEST_DATABASE;
test(
  'requests on separate connections cannot spend the same money',
  { skip: !server && 'set MAXELLE_TEST_DATABASE to an empty database' },
  async () => {
    const clients = await Promise.all(
      Array.from({ length: 20 }, async () => {
        const client = new pg.Client(server);
        await client.connect();
        return client;
      }),
    );
    try {
      const [admin] = clients as [pg.Client];
      await admin.query(
        `drop schema if exists maxelle cascade;
         do $$ begin
           if not exists (select from pg_roles where rolname = 'anon') then ${roles} end if;
         end $$;` + schema.slice(roles.length),
      );
      const open = { ...limits, atOnce: 99, perMinute: 99 };
      const race = (user: string, most: number, more: Partial<Limits> = {}, from = clients) =>
        Promise.all(
          from.map((client) =>
            reserve(client, {
              user,
              unit: 'models',
              most,
              least: most,
              ms: 60_000,
              now,
              limits: { ...open, ...more },
            }),
          ),
        );
      const won = (results: Reservation[]) => results.filter((entry) => 'id' in entry);
      const grant = (user: string) =>
        admin.query(
          `insert into maxelle.credits (user_id, source, amount, kind)
           values ($1::text, $1::text, 100, 'topup')`,
          [user],
        );
      for (const user of ['a', 'b', 'c', 'd']) await grant(user);
      for (let round = 0; round < 5; round++) {
        await admin.query('delete from maxelle.usage');
        assert.equal(won(await race('a', 100)).length, 1, 'the last money');
        assert.equal(won(await race('b', 1, { atOnce: 2 })).length, 2, 'at once');
        await admin.query('delete from maxelle.usage');
        const both = await Promise.all([
          race('c', 40, { dayAll: 100 }, clients.slice(0, 10)),
          race('d', 40, { dayAll: 100 }, clients.slice(10)),
        ]);
        assert.equal(won(both.flat()).length, 2, 'the ceiling for all');
      }
      await admin.query('delete from maxelle.usage');
      const taken = won(await race('a', 10)) as { id: string }[];
      assert.equal(taken.length, 10);
      await Promise.all(
        taken.map(({ id }, index) => settle(clients[index]!, id, { amount: 10 }, now)),
      );
      assert.equal(await balance(admin, 'models', 'a', now), 0);
    } finally {
      await Promise.all(clients.map((client) => client.end()));
    }
  },
);
