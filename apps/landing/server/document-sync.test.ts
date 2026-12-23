import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chunkBytes, sealedSize } from '../../../packages/sync/chunks.js';
import {
  documentContent,
  freshDocuments,
  remoteDocuments,
  syncDocuments,
  transfersPerPass,
  type DocumentStore,
  type DocumentTransport,
} from '../../../packages/sync/documents.js';
import { documentSpace } from '../../../packages/sync/plan.js';
import { createCode, openKeys, type Keys } from '../../../packages/sync/seal.js';
import { synchronizeAccount } from '../../../packages/sync/service.js';
import { world } from './documents.testing.js';

type World = Awaited<ReturnType<typeof world>>;
type Bytes = Uint8Array<ArrayBuffer>;
interface Held {
  title: string;
  name: string;
  data: Bytes;
  stays?: boolean;
}

const hashOf = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const bytes = (text: string): Bytes => new Uint8Array(Buffer.from(text));
const lost = () => new Error('The connection was lost.');

class Device {
  state = freshDocuments();
  docs = new Map<string, Held>();
  /** Deletions the app has named and no pass has confirmed. */
  deleted = new Set<string>();
  edited = new Set<string>();
  fetch: string[] = [];
  parts = new Map<string, Bytes>();
  /** Calls that fail, by how often. */
  broken = { put: 0, get: 0, cutAt: 0, answer: 0 };
  puts: number[] = [];
  ranges: number[] = [];
  private readonly w: World;
  private readonly keys: Keys;
  private readonly user: string;
  constructor(w: World, keys: Keys, user = 'ann') {
    this.w = w;
    this.keys = keys;
    this.user = user;
  }
  text(id: string) {
    const held = this.docs.get(id);
    return held && Buffer.from(held.data).toString();
  }
  /** A change the person makes in the app, which names it. */
  edit(id: string, text: string) {
    this.add(id, text, this.docs.get(id)?.title);
    this.edited.add(id);
  }
  add(id: string, text: string | Bytes, title = id) {
    const data = typeof text === 'string' ? bytes(text) : text;
    this.docs.set(id, { ...this.docs.get(id), title, name: id + '.txt', data });
  }

  delete(id: string) {
    this.docs.delete(id);
    this.deleted.add(id);
  }

  private store: DocumentStore = {
    list: async () =>
      [...this.docs].map(([id, { title, name, data, stays }]) => ({
        id,
        title,
        name,
        size: data.length,
        hash: hashOf(data),
        ...(stays ? { stays } : {}),
      })),
    read: async (id, offset, length) => this.docs.get(id)!.data.slice(offset, offset + length),
    part: async (key) => ({
      size: async () => this.parts.get(key)?.length ?? 0,
      truncate: async (size) =>
        void this.parts.set(key, (this.parts.get(key) ?? bytes('')).slice(0, size)),
      append: async (more) =>
        void this.parts.set(key, new Uint8Array([...(this.parts.get(key) ?? []), ...more])),
    }),
    write: async ({ id, title, name, hash }, key) => {
      const data = this.parts.get(key)!;
      assert.equal(hashOf(data), hash);
      this.parts.delete(key);
      this.docs.set(id, { title, name, data });
    },
    copy: async (from, to) => {
      if (!this.docs.has(to.id)) this.docs.set(to.id, { ...this.docs.get(from)!, title: to.title });
    },
    rename: async (id, title, name) => void Object.assign(this.docs.get(id)!, { title, name }),
    remove: async (id) => void this.docs.delete(id),
  };

  private transport: DocumentTransport = {
    post: async (body) => {
      const answer = await this.w.call(this.user, body);
      if ((body as { step: string }).step === 'commit' && this.broken.answer > 0) {
        this.broken.answer--;
        throw lost();
      }
      return answer;
    },
    put: async (url, body, size) => {
      const sent = new Uint8Array(await new Response(body).arrayBuffer());
      assert.equal(sent.length, size);
      if (this.broken.put > 0) {
        this.broken.put--;
        throw lost();
      }
      this.puts.push(size);
      this.w.store.put(url, sent);
    },
    get: async (url, from) => {
      this.ranges.push(from);
      const data = this.w.store.files.get(this.w.store.nameOf(url))!.slice(from);
      let end = data.length;
      if (this.broken.get > 0) {
        this.broken.get--;
        end = this.broken.cutAt;
      }
      async function* body() {
        for (let at = 0; at < end; at += 70_000)
          yield data.subarray(at, Math.min(end, at + 70_000));
      }
      return { from, body: body() };
    },
  };

