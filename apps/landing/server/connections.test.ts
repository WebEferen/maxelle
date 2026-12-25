import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { ApiError, createConnectorRegistry } from '../../../packages/integrations/catalog.ts';
import { createShared } from '../../../packages/integrations/shared.ts';
import { createSignIns } from '../../../packages/integrations/sign-in.ts';
import { openStore } from '../../../packages/integrations/store.ts';
import { createCode, openKeys } from '../../../packages/sync/seal.ts';
import { ServiceError, type Sql } from '../../../packages/sync/service.ts';
import { schema } from '../../../packages/sync/testing.ts';
import { connections } from './connections.ts';

const url = 'https://mcp.vendor.com/mcp';
const minute = 60_000;

/** A vendor whose renewal keys work once. An old one used again ends the whole sign-in. */
function vendor() {
  const state = { grants: 0, newest: 'refresh-0', revoked: false, before: async () => {} };
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  const fetch = async (input: string | URL, init?: RequestInit) => {
    const { pathname } = new URL(input);
    if (pathname.startsWith('/.well-known/oauth-protected-resource'))
      return json({ resource: url, authorization_servers: ['https://id.vendor.com'] });
    if (pathname.startsWith('/.well-known/oauth-authorization-server'))
      return json({
        issuer: 'https://id.vendor.com',
        authorization_endpoint: 'https://id.vendor.com/authorize',
        token_endpoint: 'https://id.vendor.com/token',
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
      });
    if (pathname !== '/token') return json({}, 404);
    await state.before();
    const given = new URLSearchParams(String(init?.body)).get('refresh_token');
    if (given !== state.newest) state.revoked = true;
    if (state.revoked) return json({ error: 'invalid_grant' }, 400);
    state.newest = `refresh-${++state.grants}`;
    return json({
      access_token: `access-${state.grants}`,
      token_type: 'Bearer',
      refresh_token: state.newest,
      expires_in: 3600,
    });
  };
  return { state, fetch };
}

async function harness(t: TestContext) {
  const db = new PGlite();
  await db.exec(schema);
  const sql: Sql = {
    query: async (text, values) => ({
      rows: (await db.query<Record<string, unknown>>(text, values)).rows,
    }),
  };
  const code = await createCode();
  const keys = await openKeys(code);
  await db.query("insert into maxelle.accounts (user_id, proof) values ('u1', $1)", [keys.proof]);
  await db.query("insert into maxelle.workers (user_id, sealed, zone) values ('u1', 'x', 'UTC')");
  const service = vendor();
  const clock = { now: Date.now() };
  const registry = createConnectorRegistry();

  async function side(worker: boolean) {
    const dir = await mkdtemp(join(tmpdir(), 'maxelle-shared-'));
    const store = openStore(dir, registry, Buffer.alloc(32, 7));
    t.after(async () => {
      store.close();
      await rm(dir, { recursive: true, force: true });
    });
    const net = { down: false, lost: '', works: true as boolean | undefined };
    const shared = createShared({
      store,
      registry,
      waitMs: 5,
      now: () => clock.now,
      service: {
        worker,
        works: () => net.works,
        keys: async () => ({ keys, device: 'mac' }),
        async ask(body) {
          if (net.down) throw new ApiError(503, 'offline');
          let answer: object;
          try {
            answer = await connections(sql, 'u1', body, worker, clock.now);
          } catch (error) {
            if (error instanceof ServiceError) throw new ApiError(error.status, error.message);
            throw error;
          }
          if ((body as { step: string }).step === net.lost) throw new ApiError(503, 'lost');
          return answer;
        },
      },
    });
    const signIns = createSignIns(
      { read: store.secret, write: store.keepSecret },
      { callback: () => 'http://127.0.0.1:1/cb', fetchFor: () => service.fetch, share: shared },
    );
    return {
      store,
      net,
      shared,
      signIns,
      use: (id = 'vendor') => signIns.credential(store.get(id)),
      /** The access key ends, on this side as on any other. */
      expire(id = 'vendor') {
        const source = store.get(id);
        const saved = store.secret(source)!;
        store.keepSecret(source, saved.replace(/"expires":\d+/, '"expires":1'));
      },
    };
  }
  const mac = await side(false);
  const cloud = await side(true);
  mac.store.install({ id: 'vendor', name: 'Vendor', kind: 'mcp', url });
  const signed = (n: number, expires: number) =>
    'sign-in:' +
    JSON.stringify({
      client: { client_id: 'c1' },
      tokens: { access_token: `access-${n}`, token_type: 'Bearer', refresh_token: `refresh-${n}` },
      expires,
    });
  mac.store.keepSecret(mac.store.get('vendor'), signed(0, 1));
  const later = () => (clock.now += 2 * minute);
  const share = () => mac.shared.set(mac.store.get('vendor'), true);
  return { db, sql, keys, clock, service, mac, cloud, later, share, signed, side };
}

