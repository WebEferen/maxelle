import assert from 'node:assert/strict';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { verifyToken } from '../../../packages/cloud-computer/token.ts';
import type { Plan } from '../../../packages/sync/plan.ts';
import { type Sql } from '../../../packages/sync/service.ts';
import {
  computer,
  eraseComputer,
  sandboxName,
  sessionKey,
  type Boxes,
  type ComputerParts,
  type ComputerState,
} from './computer.ts';
import { schema } from '../../../packages/sync/testing.ts';

const key = 'k'.repeat(64);
const minute = 60_000;

async function harness(plan: Plan | undefined = 'premium', start = Date.UTC(2026, 0, 10, 12)) {
  const db = new PGlite();
  await db.exec(schema);
  const sql: Sql = {
    query: async (text, values) => ({
      rows: (await db.query<Record<string, unknown>>(text, values)).rows,
    }),
  };
  // One connection, so transactions take turns as the advisory lock makes them do.
  let turn: Promise<unknown> = Promise.resolve();
  const clock = { now: start };
  const calls: string[] = [];
  const fake = { alive: true, fail: false, hold: undefined as Promise<void> | undefined };
  const boxes: Boxes = {
    async open(name, env, ms) {
      calls.push(`open ${name} ${Math.round(ms / minute)}`);
      assert.equal(env.MAXELLE_SECRET?.length, 64);
      await fake.hold;
      if (fake.fail) throw new Error('no capacity');
      return 'https://box.test';
    },
    async extend(_name, until) {
      calls.push('extend ' + Math.round((until.getTime() - clock.now) / minute));
    },
    alive: async () => fake.alive,
    stop: async () => void calls.push('stop'),
    remove: async (name) => void calls.push('remove ' + name),
    forgetPhones: async (name) => void calls.push('forget ' + name),
  };
  const parts: ComputerParts = {
    database: (work) => {
      const next = turn.then(() => work(sql));
      turn = next.catch(() => {});
      return next;
    },
    boxes,
    key,
    plan: async () => plan,
    now: () => clock.now,
  };
  const ask = (step: string, more: object = {}, user = 'u1') =>
    computer(parts, user, { step, ...more }) as Promise<ComputerState & Record<string, unknown>>;
  const rows = async () =>
    (await db.query<Record<string, unknown>>('select * from maxelle.computer_sessions')).rows;
  return { db, parts, clock, calls, fake, ask, rows };
}
const hours = (state: ComputerState) => state.secondsLeft / 3600;

test('Basic is turned away, and an unknown plan is not taken for Basic', async () => {
  const basic = await harness('basic');
  for (const step of ['start', 'status', 'token'])
    await assert.rejects(basic.ask(step), { status: 403, message: /part of Premium/ });
  assert.deepEqual(basic.calls, []);
  await basic.ask('stop');
  const unknown = await harness();
  unknown.parts.plan = async () => undefined;
  await assert.rejects(unknown.ask('start'), { status: 503 });
});

test('each plan has its hours, and a session is counted until it stops', async () => {
  const ultimate = await harness('ultimate');
  assert.equal((await ultimate.ask('status')).secondsLeft, 60 * 3600);
  const { ask, clock, calls } = await harness();
  assert.equal((await ask('start')).state, 'on');
  assert.deepEqual(calls, [`open ${sandboxName(key, 'u1')} 10`, 'extend 10']);
  assert.ok(!sandboxName(key, 'u1').includes('u1'));
  clock.now += 6 * minute;
  await ask('stop');
  clock.now += 60 * minute;
  assert.equal((await ask('status')).secondsLeft, 30 * 3600 - 6 * 60);
});

test('a client that goes away costs ten minutes at most, and a heartbeat keeps the session', async () => {
  const { ask, clock, calls } = await harness();
  await ask('start');
  clock.now += 8 * minute;
  // Looking is not using.
  await ask('status');
  assert.equal(calls.length, 2);
  await ask('status', { using: true });
  assert.equal(calls.at(-1), 'extend 10');
  clock.now += 24 * 60 * minute;
  const after = await ask('status');
  assert.equal(after.state, 'off');
  assert.equal(after.secondsLeft, 30 * 3600 - 18 * 60);
  await assert.rejects(ask('token'), { status: 409 });
});

test('two starts at once make one sandbox, and starting again changes nothing', async () => {
  const { ask, calls, fake, rows, db } = await harness();
  let open = () => {};
  fake.hold = new Promise<void>((resolve) => (open = resolve));
  const both = Promise.all([ask('start'), ask('start')]);
  await new Promise((resolve) => setTimeout(resolve, 100));
  open();
  assert.deepEqual((await both).map((state) => state.state).sort(), ['on', 'starting']);
  assert.equal((await ask('start')).state, 'on');
  assert.equal(calls.filter((call) => call.startsWith('open')).length, 1);
  assert.equal((await rows()).length, 1);
  // The database itself also refuses a second running session.
  await assert.rejects(
    db.query(
      "insert into maxelle.computer_sessions (id, user_id, started_at, deadline) values ('x', 'u1', now(), now())",
    ),
  );
});

