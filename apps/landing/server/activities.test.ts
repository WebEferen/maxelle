import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type ServerHttp2Session } from 'node:http2';
import type { AddressInfo } from 'node:net';
import { PGlite } from '@electric-sql/pglite';
import { jwtVerify } from 'jose';
import { saveDevice, type SendPushes, type Sql } from '../../../packages/sync/service.js';
import { schema } from '../../../packages/sync/testing.js';
import { activities, activityLimits } from './activities.js';
import { apnsFrom } from './apns.js';

const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const env = {
  APNS_KEY: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  APNS_KEY_ID: 'KEY1',
  APNS_TEAM_ID: 'TEAM1',
};
const work = 'w'.repeat(43);
const phone = 'a'.repeat(64);
const starter = 'b'.repeat(160);
const state = { phase: 'working', done: 1, total: 3, since: 1_800_000_000_000, shape: 'mira' };

interface Received {
  headers: IncomingHttpHeaders;
  aps: Record<string, unknown>;
}

async function fakeApple() {
  const received: Received[] = [];
  const answers = new Map<string, [number, string]>();
  const sessions = new Set<ServerHttp2Session>();
  const server = createServer();
  server.on('session', (session) => sessions.add(session));
  server.on('stream', (stream, headers) => {
    let text = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => (text += chunk));
    stream.on('end', () => {
      received.push({ headers, aps: (JSON.parse(text) as Received).aps });
      const [status, reason] = answers.get(String(headers[':path']).slice(10)) ?? [200, ''];
      stream.respond({ ':status': status });
      stream.end(reason && JSON.stringify({ reason }));
    });
  });
  await new Promise<void>((done) => server.listen(0, done));
  const origin = 'http://localhost:' + (server.address() as AddressInfo).port;
  return {
    received,
    answers,
    origins: { production: origin, sandbox: origin },
    close() {
      for (const session of sessions) session.destroy();
      server.close();
    },
  };
}

async function world() {
  const db = new PGlite();
  await db.exec(schema);
  await db.exec(`insert into maxelle.accounts (user_id, proof) values ('ann', 'p'), ('bob', 'q')`);
  const sql: Sql = {
    query: async (text, values) => ({
      rows: (await db.query<Record<string, unknown>>(text, values)).rows,
    }),
  };
  const apple = await fakeApple();
  let time = Date.parse('2026-12-29T10:00:00Z');
  const send = apnsFrom(env, { origins: apple.origins, now: () => time })!;
  const quiet: Parameters<SendPushes>[0] = [];
  const sendPushes: SendPushes = async (messages) => (quiet.push(...messages), []);
  const ask = (body: object, user = 'ann', proof = 'p') =>
    activities(sql, user, { proof, ...body }, send, new Date(time), sendPushes) as Promise<
      Record<string, unknown>
    >;
  const rows = async () =>
    (await db.query('select user_id, device, activity, token from maxelle.activities')).rows;
  return { db, sql, quiet, apple, ask, rows, pass: (ms: number) => (time += ms), now: () => time };
}

const push = (extra: object = {}) => ({
  step: 'push',
  activity: work,
  event: 'update',
  state,
  ...extra,
});
const register = (extra: object = {}) => ({
  step: 'token',
  device: 'phone',
  activity: work,
  token: phone,
  ...extra,
});

test('an update reaches the phone as expo-widgets reads it, and says nothing else', async () => {
  const { apple, ask, pass, now } = await world();
  await ask(register());
  assert.deepEqual(await ask(push()), { sent: 1 });
  const [{ headers, aps }] = apple.received as [Received];
  assert.equal(headers[':path'], '/3/device/' + phone);
  assert.equal(headers['apns-topic'], 'ai.maxelle.app.push-type.liveactivity');
  assert.equal(headers['apns-push-type'], 'liveactivity');
  assert.equal(headers['apns-priority'], '5');
  const { payload } = await jwtVerify(
    String(headers.authorization).replace('bearer ', ''),
    keys.publicKey,
    { currentDate: new Date(now()) },
  );
  assert.equal(payload.iss, 'TEAM1');
  const content = aps['content-state'] as { name: string; props: string };
  assert.equal(content.name, 'Work');
  assert.deepEqual(JSON.parse(content.props), state);
  assert.equal(aps.event, 'update');
  assert.equal(aps['stale-date'], Math.floor(now() / 1000) + activityLimits.staleS);

  // The same JWT for twenty minutes and more, a new one before an hour.
  pass(30 * 60_000);
  await ask(push({ state: { ...state, phase: 'waiting' } }));
  pass(20 * 60_000);
  await ask(push());
  const tokens = apple.received.map(({ headers }) => headers.authorization);
  assert.equal(tokens[0], tokens[1]);
  assert.notEqual(tokens[1], tokens[2]);
  assert.equal(apple.received[1]!.headers['apns-priority'], '10');
  apple.close();
});