test('one sign-in serves the computer and the cloud, whoever renews it', async (t) => {
  const { db, service, mac, cloud, later, share } = await harness(t);
  await share();
  assert.equal(mac.shared.view(mac.store.get('vendor')), 'on');
  const { rows } = await db.query<{ sealed: string }>('select sealed from maxelle.connections');
  assert.ok(!Buffer.from(rows[0]!.sealed, 'base64url').toString('latin1').includes('refresh-0'));

  await cloud.shared.tend();
  assert.equal(await cloud.use(), 'access-1');
  // The computer slept meanwhile and holds the old one.
  later();
  assert.equal(await mac.use(), 'access-1');
  mac.expire();
  assert.equal(await mac.use(), 'access-2');
  cloud.expire();
  later();
  assert.equal(await cloud.use(), 'access-2');
  assert.deepEqual([service.state.grants, service.state.revoked], [2, false]);
});

test('both sides at the same moment renew it once', async (t) => {
  const { service, mac, cloud, share } = await harness(t);
  await share();
  await cloud.shared.tend();
  service.state.before = () => new Promise((resolve) => setTimeout(resolve, 60));
  const got = await Promise.all([mac.use(), cloud.use(), mac.use(), cloud.use()]);
  assert.deepEqual(new Set(got), new Set(['access-1']));
  assert.deepEqual([service.state.grants, service.state.revoked], [1, false]);
});

test('a renewal the service did not hear of is sent later, and the cloud waits for it', async (t) => {
  const { service, mac, cloud, clock, later, share } = await harness(t);
  await share();
  await cloud.shared.tend();
  service.state.before = async () => void (mac.net.down = true);
  assert.equal(await mac.use(), 'access-1');
  service.state.before = async () => {};
  // Long after the time to renew ran out, the cloud still does not touch the old one.
  clock.now += 30 * minute;
  const waiting = cloud.use();
  await new Promise((resolve) => setTimeout(resolve, 50));
  mac.net.down = false;
  await mac.shared.tend();
  assert.equal(await waiting, 'access-1');
  later();
  assert.equal(await mac.use(), 'access-1');
  assert.deepEqual([service.state.grants, service.state.revoked], [1, false]);
});

test('an answer that got lost does not turn the newest sign-in back', async (t) => {
  const { service, mac, cloud, later, share } = await harness(t);
  await share();
  mac.net.lost = 'save';
  assert.equal(await mac.use(), 'access-1');
  mac.net.lost = '';
  await mac.shared.tend();
  mac.expire();
  assert.equal(await mac.use(), 'access-2');
  await cloud.shared.tend();
  later();
  assert.equal(await cloud.use(), 'access-2');
  assert.equal(service.state.revoked, false);
});

test('without the service an ended sign-in is not renewed blindly', async (t) => {
  const { service, mac, share } = await harness(t);
  await share();
  mac.net.down = true;
  await assert.rejects(mac.use(), { status: 503 });
  assert.equal(service.state.grants, 0);
});

