import { createHmac, randomUUID } from 'node:crypto';
import type { Role } from '../../../packages/cloud-computer/protocol.ts';
import { signToken, tokenMs } from '../../../packages/cloud-computer/token.ts';
import { computerHours, type Plan } from '../../../packages/sync/plan.ts';
import { inTransaction, ServiceError, type Sql } from '../../../packages/sync/service.ts';

/** The sandboxes. Nothing else here knows where they come from. */
export interface Boxes {
  /** Starts the sandbox of this name, installed and running the program. Gives its address. */
  open(name: string, env: Record<string, string>, ms: number): Promise<string>;
  extend(name: string, until: Date): Promise<void>;
  alive(url: string): Promise<boolean>;
  stop(name: string): Promise<void>;
  /** The next start drops which phones may watch, so a permission taken away stays away. */
  forgetPhones(name: string): Promise<void>;
  /** The sandbox and everything saved from it. Nothing happens when there is none. */
  remove(name: string): Promise<void>;
}
/** The computer agents use, or the one where Maxelle itself works. Both use the same hours. */
export type Kind = 'computer' | 'worker';
export interface ComputerParts {
  kind?: Kind;
  database<T>(work: (sql: Sql) => Promise<T>): Promise<T>;
  boxes: Boxes;
  plan(user: string): Promise<Plan | undefined>;
  /** Names sandboxes and makes the keys of sessions. */
  key: string;
  now?: () => number;
}
export interface ComputerState {
  state: 'off' | 'starting' | 'on';
  secondsLeft: number;
  secondsIncluded: number;
}

/** A session ends this long after the last sign of use, so a lost client costs little. */
export const idleMs = 10 * 60_000;
const leastSeconds = 60;
const leastExtension = 30_000;
const keptMs = 62 * 24 * 60 * 60_000;

const mac = (key: string, text: string) => createHmac('sha256', key).update(text).digest('hex');
export const sandboxName = (key: string, user: string, kind: Kind = 'computer') =>
  kind === 'computer'
    ? 'maxelle-' + mac(key, 'name:' + user).slice(0, 32)
    : 'maxelle-worker-' + mac(key, 'worker:' + user).slice(0, 32);
const nameOf = ({ key, kind }: ComputerParts, user: string) => sandboxName(key, user, kind);
export const sessionKey = (key: string, session: string) => mac(key, 'session:' + session);

interface Session {
  id: string;
  started: number;
  deadline: number;
  url: string;
}
const monthStart = (now: number) => {
  const day = new Date(now);
  return Date.UTC(day.getUTCFullYear(), day.getUTCMonth());
};
const iso = (time: number) => new Date(time).toISOString();

/** Closes what ran out, and reads what runs and how much of this month is used. */
async function read(sql: Sql, user: string, now: number, kind: Kind = 'computer') {
  await sql.query(
    'update maxelle.computer_sessions set ended_at = deadline where user_id = $1 and ended_at is null and deadline <= $2',
    [user, iso(now)],
  );
  const { rows } = await sql.query(
    `select id, kind, started_at, deadline, ended_at, url from maxelle.computer_sessions
     where user_id = $1 and coalesce(ended_at, deadline) > $2`,
    [user, iso(monthStart(now))],
  );
  let used = 0;
  let before = 0;
  let live: Session | undefined;
  for (const row of rows) {
    const started = new Date(row.started_at as string | Date).getTime();
    const from = Math.max(started, monthStart(now));
    if (row.ended_at === null && row.kind === kind) {
      live = {
        id: String(row.id),
        started,
        deadline: new Date(row.deadline as string | Date).getTime(),
        url: typeof row.url === 'string' ? row.url : '',
      };
      used += Math.max(0, now - from);
    } else {
      const ended = row.ended_at === null ? now : new Date(row.ended_at as string | Date).getTime();
      const spent = Math.max(0, ended - from);
      used += spent;
      before += spent;
    }
  }
  return { live, used: used / 1000, before };
}

/** One at a time per person, so two starts cannot both find nothing running. */
const locked = <T>(
  parts: ComputerParts,
  user: string,
  work: (sql: Sql) => Promise<T>,
): Promise<T> =>
  parts.database((sql) =>
    inTransaction(sql, async () => {
      await sql.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [user]);
      return work(sql);
    }),
  );

const end = (sql: Sql, id: string, at: number) =>
  sql.query(
    'update maxelle.computer_sessions set ended_at = least($2::timestamptz, deadline) where id = $1 and ended_at is null',
    [id, iso(at)],
  );

