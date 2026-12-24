/**
 * Counting of everything paid. A request first reserves the most it can cost, then settles what it
 * really used. Money is in millionths of a dollar, minutes are whole minutes.
 */
import { randomUUID } from 'node:crypto';
import {
  includedMinutes,
  minutesTopUp,
  monthlyModels,
  type Minutes,
  type Plan,
} from '../../../packages/sync/plan.ts';
import { inTransaction, type Sql } from '../../../packages/sync/service.ts';

export type Unit = 'models' | 'minutes';
const books = { models: 'maxelle.credits', minutes: 'maxelle.minutes' } as const;

const iso = (time: number) => new Date(time).toISOString();
export const monthStart = (now: number) => {
  const day = new Date(now);
  return Date.UTC(day.getUTCFullYear(), day.getUTCMonth());
};
const nextMonth = (now: number) => {
  const day = new Date(now);
  return Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1);
};
const dayStart = (now: number) => now - (now % 86_400_000);

const lock = (sql: Sql, name: string) =>
  sql.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [name]);
const number = async (sql: Sql, text: string, values: unknown[]) =>
  Number((await sql.query(text, values)).rows[0]?.n ?? 0);

/** Grants in the order they are spent: the monthly part first, then what expires soonest. */
async function grants(sql: Sql, unit: Unit, user: string) {
  const { rows } = await sql.query(
    `select g.source, g.expires_at, g.amount + coalesce(sum(d.amount), 0) as remaining
     from ${books[unit]} g
     left join ${books[unit]} d on d.user_id = g.user_id and d.drawn_from = g.source
     where g.user_id = $1 and g.drawn_from is null
     group by g.source, g.kind, g.expires_at, g.amount, g.at
     order by (g.kind = 'monthly') desc, g.expires_at nulls last, g.at, g.source`,
    [user],
  );
  return rows.map((row) => ({
    source: String(row.source),
    remaining: Number(row.remaining),
    expires: row.expires_at ? new Date(row.expires_at as string | Date).getTime() : Infinity,
  }));
}

/** An expired grant is gone, but what was taken beyond it stays owed. */
export const balance = async (sql: Sql, unit: Unit, user: string, now: number): Promise<number> =>
  (await grants(sql, unit, user)).reduce(
    (sum, { remaining, expires }) => sum + (expires > now ? remaining : Math.min(0, remaining)),
    0,
  );

export const spentThisMonth = (sql: Sql, unit: Unit, user: string, now: number): Promise<number> =>
  number(
    sql,
    `select coalesce(sum(charged), 0) as n from maxelle.usage
     where user_id = $1 and unit = $2 and started_at >= $3`,
    [user, unit, iso(monthStart(now))],
  );

export interface Limits {
  atOnce: number;
  perMinute: number;
  /** The most one person may cost us in a day. */
  dayEach: number;
  /** The same for everyone together. */
  dayAll: number;
}
export type Refusal = 'balance' | 'at-once' | 'rate' | 'day-each' | 'day-all';
export type Reservation = { id: string; held: number } | { refused: Refusal };

export interface Wanted {
  user: string;
  unit: Unit;
  /** Reserved when there is that much. */
  most: number;
  /** With less than this nothing starts. */
  least: number;
  /** After this long an unsettled reservation is given up. */
  ms: number;
  now: number;
  model?: string;
  limits?: Limits;
}

