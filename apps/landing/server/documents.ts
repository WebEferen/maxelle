/**
 * Synced documents. The service keeps sealed bytes it cannot read, and decides who may put how
 * much there. Every size the app names is checked against Storage before it counts.
 */
import { randomUUID } from 'node:crypto';
import { documentBytes, sealedSize } from '../../../packages/sync/chunks.ts';
import { documentSpace, type Plan } from '../../../packages/sync/plan.ts';
import {
  inTransaction,
  object,
  refuse,
  ServiceError,
  token,
  withAccount,
  type Sql,
} from '../../../packages/sync/service.ts';
import type { ObjectStore } from './storage.ts';

export interface DocumentParts {
  database<T>(work: (sql: Sql) => Promise<T>): Promise<T>;
  plan(user: string): Promise<Plan | undefined>;
  store: ObjectStore;
}

export const documentRules = {
  /** Uploads waiting to be confirmed. */
  pending: 10,
  /** Signed addresses that may still be used for objects that are no longer wanted. */
  trashed: 300,
  /** Documents of one account, deleted ones included. */
  documents: 5000,
  sealed: 6000,
  page: 100,
} as const;

/** `objects` without the ones an upload on its way is about to replace. */
const used = `select coalesce(sum(size), 0) as used from maxelle.document_objects o
  where user_id = $1 and not (ready and exists (select 1 from maxelle.document_objects p
    where p.user_id = o.user_id and p.document = o.document and not p.ready))`;
const pendingLife = '3 hours';

const optional = (value: unknown): string | null => (value === null ? null : token(value));

async function head(sql: Sql, user: string, id: string) {
  const { rows } = await sql.query(
    'select seq, version, object from maxelle.documents where user_id = $1 and id = $2',
    [user, id],
  );
  return rows[0];
}

/** Deletes from Storage what nothing points to. A failure leaves it for the next run. */
export async function sweepObjects(
  { database, store }: Pick<DocumentParts, 'database' | 'store'>,
  limit = 100,
): Promise<{ removed: number }> {
  const names = await database(async (sql) => {
    await sql.query(
      `delete from maxelle.document_objects where not ready and created_at < now() - interval '${pendingLife}'`,
    );
    const { rows } = await sql.query(
      `select name from maxelle.document_trash where not removed or until <= now()
       order by removed, until limit $1`,
      [limit],
    );
    return rows.map((row) => String(row.name));
  });
  if (!names.length) return { removed: 0 };
  await store.remove(names);
  await database(async (sql) => {
    await sql.query(
      'delete from maxelle.document_trash where name = any($1::text[]) and until <= now()',
      [names],
    );
    await sql.query(
      'update maxelle.document_trash set removed = true where name = any($1::text[])',
      [names],
    );
  });
  return { removed: names.length };
}
const sweepQuietly = (parts: DocumentParts) =>
  sweepObjects(parts, 20).catch(() => console.error('Stored documents wait to be deleted.'));

async function planOfUser(parts: DocumentParts, user: string): Promise<Plan> {
  const plan = await parts.plan(user);
  // Not knowing the plan is not the same as having none.
  if (!plan) throw new ServiceError(503, 'Your plan could not be checked. Try again.');
  return plan;
}

async function list(parts: DocumentParts, user: string, proof: string, cursor: unknown) {
  if (typeof cursor !== 'number' || !Number.isSafeInteger(cursor) || cursor < 0) return refuse();
  const plan = await planOfUser(parts, user);
  const answer = await parts.database((sql) =>
    inTransaction(sql, async () => {
      await withAccount(sql, user, proof, false);
      const { rows } = await sql.query(
        `select id, seq, version, sealed from maxelle.documents
         where user_id = $1 and seq > $2 order by seq limit $3`,
        [user, cursor, documentRules.page + 1],
      );
      const page = rows.slice(0, documentRules.page);
      const total = await sql.query(used, [user]);
      return {
        changes: page.map((row) => ({
          id: String(row.id),
          seq: Number(row.seq),
          version: String(row.version),
          sealed: String(row.sealed),
        })),
        cursor: page.length ? Number(page.at(-1)!.seq) : cursor,
        more: rows.length > page.length,
        used: Number(total.rows[0]!.used),
        space: documentSpace[plan],
      };
    }),
  );
  await sweepQuietly(parts);
  return answer;
}

/** Reserves room and gives a signed address for one upload. */
async function upload(
  parts: DocumentParts,
  user: string,
  proof: string,
  body: Record<string, unknown>,
) {
  const id = token(body.id);
  const parent = optional(body.parent);
  const content = token(body.content);
  const { size } = body;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1) return refuse();
  if (size > sealedSize(documentBytes))
    throw new ServiceError(413, 'Documents can have up to 50 MB.');
  const plan = await planOfUser(parts, user);
  const reserved = await parts.database((sql) =>
    inTransaction(sql, async () => {
      await withAccount(sql, user, proof, false);
      if (!documentSpace[plan]) return { refused: 'plan' as const };
      const current = await head(sql, user, id);
      if ((current?.version ?? null) !== parent) return { conflict: true as const };
      await sql.query(
        `delete from maxelle.document_objects where user_id = $1 and not ready
         and (created_at < now() - interval '${pendingLife}'
           or (document = $2 and (content <> $3 or size <> $4)))`,
        [user, id, content, size],
      );
      const again = await sql.query(
        `update maxelle.document_objects set created_at = now()
         where user_id = $1 and document = $2 and not ready returning name`,
        [user, id],
      );
      if (again.rows[0]) return { name: String(again.rows[0].name), again: true };
      const { rows } = await sql.query(
        `select
          (select count(*) from maxelle.document_objects where user_id = $1 and not ready) as pending,
          (select count(*) from maxelle.document_trash where user_id = $1 and until > now()) as trashed,
          (select count(*) from maxelle.documents where user_id = $1) as documents`,
        [user],
      );
      const count = rows[0]!;
      if (
        Number(count.pending) >= documentRules.pending ||
        Number(count.trashed) >= documentRules.trashed
      )
        return { refused: 'busy' as const };
      if (!current && Number(count.documents) >= documentRules.documents)
        return { refused: 'full' as const };
      const name = `${user}/${randomUUID()}`;
      await sql.query(
        `insert into maxelle.document_objects (name, user_id, document, content, size)
         values ($1, $2, $3, $4, $5)`,
        [name, user, id, content, size],
      );
      const total = await sql.query(used, [user]);
      if (Number(total.rows[0]!.used) > documentSpace[plan]) {
        await sql.query('delete from maxelle.document_objects where name = $1', [name]);
        // Its address was never given out, so there is nothing to wait for.
        await sql.query('delete from maxelle.document_trash where name = $1', [name]);
        return { refused: 'full' as const };
      }
      return { name, again: false };
    }),
  );
  if (!reserved.name) return reserved;
  if (reserved.again) {
    const there = await parts.store.size(reserved.name);
    // The upload arrived and only the answer to it was lost.
    if (there === size) return { uploaded: true };
    if (there !== undefined) await parts.store.remove([reserved.name]);
  }
  return { url: await parts.store.uploadUrl(reserved.name) };
}

