import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID, webcrypto } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { addTask, createWorkspace, type Workspace } from '@maxelle/core';
import { cloud } from '../../../../packages/sync/cloud.js';
import { freshState, synchronize } from '../../../../packages/sync/engine.js';
import { openKeys } from '../../../../packages/sync/seal.js';
import {
  accountExists,
  planAlerts,
  removeAccount,
  schema,
  synchronizeAccount,
  type Sql,
} from '../../../../packages/sync/service.js';
import { createAccount } from './account.js';
import { installCrypto } from './webcrypto.js';

async function service() {
  const db = new PGlite();
  await db.exec(schema);
  const sql: Sql = {
    query: async (text, values) => ({
      rows: (await db.query<Record<string, unknown>>(text, values)).rows,
    }),
  };
  return { db, sql };
}

function memory() {
  const data = new Map<string, string>();
  return {
    data,
    secrets: {
      get: async (name: string) => data.get(name) ?? null,
      set: async (name: string, value: string) => void data.set(name, value),
      delete: async (name: string) => void data.delete(name),
    },
    storage: {
      read: async (key: string) => data.get('s:' + key) ?? null,
      write: async (entries: Record<string, string | null>) => {
        for (const [key, value] of Object.entries(entries))
          if (value === null) data.delete('s:' + key);
          else data.set('s:' + key, value);
      },
    },
  };
}

const json = (body: unknown, status = 200) => Response.json(body, { status });
const idToken = (claims: object) =>
  `a.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.c`;

function phone(sql: Sql, clientId = 'phone_client') {
  const store = memory();
  const seen: { url: string; body: string }[] = [];
  let challenge = '';
  const account = createAccount({
    clientId,
    redirectUri: 'maxelle://sign-in',
    ...store,
    random: (size) => randomBytes(size),
    async authorize(url) {
      const query = new URL(url).searchParams;
      challenge = query.get('code_challenge')!;
      return `maxelle://sign-in?code=abc&state=${query.get('state')}`;
    },
    async request(url, init) {
      const body = String(init.body ?? '');
      seen.push({ url, body });
      if (url === cloud.issuer + '/oauth/token') {
        const sent = new URLSearchParams(body);
        assert.equal(
          createHash('sha256').update(sent.get('code_verifier')!).digest('base64url'),
          challenge,
        );
        return json({
          access_token: 'access',
          refresh_token: 'refresh',
          expires_in: 3600,
          id_token: idToken({ sub: 'user_1', email: 'ola@example.com' }),
        });
      }
      if (url.endsWith('/oauth/token/revoke')) return json({});
      const user = 'user_1';
      const input = body ? JSON.parse(body) : undefined;
      if (url.endsWith('/api/account') && init.method === 'GET')
        return json(await accountExists(sql, user));
      if (url.endsWith('/api/account')) return json(await removeAccount(sql, user));
      if (url.endsWith('/api/alerts')) return json(await planAlerts(sql, user, input));
      return json(await synchronizeAccount(sql, user, input));
    },
  });
  return { account, store, seen };
}

test('without a client id the phone says syncing is not there and asks nobody', async () => {
  const { db, sql } = await service();
  const { account, seen } = phone(sql, '');
  await assert.rejects(account.step('sign-in'), /not available on the phone yet/);
  assert.equal((await account.status()).state, 'off');
  assert.equal(seen.length, 0);
  await db.close();
});

test('a desktop reads what the phone synced, and the phone reads its changes', async () => {
  const { db, sql } = await service();
  const { account, seen } = phone(sql);
  assert.deepEqual(await account.step('sign-in'), {
    state: 'on',
    label: 'ola@example.com',
    error: '',
  });
  const code = await account.reveal();

  const reminderAt = new Date(Date.now() + 86_400_000).toISOString();
  const onPhone = addTask(createWorkspace(), {
    id: 't1',
    title: 'Water the plants',
    reminderAt,
  });
  const real = Object.getOwnPropertyDescriptor(globalThis, 'crypto')!;
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
  try {
    installCrypto(globalThis, {
      getRandomValues: (array) => webcrypto.getRandomValues(array),
      randomUUID,
    });
    const { ticket } = await account.sync(onPhone);
    await account.keep(ticket);
  } finally {
    Object.defineProperty(globalThis, 'crypto', real);
  }

  const keys = await openKeys(code);
  const send = (request: unknown) => synchronizeAccount(sql, 'user_1', request);
  const desktop = await synchronize(createWorkspace(), freshState(), keys, send);
  assert.equal(desktop.workspace.tasks[0]?.title, 'Water the plants');
  assert.equal((await db.query('select id from alerts')).rows.length, 1);

  const next: Workspace = addTask(desktop.workspace, { id: 't2', title: 'Call the vet' });
  await synchronize(next, desktop.state, keys, send);
  const back = await account.sync(onPhone);
  assert.deepEqual(back.workspace?.tasks.map((task) => task.id).sort(), ['t1', 't2']);

  const stored = JSON.stringify((await db.query('select * from records')).rows);
  assert.doesNotMatch(stored, /plants|vet/);
  assert.doesNotMatch(seen.map(({ body }) => body).join(), new RegExp(code));
  await db.close();
});

test('a second phone needs the code, and a typing mistake is named', async () => {
  const { db, sql } = await service();
  const first = phone(sql).account;
  await first.step('sign-in');
  const code = await first.reveal();
  const sent = await first.sync(createWorkspace());
  await first.keep(sent.ticket);

  const second = phone(sql).account;
  assert.equal((await second.step('sign-in')).state, 'code');
  await assert.rejects(second.enter('AAAAA-BBBBB'), /typing mistake/);
  assert.equal((await second.enter(code.toLowerCase())).state, 'on');
  assert.equal((await second.step('leave')).state, 'off');
  assert.equal(await second.reveal(), '');
  await db.close();
});