export const reserve = (sql: Sql, wanted: Wanted): Promise<Reservation> =>
  inTransaction(sql, async (): Promise<Reservation> => {
    const { user, unit, most, least, now, limits } = wanted;
    // Always in this order, so two requests cannot wait for each other.
    if (limits) await lock(sql, 'metering:all');
    await lock(sql, 'metering:' + user);
    // A request that died is charged nothing. Its `held` still counts against the ceilings.
    await sql.query(
      `update maxelle.usage set ended_at = expires_at, charged = 0, cost = held
       where user_id = $1 and unit <> 'minutes' and ended_at is null and expires_at <= $2`,
      [user, iso(now)],
    );
    const open = await sql.query(
      `select coalesce(sum(held), 0) as held,
         count(*) filter (where unit <> 'minutes' or model is not distinct from $3) as count
       from maxelle.usage
       where user_id = $1 and unit = $2 and ended_at is null`,
      [user, unit, wanted.model ?? null],
    );
    let room = (await balance(sql, unit, user, now)) - Number(open.rows[0]!.held);
    let short: Refusal = 'balance';
    if (limits) {
      if (Number(open.rows[0]!.count) >= limits.atOnce) return { refused: 'at-once' };
      const recent = await number(
        sql,
        'select count(*) as n from maxelle.usage where user_id = $1 and unit = $2 and started_at > $3',
        [user, unit, iso(now - 60_000)],
      );
      if (recent >= limits.perMinute) return { refused: 'rate' };
      const today = 'select coalesce(sum(coalesce(cost, held)), 0) as n from maxelle.usage';
      const each =
        limits.dayEach -
        (await number(sql, today + ' where started_at >= $1 and unit = $2 and user_id = $3', [
          iso(dayStart(now)),
          unit,
          user,
        ]));
      const all =
        limits.dayAll -
        (await number(sql, today + ' where started_at >= $1 and unit = $2', [
          iso(dayStart(now)),
          unit,
        ]));
      if (room >= least && each < least) short = 'day-each';
      else if (room >= least && all < least) short = 'day-all';
      room = Math.min(room, each, all);
    }
    if (room < least || room <= 0) return { refused: short };
    const id = randomUUID();
    const held = Math.min(most, room);
    await sql.query(
      `insert into maxelle.usage (id, user_id, unit, model, held, started_at, expires_at)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [id, user, unit, wanted.model ?? null, held, iso(now), iso(now + wanted.ms)],
    );
    return { id, held };
  });

export interface Spent {
  /** Never more than was reserved, whatever is asked. */
  amount: number;
  /** What it cost us, when that is money. */
  cost?: number;
  inputTokens?: number;
  outputTokens?: number;
}

/** Charges a reservation once. Later calls for the same one change nothing. */
export const settle = (sql: Sql, id: string, spent: Spent, now: number): Promise<number> =>
  inTransaction(sql, async () => {
    const found = await sql.query('select user_id from maxelle.usage where id = $1', [id]);
    if (!found.rows.length) return 0;
    const user = String(found.rows[0]!.user_id);
    await lock(sql, 'metering:' + user);
    const { rows } = await sql.query(
      `update maxelle.usage set ended_at = $2, charged = least($3::bigint, held), cost = $4,
         input_tokens = $5, output_tokens = $6
       where id = $1 and ended_at is null returning unit, charged, started_at`,
      [
        id,
        iso(now),
        Math.max(0, Math.ceil(spent.amount)),
        spent.cost ?? null,
        spent.inputTokens ?? null,
        spent.outputTokens ?? null,
      ],
    );
    if (!rows.length) return 0;
    const unit = rows[0]!.unit as Unit;
    const charged = Number(rows[0]!.charged);
    const started = new Date(rows[0]!.started_at as string | Date).getTime();
    // What was valid when it was reserved, also if it expired while the request ran.
    const from = (await grants(sql, unit, user)).filter(
      (grant) => grant.expires > started && grant.remaining > 0,
    );
    let left = charged;
    const draws = from.flatMap(({ source, remaining }) => {
      const take = Math.min(left, remaining);
      left -= take;
      return take ? [{ source: source as string | null, take }] : [];
    });
    if (left) draws.push({ source: null, take: left });
    for (const [index, { source, take }] of draws.entries())
      await sql.query(
        `insert into ${books[unit]} (user_id, source, amount, kind, drawn_from)
         values ($1, $2, $3, 'use', $4)`,
        [user, `use:${id}:${index}`, -take, source],
      );
    return charged;
  });

/** For work that never started: nothing is charged and nothing counts. */
export const release = (sql: Sql, id: string, now: number): Promise<number> =>
  settle(sql, id, { amount: 0, cost: 0 }, now);

const monthlyShares = { models: monthlyModels, minutes: includedMinutes };

/** The plan's part of this month. A move up in the middle of a month raises it. */
export async function grantMonth(
  sql: Sql,
  unit: Unit,
  user: string,
  plan: Plan,
  now: number,
): Promise<void> {
  const share = monthlyShares[unit][plan];
  if (!share) return;
  await sql.query(
    `insert into ${books[unit]} as book (user_id, source, amount, kind, expires_at)
     values ($1, $2, $3, 'monthly', $4)
     on conflict (source) do update set amount = greatest(book.amount, excluded.amount)`,
    [user, `monthly:${user}:${iso(now).slice(0, 7)}`, share, iso(nextMonth(now))],
  );
}

/** What is left of the month's part, or nothing on a plan without one. */
export async function quotaLeft(
  sql: Sql,
  user: string,
  plan: Plan,
  now: number,
): Promise<{ left: number; of: number } | undefined> {
  if (!monthlyModels[plan]) return undefined;
  await grantMonth(sql, 'models', user, plan, now);
  const source = `monthly:${user}:${iso(now).slice(0, 7)}`;
  const row = (await grants(sql, 'models', user)).find((grant) => grant.source === source);
  return { left: Math.max(0, row?.remaining ?? 0), of: monthlyModels[plan] };
}

/**
 * A call that was never ended is charged all it held: its token could have been used that long.
 * Meetings, which have a `model`, are settled from the record of their provider instead.
 */
async function settleLapsed(sql: Sql, user: string, now: number): Promise<void> {
  const { rows } = await sql.query(
    `select id, held, cost from maxelle.usage
     where user_id = $1 and unit = 'minutes' and model is null and ended_at is null
       and expires_at <= $2`,
    [user, iso(now)],
  );
  for (const row of rows)
    await settle(
      sql,
      String(row.id),
      { amount: Number(row.held), cost: Number(row.cost ?? 0) },
      now,
    );
}

/** Reserves up to `minutes`. `settle` with what the call took, `release` when it never began. */
export async function reserveMinutes(
  sql: Sql,
  {
    user,
    plan,
    minutes,
    now,
    ms = 4 * 3_600_000,
    model,
    limits,
  }: {
    user: string;
    plan: Plan;
    minutes: number;
    now: number;
    ms?: number;
    model?: string;
    limits?: Limits;
  },
): Promise<Reservation> {
  if (!includedMinutes[plan]) return { refused: 'balance' };
  await grantMonth(sql, 'minutes', user, plan, now);
  await settleLapsed(sql, user, now);
  return reserve(sql, {
    user,
    unit: 'minutes',
    most: Math.ceil(minutes),
    least: 1,
    ms,
    now,
    ...(model ? { model } : {}),
    ...(limits ? { limits } : {}),
  });
}

/** A call that is still going, as the service recorded it. Its tokens stop working by `ends`. */
export interface OpenCall {
  started: number;
  ends: number;
  held: number;
  /** Seconds the tokens of this call could be used for, added up. */
  allowed: number;
}

/** How long after its last token an unended call is still waited for. */
const callGraceMs = 60_000;

export async function openCall(
  sql: Sql,
  user: string,
  id: string,
  now: number,
): Promise<OpenCall | undefined> {
  await settleLapsed(sql, user, now);
  const { rows } = await sql.query(
    `select started_at, expires_at, held, cost from maxelle.usage
     where id = $1 and user_id = $2 and unit = 'minutes' and model is null and ended_at is null`,
    [id, user],
  );
  const row = rows[0];
  const time = (value: unknown) => new Date(value as string | Date).getTime();
  return row
    ? {
        started: time(row.started_at),
        ends: time(row.expires_at) - callGraceMs,
        held: Number(row.held),
        allowed: Number(row.cost ?? 0),
      }
    : undefined;
}

/** Seconds that tokens may still allow beyond what gets charged, today and in this month. */
export async function slackLeft(
  sql: Sql,
  user: string,
  most: { dayMinutes: number; monthMinutes: number },
  now: number,
): Promise<number> {
  const used = (from: number) =>
    number(
      sql,
      `select coalesce(sum(greatest(cost - charged * 60, 0)), 0) as n from maxelle.usage
       where user_id = $1 and unit = 'minutes' and ended_at is not null and started_at >= $2`,
      [user, iso(from)],
    );
  return Math.max(
    0,
    Math.min(
      most.dayMinutes * 60 - (await used(dayStart(now))),
      most.monthMinutes * 60 - (await used(monthStart(now))),
    ),
  );
}

/**
 * Records one more token of a call before it is made, and holds enough minutes for it: the time the
 * tokens span, and all they allow beyond the slack. A call gets more time only in the last seconds of
 * its token. A token asked for earlier, to change the voice, ends when the running one does.
 */
export const allowToken = (
  sql: Sql,
  {
    user,
    id,
    now,
    seconds,
    renewSeconds,
    slack,
    limits,
  }: {
    user: string;
    id: string;
    now: number;
    seconds: number;
    renewSeconds: number;
    slack: { dayMinutes: number; monthMinutes: number };
    /** `dayEach` and `dayAll` are minutes of what tokens allow. */
    limits: Limits;
  },
): Promise<(OpenCall & { until: number }) | { refused: Refusal }> =>
  inTransaction(sql, async () => {
    await lock(sql, 'metering:all');
    await lock(sql, 'metering:' + user);
    const call = await openCall(sql, user, id, now);
    if (!call) return { refused: 'balance' as const };
    const minutes = await balance(sql, 'minutes', user, now);
    const free = await slackLeft(sql, user, slack, now);
    const extends_ = !call.allowed || call.ends - now < renewSeconds * 1000;
    const wanted = extends_ ? now + seconds * 1000 : call.ends;
    const lifetime = Math.floor(
      Math.min(
        (Math.min(wanted, call.started + minutes * 60_000) - now) / 1000,
        minutes * 60 + free - call.allowed,
      ),
    );
    if (lifetime < 5) return { refused: 'balance' as const };
    const until = now + lifetime * 1000;
    const ends = call.allowed ? Math.max(call.ends, until) : until;
    const allowed = call.allowed + lifetime;
    const held = Math.min(
      minutes,
      Math.max(1, Math.ceil((ends - call.started) / 60_000), Math.ceil((allowed - free) / 60)),
    );
    const today = `select coalesce(sum(cost), 0) as n from maxelle.usage
      where unit = 'minutes' and started_at >= $1 and id <> $2`;
    const since = [iso(dayStart(now)), id];
    const mine = await number(sql, today + ' and user_id = $3', [...since, user]);
    if (mine + allowed > limits.dayEach * 60) return { refused: 'day-each' as const };
    if ((await number(sql, today, since)) + allowed > limits.dayAll * 60)
      return { refused: 'day-all' as const };
    await sql.query(
      'update maxelle.usage set held = $2, cost = $3, expires_at = $4 where id = $1',
      [id, held, allowed, iso(ends + callGraceMs)],
    );
    return { started: call.started, ends, held, allowed, until };
  });

/** Once per payment, like bought credits. */
export async function topUpMinutes(sql: Sql, user: string, payment: string): Promise<void> {
  await sql.query(
    `insert into maxelle.minutes (user_id, source, amount, kind, ref)
     values ($1, $2, $3, 'topup', $2) on conflict (source) do nothing`,
    [user, payment, minutesTopUp.minutes],
  );
}

/** For the Usage page. `included` is the month's share and what is left of bought minutes. */
export async function minutesState(
  sql: Sql,
  user: string,
  plan: Plan,
  now: number,
): Promise<Minutes | undefined> {
  if (!includedMinutes[plan]) return undefined;
  await grantMonth(sql, 'minutes', user, plan, now);
  await settleLapsed(sql, user, now);
  const used = await spentThisMonth(sql, 'minutes', user, now);
  return { used, included: used + Math.max(0, await balance(sql, 'minutes', user, now)) };
}
