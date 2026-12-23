import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { openKeys, createCode } from '../packages/sync/seal.js';
import { synchronizeAccount, type Sql } from '../packages/sync/service.js';
import { schema } from '../packages/sync/testing.js';
import { accountFor } from '../apps/landing/server/identity.js';
import { clerkUser, move, tables, type Accounts } from './move-to-supabase.js';

const wrap = (db: PGlite): Sql => ({
  query: async (text, values) => ({
    rows: (await db.query<Record<string, unknown>>(text, values)).rows,
  }),
});

const clerk = (id: string, email: string, verified = true, plan?: string) =>
  clerkUser({
    id,
    public_metadata: { plan },
    primary_email_address_id: 'e',
    email_addresses: [
      { id: 'e', email_address: email, verification: { status: verified ? 'verified' : 'no' } },
    ],
  });

/** The old database: the same tables without a schema of their own. */
async function oldDatabase() {
  const db = new PGlite();
  await db.exec(schema);
  for (const [table] of tables) await db.exec(`alter table maxelle.${table} set schema public`);
  return db;
}

test('the move copies every row, links by verified email only and can run again', async () => {
  const [old, next] = [await oldDatabase(), new PGlite()];
  await next.exec(schema);
  const code = await createCode();
  const keys = await openKeys(code);
  const sealed = await keys.seal('note', { text: 'Zażółć' });
  await old.query("insert into accounts (user_id, proof, seq) values ('user_1', $1, 1)", [
    keys.proof,
  ]);
  await old.query("insert into records values ('user_1', 'note', 1, $1)", [sealed]);
  await old.query("insert into customers values ('user_1', 'cus_1')");
  await old.query(
    "insert into credits (user_id, source, amount, kind) values ('user_1', 's', 9007199254740993, 'topup')",
  );
  await old.query(
    `insert into devices (user_id, id, push) values ('user_1', 'd', '{"token":"t"}')`,
  );

  const made: { id: string; email: string; confirmed: boolean }[] = [];
  const accounts: Accounts = {
    list: () => Promise.resolve([...made]),
    create(email) {
      const id = 'uuid-' + (made.length + 1);
      made.push({ id, email, confirmed: true });
      return Promise.resolve(id);
    },
    confirm: () => Promise.resolve(),
  };
  const users = [
    clerk('user_1', 'Ann@example.com', true, 'premium'),
    clerk('user_2', 'eve@example.com', false),
  ];
  const run = (mode: 'count' | 'write' | 'links') =>
    move({ from: wrap(old), to: wrap(next), users, accounts, mode });
  const count = async (table: string) =>
    (await next.query(`select 1 from maxelle.${table}`)).rows.length;

  const dry = await run('count');
  assert.equal(dry.tables.records!.rows, 1);
  assert.equal(made.length, 0);
  assert.equal(await count('people'), 0);

  const first = await run('write');
  const second = await run('write');
  assert.equal(first.created, 1);
  assert.equal(second.created, 0);
  assert.deepEqual(second.tables, first.tables);
  assert.equal(await count('records'), 1);
  assert.equal(await count('people'), 2);
  assert.equal(await count('identities'), 3);
  const credit = await next.query<{ amount: string }>(
    'select amount::text as amount from maxelle.credits',
  );
  assert.equal(credit.rows[0]!.amount, '9007199254740993');

  // The same code opens the same data under the same account.
  const sql = wrap(next);
  const user = await accountFor(sql, { provider: 'supabase', subject: 'uuid-1' });
  assert.equal(user, 'user_1');
  const answer = await synchronizeAccount(sql, user, { proof: keys.proof, cursor: 0, push: [] });
  assert.deepEqual(await keys.open('note', answer.changes[0]!.sealed!), { text: 'Zażółć' });

  // After the switch nothing is copied over, and only new accounts are added.
  await next.query('insert into maxelle.live default values');
  await assert.rejects(run('write'), /already serves people/);
  made.push({ id: 'uuid-9', email: 'new@example.com', confirmed: true });
  const early = await accountFor(sql, { provider: 'supabase', subject: 'uuid-9' });
  users.push(clerk('user_3', 'new@example.com'));
  await next.query("update maxelle.people set plan = 'ultimate' where id = 'user_1'");
  const linked = await run('links');
  assert.equal(linked.conflicts, 0);
  assert.equal(await accountFor(sql, { provider: 'supabase', subject: 'uuid-9' }), 'user_3');
  assert.equal(
    (await next.query('select 1 from maxelle.people where id = $1', [early])).rows.length,
    0,
  );
  const plan = await next.query("select plan from maxelle.people where id = 'user_1'");
  assert.deepEqual(plan.rows, [{ plan: 'ultimate' }]);
  await old.close();
  await next.close();
});