export async function computer(
  parts: ComputerParts,
  user: string,
  input: unknown,
): Promise<object> {
  const body = (typeof input === 'object' && input !== null ? input : {}) as {
    step?: unknown;
    role?: unknown;
    using?: unknown;
  };
  const { step } = body;
  const now = parts.now ?? Date.now;
  const name = nameOf(parts, user);
  if (step === 'stop') return stop(parts, user);
  if (step === 'erase') return eraseComputer(parts, user);
  if (step === 'forget') {
    await parts.boxes.forgetPhones(name);
    return {};
  }
  if (step !== 'start' && step !== 'status' && step !== 'token')
    throw new ServiceError(400, 'This request is not valid.');

  const plan = await parts.plan(user);
  if (!plan) throw new ServiceError(503, 'Your plan could not be checked. Try again.');
  const included = computerHours[plan] * 3600;
  if (!included) throw new ServiceError(403, 'The cloud computer is part of Premium.');
  const answer = (state: ComputerState['state'], used: number): ComputerState => ({
    state,
    secondsLeft: Math.max(0, Math.floor(included - used)),
    secondsIncluded: included,
  });
  const usedUp = () =>
    new ServiceError(403, 'You used all the hours of the cloud computer for this month.');
  /** The latest a session may run, given what the month still holds. */
  const until = (session: { started: number }, before: number) =>
    Math.min(
      now() + idleMs,
      Math.max(session.started, monthStart(now())) + included * 1000 - before,
    );

  if (step === 'status') {
    const found = await locked(parts, user, async (sql) => {
      const { live, used, before } = await read(sql, user, now(), parts.kind);
      if (!live) return { state: answer('off', used) };
      const deadline = until(live, before);
      if (deadline <= now()) {
        await end(sql, live.id, now());
        return { state: answer('off', used), stop: true };
      }
      // The sandbox's time is added to, not set. Two callers at once would add it twice.
      if (body.using !== true || !live.url || deadline - live.deadline < leastExtension)
        return { state: answer(live.url ? 'on' : 'starting', used) };
      await sql.query('update maxelle.computer_sessions set deadline = $2 where id = $1', [
        live.id,
        iso(deadline),
      ]);
      return { state: answer('on', used), extend: deadline };
    });
    if (found.stop) await parts.boxes.stop(name);
    if (found.extend) await parts.boxes.extend(name, new Date(found.extend));
    return found.state;
  }

  if (step === 'token') {
    const role: Role = body.role === 'agent' || body.role === 'phone' ? body.role : 'viewer';
    const { live, used } = await locked(parts, user, (sql) => read(sql, user, now(), parts.kind));
    if (!live?.url) throw new ServiceError(409, 'The cloud computer is not running.');
    return {
      ...answer('on', used),
      url: live.url,
      token: signToken(sessionKey(parts.key, live.id), role, now() + tokenMs),
    };
  }

  const reserve = () =>
    locked(parts, user, async (sql) => {
      await sql.query(
        'delete from maxelle.computer_sessions where user_id = $1 and ended_at < $2',
        [user, iso(now() - keptMs)],
      );
      const { live, used } = await read(sql, user, now(), parts.kind);
      if (live) return { live, used, fresh: false };
      const left = included - used;
      if (left < leastSeconds) throw usedUp();
      const session = {
        id: randomUUID(),
        started: now(),
        deadline: now() + Math.min(idleMs, left * 1000),
        url: '',
      };
      await sql.query(
        'insert into maxelle.computer_sessions (id, user_id, started_at, deadline, kind) values ($1, $2, $3, $4, $5)',
        [session.id, user, iso(session.started), iso(session.deadline), parts.kind ?? 'computer'],
      );
      return { live: session, used, fresh: true };
    });
  let reserved = await reserve();
  if (!reserved.fresh) {
    const { id, url } = reserved.live;
    if (!url) return answer('starting', reserved.used);
    if (await parts.boxes.alive(url)) return answer('on', reserved.used);
    // It is gone although the time was not up, so a new one takes its place.
    await locked(parts, user, (sql) => end(sql, id, now()));
    reserved = await reserve();
    if (!reserved.fresh) return answer('starting', reserved.used);
  }

  const session = reserved.live;
  const forget = () =>
    locked(parts, user, (sql) =>
      sql.query('delete from maxelle.computer_sessions where id = $1 and ended_at is null', [
        session.id,
      ]),
    );
  let url: string;
  try {
    url = await parts.boxes.open(
      name,
      { MAXELLE_SECRET: sessionKey(parts.key, session.id) },
      session.deadline - now(),
    );
  } catch (error) {
    console.error('Cloud computer start: ' + (error instanceof Error ? error.message : 'failed'));
    // A start that failed costs nothing.
    await forget();
    await parts.boxes.stop(name).catch(() => {});
    throw new ServiceError(503, 'The cloud computer could not start. Try again.');
  }
  const ready = await locked(parts, user, async (sql) => {
    const { live, used, before } = await read(sql, user, now(), parts.kind);
    if (live?.id !== session.id) return { kept: false, used };
    const deadline = until(live, before);
    await sql.query('update maxelle.computer_sessions set url = $2, deadline = $3 where id = $1', [
      session.id,
      url,
      iso(deadline),
    ]);
    return { kept: true, used, deadline };
  });
  // It was stopped while it started.
  if (!ready.kept) {
    await parts.boxes.stop(name);
    return answer('off', ready.used);
  }
  await parts.boxes.extend(name, new Date(ready.deadline!));
  return answer('on', ready.used);
}

async function stop(parts: ComputerParts, user: string): Promise<{ state: 'off' }> {
  await locked(parts, user, async (sql) => {
    const { live } = await read(sql, user, (parts.now ?? Date.now)(), parts.kind);
    if (live) await end(sql, live.id, (parts.now ?? Date.now)());
  });
  // Also without a session, in case one was left running.
  await parts.boxes.stop(nameOf(parts, user));
  return { state: 'off' };
}

/** Removes the computer with everything on it. The hours already used stay counted. */
export async function eraseComputer(parts: ComputerParts, user: string): Promise<{ state: 'off' }> {
  await locked(parts, user, async (sql) => {
    const { live } = await read(sql, user, (parts.now ?? Date.now)(), parts.kind);
    if (live) await end(sql, live.id, (parts.now ?? Date.now)());
  });
  await parts.boxes.remove(nameOf(parts, user));
  return { state: 'off' };
}