  async sync(answers?: { remove?: string[]; keep?: string[] }) {
    await this.w
      .call(this.user, { proof: this.keys.proof, step: 'list', cursor: 0 })
      .catch(() => {});
    const result = await syncDocuments(this.state, this.keys, this.store, this.transport, {
      device: 'Laptop',
      deleted: [...this.deleted],
      edited: [...this.edited],
      fetch: this.fetch,
      ...(answers ? { answers } : {}),
      now: () => new Date('2026-12-23T10:00:00Z'),
      wait: async () => {},
    });
    this.state = result.state;
    for (const id of result.deleted) this.deleted.delete(id);
    for (const id of result.edited) this.edited.delete(id);
    return result;
  }
}

async function setup() {
  const w = await world();
  const keys = await openKeys(await createCode());
  await synchronizeAccount(w.sql, 'ann', { proof: keys.proof, cursor: 0, push: [] });
  return { w, keys, laptop: new Device(w, keys), desk: new Device(w, keys) };
}
const objects = (w: World) => [...w.store.files.values()];
const rows = async (w: World) =>
  (await w.sql.query('select id, seq, version, sealed, object from maxelle.documents order by seq'))
    .rows;

test('a document reaches the other device sealed, and nothing is sent twice', async () => {
  const { w, laptop, desk } = await setup();
  const big = new Uint8Array(chunkBytes * 2 + 5).fill(65);
  laptop.add('plan', big, 'Secret salary plan');
  laptop.add('empty', '');
  await laptop.sync();
  await desk.sync();
  assert.deepEqual(desk.docs.get('plan'), laptop.docs.get('plan'));
  assert.equal(desk.text('empty'), '');
  const stored = JSON.stringify([await rows(w), objects(w).map((o) => Buffer.from(o).toString())]);
  for (const secret of ['salary', 'plan.txt', 'AAAAAAAA', '"plan"'])
    assert.ok(!stored.includes(secret));
  await laptop.sync();
  await desk.sync();
  assert.equal(laptop.puts.length, 2);
  assert.equal(desk.puts.length, 0);
  // A new title travels without the content.
  laptop.docs.get('plan')!.title = 'Plan';
  await laptop.sync();
  await desk.sync();
  assert.equal(desk.docs.get('plan')!.title, 'Plan');
  assert.equal(laptop.puts.length, 2);
  assert.equal(desk.ranges.length, 2);
});

test('an interrupted upload is tried again and a lost answer is not sent twice', async () => {
  const { w, laptop, desk } = await setup();
  laptop.add('a', 'text');
  laptop.broken.put = 9;
  assert.deepEqual((await laptop.sync()).problems, [{ id: 'a', problem: 'failed' }]);
  assert.equal(objects(w).length, 0);
  assert.equal((await rows(w)).length, 0);
  laptop.broken.put = 1;
  laptop.broken.answer = 1;
  assert.deepEqual((await laptop.sync()).problems, []);
  assert.equal(laptop.puts.length, 1);
  assert.equal(objects(w).length, 1);
  await desk.sync();
  assert.equal(desk.text('a'), 'text');
});

test('a cut download goes on from the last whole chunk', async () => {
  const { laptop, desk } = await setup();
  laptop.add('a', new Uint8Array(chunkBytes * 3).fill(7));
  await laptop.sync();
  desk.broken.get = 1;
  desk.broken.cutAt = chunkBytes * 2 + 100;
  assert.deepEqual((await desk.sync()).problems, []);
  assert.deepEqual(desk.ranges, [0, sealedSize(chunkBytes * 2)]);
  assert.deepEqual(desk.docs.get('a')!.data, laptop.docs.get('a')!.data);
});