test('one push in five seconds, and an end always goes out and clears up', async () => {
  const { apple, ask, rows, pass } = await world();
  await ask(register());
  await ask(push());
  assert.deepEqual(await ask(push()), { sent: 0, wait: activityLimits.apartMs });
  const done = { ...state, phase: 'done', done: 3 };
  assert.deepEqual(await ask(push({ event: 'end', state: done })), { sent: 1 });
  const end = apple.received.at(-1)!;
  assert.equal(end.aps.event, 'end');
  assert.equal(end.headers['apns-priority'], '10');
  assert.deepEqual(await rows(), []);
  await ask(register());
  pass(6000);
  await ask({ step: 'push', activity: work, event: 'end', next: true });
  const next = apple.received.at(-1)!.aps;
  assert.equal((next['content-state'] as { name: string }).name, 'Next');
  assert.ok(Number(next['dismissal-date']) < Number(next.timestamp));
  apple.close();
});

test('a long job starts once on a phone that asked, and its token joins it', async () => {
  const { apple, ask, rows, pass } = await world();
  await ask({ step: 'start-token', device: 'phone', token: starter });
  assert.deepEqual(await ask(push()), { sent: 0 });
  assert.deepEqual(await ask(push({ begin: true })), { sent: 1 });
  const { aps } = apple.received[0]!;
  assert.equal(aps.event, 'start');
  assert.equal(aps['attributes-type'], 'LiveActivityAttributes');
  assert.ok(aps.alert);
  pass(6000);
  assert.deepEqual(await ask(push({ begin: true })), { sent: 0 });
  assert.deepEqual(await ask(register({ activity: undefined })), { activity: work });
  assert.equal((await rows()).length, 2);
  assert.deepEqual(await ask(push({ begin: true })), { sent: 1 });
  assert.equal(apple.received.at(-1)!.aps.event, 'update');
  await ask({ step: 'forget', device: 'phone', start: true });
  assert.equal((await rows()).length, 1);
  await ask({ step: 'forget', device: 'phone' });
  assert.deepEqual(await rows(), []);
  apple.close();
});

test('tokens follow who signed in last, leave when Apple says so, and after 12 hours', async () => {
  const { apple, ask, rows, pass } = await world();
  await ask(register());
  await ask(register(), 'bob', 'q');
  assert.deepEqual(await rows(), [
    { user_id: 'bob', device: 'phone', activity: work, token: phone },
  ]);
  await assert.rejects(ask(register(), 'ann', 'wrong'));
  for (const [status, reason] of [
    [410, 'Unregistered'],
    [400, 'BadDeviceToken'],
  ] as const) {
    await ask(register());
    apple.answers.set(phone, [status, reason]);
    pass(6000);
    await ask(push());
    assert.deepEqual(await rows(), []);
  }
  await ask(register());
  pass(13 * 3_600_000);
  assert.deepEqual(await ask(push()), { sent: 0 });
  assert.deepEqual(await rows(), []);
  apple.close();
});

test('an account has a limit per hour', async () => {
  const { db, apple, ask, now } = await world();
  await ask(register());
  await db.query(
    `insert into maxelle.activity_pushes select 'ann', $1 from generate_series(1, $2)`,
    [new Date(now()).toISOString(), activityLimits.hour],
  );
  await assert.rejects(async () => ask(push()), { status: 429 });
  assert.deepEqual(await ask(push({ event: 'end' })), { sent: 1 });
  apple.close();
});

test('nothing beyond counts, times and a shape is taken', async () => {
  const { apple, ask } = await world();
  for (const body of [
    push({ title: 'Trip' }),
    push({ state: { ...state, who: 'Mira' } }),
    push({ state: { ...state, shape: 'Find trains' } }),
    push({ state: { ...state, phase: 'Find trains' } }),
    push({ state: { ...state, done: 'two' } }),
    push({ activity: 'trip-to-gdansk' }),
    push({ state: undefined }),
    push({ next: true }),
    register({ token: 'not hex' }),
    register({ name: 'Ann' }),
    { step: 'other' },
  ])
    await assert.rejects(async () => ask(body), { status: 400 }, JSON.stringify(body));
  apple.close();
});

test('without the three names of the environment nothing can be sent', () => {
  for (const missing of Object.keys(env))
    assert.equal(apnsFrom({ ...env, [missing]: undefined }), undefined);
});

test('the endpoint answers 503 where no key is set', async () => {
  const { POST } = await import('../api/activities.js');
  const answer = await POST(new Request('https://maxelle.ai/api/activities', { method: 'POST' }));
  assert.equal(answer.status, 503);
});

test('a phone that was started while asleep is woken once when the work ends', async () => {
  const { sql, quiet, ask } = await world();
  const to = 'ExponentPushToken[a]';
  await saveDevice(sql, 'ann', { proof: 'p', id: 'phone', token: to, quiet: true });
  await ask({ step: 'start-token', device: 'phone', token: starter });
  await ask(push({ begin: true }));
  assert.deepEqual(quiet, []);
  const end = push({ event: 'end', state: { ...state, phase: 'done' } });
  await ask(end);
  await ask(end);
  assert.deepEqual(quiet, [
    { to, priority: 'normal', _contentAvailable: true, data: { quiet: true, over: true } },
  ]);
  // The app asks what its activity stands for, and it stands for nothing any more.
  assert.deepEqual(await ask({ step: 'token', device: 'phone', token: phone }), { activity: null });

  // With Apple's token known the end goes straight to the lock screen.
  await ask(push({ begin: true }));
  await ask(register());
  await ask(end);
  assert.equal(quiet.length, 1);
});
