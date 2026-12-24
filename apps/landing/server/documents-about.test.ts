import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  documentContent,
  freshDocuments,
  remoteDocuments,
  syncDocuments,
  type DocumentStore,
  type DocumentTransport,
  type LocalDocument,
} from '../../../packages/sync/documents.js';
import { createCode, openKeys } from '../../../packages/sync/seal.js';
import { world } from './documents.testing.js';

test('who made a version and when reaches a device that only reads, and a rename keeps it', async () => {
  const w = await world();
  await w.person('ann').list();
  const keys = await openKeys(await createCode());
  await w.sql.query("update maxelle.accounts set proof = $1 where user_id = 'ann'", [keys.proof]);
  const bytes = new TextEncoder().encode('Plan the trip.');
  let local: LocalDocument = {
    id: 'a',
    title: 'Trip',
    name: 'trip.md',
    size: bytes.length,
    hash: createHash('sha256').update(bytes).digest('hex'),
    at: '2026-12-24T10:00:00.000Z',
    by: 'maxelle',
    roomId: 'room',
  };
  const store = {
    list: async () => [local],
    read: async (_: string, offset: number, length: number) => bytes.slice(offset, offset + length),
  } as unknown as DocumentStore;
  const transport: DocumentTransport = {
    post: (body) => w.call('ann', body),
    put: async (url, body) => {
      w.store.put(url, new Uint8Array(await new Response(body).arrayBuffer()));
    },
    get: async () => assert.fail('A first pass takes nothing down.'),
  };
  const first = await syncDocuments(freshDocuments(), keys, store, transport, { device: 'Mac' });
  let [seen] = (await remoteDocuments(keys, transport.post)).documents;
  assert.deepEqual([seen!.at, seen!.by, seen!.roomId], [local.at, 'maxelle', 'room']);

  local = { ...local, title: 'Journey', at: '2026-12-24T11:00:00.000Z', by: '' };
  await syncDocuments(first.state, keys, store, transport, { device: 'Mac' });
  [seen] = (await remoteDocuments(keys, transport.post)).documents;
  assert.deepEqual(
    [seen!.title, seen!.at, seen!.by],
    ['Journey', '2026-12-24T10:00:00.000Z', 'maxelle'],
  );
  const content = await documentContent(
    keys,
    { post: transport.post, get: async (url) => w.store.files.get(w.store.nameOf(url))! },
    seen!,
  );
  assert.deepEqual(content, bytes);
});