test('turning it off brings the newest sign-in back and leaves nothing there', async (t) => {
  const { db, service, mac, cloud, later, share } = await harness(t);
  await share();
  await cloud.shared.tend();
  await cloud.use();
  await mac.shared.set(mac.store.get('vendor'), false);
  assert.equal(mac.shared.view(mac.store.get('vendor')), 'off');
  assert.equal((await db.query('select 1 from maxelle.connections')).rows.length, 0);
  assert.equal(await mac.use(), 'access-1');
  later();
  await assert.rejects(cloud.use(), { status: 404 });
  assert.equal(cloud.store.list().length, 0);
  mac.expire();
  assert.equal(await mac.use(), 'access-2');
  assert.equal(service.state.revoked, false);
});

test('work in the cloud turned off on a phone gives every sign-in back', async (t) => {
  const { db, mac, cloud, share } = await harness(t);
  await share();
  await cloud.shared.tend();
  await cloud.use();
  await db.query('delete from maxelle.workers');
  mac.net.works = false;
  await mac.shared.tend();
  assert.equal((await db.query('select 1 from maxelle.connections')).rows.length, 0);
  assert.equal(await mac.use(), 'access-1');
  await assert.rejects(share(), { status: 409 });
});

test('a new sign-in on the computer reaches the cloud, and a removed one leaves it', async (t) => {
  const { service, mac, cloud, later, share, signed } = await harness(t);
  await share();
  await cloud.shared.tend();
  service.state.newest = 'refresh-7';
  service.state.grants = 7;
  mac.store.keepSecret(mac.store.get('vendor'), signed(7, 1));
  await mac.shared.changed('vendor');
  later();
  assert.equal(await cloud.use(), 'access-8');
  await mac.shared.forget('vendor');
  later();
  await cloud.shared.tend();
  assert.equal(cloud.store.list().length, 0);
});

test('a key is shared too, and Google, X and the apps of the Mac are not', async (t) => {
  const { mac, cloud } = await harness(t);
  mac.store.install({
    id: 'keyed',
    name: 'Keyed',
    kind: 'mcp',
    url: 'https://api.other.com/mcp',
    token: 'key-1',
  });
  await mac.shared.set(mac.store.get('keyed'), true);
  await cloud.shared.tend();
  assert.equal(await cloud.use('keyed'), 'key-1');
  for (const input of [
    { id: 'g', name: 'G', kind: 'mcp', url: 'https://gmail.googleapis.com/mcp' },
    { id: 'x', name: 'X', kind: 'mcp', provider: 'x' },
    // Other systems do not have the apps of a Mac at all.
    ...(process.platform === 'darwin'
      ? [{ id: 'apple-mail', name: 'Mail', kind: 'mcp', provider: 'apple-mail' }]
      : []),
  ]) {
    mac.store.install(input);
    const source = mac.store.get(input.id);
    assert.equal(mac.shared.view(source), undefined);
    await assert.rejects(mac.shared.set(source, true), { status: 400 });
  }
});

test('the service keeps each side to its own steps', async (t) => {
  const { db, sql, keys, mac, share, clock } = await harness(t);
  await share();
  const [{ id } = { id: '' }] = (
    await db.query<{ id: string }>('select id from maxelle.connections')
  ).rows;
  const ask = (body: object, worker = false, user = 'u1') =>
    connections(sql, user, body, worker, clock.now);
  await assert.rejects(ask({ step: 'list' }), { status: 403 });
  await assert.rejects(ask({ step: 'remove', id }, true), { status: 403 });
  await assert.rejects(ask({ step: 'put', id, proof: keys.proof, sealed: 'x' }, true), {
    status: 403,
  });
  await assert.rejects(ask({ step: 'put', id, proof: 'other', sealed: 'x' }), { status: 409 });
  assert.deepEqual(await ask({ step: 'look', id }, false, 'u2'), { gone: true });
  // Nobody saves without the turn, and nobody takes the sign-in away in the middle of one.
  assert.ok('late' in (await ask({ step: 'save', id, version: 1, sealed: 'x' }, true)));
  await ask({ step: 'take', id }, true);
  await assert.rejects(ask({ step: 'remove', id }), { status: 423 });
  clock.now += 3 * minute;
  await mac.shared.set(mac.store.get('vendor'), false);
  assert.deepEqual(await ask({ step: 'list' }, true), { connections: [] });
});