test('a swapped object is refused and nothing is overwritten', async () => {
  const { w, laptop, desk } = await setup();
  laptop.add('a', 'first');
  laptop.add('b', 'other');
  await laptop.sync();
  const [first, second] = [...w.store.files.keys()];
  const one = w.store.files.get(first!)!;
  w.store.files.set(first!, w.store.files.get(second!)!);
  w.store.files.set(second!, one);
  const result = await desk.sync();
  assert.deepEqual(
    result.problems.map((p) => p.problem),
    ['untrusted', 'untrusted'],
  );
  assert.equal(desk.docs.size, 0);
  assert.equal(desk.state.cursor, 0);
  // Swapped seals are refused too.
  await w.sql.query(`update maxelle.documents d set sealed = o.sealed from maxelle.documents o
    where d.user_id = o.user_id and d.id <> o.id`);
  assert.deepEqual(
    (await desk.sync()).problems.map((p) => p.problem),
    ['untrusted', 'untrusted'],
  );
  assert.equal(desk.docs.size, 0);
});

test('an old version sent again is refused, and so is a deletion nobody made', async () => {
  const { w, laptop, desk } = await setup();
  laptop.add('a', 'one');
  await laptop.sync();
  const [old] = await rows(w);
  await desk.sync();
  laptop.add('a', 'two');
  await laptop.sync();
  await desk.sync();
  const replay = () =>
    w.sql.query('update maxelle.documents set seq = seq + 10, version = $1, sealed = $2', [
      old!.version,
      old!.sealed,
    ]);
  await replay();
  assert.deepEqual((await desk.sync()).problems, [{ id: 'a', problem: 'untrusted' }]);
  assert.equal(desk.text('a'), 'two');
  // A change made on top of the old version does not go up either.
  desk.add('a', 'three');
  await desk.sync();
  assert.equal(desk.text('a'), 'three');
  assert.equal((await rows(w))[0]!.version, old!.version);
  await w.sql.query('delete from maxelle.documents');
  await laptop.sync();
  assert.equal(laptop.text('a'), 'two');
});

test('a change on two devices keeps both, the later one as a copy', async () => {
  const { laptop, desk } = await setup();
  laptop.add('a', 'base', 'Notes');
  await laptop.sync();
  await desk.sync();
  laptop.add('a', 'from the laptop', 'Notes');
  desk.add('a', 'from the desk', 'Notes');
  await laptop.sync();
  const result = await desk.sync();
  assert.equal(result.conflicts.length, 1);
  const { copy } = result.conflicts[0]!;
  assert.equal(desk.text('a'), 'from the laptop');
  assert.equal(desk.text(copy), 'from the desk');
  assert.equal(desk.docs.get(copy)!.title, 'Notes (copy from Laptop, 2026-12-23)');
  await laptop.sync();
  assert.equal(laptop.text(copy), 'from the desk');
  assert.equal((await desk.sync()).conflicts.length, 0);
  assert.equal(desk.docs.size, 2);
  assert.equal(laptop.docs.size, 2);
});

test('a version that arrives between reading and writing is not overwritten', async () => {
  const { laptop, desk } = await setup();
  laptop.add('a', 'base');
  await laptop.sync();
  await desk.sync();
  desk.add('a', 'desk');
  laptop.add('a', 'laptop');
  // The other device commits while this one is about to.
  const put = desk['transport'].put;
  desk['transport'].put = async (...given) => {
    desk['transport'].put = put;
    await laptop.sync();
    return put(...given);
  };
  const result = await desk.sync();
  assert.equal(result.conflicts.length, 1);
  assert.equal(desk.text('a'), 'laptop');
  assert.equal(desk.text(result.conflicts[0]!.copy), 'desk');
});