test('a failed start costs nothing, and a lost sandbox is replaced', async () => {
  const { ask, fake, calls, rows } = await harness();
  fake.fail = true;
  await assert.rejects(ask('start'), { status: 503 });
  assert.equal((await rows()).length, 0);
  assert.equal(calls.at(-1), 'stop');
  fake.fail = false;
  await ask('start');
  fake.alive = false;
  assert.equal((await ask('start')).state, 'on');
  assert.equal(calls.filter((call) => call.startsWith('open')).length, 3);
  assert.equal((await rows()).filter((row) => row.ended_at === null).length, 1);
});

test('a stop that arrives while it starts wins', async () => {
  const { ask, fake, calls } = await harness();
  let open = () => {};
  fake.hold = new Promise<void>((resolve) => (open = resolve));
  const starting = ask('start');
  await new Promise((resolve) => setTimeout(resolve, 50));
  await ask('stop');
  open();
  assert.equal((await starting).state, 'off');
  assert.equal(calls.at(-1), 'stop');
});

test('the session ends at the limit, and a new month starts over', async () => {
  const { ask, clock, calls, db } = await harness('premium', Date.UTC(2026, 0, 31, 20));
  await db.query(
    "insert into maxelle.computer_sessions (id, user_id, started_at, deadline, ended_at) values ('old', 'u1', $1, $2, $2)",
    ['2026-01-02T00:00:00Z', '2026-01-03T05:55:00Z'],
  );
  assert.equal((await ask('status')).secondsLeft, 5 * 60);
  await ask('start');
  assert.deepEqual(calls.slice(-2), [`open ${sandboxName(key, 'u1')} 5`, 'extend 5']);
  clock.now += 4 * minute;
  await ask('status', { using: true });
  assert.equal(calls.length, 2);
  clock.now += 2 * minute;
  assert.equal((await ask('status', { using: true })).state, 'off');
  await assert.rejects(ask('start'), { status: 403, message: /used all the hours/ });
  clock.now = Date.UTC(2026, 1, 1, 0, 1);
  assert.equal(hours(await ask('status')), 30);
});

test('a session over midnight of the last day counts in both months only its own part', async () => {
  const { ask, clock } = await harness('premium', Date.UTC(2026, 0, 31, 23, 55));
  await ask('start');
  clock.now += 8 * minute;
  await ask('stop');
  assert.equal((await ask('status')).secondsLeft, 30 * 3600 - 3 * 60);
});

test('tokens are for the running session, and erasing keeps the used hours', async () => {
  const { ask, clock, calls, parts, rows } = await harness();
  await ask('start');
  const access = await ask('token', { role: 'agent' });
  const id = String((await rows())[0]!.id);
  assert.equal(access.url, 'https://box.test');
  assert.equal(verifyToken(sessionKey(key, id), String(access.token), clock.now), 'agent');
  const late = clock.now + 5 * minute;
  assert.equal(verifyToken(sessionKey(key, id), String(access.token), late), undefined);
  clock.now += 3 * minute;
  await eraseComputer(parts, 'u1');
  assert.equal(calls.at(-1), 'remove ' + sandboxName(key, 'u1'));
  assert.equal((await ask('status')).secondsLeft, 30 * 3600 - 3 * 60);
  assert.equal((await ask('status', {}, 'u2')).secondsLeft, 30 * 3600);
});

test('two heartbeats at once add the time to the sandbox once', async () => {
  const { ask, clock, calls } = await harness();
  await ask('start');
  clock.now += 8 * minute;
  await Promise.all([ask('status', { using: true }), ask('status', { using: true })]);
  assert.deepEqual(calls.slice(2), ['extend 10']);
});

test('a phone gets a token of its own kind, and forgetting phones needs no plan', async () => {
  const s = await harness();
  await s.ask('start');
  const role = async (asked: string) => {
    const { token } = await s.ask('token', { role: asked });
    const [row] = await s.rows();
    return verifyToken(sessionKey(key, String(row!.id)), String(token), s.clock.now);
  };
  assert.equal(await role('phone'), 'phone');
  assert.equal(await role('owner'), 'viewer');
  const basic = await harness('basic');
  await basic.ask('forget');
  assert.deepEqual(basic.calls, ['forget ' + sandboxName(key, 'u1')]);
});
