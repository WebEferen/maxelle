import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { ViewerClient } from '../cloud-computer/protocol.js';
import { createComputer } from '../cloud-computer/server.js';
import { signToken } from '../cloud-computer/token.js';
import { cloudViewKey, makeLiveRequest } from '../core/live.js';
import type { JsonObject } from '../integrations/contracts.js';
import { createCloudComputer, type CloudView } from './computer.js';

const secret = 'k'.repeat(64);
const paired = { computer: { id: 'mac', name: 'Mac' }, secret: 's'.repeat(64) };
const until = async (done: () => boolean | Promise<boolean>) => {
  for (let tries = 0; tries < 200 && !(await done()); tries++) await pause(10);
  assert.ok(await done());
};

test('a session started elsewhere learns the phones and is not turned off on quit', async (t) => {
  const program = createComputer({
    secret,
    screen: { film: () => () => {}, input: async () => {}, ask: async () => ({}) },
    downloads: '/nowhere',
    browser: async () => 'ws://127.0.0.1:1',
  });
  program.server.listen(0, '127.0.0.1');
  await once(program.server, 'listening');
  t.after(() => program.close());
  const url = `http://127.0.0.1:${(program.server.address() as AddressInfo).port}`;
  const steps: unknown[] = [];
  let on = false;
  let allowed = true;
  let owed = false;
  const cloud = createCloudComputer({
    lookMs: 20,
    async service(body: JsonObject) {
      if (body.step !== 'status') steps.push(body.step);
      if (body.step !== 'token') return { state: on ? 'on' : 'off' };
      return { url, token: signToken(secret, 'viewer', Date.now() + 60_000) };
    },
  });
  cloud.phones({
    cloudKeys: async () => ({
      computer: 'mac',
      keys: allowed ? [await cloudViewKey(paired.secret, 'mac')] : [],
    }),
    cloudOwed: () => owed,
    cloudTold: () => (owed = false),
  });
  const view = async () => (await cloud.act('status', {})) as CloudView;
  await pause(60);
  // Looking never starts it.
  assert.deepEqual(steps, []);
  assert.equal((await view()).state, 'off');

  const phone = async () => {
    const seen = { why: '', closed: false, ready: false };
    const client = new ViewerClient(
      url,
      signToken(secret, 'phone', Date.now() + 60_000),
      {
        frame() {},
        control: () => (seen.ready = true),
        closed: () => (seen.closed = true),
        refused: (why) => (seen.why = why),
      },
      [
        await makeLiveRequest(
          { ...paired, secret: await cloudViewKey(paired.secret, 'mac') },
          'window',
          crypto.randomUUID(),
        ),
      ],
    );
    await client.ready;
    return { client, seen };
  };

  on = true;
  await until(async () => (await view()).state === 'on');
  await pause(60);
  const mine = await phone();
  await until(async () => (await view()).phones === 1);

  await cloud.act('disconnect', {});
  assert.equal((await view()).phones, undefined);
  await until(() => mine.seen.closed);
  assert.equal(mine.seen.why, 'stopped');

  allowed = false;
  owed = true;
  cloud.phonesChanged();
  await until(() => !owed);
  await pause(60);
  const late = await phone();
  await until(() => late.seen.closed);
  assert.equal(late.seen.why, 'not-allowed');

  await cloud.close();
  assert.equal((await view()).state, 'off');
  assert.deepEqual(steps, ['token', 'forget']);
});

test('a session is looked for only while a phone may watch, or to take that away', async (t) => {
  let asked = 0;
  let owed = false;
  let keys: string[] = [];
  const cloud = createCloudComputer({
    lookMs: 10,
    async service(body: JsonObject) {
      if (body.step === 'status') asked++;
      return { state: 'off' };
    },
  });
  t.after(() => cloud.close());
  cloud.phones({
    cloudKeys: async () => ({ computer: 'mac', keys }),
    cloudOwed: () => owed,
    cloudTold: () => (owed = false),
  });
  await pause(60);
  assert.equal(asked, 0);
  owed = true;
  await until(() => asked === 1);
  await pause(40);
  assert.equal(asked, 1);
  keys = ['a'.repeat(64)];
  await until(() => asked > 2);
});