test('an edit beats a deletion, and a plain deletion removes the object', async () => {
  const { w, laptop, desk } = await setup();
  for (const id of ['a', 'b', 'c']) laptop.add(id, id + ' base');
  await laptop.sync();
  await desk.sync();
  laptop.delete('a');
  desk.add('a', 'edited at the desk');
  laptop.add('b', 'edited on the laptop');
  desk.delete('b');
  laptop.delete('c');
  await laptop.sync();
  await desk.sync();
  await laptop.sync();
  for (const device of [laptop, desk]) {
    assert.equal(device.text('a'), 'edited at the desk');
    assert.equal(device.text('b'), 'edited on the laptop');
    assert.equal(device.text('c'), undefined);
  }
  assert.equal(objects(w).length, 2);
});

test('a document that must stay here never leaves, and is taken back if it was sent', async () => {
  const { w, laptop, desk } = await setup();
  laptop.add('original', 'John Smith');
  laptop.docs.get('original')!.stays = true;
  laptop.add('copy', 'Person 1');
  await laptop.sync();
  assert.equal(objects(w).length, 1);
  laptop.add('later', 'sent before');
  await laptop.sync();
  await desk.sync();
  laptop.docs.get('later')!.stays = true;
  await laptop.sync();
  await desk.sync();
  assert.equal(objects(w).length, 1);
  assert.equal(desk.text('later'), 'sent before');
  assert.equal(laptop.text('later'), 'sent before');
  assert.equal(desk.docs.has('original'), false);
});

test('another key opens nothing and changes nothing', async () => {
  const { w, keys, laptop } = await setup();
  laptop.add('a', 'text');
  await laptop.sync();
  const other = await openKeys(await createCode());
  await assert.rejects(new Device(w, other).sync(), { status: 409 });
  // The service accepts the proof, but the content was sealed with another key.
  const wrong = new Device(w, { ...other, proof: keys.proof, name: keys.name });
  wrong.add('mine', 'kept');
  const result = await wrong.sync();
  assert.deepEqual(result.problems, [{ id: (await rows(w))[0]!.id, problem: 'untrusted' }]);
  assert.equal(wrong.text('mine'), 'kept');
  assert.equal(wrong.docs.size, 1);
});

test('a full space stops the upload and keeps the document here', async () => {
  const { w, laptop, desk } = await setup();
  await w.fill('ann', documentSpace.premium - sealedSize(3));
  laptop.add('a', 'too long for it');
  laptop.add('b', 'fit');
  const result = await laptop.sync();
  assert.deepEqual(result.problems, [{ id: 'a', problem: 'full' }]);
  await desk.sync();
  assert.equal(desk.text('b'), 'fit');
  assert.equal(laptop.text('a'), 'too long for it');
});

test('after a plan ends documents still arrive and can be deleted, and nothing goes up', async () => {
  const { w, laptop, desk } = await setup();
  laptop.add('a', 'synced');
  await laptop.sync();
  w.plan('ann', 'basic');
  laptop.add('b', 'new');
  laptop.add('c', 'also new');
  const result = await laptop.sync();
  assert.deepEqual(
    result.problems.map((p) => p.problem),
    ['plan', 'plan'],
  );
  assert.equal(result.space, 0);
  await desk.sync();
  assert.equal(desk.text('a'), 'synced');
  assert.equal(objects(w).length, 1);
  desk.delete('a');
  await desk.sync();
  assert.equal(objects(w).length, 0);
});

test('one pass moves a bounded number of documents and the next goes on', async () => {
  const { w, laptop, desk } = await setup();
  for (let index = 0; index <= transfersPerPass; index++) laptop.add('d' + index, 'n' + index);
  assert.equal((await laptop.sync()).more, true);
  assert.equal(objects(w).length, transfersPerPass);
  assert.equal((await laptop.sync()).more, false);
  assert.equal((await desk.sync()).more, true);
  await desk.sync();
  assert.equal(desk.docs.size, transfersPerPass + 1);
});

test('an upload is remembered even when the rest of the pass cannot be applied', async () => {
  const { laptop } = await setup();
  laptop.add('a', 'one');
  const first = await laptop.sync();
  laptop.state = { ...freshDocuments(), known: first.sent };
  laptop.add('a', 'two');
  assert.deepEqual((await laptop.sync()).conflicts, []);
});

