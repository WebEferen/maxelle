import assert from 'node:assert/strict';
import test from 'node:test';
import { POST } from '../api/notify.js';
import { sendPushes } from './expo.js';

const set = (name: string, value?: string) => {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
};

test('notifications stay closed until both settings exist, and then ask who is calling', async () => {
  const call = () => POST(new Request('https://maxelle.ai/api/notify', { method: 'POST' }));
  for (const [cron, expo] of [[], ['secret'], [undefined, 'token']]) {
    set('CRON_SECRET', cron);
    set('EXPO_ACCESS_TOKEN', expo);
    assert.equal((await call()).status, 503);
  }
  set('CRON_SECRET', 'secret');
  set('EXPO_ACCESS_TOKEN', 'token');
  assert.equal((await call()).status, 401);
  set('CRON_SECRET');
  set('EXPO_ACCESS_TOKEN');
});

test('the push service is called with its key when there is one', async () => {
  const seen: (string | null)[] = [];
  const request = (async (_: unknown, init?: RequestInit) => {
    seen.push(new Headers(init?.headers).get('authorization'));
    return Response.json({ data: [] });
  }) as typeof fetch;
  await sendPushes([], request);
  set('EXPO_ACCESS_TOKEN', 'token');
  await sendPushes([], request);
  set('EXPO_ACCESS_TOKEN');
  assert.deepEqual(seen, [null, 'Bearer token']);
});
