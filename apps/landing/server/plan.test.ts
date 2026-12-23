import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import type { Sql } from '../../../packages/sync/service.js';
import { schema } from '../../../packages/sync/testing.js';
import { setPlan } from '../../../scripts/set-plan.js';
import { connection } from './database.js';
import { deleteAccount } from './deletion.js';
import { accountFor } from './identity.js';
import { databasePeople, planFor } from './plan.js';

async function database() {
  const db = new PGlite();
  await db.exec(schema);
  const sql: Sql = {
    query: async (text, values) => ({
      rows: (await db.query<Record<string, unknown>>(text, values)).rows,
    }),
  };
  return { db, sql };
}

test('the plan is in our table, and a failure says nothing instead of Basic', async () => {
  const { db, sql } = await database();
  const user = await accountFor(sql, {
    provider: 'supabase',
    subject: 'u',
    email: 'Ann@example.com',
  });
  assert.equal(await planFor(sql, user), 'basic');
  await setPlan(sql, 'ann@example.com', 'ultimate');
  assert.equal(await planFor(sql, user), 'ultimate');
  await setPlan(sql, user, 'basic');
  assert.equal(await planFor(sql, user), 'basic');
  await assert.rejects(setPlan(sql, user, 'gold'));
  await assert.rejects(setPlan(sql, 'nobody@example.com', 'premium'), /No account/);
  await assert.rejects(sql.query("update maxelle.people set plan = 'basic'"));
  assert.equal(
    await planFor({ query: () => Promise.reject(new Error('offline')) }, user),
    undefined,
  );
  await db.close();
});

test('billing reads the person and writes what it bought and what was given by hand', async () => {
  const { db, sql } = await database();
  const user = await accountFor(sql, { provider: 'supabase', subject: 'uuid-1', email: 'a@b.pl' });
  const people = databasePeople(sql);
  assert.deepEqual(await people.read(user), { email: 'a@b.pl' });
  assert.equal(await people.read('gone'), undefined);
  await people.write(user, 'premium', null);
  assert.deepEqual(await people.read(user), {
    plan: 'premium',
    billing: { wrote: 'premium' },
    email: 'a@b.pl',
  });
  await people.write(user, null, null);
  assert.deepEqual(await people.read(user), { billing: {}, email: 'a@b.pl' });
  await db.close();
});

test('deleting an account removes the sign-ins and the copy, never while a plan charges', async () => {
  const { db, sql } = await database();
  const identity = { provider: 'supabase', subject: 'uuid-1' } as const;
  const user = await accountFor(sql, identity);
  await sql.query("insert into maxelle.accounts (user_id, proof) values ($1, 'p')", [user]);
  const calls: string[] = [];
  let status = 500;
  const parts = {
    charging: () => Promise.resolve(false),
    computer: () => Promise.resolve(),
    supabaseSecret: 'secret',
    request: ((url: string, init: RequestInit) => {
      calls.push(`${init.method} ${url}`);
      return Promise.resolve(new Response('{}', { status }));
    }) as typeof fetch,
  };
  const count = async () => (await sql.query('select 1 from maxelle.accounts')).rows.length;
  await assert.rejects(
    deleteAccount(sql, user, { ...parts, charging: () => Promise.resolve(true) }),
    { status: 409 },
  );
  await assert.rejects(deleteAccount(sql, user, { ...parts, supabaseSecret: undefined }), {
    status: 503,
  });
  await assert.rejects(deleteAccount(sql, user, parts), { status: 502 });
  assert.equal(await count(), 1);
  status = 200;
  await deleteAccount(sql, user, parts);
  assert.equal(await count(), 0);
  assert.equal((await sql.query('select 1 from maxelle.people')).rows.length, 0);
  assert.match(
    calls.at(-1)!,
    /^DELETE https:\/\/auth\.maxelle\.ai\/auth\/v1\/admin\/users\/uuid-1$/,
  );
  await assert.rejects(accountFor(sql, identity), { status: 401 });
  await db.close();
});

test('only a database on this computer is reached without a verified certificate', () => {
  const remote = connection('postgres://a:b@db.example.com:6543/postgres?sslmode=require', '');
  assert.deepEqual(remote.ssl, { rejectUnauthorized: true });
  assert.ok(!remote.connectionString.includes('ssl'));
  const own = connection('postgres://a:b@db.example.com/postgres', 'PEM\\nLINE');
  assert.ok(typeof own.ssl === 'object' && own.ssl.ca?.includes('PEM\nLINE'));
  assert.equal(connection('postgres://a:b@127.0.0.1:5432/x').ssl, false);
});