test('a document can be shared again by the device that withdrew it', async () => {
  const { w, laptop, desk } = await setup();
  laptop.add('a', 'text');
  await laptop.sync();
  await desk.sync();
  laptop.docs.get('a')!.stays = true;
  await laptop.sync();
  await desk.sync();
  desk.add('a', 'changed alone');
  await desk.sync();
  assert.equal(objects(w).length, 0);
  delete laptop.docs.get('a')!.stays;
  await laptop.sync();
  assert.equal(objects(w).length, 1);
});

test('a document that is only missing from the list is never deleted', async () => {
  const { w, laptop, desk } = await setup();
  for (const id of ['a', 'b']) laptop.add(id, id);
  await laptop.sync();
  await desk.sync();
  const whole = new Map(laptop.docs);
  laptop.docs.clear();
  const result = await laptop.sync();
  assert.deepEqual(result.missing.sort(), ['a', 'b']);
  assert.equal(objects(w).length, 2);
  // Changes from elsewhere wait for it too, and arrive once it is listed again.
  desk.add('a', 'edited');
  desk.delete('b');
  await desk.sync();
  assert.deepEqual((await laptop.sync()).missing.sort(), ['a', 'b']);
  assert.equal(laptop.docs.size, 0);
  laptop.docs = whole;
  await laptop.sync();
  assert.equal(laptop.text('a'), 'edited');
  assert.equal(laptop.text('b'), undefined);
});

test('a named deletion is kept until confirmed, also without ever being synced', async () => {
  const { w, laptop } = await setup();
  laptop.add('a', 'text');
  await laptop.sync();
  laptop.delete('a');
  laptop.delete('never');
  laptop.broken.answer = 9;
  assert.deepEqual((await laptop.sync()).deleted, ['never']);
  assert.deepEqual([...laptop.deleted], ['a']);
  laptop.broken.answer = 0;
  assert.deepEqual((await laptop.sync()).deleted, ['a']);
  assert.equal(objects(w).length, 0);
});

test('many deletions at once are asked about, on both sides', async () => {
  const { w, laptop, desk } = await setup();
  const ids = Array.from({ length: 12 }, (_, index) => 'd' + index);
  for (const id of ids) laptop.add(id, id);
  await laptop.sync();
  await desk.sync();
  const six = ids.slice(0, 6);
  for (const id of six) laptop.delete(id);
  const asked = await laptop.sync();
  assert.deepEqual(asked.confirm, { here: six, elsewhere: [] });
  assert.deepEqual(asked.deleted, []);
  assert.equal(objects(w).length, 12);
  await laptop.sync({ remove: six });
  assert.equal(objects(w).length, 6);
  // The other device is asked too, and may keep what it was about to lose.
  const there = await desk.sync();
  assert.deepEqual(there.confirm.elsewhere.sort(), [...six].sort());
  assert.equal(desk.docs.size, 12);
  assert.deepEqual((await desk.sync()).confirm.elsewhere.length, 6);
  await desk.sync({ remove: six.slice(0, 2), keep: six.slice(2) });
  assert.equal(desk.docs.size, 10);
  assert.equal(objects(w).length, 10);
  await laptop.sync();
  assert.equal(laptop.docs.size, 10);
});

test('five deletions, or a quarter of many, go without asking', async () => {
  const { laptop, desk } = await setup();
  for (let index = 0; index < 6; index++) laptop.add('d' + index, 'n' + index);
  await laptop.sync();
  await desk.sync();
  for (let index = 0; index < 5; index++) laptop.delete('d' + index);
  await laptop.sync();
  assert.equal((await desk.sync()).confirm.elsewhere.length, 0);
  assert.equal(desk.docs.size, 1);
  const many = await setup();
  for (let index = 0; index < 24; index++) many.laptop.add('d' + index, 'n' + index);
  await many.laptop.sync();
  await many.laptop.sync();
  for (let index = 0; index < 6; index++) many.laptop.delete('d' + index);
  const result = await many.laptop.sync();
  assert.deepEqual([result.confirm.here.length, result.deleted.length], [0, 6]);
});

