import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { generateKeyPair, SignJWT } from 'jose';
import { cloud } from '../../../packages/sync/cloud.js';
import type { Sql } from '../../../packages/sync/service.js';
import { schema } from '../../../packages/sync/testing.js';
import { accountFor, userOf, type Keys } from './identity.js';

const signer = async (alg: string) => {
  const { privateKey, publicKey } = await generateKeyPair(alg);
  const sign = (claims: Record<string, unknown>, exp = '5m') =>
    new SignJWT(claims).setProtectedHeader({ alg }).setExpirationTime(exp).sign(privateKey);
  return { sign, key: () => Promise.resolve(publicKey) };
};

const person = {
  iss: cloud.issuers[0],
  sub: 'uuid-1',
  aud: 'authenticated',
  role: 'authenticated',
  is_anonymous: false,
  email: 'ann@example.com',
  amr: [{ method: 'otp' }],
};

test('only a person’s token of either Supabase address is accepted', async () => {
  const supabase = await signer('ES256');
  const stranger = await signer('ES256');
  const rsa = await signer('RS256');
  const keys: Keys = { supabase: supabase.key };
  const user = (token: string, using = keys) => userOf('Bearer ' + token, using);
  for (const iss of cloud.issuers)
    assert.deepEqual(await user(await supabase.sign({ ...person, iss })), {
      provider: 'supabase',
      subject: 'uuid-1',
      email: 'ann@example.com',
    });
  const without = (name: keyof typeof person) => ({ ...person, [name]: undefined });
  const refused = [
    supabase.sign({ ...person, iss: 'https://evil.example/auth/v1' }),
    supabase.sign({ ...person, aud: 'anon' }),
    supabase.sign({ ...person, role: 'anon' }),
    supabase.sign({ ...person, role: 'service_role' }),
    supabase.sign({ iss: 'supabase', role: 'service_role' }),
    supabase.sign({ ...person, is_anonymous: true }),
    supabase.sign({ ...person, amr: [{ method: 'password' }] }),
    supabase.sign(without('sub')),
    supabase.sign(without('aud')),
    supabase.sign(without('is_anonymous')),
    supabase.sign(person, '-1m'),
    stranger.sign(person),
    rsa.sign(person),
  ];
  for (const wrong of refused) await assert.rejects(user(await wrong), { status: 401 });
  await assert.rejects(userOf(null, keys), { status: 401 });
  await assert.rejects(userOf('Bearer a.b.c', keys), { status: 401 });
});

test('Clerk tokens of the app and the website work until Clerk is turned off', async () => {
  const supabase = await signer('ES256');
  const clerk = await signer('RS256');
  const stranger = await signer('RS256');
  const keys: Keys = { supabase: supabase.key, clerk: clerk.key };
  const base = { iss: cloud.clerk.issuer, sub: 'user_1' };
  const user = (token: string, using = keys) => userOf('Bearer ' + token, using);
  for (const claims of [
    { client_id: cloud.clerk.desktopClient },
    { client_id: cloud.clerk.mobileClient },
    { azp: cloud.origin },
  ])
    assert.deepEqual(await user(await clerk.sign({ ...base, ...claims })), {
      provider: 'clerk',
      subject: 'user_1',
    });
  const app = { ...base, client_id: cloud.clerk.desktopClient };
  const refused = [
    clerk.sign(base),
    clerk.sign({ ...base, client_id: 'another-app', azp: cloud.origin }),
    clerk.sign({ ...base, azp: 'https://evil.example' }),
    stranger.sign(app),
    clerk.sign(app, '-5m'),
  ];
  for (const wrong of refused) await assert.rejects(user(await wrong), { status: 401 });
  await assert.rejects(user(await clerk.sign(app), { supabase: supabase.key }), { status: 401 });
});

test('a sign-in gets its own account and an email never joins two', async () => {
  const db = new PGlite();
  await db.exec(schema);
  const sql: Sql = {
    query: async (text, values) => ({
      rows: (await db.query<Record<string, unknown>>(text, values)).rows,
    }),
  };
  const old = await accountFor(sql, {
    provider: 'clerk',
    subject: 'user_1',
    email: 'ann@example.com',
  });
  assert.equal(old, 'user_1');
  const identity = { provider: 'supabase', subject: 'uuid-1', email: 'ann@example.com' } as const;
  const [first, second] = [await accountFor(sql, identity), await accountFor(sql, identity)];
  assert.equal(first, second);
  assert.notEqual(first, old);
  assert.notEqual(first, 'uuid-1');
  await sql.query('delete from maxelle.people where id = $1', [first]);
  await assert.rejects(accountFor(sql, identity), { status: 401 });
  await db.close();
});
