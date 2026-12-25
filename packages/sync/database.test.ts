import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { schema } from './testing.js';

const refused = /permission denied/;

test('the publishable key and a signed-in person reach nothing in the database', async () => {
  const db = new PGlite();
  await db.exec(schema);
  const { rows } = await db.query<{ name: string; secured: boolean }>(
    `select c.relname as name, c.relrowsecurity as secured from pg_class c
     join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'maxelle' and c.relkind = 'r'`,
  );
  assert.equal(rows.length, 26);
  assert.ok(rows.every((table) => table.secured));
  const elsewhere = await db.query(
    "select 1 from information_schema.tables where table_schema = 'public'",
  );
  assert.equal(elsewhere.rows.length, 0);
  await db.exec("insert into maxelle.people (id) values ('ann')");
  for (const role of ['anon', 'authenticated']) {
    await db.exec('set role ' + role);
    for (const { name } of rows)
      for (const statement of [
        `select * from maxelle.${name}`,
        `insert into maxelle.${name} default values`,
        `delete from maxelle.${name}`,
      ])
        await assert.rejects(db.query(statement), refused, `${role}: ${statement}`);
    await assert.rejects(db.query("select maxelle.no_password('{}')"), refused);
    await db.exec('reset role');
  }
  // Even with rights given by mistake, row level security without policies shows and takes nothing.
  await db.exec(`grant usage on schema maxelle to anon;
    grant all on all tables in schema maxelle to anon; set role anon`);
  assert.equal((await db.query('select * from maxelle.people')).rows.length, 0);
  await assert.rejects(
    db.query("insert into maxelle.people (id) values ('eve')"),
    /row-level security/,
  );
  await db.query('delete from maxelle.people');
  await db.exec('reset role');
  assert.equal((await db.query('select * from maxelle.people')).rows.length, 1);
  await db.close();
});

test('the bucket of documents stays closed to the publishable key', async () => {
  const db = new PGlite();
  await db.exec(schema);
  const { rows } = await db.query("select public from storage.buckets where id = 'documents'");
  assert.deepEqual(rows, [{ public: false }]);
  const stored = "insert into storage.objects (bucket_id, name) values ('documents', 'ann/a')";
  await db.exec(stored);
  const closed = async () => {
    for (const role of ['anon', 'authenticated']) {
      await db.exec('set role ' + role);
      assert.equal((await db.query('select * from storage.objects')).rows.length, 0);
      assert.equal((await db.query('select * from storage.buckets')).rows.length, 0);
      await assert.rejects(db.query(stored), /row-level security/);
      await db.query('delete from storage.objects');
      await db.query("update storage.objects set name = 'eve'");
      await db.exec('reset role');
    }
    assert.deepEqual((await db.query('select name from storage.objects')).rows, [
      { name: 'ann/a' },
    ]);
  };
  await closed();
  // A permissive policy added by mistake still opens nothing of this bucket.
  await db.exec(
    'create policy mistake on storage.objects for all to anon, authenticated using (true)',
  );
  await closed();
  await db.close();
});

test('no token is issued for a password', async () => {
  const db = new PGlite();
  await db.exec(schema);
  const hook = async (event: object) => {
    await db.exec('set role supabase_auth_admin');
    const { rows } = await db.query<{ answer: { claims?: object; error?: object } }>(
      'select maxelle.no_password($1::jsonb) as answer',
      [JSON.stringify(event)],
    );
    await db.exec('reset role');
    return rows[0]!.answer;
  };
  const claims = { sub: 'u', amr: [{ method: 'otp' }] };
  assert.deepEqual(await hook({ authentication_method: 'otp', claims }), { claims });
  assert.ok((await hook({ authentication_method: 'password', claims })).error);
  const later = { amr: [{ method: 'password' }] };
  assert.ok((await hook({ authentication_method: 'token_refresh', claims: later })).error);
  await db.close();
});

test('a person reaches their own Realtime channel and nobody else’s', async () => {
  const db = new PGlite();
  await db.exec(schema);
  const ann = '00000000-0000-4000-8000-00000000000a';
  const bob = '00000000-0000-4000-8000-00000000000b';
  await db.exec(`insert into realtime.messages (topic, extension) values
    ('account:${ann}', 'presence'), ('account:${ann}', 'broadcast'),
    ('account:${ann}', 'postgres_changes')`);
  const join = async (role: string, user: string, topic: string) => {
    await db.exec(`set role ${role};
      set request.jwt.claim.sub = '${user}';
      set realtime.topic = '${topic}'`);
  };
  const writes = (extension: string) =>
    db.query('insert into realtime.messages (topic, extension) values ($1, $2)', [
      'account:' + ann,
      extension,
    ]);
  const seen = async () =>
    (await db.query<{ extension: string }>('select extension from realtime.messages')).rows
      .map(({ extension }) => extension)
      .sort();

  await join('authenticated', ann, 'account:' + ann);
  assert.deepEqual(await seen(), ['broadcast', 'presence']);
  await writes('presence');
  await writes('broadcast');
  await assert.rejects(writes('postgres_changes'), /row-level security/);
  for (const [role, user, topic] of [
    ['authenticated', bob, 'account:' + ann],
    ['authenticated', ann, 'account:' + bob],
    ['authenticated', ann, 'account'],
    ['authenticated', '', 'account:'],
    ['anon', ann, 'account:' + ann],
  ] as const) {
    await join(role, user, topic);
    assert.deepEqual(await seen(), [], `${role} ${topic}`);
    await assert.rejects(writes('presence'), /row-level security/, `${role} ${topic}`);
  }
  await db.close();
});
