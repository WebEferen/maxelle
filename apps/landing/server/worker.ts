import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { openKeys } from '../../../packages/sync/seal.ts';
import { computerHours } from '../../../packages/sync/plan.ts';
import { ServiceError, type Sql } from '../../../packages/sync/service.ts';
import {
  computer,
  eraseComputer,
  sessionKey,
  type ComputerParts,
  type ComputerState,
} from './computer.ts';
import { workerToken, workerTokenMs } from './worker-token.ts';

/** What the program in the sandbox gets. It keeps this in memory only. */
export interface WorkerOrder {
  code: string;
  token: string;
  zone: string;
  device: { id: string; name: string };
}
export interface WorkerParts extends ComputerParts {
  kind: 'worker';
  /** Hands the order to the program at this address. */
  begin(url: string, secret: string, order: WorkerOrder): Promise<void>;
}
export interface WorkerState extends ComputerState {
  on: boolean;
}

const secretOf = (key: string, user: string) =>
  createHmac('sha256', key)
    .update('worker-code:' + user)
    .digest();

function seal(key: string, user: string, code: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', secretOf(key, user), iv);
  const body = Buffer.concat([cipher.update(code, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}
function unseal(key: string, user: string, sealed: string): string {
  const bytes = Buffer.from(sealed, 'base64url');
  const cipher = createDecipheriv('aes-256-gcm', secretOf(key, user), bytes.subarray(0, 12));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
}

/** The same for every session, so an automation stays with the worker. */
export const workerDevice = (key: string, user: string) => ({
  id:
    'cloud-' +
    createHmac('sha256', key)
      .update('worker-device:' + user)
      .digest('hex')
      .slice(0, 24),
  name: 'Maxelle in the cloud',
});

const zoneOf = (value: unknown): string => {
  try {
    if (typeof value === 'string' && value.length <= 64)
      return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    // Not a time zone.
  }
  return 'UTC';
};

const rowOf = async (sql: Sql, user: string) =>
  (await sql.query('select sealed, zone from maxelle.workers where user_id = $1', [user])).rows[0];

export const workerView = async (sql: Sql, key: string, user: string) => ({
  on: !!(await rowOf(sql, user)),
  device: workerDevice(key, user),
});

/** Off means that nothing of it is left: no key, no session and no sandbox. */
export async function eraseWorker(parts: WorkerParts, user: string): Promise<void> {
  await parts.database((sql) =>
    sql.query('delete from maxelle.workers where user_id = $1', [user]),
  );
  await eraseComputer(parts, user);
}

/** When an automation of the cloud is next. Only the time is told, not what it does. */
async function setDue(parts: WorkerParts, user: string, value: unknown): Promise<void> {
  const due = typeof value === 'string' ? Date.parse(value) : NaN;
  await parts.database((sql) =>
    sql.query('update maxelle.workers set due = $2 where user_id = $1', [
      user,
      Number.isFinite(due) ? new Date(due).toISOString() : null,
    ]),
  );
}

export async function worker(parts: WorkerParts, user: string, input: unknown): Promise<object> {
  const body = (typeof input === 'object' && input !== null ? input : {}) as Record<
    string,
    unknown
  >;
  const { step } = body;
  const now = parts.now ?? Date.now;
  const device = workerDevice(parts.key, user);

  if (step === 'off') {
    await eraseWorker(parts, user);
    return { on: false, state: 'off', device };
  }
  if (step === 'on') {
    const plan = await parts.plan(user);
    if (!plan) throw new ServiceError(503, 'Your plan could not be checked. Try again.');
    if (!computerHours[plan])
      throw new ServiceError(403, 'Working in the cloud is part of Premium.');
    const code = typeof body.code === 'string' ? body.code.slice(0, 100) : '';
    const keys = await openKeys(code).catch(() => {
      throw new ServiceError(400, 'This is not a sync code.');
    });
    await parts.database(async (sql) => {
      const { rows } = await sql.query('select proof from maxelle.accounts where user_id = $1', [
        user,
      ]);
      if (!rows.length) throw new ServiceError(409, 'Sync this device first.');
      if (rows[0]!.proof !== keys.proof)
        throw new ServiceError(409, 'This account uses a different sync code.');
      await sql.query(
        `insert into maxelle.workers (user_id, sealed, zone) values ($1, $2, $3)
         on conflict (user_id) do update set sealed = excluded.sealed, zone = excluded.zone`,
        [user, seal(parts.key, user, code), zoneOf(body.zone)],
      );
    });
    return { on: true, state: 'off', device };
  }

  const row = await parts.database((sql) => rowOf(sql, user));
  if (step === 'due') {
    await setDue(parts, user, body.due);
    return { on: !!row, device };
  }
  if (step === 'state')
    return row
      ? { on: true, device, ...(await computer(parts, user, { step: 'status' })) }
      : { on: false, state: 'off', device };
  if (step === 'using' || step === 'rest') {
    if (step === 'rest') {
      await setDue(parts, user, body.due);
      return computer(parts, user, { step: 'stop' });
    }
    return computer(parts, user, { step: 'status', using: true });
  }
  if (step !== 'wake') throw new ServiceError(400, 'This request is not valid.');
  if (!row) throw new ServiceError(409, 'Working in the cloud is off.');

  const running = (sql: Sql) =>
    sql.query(
      `select id, url from maxelle.computer_sessions
       where user_id = $1 and kind = 'worker' and ended_at is null and deadline > $2`,
      [user, new Date(now()).toISOString()],
    );
  const before = (await parts.database(running)).rows[0]?.id;
  const state = (await computer(parts, user, { step: 'start' })) as ComputerState;
  const session = (await parts.database(running)).rows[0];
  // Someone else woke it and hands the order over, or it works already.
  if (state.state !== 'on' || !session?.url || session.id === before)
    return { on: true, device, ...state };
  try {
    // Read again: it may have been turned off while the sandbox started.
    const current = await parts.database((sql) => rowOf(sql, user));
    if (!current) throw new ServiceError(409, 'Working in the cloud is off.');
    await parts.begin(String(session.url), sessionKey(parts.key, String(session.id)), {
      code: unseal(parts.key, user, String(current.sealed)),
      token: workerToken(parts.key, user, String(session.id), now() + workerTokenMs),
      zone: String(current.zone),
      device,
    });
  } catch (error) {
    await computer(parts, user, { step: 'stop' });
    if (error instanceof ServiceError) throw error;
    throw new ServiceError(503, 'Maxelle could not start in the cloud. Try again.');
  }
  return { on: true, device, ...state };
}

/** Wakes the workers whose automation is next. Each is taken once, whatever becomes of it. */
export async function wakeDue(parts: WorkerParts): Promise<{ woken: number }> {
  const { rows } = await parts.database((sql) =>
    sql.query(
      `update maxelle.workers set due = null where user_id in (
         select user_id from maxelle.workers where due <= $1 order by due limit 20
       ) returning user_id`,
      [new Date((parts.now ?? Date.now)()).toISOString()],
    ),
  );
  const done = await Promise.allSettled(
    rows.map(({ user_id }) => worker(parts, String(user_id), { step: 'wake' })),
  );
  return { woken: done.filter(({ status }) => status === 'fulfilled').length };
}
