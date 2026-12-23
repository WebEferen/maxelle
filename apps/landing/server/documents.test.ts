import test from 'node:test';
import assert from 'node:assert/strict';
import { sealedSize, documentBytes } from '../../../packages/sync/chunks.js';
import { documentSpace } from '../../../packages/sync/plan.js';
import { removeAccount } from '../../../packages/sync/service.js';
import { documentRules, sweepObjects } from './documents.js';
import { world } from './documents.testing.js';

test('an upload counts only after Storage confirms its size', async () => {
  const w = await world();
  const ann = w.person('ann');
  const { url } = await ann.upload('doc', null, 'c1', 100);
  assert.match(w.store.nameOf(url!), /^ann\/[0-9a-f-]{36}$/);
  const commit = { id: 'doc', parent: null, version: 'v1', sealed: 'meta', content: 'c1' };
  assert.deepEqual(await ann.commit(commit), { missing: true });
  w.store.put(url!, new Uint8Array(101));
  assert.deepEqual(await ann.commit(commit), { missing: true });
  assert.equal(w.store.files.size, 0);
  const again = await ann.upload('doc', null, 'c1', 100);
  w.store.put(again.url!, new Uint8Array(100));
  assert.deepEqual(await ann.commit(commit), { seq: 1 });
  // Sent again after a lost answer.
  assert.deepEqual(await ann.commit(commit), { seq: 1 });
  assert.equal((await ann.list()).used, 100);
  await assert.rejects(ann.upload('big', null, 'c', sealedSize(documentBytes) + 1), {
    status: 413,
  });
  await assert.rejects(ann.upload('big', null, 'c', 0), { status: 400 });
});

test('an upload that already arrived is not asked for again', async () => {
  const w = await world();
  const ann = w.person('ann');
  const { url } = await ann.upload('doc', null, 'c1', 10);
  w.store.put(url!, new Uint8Array(10));
  assert.deepEqual(await ann.upload('doc', null, 'c1', 10), { uploaded: true });
});

test('uploads at once cannot pass the quota', async () => {
  const w = await world();
  const ann = w.person('ann');
  await w.fill('ann', documentSpace.premium - 150);
  const answers = await Promise.all(['a', 'b', 'c'].map((id) => ann.upload(id, null, id, 100)));
  assert.equal(answers.filter((answer) => answer.url).length, 1);
  assert.equal(answers.filter((answer) => answer.refused === 'full').length, 2);
});

test('replacing a document needs room only for what it grows', async () => {
  const w = await world();
  const ann = w.person('ann');
  await ann.put('doc', null, 'v1', 'c1', 100);
  await w.fill('ann', documentSpace.premium - 100);
  assert.ok((await ann.upload('doc', 'v1', 'c2', 100)).url);
  assert.equal((await ann.upload('doc', 'v1', 'c3', 101)).refused, 'full');
  assert.equal((await ann.upload('other', null, 'c4', 1)).refused, 'full');
});

test('without a plan reading and deleting stay, uploading stops', async () => {
  const w = await world();
  const ann = w.person('ann');
  await ann.put('doc', null, 'v1', 'c1', 100);
  w.plan('ann', 'basic');
  assert.equal((await ann.list()).changes.length, 1);
  assert.ok((await ann.download('doc')).url);
  assert.equal((await ann.upload('new', null, 'c', 10)).refused, 'plan');
  const rename = { id: 'doc', parent: 'v1', version: 'v2', sealed: 'meta', content: null };
  assert.deepEqual(await ann.commit(rename), { refused: 'plan' });
  assert.equal(w.store.files.size, 1);
  assert.ok((await ann.commit({ ...rename, deleted: true })).seq);
  assert.equal(w.store.files.size, 0);
  w.plan('ann', undefined);
  await assert.rejects(ann.upload('new', null, 'c', 10), { status: 503 });
});

test('a version needs its parent, and people do not reach each other', async () => {
  const w = await world();
  const ann = w.person('ann');
  const eve = w.person('eve');
  await ann.put('doc', null, 'v1', 'c1', 10);
  assert.deepEqual(await ann.upload('doc', null, 'c2', 10), { conflict: true });
  const stale = { id: 'doc', parent: 'v0', version: 'v2', sealed: 'meta', content: null };
  assert.deepEqual(await ann.commit(stale), { conflict: true });
  await eve.put('mine', null, 'v1', 'c1', 10);
  assert.deepEqual(await eve.download('doc'), { missing: true });
  assert.equal((await eve.list()).changes.length, 1);
  await assert.rejects(w.person('ann', 'wrong').list(), { status: 409 });
});

test('objects go with the document, the copy and the account, also after a failure', async () => {
  const w = await world();
  const ann = w.person('ann');
  await ann.put('one', null, 'v1', 'c1', 10);
  await ann.put('two', null, 'v1', 'c1', 10);
  w.store.down = true;
  const gone = { id: 'one', parent: 'v1', version: 'v2', sealed: 'meta', content: null };
  assert.ok((await ann.commit({ ...gone, deleted: true })).seq);
  await removeAccount(w.sql, 'ann');
  await assert.rejects(sweepObjects(w.parts));
  assert.equal(w.store.files.size, 2);
  w.store.down = false;
  await sweepObjects(w.parts);
  assert.equal(w.store.files.size, 0);
});

test('an address used after its object went is cleared again, and unconfirmed uploads expire', async () => {
  const w = await world();
  const ann = w.person('ann');
  const { url } = await ann.upload('doc', null, 'c1', 10);
  w.store.put(url!, new Uint8Array(10));
  await w.sql.query("update maxelle.document_objects set created_at = now() - interval '4 hours'");
  await sweepObjects(w.parts);
  assert.equal(w.store.files.size, 0);
  assert.equal((await w.sql.query('select 1 from maxelle.document_trash')).rows.length, 0);

  const second = await ann.upload('doc', null, 'c2', 10);
  await removeAccount(w.sql, 'ann');
  await sweepObjects(w.parts);
  w.store.put(second.url!, new Uint8Array(10));
  await sweepObjects(w.parts);
  assert.equal(w.store.files.size, 1);
  await w.sql.query('update maxelle.document_trash set until = now()');
  await sweepObjects(w.parts);
  assert.equal(w.store.files.size, 0);
  assert.equal((await w.sql.query('select 1 from maxelle.document_trash')).rows.length, 0);
});

test('waiting uploads and thrown away addresses are limited', async () => {
  const w = await world();
  const ann = w.person('ann');
  for (let index = 0; index < documentRules.pending; index++)
    assert.ok((await ann.upload('d' + index, null, 'c', 10)).url);
  assert.equal((await ann.upload('more', null, 'c', 10)).refused, 'busy');
  await w.sql.query('delete from maxelle.document_objects');
  await w.sql.query(
    `insert into maxelle.document_trash (name, user_id, until)
     select 'ann/' || n, 'ann', now() + interval '1 hour' from generate_series(1, $1) n`,
    [documentRules.trashed],
  );
  assert.equal((await ann.upload('more', null, 'c', 10)).refused, 'busy');
});
