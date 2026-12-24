import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkBytes } from '../../../packages/sync/chunks.js';
import { cloud } from '../../../packages/sync/cloud.js';
import { removeAccount, ServiceError, synchronizeAccount } from '../../../packages/sync/service.js';
import { fakeAuth } from '../../../packages/sync/testing.js';
import { createAccount } from '../../../packages/runtime/account.js';
import type { DocumentChange } from '../../../packages/core/documents.js';
import { createFiles } from '../../../packages/runtime/files.js';
import type { Vault } from '../../../packages/integrations/vault.js';
import { documents } from './documents.js';
import { world } from './documents.testing.js';

test('two computers exchange documents through real requests and files', async (t) => {
  const w = await world();
  const auth = fakeAuth();
  // Storage behind HTTP, so the bodies are streamed as they are for real.
  const server = createServer((request, response) => {
    const name = decodeURIComponent(request.url!.slice(1));
    if (request.method === 'PUT') {
      const parts: Buffer[] = [];
      request.on('data', (part: Buffer) => parts.push(part));
      request.on('end', () => {
        const data = Buffer.concat(parts);
        assert.equal(data.length, Number(request.headers['content-length']));
        w.store.files.set(name, data);
        response.end();
      });
    } else response.end(w.store.files.get(name));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const root = await mkdtemp(join(tmpdir(), 'maxelle-documents-'));
  t.after(async () => {
    server.close();
    await rm(root, { recursive: true, force: true });
  });
  w.parts.store.uploadUrl = async (name) => `${cloud.storage}/${name}`;
  w.parts.store.downloadUrl = w.parts.store.uploadUrl;

  const request: typeof fetch = async (input, init) => {
    const address = String(input);
    if (address.startsWith(cloud.storage + '/'))
      return fetch(local + address.slice(cloud.storage.length + 1), init);
    const answered = auth.handle(address, init);
    if (answered) return answered;
    const user = auth.userOf(new Headers(init?.headers).get('authorization')!.slice(7))!;
    const { pathname } = new URL(address);
    const body = init?.body ? (JSON.parse(String(init.body)) as object) : {};
    try {
      if (pathname === '/api/documents') return Response.json(await documents(w.parts, user, body));
      if (pathname === '/api/sync')
        return Response.json(await synchronizeAccount(w.sql, user, body));
      if (init?.method === 'DELETE') return Response.json(await removeAccount(w.sql, user));
      const { rows } = await w.sql.query('select 1 from maxelle.accounts');
      return Response.json({ exists: rows.length > 0, id: user, plan: 'premium' });
    } catch (error) {
      if (!(error instanceof ServiceError)) throw error;
      return Response.json({ error: error.message }, { status: error.status });
    }
  };

  async function computer(folder: string, secrets = new Map<string, string>()) {
    const vault: Vault = {
      get: (key) => secrets.get(key),
      set: (key, _origin, value) => void secrets.set(key, value),
      delete: (key) => void secrets.delete(key),
    } as Vault;
    const files = createFiles(join(root, folder));
    const account = createAccount({
      vault,
      durable: true,
      callback: () => 'http://127.0.0.1:1/oauth/callback',
      files,
      hooks: { list: () => [], receive: async () => {} },
      request,
      emailSignIn: true,
    });
    if (!secrets.size) {
      await account.act('email', { email: 'ann@example.com' });
      await account.act('otp', { code: auth.codeFor('ann@example.com') });
    }
    const step = async (name: string, body: object) =>
      (await account.act(name, { holds: [], ...body } as never)) as {
        ticket: string;
        changes: DocumentChange[];
        problems: unknown[];
        code: string;
      };
    return { account, files, step, secrets };
  }

  const laptop = await computer('laptop');
  // Documents may ask before the first sync has made the copy. That is no reason to sign out.
  await assert.rejects(laptop.step('documents', { documents: [] }), { status: 503 });
  assert.equal(laptop.account.status().state, 'on');
  const { code } = await laptop.step('reveal', {});
  await laptop.step('sync', { workspace: (await import('@maxelle/core')).createWorkspace() });
  const data = Buffer.alloc(chunkBytes * 2 + 17, 9).toString('base64');
  const file = await laptop.files.save({ name: 'Plan.txt', data });
  const mine = [{ id: 'doc', title: 'Plan', file }];
  const sent = await laptop.step('documents', { documents: mine });
  assert.deepEqual([sent.changes, sent.problems], [[], []]);

  const desk = await computer('desk');
  await desk.step('code', { code });
  const got = await desk.step('documents', { documents: [] });
  const [change] = got.changes;
  assert.ok(change?.kind === 'write');
  assert.equal((await desk.files.read(change.file.id)).data, data);
  // Not taken, so it comes again and the file made for it is gone.
  await desk.step('documents-keep', { ticket: got.ticket, applied: false });
  await assert.rejects(desk.files.read(change.file.id), { status: 404 });
  const again = await desk.step('documents', { documents: [] });
  const [next] = again.changes;
  assert.ok(next?.kind === 'write');
  await desk.step('documents-keep', { ticket: again.ticket });
  const here = [{ id: 'doc', title: 'Plan', file: next.file }];
  assert.deepEqual((await desk.step('documents', { documents: here })).changes, []);
  assert.deepEqual(await readdir(join(root, 'desk', '.arriving')), []);

  // The app stops before it keeps an answer. Files it did not take go, the taken ones stay.
  await laptop.step('documents', {
    documents: [...mine, { id: 'two', title: 'Two', file }, { id: 'three', title: 'Three', file }],
  });
  const lost = await desk.step('documents', { documents: here });
  const [taken, left] = lost.changes;
  assert.ok(taken?.kind === 'write' && left?.kind === 'write');
  const restarted = await computer('desk', desk.secrets);
  await restarted.step('documents', {
    documents: [...here, { id: taken.id, title: taken.title, file: taken.file }],
    holds: [taken.file.id],
  });
  await restarted.files.read(taken.file.id);
  await assert.rejects(restarted.files.read(left.file.id), { status: 404 });
  await assert.rejects(restarted.step('documents', { documents: here, holds: undefined }), {
    status: 400,
  });
  await laptop.step('documents', { documents: mine, deleted: ['two', 'three'] });

  // Neither an empty list nor a file that is missing is a deletion.
  await desk.step('documents', { documents: [] });
  assert.equal(w.store.files.size, 1);
  await desk.files.remove(next.file.id);
  await desk.step('documents', { documents: here });
  assert.equal(w.store.files.size, 1);

  await laptop.step('documents', { documents: [], deleted: [{ id: 'doc' }] });
  assert.equal(w.store.files.size, 0);
  const back = await desk.files.save({ name: 'Plan.txt', data });
  const removed = await desk.step('documents', { documents: [{ ...here[0]!, file: back }] });
  const [gone] = removed.changes;
  assert.ok(gone?.kind === 'remove');
  assert.ok(Date.parse(gone.keepUntil) > Date.now() + 29 * 24 * 60 * 60_000);

  // Pictures, readers and the link to the original travel with a document.
  const picture = await laptop.files.save({
    name: 'photo.png',
    data: Buffer.from('not really a picture').toString('base64'),
  });
  const deck = {
    id: 'deck',
    title: 'Deck',
    file,
    images: [picture.id],
    access: 'all',
    anonymised: true,
    source: 'doc',
  };
  await laptop.step('documents', { documents: [deck] });
  const arrived = await desk.step('documents', { documents: [] });
  const [made] = arrived.changes;
  assert.ok(made?.kind === 'write');
  assert.deepEqual(
    [made.images, made.access, made.anonymised, made.source],
    [[picture.id], 'all', true, 'doc'],
  );
  assert.equal((await desk.files.read(made.file.id)).data, data);
  assert.equal(
    Buffer.from((await desk.files.read(picture.id)).data, 'base64').toString(),
    'not really a picture',
  );
  await desk.step('documents-keep', { ticket: arrived.ticket });
  const before = [...w.store.files.keys()];
  const settled = await desk.step('documents', { documents: [{ ...deck, file: made.file }] });
  assert.deepEqual([settled.changes, settled.problems], [[], []]);
  assert.deepEqual([...w.store.files.keys()], before);
  assert.deepEqual(await readdir(join(root, 'desk', '.arriving')), []);
});
