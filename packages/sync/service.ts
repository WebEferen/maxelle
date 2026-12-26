import type { Change, Incoming, SyncAnswer } from './engine.js';

/** One connection. Every call between begin and commit has to reach the same one. */
export interface Sql {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

export class ServiceError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const pageRecords = 500;
const pageBytes = 2_500_000;
export const limits = {
  record: 300_000,
  push: 200,
  account: 50_000_000,
  alerts: 200,
  alert: 3000,
  devices: 10,
  /** Notifications sent right away for one account in an hour. */
  notices: 30,
  /** One sealed part of a file on its way, and all of them together. */
  part: 3_600_000,
  parcels: 40_000_000,
} as const;

export const refuse = (): never => {
  throw new ServiceError(400, 'This request is not valid.');
};
export const object = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : refuse();
const whole = (value: unknown): number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : refuse();
export const textLimit = 64;
export const token = (value: unknown, max: number = textLimit): string =>
  typeof value === 'string' && value.length <= max && /^[A-Za-z0-9_-]+$/.test(value)
    ? value
    : refuse();

function change(value: unknown): Change {
  const { id, base, sealed } = object(value);
  return {
    id: token(id),
    base: whole(base),
    sealed: sealed === null ? null : token(sealed, limits.record),
  };
}

export async function inTransaction<T>(sql: Sql, work: () => Promise<T>): Promise<T> {
  await sql.query('begin');
  try {
    const result = await work();
    await sql.query('commit');
    return result;
  } catch (error) {
    await sql.query('rollback').catch(() => {});
    throw error;
  }
}

/** Locks the account, so two devices of one person take turns and versions never repeat. */
export async function withAccount(sql: Sql, user: string, proof: string, fresh: boolean) {
  if (fresh)
    await sql.query(
      'insert into maxelle.accounts (user_id, proof) values ($1, $2) on conflict (user_id) do nothing',
      [user, proof],
    );
  const row = (
    await sql.query(
      'select proof, seq, bytes from maxelle.accounts where user_id = $1 for update',
      [user],
    )
  ).rows[0];
  // Only a device that has never synced may start a copy, or an old one would bring back erased data.
  if (!row) throw new ServiceError(410, 'The synced copy was deleted.');
  if (row.proof !== proof)
    throw new ServiceError(409, 'This account already uses a different sync code.');
  return { seq: Number(row.seq), bytes: Number(row.bytes) };
}

export function synchronizeAccount(sql: Sql, user: string, input: unknown): Promise<SyncAnswer> {
  const body = object(input);
  const proof = token(body.proof);
  const cursor = whole(body.cursor);
  if (!Array.isArray(body.push) || body.push.length > limits.push) return refuse();
  const push = body.push.map(change);
  if (new Set(push.map(({ id }) => id)).size !== push.length) return refuse();
  return inTransaction(sql, async () => {
    let { seq, bytes } = await withAccount(sql, user, proof, cursor === 0);
    const accepted: Record<string, number> = {};
    if (push.length) {
      const held = new Map(
        (
          await sql.query(
            'select id, seq, coalesce(length(sealed), 0) as size from maxelle.records where user_id = $1 and id = any($2::text[])',
            [user, push.map(({ id }) => id)],
          )
        ).rows.map((row) => [String(row.id), { seq: Number(row.seq), size: Number(row.size) }]),
      );
      for (const { id, base, sealed } of push) {
        const old = held.get(id);
        if ((old?.seq ?? 0) !== base) continue;
        bytes += (sealed?.length ?? 0) - (old?.size ?? 0);
        accepted[id] = ++seq;
      }
      if (bytes > limits.account)
        throw new ServiceError(413, 'This account has no space left for more data.');
      const taken = push.filter(({ id }) => id in accepted);
      await sql.query(
        `insert into maxelle.records (user_id, id, seq, sealed)
         select $1, * from unnest($2::text[], $3::bigint[], $4::text[])
         on conflict (user_id, id) do update set seq = excluded.seq, sealed = excluded.sealed`,
        [
          user,
          taken.map(({ id }) => id),
          taken.map(({ id }) => accepted[id]),
          taken.map(({ sealed }) => sealed),
        ],
      );
      await sql.query('update maxelle.accounts set seq = $2, bytes = $3 where user_id = $1', [
        user,
        seq,
        bytes,
      ]);
    }
    const { rows } = await sql.query(
      `select id, seq, sealed from (
         select id, seq, sealed,
           sum(coalesce(length(sealed), 0)) over (order by seq) - coalesce(length(sealed), 0) as before
         from (select * from maxelle.records where user_id = $1 and seq > $2 order by seq limit $3) page
       ) sized where before < $4 order by seq`,
      [user, cursor, pageRecords, pageBytes],
    );
    const last = rows.length ? Number(rows.at(-1)!.seq) : seq;
    return {
      cursor: last,
      more: last < seq,
      accepted,
      changes: rows.map(
        (row): Incoming => ({
          id: String(row.id),
          seq: Number(row.seq),
          sealed: typeof row.sealed === 'string' ? row.sealed : null,
        }),
      ),
    };
  });
}

/** Replaces the coming notifications. The service learns when to send them and not what they say. */
export function planAlerts(sql: Sql, user: string, input: unknown): Promise<{ planned: number }> {
  const body = object(input);
  const proof = token(body.proof);
  if (!Array.isArray(body.alerts) || body.alerts.length > limits.alerts) return refuse();
  const alerts = body.alerts.map((value) => {
    const { id, due, sealed } = object(value);
    const at = typeof due === 'string' ? Date.parse(due) : NaN;
    if (!Number.isFinite(at)) return refuse();
    return { id: token(id), due: new Date(at).toISOString(), sealed: token(sealed, limits.alert) };
  });
  if (new Set(alerts.map(({ id }) => id)).size !== alerts.length) return refuse();
  return inTransaction(sql, async () => {
    await withAccount(sql, user, proof, false);
    await sql.query('delete from maxelle.alerts where user_id = $1', [user]);
    await sql.query(
      `insert into maxelle.alerts (user_id, id, due, sealed)
       select $1, * from unnest($2::text[], $3::timestamptz[], $4::text[])`,
      [
        user,
        alerts.map(({ id }) => id),
        alerts.map(({ due }) => due),
        alerts.map(({ sealed }) => sealed),
      ],
    );
    return { planned: alerts.length };
  });
}

const pushToken = /^Expo(?:nent)?PushToken\[[\w-]{1,120}\]$/;

/** Remembers where to send this person's notifications. */
export function saveDevice(sql: Sql, user: string, input: unknown): Promise<{ saved: true }> {
  const body = object(input);
  const proof = token(body.proof);
  const id = token(body.id);
  if (typeof body.token !== 'string' || !pushToken.test(body.token)) return refuse();
  const have = body.have ?? [];
  if (!Array.isArray(have) || have.length > limits.alerts) return refuse();
  const want = body.want ?? [];
  if (!Array.isArray(want) || want.length > 4) return refuse();
  const push = JSON.stringify({
    token: body.token,
    have: have.map((name) => token(name)),
    // Names only the person's devices can make, so what they stand for is not told here.
    want: want.map((name) => token(name)),
    ...(body.reminders === false ? { reminders: false } : {}),
    ...(body.quiet === true ? { quiet: true } : {}),
  });
  return inTransaction(sql, async () => {
    await withAccount(sql, user, proof, false);
    // A phone belongs to whoever signed in on it last.
    await sql.query("delete from maxelle.devices where push->>'token' = $1", [body.token]);
    await sql.query(
      `insert into maxelle.devices (user_id, id, push) values ($1, $2, $3::jsonb)
       on conflict (user_id, id) do update set push = excluded.push, created_at = now()`,
      [user, id, push],
    );
    await sql.query(
      `delete from maxelle.devices where user_id = $1 and id not in
       (select id from maxelle.devices where user_id = $1 order by created_at desc limit $2)`,
      [user, limits.devices],
    );
    return { saved: true };
  });
}

export interface Push {
  to: string;
  title: string;
  body: string;
  sound: 'default';
  priority: 'high';
  mutableContent: true;
  /** Also wakes the app on an iPhone, so its widgets catch up. */
  _contentAvailable?: true;
  /** The phone opens this with the sync code and shows what is really due. */
  data: { id: string; sealed: string; notice?: true };
}
/** Shows nothing. It only wakes the app for a moment. */
export interface QuietPush {
  to: string;
  priority: 'normal';
  _contentAvailable: true;
  /** `over`: the work the service last started on the lock screen has ended. */
  data: { quiet: true; over?: true };
}
export const quietPush = (to: string, over = false): QuietPush => ({
  to,
  priority: 'normal',
  _contentAvailable: true,
  data: { quiet: true, ...(over ? { over: true } : {}) },
});
/** Answers with the addresses that no longer exist. */
export type SendPushes = (messages: (Push | QuietPush)[]) => Promise<string[]>;
export const pushBatch = 100;

/**
 * Rings the phones that asked for this kind of news, now. The same event rings once, whichever
 * computer tells of it first, and what it is about stays sealed. The other phones catch up quietly.
 */
export function sendNotice(
  sql: Sql,
  user: string,
  input: unknown,
  send: SendPushes,
): Promise<{ sent: number }> {
  const body = object(input);
  const proof = token(body.proof);
  const id = token(body.id);
  const topic = token(body.topic);
  const sealed = token(body.sealed, limits.alert);
  return inTransaction(sql, async () => {
    await withAccount(sql, user, proof, false);
    await sql.query(
      "delete from maxelle.notices where user_id = $1 and at < now() - interval '1 day'",
      [user],
    );
    const { rows } = await sql.query(
      "select count(*) as count from maxelle.notices where user_id = $1 and at > now() - interval '1 hour'",
      [user],
    );
    if (Number(rows[0]!.count) >= limits.notices)
      throw new ServiceError(429, 'Too many notifications. Try again later.');
    const added = await sql.query(
      'insert into maxelle.notices (user_id, id) values ($1, $2) on conflict do nothing returning id',
      [user, id],
    );
    if (!added.rows.length) return { sent: 0 };
    const devices = (
      await sql.query(
        `select push->>'token' as token, push->'want' ? $2 as wants from maxelle.devices
         where user_id = $1 and (push->'want' ? $2 or push->>'quiet' = 'true')`,
        [user, topic],
      )
    ).rows;
    if (!devices.length) return { sent: 0 };
    const gone = await send(
      devices.map((device) =>
        device.wants
          ? {
              to: String(device.token),
              title: 'Maxelle',
              body: 'Open Maxelle to see what is new.',
              sound: 'default',
              priority: 'high',
              mutableContent: true,
              _contentAvailable: true,
              data: { id, sealed, notice: true },
            }
          : quietPush(String(device.token)),
      ),
    );
    if (gone.length)
      await sql.query("delete from maxelle.devices where push->>'token' = any($1::text[])", [gone]);
    return { sent: devices.filter(({ wants }) => wants).length };
  });
}

/** Sends what is due. A failed send leaves the alert for the next run. */
export async function dispatchAlerts(sql: Sql, send: SendPushes): Promise<{ sent: number }> {
  let sent = 0;
  for (let round = 0; round < 20; round++) {
    const count = await inTransaction(sql, async () => {
      const { rows } = await sql.query(
        `delete from maxelle.alerts where (user_id, id) in
           (select user_id, id from maxelle.alerts where due <= now() order by due limit $1 for update skip locked)
         returning user_id, id, sealed, due > now() - interval '6 hours' as fresh`,
        [pushBatch / limits.devices],
      );
      const fresh = rows.filter((row) => row.fresh);
      if (!fresh.length) return rows.length;
      const devices = (
        await sql.query(
          `select user_id, push->>'token' as token, push->'have' as have from maxelle.devices
           where user_id = any($1::text[]) and push->>'reminders' is distinct from 'false'`,
          [fresh.map((row) => row.user_id)],
        )
      ).rows;
      const messages = fresh.flatMap((alert) =>
        devices
          // A device that planned this one itself would show it twice.
          .filter(
            (device) =>
              device.user_id === alert.user_id &&
              !(Array.isArray(device.have) && device.have.includes(alert.id)),
          )
          .map(
            (device): Push => ({
              to: String(device.token),
              title: 'Maxelle',
              body: 'You have a reminder.',
              sound: 'default',
              priority: 'high',
              mutableContent: true,
              data: { id: String(alert.id), sealed: String(alert.sealed) },
            }),
          ),
      );
      if (messages.length) {
        const gone = await send(messages);
        if (gone.length)
          await sql.query("delete from maxelle.devices where push->>'token' = any($1::text[])", [
            gone,
          ]);
      }
      sent += messages.length;
      return rows.length;
    });
    if (!count) break;
  }
  return { sent };
}

export async function accountExists(sql: Sql, user: string): Promise<{ exists: boolean }> {
  const { rows } = await sql.query('select 1 from maxelle.accounts where user_id = $1', [user]);
  return { exists: rows.length > 0 };
}

/** Files on their way from one device to another. What nobody took within an hour is deleted. */
export function handParcel(sql: Sql, user: string, input: unknown): Promise<object> {
  const body = object(input);
  const proof = token(body.proof);
  return inTransaction(sql, async () => {
    await withAccount(sql, user, proof, false);
    await sql.query("delete from maxelle.parcels where created_at < now() - interval '1 hour'");
    if (body.take !== undefined) {
      const { rows } = await sql.query(
        'select sealed from maxelle.parcels where user_id = $1 and id = $2',
        [user, token(body.take)],
      );
      return { sealed: rows[0]?.sealed ?? null };
    }
    if (body.drop !== undefined) {
      if (!Array.isArray(body.drop) || body.drop.length > 20) return refuse();
      await sql.query('delete from maxelle.parcels where user_id = $1 and id = any($2::text[])', [
        user,
        body.drop.map((id) => token(id)),
      ]);
      return { dropped: true };
    }
    const { id, sealed } = object(body.put);
    const name = token(id);
    const part = token(sealed, limits.part);
    const { rows } = await sql.query(
      'select coalesce(sum(length(sealed)), 0) as size from maxelle.parcels where user_id = $1 and id <> $2',
      [user, name],
    );
    if (Number(rows[0]!.size) + part.length > limits.parcels)
      throw new ServiceError(413, 'Too many files are on their way. Try again in an hour.');
    await sql.query(
      `insert into maxelle.parcels (user_id, id, sealed) values ($1, $2, $3)
       on conflict (user_id, id) do update set sealed = excluded.sealed, created_at = now()`,
      [user, name, part],
    );
    return { kept: true };
  });
}

export async function removeAccount(sql: Sql, user: string): Promise<{ removed: true }> {
  await sql.query('delete from maxelle.accounts where user_id = $1', [user]);
  return { removed: true };
}
