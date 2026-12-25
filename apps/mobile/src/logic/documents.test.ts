import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, webcrypto } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  addDocument,
  addImage,
  applyDocumentChanges,
  createWorkspace,
  documentsToSync,
  forgetActs,
  markAnonymised,
  newestVersion,
  saveVersion,
  trashDocument,
  type Workspace,
} from '@maxelle/core';
import { documents as endpoint } from '../../../../apps/landing/server/documents.js';
import { world } from '../../../../apps/landing/server/documents.testing.js';
import { documentStore, documentTransport } from '../../../../packages/runtime/documents.js';
import { createFiles } from '../../../../packages/runtime/files.js';
import { readBundle } from '../../../../packages/sync/bundle.js';
import { cloud } from '../../../../packages/sync/cloud.js';
import { freshDocuments, syncDocuments } from '../../../../packages/sync/documents.js';
import { createCode, openKeys } from '../../../../packages/sync/seal.js';
import { synchronizeAccount } from '../../../../packages/sync/service.js';
import { createAccount } from './account.js';
import type { FileStore } from './attachments.js';
import { documentPasses } from './document-pass.js';
import { fromBase64 } from './document-store.js';
import { createDocuments } from './documents.js';
import { kindOfName, newKinds } from './new-documents.js';
import { base64 } from './scene.js';
import { PhoneStore } from './store.js';

function memoryFiles(): FileStore {
  const held = new Map<string, { name: string; data: string }>();
  return {
    id: randomUUID,
    keep: async (file, uri) => void held.set(file.id, { name: file.name, data: uri }),
    base64: async (file) => held.get(file.id)?.data ?? null,
    text: async () => null,
    uri: () => null,
    find(id) {
      const found = held.get(id);
      return found ? { id, name: found.name, size: fromBase64(found.data).length } : null;
    },
    write: async (file, data) => void held.set(file.id, { name: file.name, data }),
    share: async () => {},
    remove: (ids) => ids.forEach((id) => held.delete(id)),
  };
}

const words = (text: string) => base64(new TextEncoder().encode(text));
const read = (data: string) => new TextDecoder().decode(fromBase64(data));

/** A phone and a computer of one person, with the real endpoint and Storage between them. */
async function pair() {
  const w = await world();
  const code = await createCode();
  const keys = await openKeys(code);
  await synchronizeAccount(w.sql, 'ann', { proof: keys.proof, cursor: 0, push: [] });
  const post = async (body: object) =>
    JSON.parse(JSON.stringify(await endpoint(w.parts, 'ann', JSON.parse(JSON.stringify(body)))));
  w.store.uploadUrl = async (name: string) => cloud.storage + '/' + name;
  w.store.downloadUrl = w.store.uploadUrl;
  const request = (async (url: string, init: RequestInit = {}) => {
    if (url === cloud.origin + '/api/documents')
      return Response.json(await post(JSON.parse(String(init.body))));
    const name = url.slice(cloud.storage.length + 1);
    if (init.method !== 'PUT') return new Response(w.store.files.get(name)!.slice());
    w.store.files.set(name, new Uint8Array(await new Response(init.body).arrayBuffer()));
    return new Response();
  }) as typeof fetch;

  const saved = new Map<string, string>();
  const storage = {
    read: async (key: string) => saved.get(key) ?? null,
    write: async (entries: Record<string, string | null>) => {
      for (const [key, value] of Object.entries(entries))
        if (value === null) saved.delete(key);
        else saved.set(key, value);
    },
  };
  const secrets = new Map([
    ['account.code', JSON.stringify(code)],
    [
      'account.session',
      JSON.stringify({
        user: 'ann',
        label: 'a',
        access: 'x',
        refresh: 'y',
        expires: 9e15,
        provider: 'supabase',
      }),
    ],
  ]);
  const account = createAccount({
    redirectUri: 'maxelle://sign-in',
    secrets: {
      get: async (name) => secrets.get(name) ?? null,
      set: async (name, value) => void secrets.set(name, value),
      delete: async (name) => void secrets.delete(name),
    },
    storage,
    authorize: async () => undefined,
    random: (size) => webcrypto.getRandomValues(new Uint8Array(size)),
    request,
  });
  const store = new PhoneStore(storage);
  await store.load();
  const files = memoryFiles();
  const writing = new Set<string>();
  let on = true;
  const passes = documentPasses({
    store,
    storage,
    files,
    account,
    on: () => on,
    visible: () => true,
    writing,
    changed: () => {},
  });
  const documents = createDocuments(store, files);
  const phone = {
    store,
    files,
    writing,
    documents,
    passes,
    async sync() {
      await passes.run(false);
      assert.equal(passes.view.error, '');
    },
    make: (id: string, title: string, text: string) =>
      documents.save(id, {
        data: words(text),
        ending: 'md',
        images: [],
        base: undefined,
        title,
      }),
    of: (id: string) => store.view.workspace.documents?.find((document) => document.id === id),
    text: async (id: string) => read((await documents.content(id)).data),
  };

  const folder = await mkdtemp(join(tmpdir(), 'maxelle-phone-documents-'));
  const local = createFiles(folder);
  let state = freshDocuments();
  const computer = {
    workspace: createWorkspace() as Workspace,
    files: local,
    async put(name: string, data: string, id?: string) {
      const path = await local.scratch('new.' + randomUUID());
      await writeFile(path, data);
      return local.adopt(name, path, id);
    },
    async text(id: string) {
      const document = computer.workspace.documents!.find((entry) => entry.id === id)!;
      const { path } = await local.locate(newestVersion(document).file.id);
      return readFile(path, 'utf8');
    },
    async sync(remove: string[] = []) {
      const listed = documentsToSync(computer.workspace);
      const here = documentStore(local, listed, () => {});
      const { deleted = [], edited = [] } = computer.workspace.documentSync ?? {};
      const result = await syncDocuments(
        state,
        keys,
        here.store,
        documentTransport(post, request),
        { device: 'Mac', deleted, edited, answers: { remove } },
      );
      state = result.state;
      computer.workspace = forgetActs(
        applyDocumentChanges(computer.workspace, here.changes),
        result,
        listed,
      );
      assert.deepEqual(result.problems, []);
      return result;
    },
  };
  const close = async () => {
    on = false;
    passes.start();
    await rm(folder, { recursive: true, force: true });
    await w.db.close();
  };
  return { phone, computer, close, w };
}

