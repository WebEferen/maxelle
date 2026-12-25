import { ServiceError, type Sql } from '../../../packages/sync/service.ts';

/** Longer than any renewal takes, with the answer saved here. */
const leaseMs = 2 * 60_000;
const most = { rows: 60, sealed: 60_000 };

const rowOf = ({ version, sealed }: Record<string, unknown>) => ({
  version: Number(version),
  sealed: String(sealed),
});

/**
 * Sign-ins of integrations that work on the computer and in the cloud. The service sees which one
 * is newest and who may renew it, and never what is inside.
 */
export async function connections(
  sql: Sql,
  user: string,
  input: unknown,
  byWorker: boolean,
  now = Date.now(),
): Promise<object> {
  const body = (typeof input === 'object' && input !== null ? input : {}) as Record<
    string,
    unknown
  >;
  const { step, id, version } = body;
  const by = byWorker ? 'worker' : 'computer';

  if (step === 'list') {
    if (!byWorker) throw new ServiceError(403, 'This is not allowed.');
    const { rows } = await sql.query(
      'select id, version, sealed from maxelle.connections where user_id = $1 order by at, id',
      [user],
    );
    return { connections: rows.map((row) => ({ id: String(row.id), ...rowOf(row) })) };
  }

  if (typeof id !== 'string' || !/^[\w-]{20,100}$/.test(id))
    throw new ServiceError(400, 'This request is not valid.');
  const sealed = () => {
    if (typeof body.sealed !== 'string' || !/^[\w-]+$/.test(body.sealed))
      throw new ServiceError(400, 'This request is not valid.');
    if (body.sealed.length > most.sealed)
      throw new ServiceError(413, 'This sign-in is too large to share.');
    return body.sealed;
  };
  const found = async () =>
    (
      await sql.query(
        'select version, sealed from maxelle.connections where user_id = $1 and id = $2',
        [user, id],
      )
    ).rows[0];

  if (step === 'put' || step === 'remove') {
    if (byWorker) throw new ServiceError(403, 'This is not allowed.');
    if (step === 'remove') {
      // Taken back whole, unless the cloud is renewing it this moment.
      const { rows } = await sql.query(
        `delete from maxelle.connections where user_id = $1 and id = $2
           and (lease_by is distinct from 'worker' or lease_until <= $3)
         returning version, sealed`,
        [user, id, new Date(now).toISOString()],
      );
      if (rows[0]) return rowOf(rows[0]);
      if (await found()) throw new ServiceError(423, 'The cloud is using it. Try again.');
      return { gone: true };
    }
    const value = sealed();
    const account = await sql.query(
      `select account.proof, worker.user_id as works,
         (select count(*) from maxelle.connections where user_id = $1 and id <> $2) as others
       from maxelle.accounts account
       left join maxelle.workers worker on worker.user_id = account.user_id
       where account.user_id = $1`,
      [user, id],
    );
    const [held] = account.rows;
    if (!held) throw new ServiceError(409, 'Sync this device first.');
    if (held.proof !== body.proof)
      throw new ServiceError(409, 'This account uses a different sync code.');
    if (!held.works) throw new ServiceError(412, 'Working in the cloud is off.');
    if (Number(held.others) >= most.rows)
      throw new ServiceError(413, 'Too many integrations work in the cloud.');
    // A new sign-in ends whatever the cloud was renewing: its version no longer fits.
    const { rows } = await sql.query(
      `insert into maxelle.connections (user_id, id, sealed) values ($1, $2, $3)
       on conflict (user_id, id) do update set sealed = excluded.sealed,
         version = connections.version + 1, lease_by = null, lease_until = null, at = now()
       returning version`,
      [user, id, value],
    );
    return { version: Number(rows[0]!.version) };
  }

  if (step === 'look') {
    const row = await found();
    if (!row) return { gone: true };
    return Number(row.version) === version ? { version } : rowOf(row);
  }

  if (step === 'take') {
    // The cloud never takes over from a computer. It may hold a newer sign-in that it could not
    // send yet, and the old one used again can end the whole sign-in.
    const { rows } = await sql.query(
      `update maxelle.connections set lease_by = $3, lease_until = $4
       where user_id = $1 and id = $2 and (
         lease_by is null or lease_by = $3 or ($3 = 'computer' and lease_until <= $5)
       ) returning version, sealed`,
      [user, id, by, new Date(now + leaseMs).toISOString(), new Date(now).toISOString()],
    );
    if (rows[0]) return { ...rowOf(rows[0]), yours: true };
    const row = await found();
    return row ? { ...rowOf(row), yours: false } : { gone: true };
  }

  if (step === 'save') {
    const { rows } = await sql.query(
      `update maxelle.connections set sealed = $5, version = version + 1,
         lease_by = null, lease_until = null, at = now()
       where user_id = $1 and id = $2 and lease_by = $3 and version = $4
       returning version`,
      [user, id, by, Number.isSafeInteger(version) ? version : -1, sealed()],
    );
    if (rows[0]) return { version: Number(rows[0].version) };
    const row = await found();
    return row ? { ...rowOf(row), late: true } : { gone: true };
  }

  if (step === 'free') {
    await sql.query(
      `update maxelle.connections set lease_by = null, lease_until = null
       where user_id = $1 and id = $2 and lease_by = $3`,
      [user, id, by],
    );
    return { ok: true };
  }
  throw new ServiceError(400, 'This request is not valid.');
}
