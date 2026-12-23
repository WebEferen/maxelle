/** A database, a Storage that lives in memory, and people who talk to the endpoint. */
import { PGlite } from '@electric-sql/pglite';
import type { Plan } from '../../../packages/sync/plan.js';
import { ServiceError, synchronizeAccount, type Sql } from '../../../packages/sync/service.js';
import { schema } from '../../../packages/sync/testing.js';
import { documents, type DocumentParts } from './documents.js';
import type { ObjectStore } from './storage.js';

export function fakeStore() {
  const files = new Map<string, Uint8Array>();
  const base = 'https://storage.test/';
  const down = () => {
    if (store.down) throw new ServiceError(502, 'The storage did not answer. Try again.');
  };
  const store = {
    files,
    down: false,
    nameOf: (url: string) => decodeURIComponent(url.slice(base.length)),
    /** What a signed upload address does: it writes once. */
    put(url: string, data: Uint8Array) {
      const name = store.nameOf(url);
      if (files.has(name)) throw new ServiceError(409, 'This object exists.');
      files.set(name, data);
    },
    async uploadUrl(name: string) {
      down();
      return base + name;
    },
    async downloadUrl(name: string) {
      down();
      return base + name;
    },
    async size(name: string) {
      down();
      return files.get(name)?.length;
    },
    async remove(names: string[]) {
      down();
      for (const name of names) files.delete(name);
    },
  } satisfies ObjectStore & Record<string, unknown>;
  return store;
}

interface Answer {
  url?: string;
  refused?: string;
  seq?: number;
  used?: number;
  changes?: { id: string; seq: number; version: string; sealed: string }[];
}

export async function world() {
  const db = new PGlite();
  await db.exec(schema);
  // PGlite is one connection, so transactions take turns as the locks would make them.
  let turn: Promise<unknown> = Promise.resolve();
  const sql: Sql = {
    query: async (text, values) => ({
      rows: (await db.query<Record<string, unknown>>(text, values)).rows,
    }),
  };
  const plans = new Map<string, Plan | undefined>();
  const store = fakeStore();
  const parts: DocumentParts = {
    database: (work) => {
      const next = turn.then(() => work(sql));
      turn = next.catch(() => {});
      return next;
    },
    plan: async (user) => (plans.has(user) ? plans.get(user) : 'premium'),
    store,
  };
  const call = (user: string, body: object) =>
    documents(parts, user, JSON.parse(JSON.stringify(body))) as Promise<Answer>;

  function person(user: string, proof = 'proof-' + user) {
    let started = false;
    const step = async (body: object) => {
      if (!started) {
        if (proof === 'proof-' + user)
          await synchronizeAccount(sql, user, { proof, cursor: 0, push: [] });
        started = true;
      }
      return call(user, { proof, ...body });
    };
    const api = {
      list: async (cursor = 0) => {
        const answer = await step({ step: 'list', cursor });
        return answer as Answer & { changes: NonNullable<Answer['changes']> };
      },
      upload: (id: string, parent: string | null, content: string, size: number) =>
        step({ step: 'upload', id, parent, content, size }),
      commit: (body: object) => step({ step: 'commit', ...body }),
      download: (id: string) => step({ step: 'download', id }),
      async put(id: string, parent: string | null, version: string, content: string, size: number) {
        const { url } = await api.upload(id, parent, content, size);
        store.put(url!, new Uint8Array(size));
        return api.commit({ id, parent, version, sealed: 'meta', content });
      },
    };
    return api;
  }

  return {
    db,
    sql,
    store,
    parts,
    call,
    person,
    plan: (user: string, plan: Plan | undefined) => void plans.set(user, plan),
    /** Room taken up by documents that no test needs the bytes of. */
    async fill(user: string, size: number) {
      await sql.query(
        'insert into maxelle.accounts (user_id, proof) values ($1, $2) on conflict do nothing',
        [user, 'proof-' + user],
      );
      await sql.query(
        `insert into maxelle.document_objects (name, user_id, document, content, size, ready)
         values ($1 || '/filler', $1, 'filler', 'f', $2, true)`,
        [user, size],
      );
    },
  };
}