test('a document made on the phone reaches the computer and comes back changed', async () => {
  const { phone, computer, close } = await pair();
  await phone.make('a', 'Plan', 'Fly on Friday.');
  await phone.sync();
  await computer.sync();
  assert.equal(computer.workspace.documents![0]!.title, 'Plan');
  assert.equal(await computer.text('a'), 'Fly on Friday.');
  computer.workspace = saveVersion(
    computer.workspace,
    'a',
    await computer.put('Plan.md', 'Fly on Saturday.'),
  );
  await computer.sync();
  await phone.sync();
  assert.equal(await phone.text('a'), 'Fly on Saturday.');
  // Nothing goes back and forth once both have it.
  await phone.sync();
  assert.equal((await computer.sync()).more, false);
  assert.equal(phone.store.view.workspace.documents!.length, 1);
  await close();
});

test('pictures and hidden details stay with a document written on the phone', async () => {
  const { phone, computer, close, w } = await pair();
  const picture = await computer.put('dot.png', 'PNG', randomUUID());
  const file = await computer.put('Deck.maxslides', '{}');
  computer.workspace = addDocument(computer.workspace, {
    id: 'd',
    title: 'Deck',
    roomId: '',
    file,
  });
  computer.workspace = markAnonymised(addImage(computer.workspace, 'd', picture.id), 'd');
  await computer.sync();
  await phone.sync();
  const held = await phone.documents.content('d');
  assert.deepEqual(held.images, [{ id: picture.id, name: 'dot.png', data: words('PNG') }]);
  assert.equal(phone.of('d')!.anonymised, true);
  const added = { id: randomUUID(), name: 'new.png', data: words('NEW') };
  await phone.documents.save('d', {
    data: words('{"changed":true}'),
    ending: 'maxslides',
    images: [added],
    base: held.file.id,
    title: 'Deck',
  });
  await phone.sync();
  await computer.sync();
  const document = computer.workspace.documents![0]!;
  assert.equal(document.anonymised, true);
  assert.deepEqual([...document.images!].sort(), [picture.id, added.id].sort());
  assert.equal(await computer.text('d'), '{"changed":true}');
  // The computer puts the same bytes together, so it sends nothing back.
  const stored = w.store.files.size;
  await computer.sync();
  await phone.sync();
  await computer.sync();
  assert.equal(w.store.files.size, stored);
  assert.equal(readBundle(new Uint8Array()), undefined);
  await close();
});

