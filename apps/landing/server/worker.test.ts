import assert from 'node:assert/strict';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createCode, openKeys } from '../../../packages/sync/seal.ts';
import { removeAccount, type Sql } from '../../../packages/sync/service.ts';
import { schema } from '../../../packages/sync/testing.ts';
import { computer, sandboxName, type ComputerParts } from './computer.ts';
import { workerOwner } from './worker-token.ts';
import {
  eraseWorker,
  wakeDue,
  worker,
  type WorkerOrder,
  type WorkerParts,
  type WorkerState,
} from './worker.ts';

const key = 'k'.repeat(64);
const minute = 60_000;

async function harness(plan: 'basic' | 'premium' = 'premium') {
  const db = new PGlite();
  await db.exec(schema);
  const sql: Sql = {
    query: async (text, values) => ({
      rows: (await db.query<Record<string, unknown>>(text, values)).rows,
    }),
  };
  let turn: Promise<unknown> = Promise.resolve();
  const clock = { now: Date.UTC(2026, 0, 10, 12) };
  const calls: string[] = [];
  const orders: WorkerOrder[] = [];
  const fake = { begin: async () => {} };
  const code = await createCode();
  await db.query("insert into maxelle.accounts (user_id, proof) values ('u1', $1)", [
    (await openKeys(code)).proof,
  ]);
  const common: ComputerParts = {
    database: (work) => {
      const next = turn.then(() => work(sql));
      turn = next.catch(() => {});
      return next;
    },
    boxes: {
      open: async (name) => (calls.push('open ' + name), 'https://box.test'),
      extend: async () => {},
      alive: async () => true,
      stop: async (name) => void calls.push('stop ' + name),
      remove: async (name) => void calls.push('remove ' + name),
      forgetPhones: async () => {},
    },
    plan: async () => plan,
    key,
    now: () => clock.now,
  };
  const parts: WorkerParts = {
    ...common,
    kind: 'worker',
    begin: async (_url, _secret, order) => {
      await fake.begin();
      orders.push(order);
    },
  };
  const ask = (step: string, more: object = {}, user = 'u1') =>
    worker(parts, user, { step, ...more }) as Promise<WorkerState>;
  const owner = (token: string, now = clock.now) => workerOwner(sql, key, 'Bearer ' + token, now);
  return { db, sql, parts, common, clock, calls, orders, fake, code, ask, owner };
}

test('it is off until the person turns it on with the right code and a plan', async () => {
  const s = await harness();
  assert.equal((await s.ask('state')).on, false);
  await assert.rejects(s.ask('wake'), { status: 409 });
  await assert.rejects(s.ask('on', { code: 'nothing' }), { status: 400 });
  await assert.rejects(s.ask('on', { code: await createCode() }), { status: 409 });
  await assert.rejects(s.ask('on', { code: s.code }, 'u2'), { status: 409 });
  await s.ask('on', { code: s.code, zone: 'Nowhere/Land' });
  const { rows } = await s.db.query<Record<string, string>>('select * from maxelle.workers');
  assert.equal(rows[0]!.zone, 'UTC');
  // The database alone does not give the code away.
  assert.ok(!JSON.stringify(rows).includes(s.code));
  assert.ok(!Buffer.from(rows[0]!.sealed!, 'base64url').toString('latin1').includes(s.code));
  const basic = await harness('basic');
  await assert.rejects(basic.ask('on', { code: basic.code }), { status: 403 });
});

test('waking hands the code over once, and only to a sandbox of its own', async () => {
  const s = await harness();
  await s.ask('on', { code: s.code, zone: 'Europe/Warsaw' });
  assert.equal((await s.ask('wake')).state, 'on');
  await s.ask('wake');
  assert.equal(s.orders.length, 1);
  assert.deepEqual([s.orders[0]!.code, s.orders[0]!.zone], [s.code, 'Europe/Warsaw']);
  const name = sandboxName(key, 'u1', 'worker');
  assert.deepEqual(s.calls, ['open ' + name]);
  assert.notEqual(name, sandboxName(key, 'u1'));
  // The computer of the agents may run next to it, and both take from the same hours.
  await computer(s.common, 'u1', { step: 'start' });
  s.clock.now += 6 * minute;
  const { secondsLeft } = await s.ask('state');
  assert.equal(secondsLeft, 30 * 3600 - 12 * 60);
});

test('the token works only while the session runs and the person has it on', async () => {
  const s = await harness();
  await s.ask('on', { code: s.code });
  await s.ask('wake');
  const { token } = s.orders[0]!;
  assert.equal(await s.owner(token), 'u1');
  await assert.rejects(s.owner(token.slice(0, -2) + 'xx'), { status: 401 });
  await assert.rejects(workerOwner(s.sql, undefined, 'Bearer ' + token), { status: 401 });
  await assert.rejects(s.owner(token, s.clock.now + 11 * minute), { status: 401 });
  await s.ask('rest');
  await assert.rejects(s.owner(token), { status: 401 });

  await s.ask('wake');
  const second = s.orders[1]!.token;
  assert.equal(await s.owner(second), 'u1');
  await s.ask('off');
  await assert.rejects(s.owner(second), { status: 401 });
  assert.equal(s.calls.at(-1), 'remove ' + sandboxName(key, 'u1', 'worker'));
  assert.equal((await s.db.query('select 1 from maxelle.workers')).rows.length, 0);
});

test('a start that fails gives the code to nobody and costs no more time', async () => {
  const s = await harness();
  await s.ask('on', { code: s.code });
  s.fake.begin = async () => {
    throw new Error('no answer');
  };
  await assert.rejects(s.ask('wake'), { status: 503 });
  assert.equal((await s.ask('state')).state, 'off');
  // Turned off while it was starting.
  s.fake.begin = async () => {};
  const open = s.parts.boxes.open;
  s.parts.boxes.open = async (...args) => {
    await s.sql.query('delete from maxelle.workers');
    return open(...args);
  };
  await assert.rejects(s.ask('wake'), { status: 409 });
  assert.equal(s.orders.length, 0);
});

test('the time of the next automation can be told and taken back', async () => {
  const s = await harness();
  const due = new Date(s.clock.now + minute).toISOString();
  // Nothing is kept of somebody who has it off.
  assert.equal(((await s.ask('due', { due })) as { on: boolean }).on, false);
  await s.ask('on', { code: s.code });
  await s.ask('due', { due });
  await s.ask('due', { due: '' });
  s.clock.now += 5 * minute;
  assert.deepEqual(await wakeDue(s.parts), { woken: 0 });
  await s.ask('due', { due });
  assert.deepEqual(await wakeDue(s.parts), { woken: 1 });
});

test('an automation wakes it once at its time, and an erased copy ends everything', async () => {
  const s = await harness();
  await s.ask('on', { code: s.code });
  await s.ask('wake');
  await s.ask('rest', { due: new Date(s.clock.now + 60 * minute).toISOString() });
  assert.deepEqual(await wakeDue(s.parts), { woken: 0 });
  s.clock.now += 61 * minute;
  assert.deepEqual(await wakeDue(s.parts), { woken: 1 });
  assert.deepEqual(await wakeDue(s.parts), { woken: 0 });
  assert.equal(s.orders.length, 2);
  await eraseWorker(s.parts, 'u1');
  await s.ask('on', { code: s.code });
  await removeAccount(s.sql, 'u1');
  assert.equal((await s.ask('state')).on, false);
});