test('a document brought back after a removal from elsewhere goes up again', async () => {
  const { w, laptop, desk } = await setup();
  laptop.add('a', 'text');
  await laptop.sync();
  await desk.sync();
  const recent = desk.docs.get('a')!;
  laptop.delete('a');
  await laptop.sync();
  await desk.sync();
  assert.equal(desk.docs.size, 0);
  desk.docs.set('a', recent);
  desk.edited.add('a');
  await desk.sync();
  await laptop.sync();
  assert.equal(laptop.text('a'), 'text');
  assert.equal(objects(w).length, 1);
});

test('an old copy that comes back is kept beside the newer one, never over it', async () => {
  const { w, laptop, desk } = await setup();
  laptop.add('a', 'first');
  await laptop.sync();
  const backup = new Map(laptop.docs);
  laptop.add('a', 'second');
  await laptop.sync();
  await desk.sync();
  laptop.docs = new Map(backup);
  const result = await laptop.sync();
  assert.equal(result.conflicts.length, 1);
  assert.equal(laptop.text('a'), 'second');
  assert.equal(laptop.text(result.conflicts[0]!.copy), 'first');
  await desk.sync();
  assert.equal(desk.text('a'), 'second');
  assert.equal(objects(w).length, 2);
});

test('an old copy stays beside also when the newer one has not arrived here', async () => {
  const { laptop, desk } = await setup();
  laptop.add('a', 'first');
  await laptop.sync();
  await desk.sync();
  desk.add('a', 'second');
  await desk.sync();
  desk.add('a', 'third');
  await desk.sync();
  await laptop.sync();
  // A backup of the first version is put back while the desk has moved on.
  laptop.add('a', 'second');
  desk.add('a', 'fourth');
  await desk.sync();
  const result = await laptop.sync();
  assert.equal(laptop.text('a'), 'fourth');
  assert.equal(laptop.text(result.conflicts[0]!.copy), 'second');
});

test('going back to an old version on purpose goes to every device', async () => {
  const { laptop, desk } = await setup();
  laptop.add('a', 'first');
  await laptop.sync();
  laptop.add('a', 'second');
  await laptop.sync();
  await desk.sync();
  laptop.edit('a', 'first');
  assert.deepEqual((await laptop.sync()).conflicts, []);
  assert.equal(laptop.edited.size, 0);
  await desk.sync();
  assert.equal(desk.text('a'), 'first');
});

test('a backup does not bring a deleted document back to the others', async () => {
  const { w, laptop, desk } = await setup();
  laptop.add('a', 'text');
  await laptop.sync();
  await desk.sync();
  const backup = new Map(laptop.docs);
  laptop.delete('a');
  await laptop.sync();
  laptop.docs = new Map(backup);
  laptop.deleted.clear();
  await laptop.sync();
  assert.equal(laptop.docs.size, 0);
  assert.equal(objects(w).length, 0);
});

test('a missing document is fetched again when asked', async () => {
  const { laptop } = await setup();
  laptop.add('a', 'text');
  await laptop.sync();
  laptop.docs.clear();
  assert.deepEqual((await laptop.sync()).missing, ['a']);
  laptop.fetch = ['a'];
  assert.deepEqual((await laptop.sync()).missing, []);
  assert.equal(laptop.text('a'), 'text');
});

test('a device that only reads lists what is synced and opens it', async () => {
  const { w, keys, laptop } = await setup();
  const big = new Uint8Array(chunkBytes + 5).fill(66);
  laptop.add('a', big, 'Big');
  laptop.add('b', 'gone');
  await laptop.sync();
  laptop.delete('b');
  await laptop.sync();
  const post = (body: object) => w.call('ann', body);
  const { documents, untrusted } = await remoteDocuments(keys, post);
  assert.deepEqual([documents.map((d) => d.title), untrusted], [['Big'], 0]);
  const get = async (url: string) => w.store.files.get(w.store.nameOf(url))!.slice();
  assert.deepEqual(await documentContent(keys, { post, get }, documents[0]!), big);
  const cut = async (url: string) => (await get(url)).slice(1);
  await assert.rejects(documentContent(keys, { post, get: cut }, documents[0]!));
});