/**
 * Makes a new version the newest one, if `parent` still is. With `content` it takes the uploaded
 * object, without it keeps the one there is, and `deleted` removes it.
 */
async function commit(
  parts: DocumentParts,
  user: string,
  proof: string,
  body: Record<string, unknown>,
) {
  const id = token(body.id);
  const parent = optional(body.parent);
  const version = token(body.version);
  const sealed = token(body.sealed, documentRules.sealed);
  const deleted = body.deleted === true;
  const content = deleted || body.content === null ? null : token(body.content);
  // Deleting is always allowed, so it never waits for the plan.
  const plan = deleted ? undefined : await planOfUser(parts, user);
  let arrived: { name: string; size: number } | undefined;
  if (content !== null) {
    const pending = await parts.database(async (sql) => {
      const { rows } = await sql.query(
        `select name, size from maxelle.document_objects
         where user_id = $1 and document = $2 and content = $3 and not ready`,
        [user, id, content],
      );
      return rows[0] && { name: String(rows[0].name), size: Number(rows[0].size) };
    });
    if (pending) {
      const there = await parts.store.size(pending.name);
      if (there === pending.size) arrived = pending;
      else if (there !== undefined) {
        await parts.database((sql) =>
          sql.query('delete from maxelle.document_objects where name = $1 and not ready', [
            pending.name,
          ]),
        );
        await sweepQuietly(parts);
        return { missing: true };
      }
    }
  }
  const answer = await parts.database((sql) =>
    inTransaction(sql, async () => {
      await withAccount(sql, user, proof, false);
      const current = await head(sql, user, id);
      // Sent again after the answer was lost.
      if (current?.version === version) return { seq: Number(current.seq) };
      if ((current?.version ?? null) !== parent) return { conflict: true };
      let name = typeof current?.object === 'string' ? current.object : null;
      if (plan && !documentSpace[plan]) return { refused: 'plan' };
      if (deleted) {
        if (!current) return { conflict: true };
        await sql.query(
          'delete from maxelle.document_objects where user_id = $1 and document = $2',
          [user, id],
        );
        name = null;
      } else if (content !== null) {
        if (!arrived) return { missing: true };
        const taken = await sql.query(
          'select 1 from maxelle.document_objects where name = $1 and not ready for update',
          [arrived.name],
        );
        if (!taken.rows.length) return { missing: true };
        // The plan may have changed since the room was reserved.
        const total = await sql.query(used, [user]);
        if (Number(total.rows[0]!.used) > documentSpace[plan!]) return { refused: 'full' };
        if (name) await sql.query('delete from maxelle.document_objects where name = $1', [name]);
        name = arrived.name;
        await sql.query('update maxelle.document_objects set ready = true where name = $1', [name]);
      } else if (!name) return { conflict: true };
      const { rows } = await sql.query(
        'update maxelle.accounts set documents_seq = documents_seq + 1 where user_id = $1 returning documents_seq',
        [user],
      );
      const seq = Number(rows[0]!.documents_seq);
      await sql.query(
        `insert into maxelle.documents (user_id, id, seq, version, sealed, object)
         values ($1, $2, $3, $4, $5, $6) on conflict (user_id, id) do update
         set seq = excluded.seq, version = excluded.version, sealed = excluded.sealed, object = excluded.object`,
        [user, id, seq, version, sealed, name],
      );
      return { seq };
    }),
  );
  await sweepQuietly(parts);
  return answer;
}

/** Reading needs no plan, so what was synced can still be fetched after one ends. */
async function download(parts: DocumentParts, user: string, proof: string, id: string) {
  const found = await parts.database((sql) =>
    inTransaction(sql, async () => {
      await withAccount(sql, user, proof, false);
      return head(sql, user, id);
    }),
  );
  if (typeof found?.object !== 'string') return { missing: true };
  return { url: await parts.store.downloadUrl(found.object), version: String(found.version) };
}

export async function documents(
  parts: DocumentParts,
  user: string,
  input: unknown,
): Promise<object> {
  const body = object(input);
  const proof = token(body.proof);
  if (body.step === 'list') return list(parts, user, proof, body.cursor);
  if (body.step === 'upload') return upload(parts, user, proof, body);
  if (body.step === 'commit') return commit(parts, user, proof, body);
  if (body.step === 'download') return download(parts, user, proof, token(body.id));
  return refuse();
}