test('changes in two places keep both, and an open document is not replaced', async () => {
  const { phone, computer, close } = await pair();
  const made = await phone.make('a', 'Plan', 'one');
  await phone.sync();
  await computer.sync();
  computer.workspace = saveVersion(computer.workspace, 'a', await computer.put('Plan.md', 'mac'));
  await computer.sync();

  phone.writing.add('a');
  await phone.passes.run(false);
  assert.equal(await phone.text('a'), 'one');
  phone.writing.delete('a');

  await phone.documents.save('a', {
    data: words('phone'),
    ending: 'md',
    images: [],
    base: made.file,
    title: 'Plan',
  });
  await phone.sync();
  const all = phone.store.view.workspace.documents!;
  assert.equal(all.length, 2);
  assert.equal(await phone.text('a'), 'mac');
  assert.equal(await phone.text(all.find(({ id }) => id !== 'a')!.id), 'phone');
  assert.equal(phone.passes.view.conflicts.length, 1);
  await close();
});

test('writing from an older file goes into a copy', async () => {
  const { phone, close } = await pair();
  const first = await phone.make('a', 'Plan', 'one');
  const write = (text: string, base: string) =>
    phone.documents.save('a', {
      data: words(text),
      ending: 'md',
      images: [],
      base,
      title: 'Plan',
    });
  await write('two', first.file);
  const late = await write('three', first.file);
  assert.notEqual(late.id, 'a');
  assert.equal(await phone.text('a'), 'two');
  assert.equal(phone.of(late.id)!.title, 'Plan (copy from Phone)');
  await close();
});

test('a deletion travels both ways, and many at once wait for a yes', async () => {
  const { phone, computer, close } = await pair();
  for (let at = 0; at < 8; at++) await phone.make('d' + at, 'Note ' + at, 'n' + at);
  await phone.sync();
  await computer.sync();
  await phone.documents.remove('d0');
  await phone.sync();
  await computer.sync();
  assert.equal(computer.workspace.documents!.length, 7);
  await phone.documents.restore('d0');
  await phone.sync();
  await computer.sync();
  assert.equal(computer.workspace.documents!.length, 8);

  for (let at = 0; at < 6; at++) computer.workspace = trashDocument(computer.workspace, 'd' + at);
  await computer.sync(['d0', 'd1', 'd2', 'd3', 'd4', 'd5']);
  await phone.sync();
  assert.equal(phone.store.view.workspace.documents!.length, 8);
  assert.equal(phone.passes.view.confirm.elsewhere.length, 6);
  await phone.passes.answer(phone.passes.view.confirm.elsewhere, []);
  assert.equal(phone.store.view.workspace.documents!.length, 2);
  assert.equal(phone.store.view.workspace.deletedDocuments!.length, 6);
  await close();
});

test('the phone offers the kinds of the desktop under the same names', async () => {
  const desktop = await readFile(
    new URL('../../../../../apps/desktop/ui/kinds.ts', import.meta.url),
    'utf8',
  );
  for (const { id, name, about, icon } of newKinds)
    for (const words of [`'${id}'`, `name: '${name}'`, `about: '${about}'`, `icon: '${icon}'`])
      assert.ok(desktop.includes(words), words);
  assert.equal(newKinds.length, 6);
  assert.equal(kindOfName('Budget.CSV'), 'sheet');
  assert.equal(kindOfName('photo.png'), undefined);
});

test('a document whose file is still on the way waits for it, but not forever', async () => {
  const files = memoryFiles();
  const store = new PhoneStore({ read: async () => null, write: async () => {} });
  await store.load();
  const file = { id: randomUUID(), name: 'Plan.md', size: 4 };
  await store.update((next) => addDocument(next, { id: 'd', title: 'Plan', roomId: '', file }));
  const documents = createDocuments(store, files);
  let asked = 0;
  assert.equal(await documents.arrive('d', async () => void asked++), false);
  assert.equal(asked, 3);
  const bring = async () => {
    if (++asked === 5) await files.write(file, words('Plan'));
  };
  assert.equal(await documents.arrive('d', bring), true);
  assert.equal(await documents.arrive('d', bring), true);
  assert.equal(asked, 5);
  assert.equal(read((await documents.content('d')).data), 'Plan');
});
