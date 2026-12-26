/** Live Activities that follow work done away from the phone. */
import { agentShapes } from '../../../packages/core/agent-shape.ts';
import {
  inTransaction,
  object,
  quietPush,
  refuse,
  ServiceError,
  token,
  withAccount,
  type SendPushes,
  type Sql,
} from '../../../packages/sync/service.ts';
import type { ApnsMessage, SendActivities } from './apns.ts';

export const activityLimits = {
  /** Pushes of one account in an hour. */
  hour: 300,
  /** Between two pushes of one activity. */
  apartMs: 5000,
  /** A computer that says nothing for this long is told to have vanished. */
  staleS: 10 * 60,
  doneStaysS: 3 * 60,
} as const;

const only = (value: Record<string, unknown>, ...names: string[]) =>
  Object.keys(value).every((name) => names.includes(name)) ? value : refuse();
const flag = (value: unknown): boolean =>
  value === undefined ? false : typeof value === 'boolean' ? value : refuse();
const count = (value: unknown, most: number): number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= most
    ? value
    : refuse();
const activityName = (value: unknown): string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : refuse();
const apnsToken = (value: unknown): string =>
  typeof value === 'string' && /^[0-9a-f]{32,512}$/.test(value) ? value : refuse();

/** All that is ever told about the work: no name and no text of any kind. */
function stateOf(value: unknown) {
  const { phase, done, total, since, shape } = only(
    object(value),
    'phase',
    'done',
    'total',
    'since',
    'shape',
  );
  if (phase !== 'working' && phase !== 'waiting' && phase !== 'done') return refuse();
  if (typeof shape !== 'string' || !agentShapes.includes(shape)) return refuse();
  return {
    phase,
    done: count(done, 1000),
    total: count(total, 1000),
    since: count(since, 8_640_000_000_000),
    shape,
  };
}

async function sweep(sql: Sql, now: Date) {
  const before = (ms: number) => new Date(now.getTime() - ms).toISOString();
  await sql.query(
    `delete from maxelle.activities where
     (activity <> '' and at < $1) or (activity = '' and at < $2)`,
    [before(12 * 3_600_000), before(30 * 86_400_000)],
  );
  await sql.query('delete from maxelle.activity_pushes where at < $1', [before(3_600_000)]);
}
export const sweepActivities = (sql: Sql, now = new Date()) =>
  inTransaction(sql, () => sweep(sql, now));

export async function activities(
  sql: Sql,
  user: string,
  input: unknown,
  send: SendActivities,
  now = new Date(),
  sendPushes: SendPushes = async () => [],
): Promise<object> {
  const body = object(input);
  const { step } = body;
  const time = now.toISOString();

  if (step === 'forget') {
    only(body, 'step', 'proof', 'device', 'activity', 'start');
    const device = token(body.device);
    const activity = body.activity === undefined ? undefined : activityName(body.activity);
    const start = flag(body.start);
    return inTransaction(sql, async () => {
      const name = activity ?? (start ? '' : null);
      await sql.query(
        `delete from maxelle.activities where user_id = $1 and device = $2
         and ($3::text is null or activity = $3)`,
        [user, device, name],
      );
      if (activity)
        await sql.query(
          `update maxelle.activities set started = null
           where user_id = $1 and device = $2 and started = $3`,
          [user, device, activity],
        );
      return { ok: true };
    });
  }

  const proof = token(body.proof);
  if (step === 'token' || step === 'start-token') {
    only(body, 'step', 'proof', 'device', 'activity', 'token', 'sandbox');
    const device = token(body.device);
    const address = apnsToken(body.token);
    const sandbox = flag(body.sandbox);
    const asked =
      step === 'start-token'
        ? ''
        : body.activity === undefined
          ? undefined
          : activityName(body.activity);
    return inTransaction(sql, async () => {
      await withAccount(sql, user, proof, false);
      await sweep(sql, now);
      // Without a name it is the token of the activity this phone was last started with.
      const activity =
        asked ??
        (
          await sql.query(
            `select started from maxelle.activities
             where user_id = $1 and device = $2 and activity = ''`,
            [user, device],
          )
        ).rows[0]?.started;
      if (typeof activity !== 'string') return { activity: null };
      // A token belongs to whoever signed in last.
      await sql.query(
        'delete from maxelle.activities where token = $1 and (user_id, device, activity) <> ($2, $3, $4)',
        [address, user, device, activity],
      );
      await sql.query(
        `insert into maxelle.activities (user_id, device, activity, token, sandbox, at)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (user_id, device, activity)
         do update set token = excluded.token, sandbox = excluded.sandbox, at = excluded.at`,
        [user, device, activity, address, sandbox, time],
      );
      return { activity: activity || null };
    });
  }

  if (step !== 'push') return refuse();
  only(body, 'step', 'proof', 'activity', 'event', 'state', 'begin', 'next');
  const activity = activityName(body.activity);
  const ends = body.event === 'end';
  if (!ends && body.event !== 'update') return refuse();
  const next = flag(body.next);
  const begin = flag(body.begin);
  const state = body.state === undefined ? undefined : stateOf(body.state);
  // "Next up" counts down by itself, so the only news about it is that it is over.
  if (next ? !ends || state : !ends && !state) return refuse();

  // Decided under the account's lock, sent after it is let go.
  const decided = await inTransaction(sql, async () => {
    await withAccount(sql, user, proof, false);
    await sweep(sql, now);
    const rows = (
      await sql.query(
        `select device, token, sandbox, pushed from maxelle.activities
         where user_id = $1 and activity = $2`,
        [user, activity],
      )
    ).rows;
    const soon = (pushed: unknown) =>
      !ends &&
      !!pushed &&
      now.getTime() - new Date(pushed as string).getTime() < activityLimits.apartMs;
    const ready = rows.filter((row) => !soon(row.pushed));
    const starting =
      !ends && begin
        ? (
            await sql.query(
              `select device, token, sandbox from maxelle.activities
               where user_id = $1 and activity = '' and started is distinct from $2
               and device <> all($3::text[])`,
              [user, activity, rows.map((row) => row.device)],
            )
          ).rows
        : [];
    const held = rows.length - ready.length;
    const wait = held ? { wait: activityLimits.apartMs } : {};
    // Started here while the app slept, so Apple's token for it never reached us. The app has to
    // take it off the lock screen itself.
    const unreachable = ends
      ? (
          await sql.query(
            `update maxelle.activities a set started = null from maxelle.devices d
             where a.user_id = $1 and a.activity = '' and a.started = $2
             and a.device <> all($3::text[]) and d.user_id = a.user_id and d.id = a.device
             and d.push->>'quiet' = 'true' returning d.push->>'token' as token`,
            [user, activity, rows.map((row) => row.device)],
          )
        ).rows.map((row) => String(row.token))
      : [];
    if (!ready.length && !starting.length) return { messages: [], wait, unreachable };

    const sent = (
      await sql.query(
        'select count(*) as count from maxelle.activity_pushes where user_id = $1 and at > $2',
        [user, new Date(now.getTime() - 3_600_000).toISOString()],
      )
    ).rows[0]!.count;
    // An end always goes out, and it removes its tokens, so it cannot be repeated.
    if (!ends && Number(sent) >= activityLimits.hour)
      throw new ServiceError(429, 'Too many updates. Try again later.');
    await sql.query('insert into maxelle.activity_pushes (user_id, at) values ($1, $2)', [
      user,
      time,
    ]);

    const seconds = Math.floor(now.getTime() / 1000);
    const content = {
      name: next ? 'Next' : 'Work',
      props: JSON.stringify(state ?? {}),
    };
    const update = {
      aps: {
        timestamp: seconds,
        event: ends ? 'end' : 'update',
        'content-state': content,
        ...(ends
          ? { 'dismissal-date': state ? seconds + activityLimits.doneStaysS : seconds - 1 }
          : { 'stale-date': seconds + activityLimits.staleS }),
      },
    };
    const priority = state && (state.phase !== 'working' || ends) ? 10 : 5;
    const messages: ApnsMessage[] = ready.map((row) => ({
      token: String(row.token),
      sandbox: row.sandbox === true,
      priority,
      payload: update,
    }));
    for (const row of starting)
      messages.push({
        token: String(row.token),
        sandbox: row.sandbox === true,
        priority: 10,
        payload: {
          aps: {
            timestamp: seconds,
            event: 'start',
            'attributes-type': 'LiveActivityAttributes',
            attributes: {},
            'content-state': {
              name: 'Work',
              // The same for everyone: a phone has no other way to get these.
              props: JSON.stringify({
                ...state,
                who: '',
                doing: '',
                art: '',
                url: 'maxelle:///waiting',
              }),
            },
            'stale-date': seconds + activityLimits.staleS,
            'input-push-token': 1,
            alert: {
              title: 'Maxelle',
              body: state?.total ? 'Your team is working.' : 'Working on it.',
            },
          },
        },
      });

    for (const row of starting)
      await sql.query(
        `update maxelle.activities set started = $3
         where user_id = $1 and device = $2 and activity = ''`,
        [user, row.device, activity],
      );
    for (const row of ready)
      await sql.query(
        `update maxelle.activities set pushed = $4
         where user_id = $1 and device = $2 and activity = $3`,
        [user, row.device, activity, time],
      );
    if (ends) {
      await sql.query('delete from maxelle.activities where user_id = $1 and activity = $2', [
        user,
        activity,
      ]);
      await sql.query(
        'update maxelle.activities set started = null where user_id = $1 and started = $2',
        [user, activity],
      );
    }
    return { messages, wait, unreachable };
  });
  const { messages, wait, unreachable } = decided;
  if (unreachable.length) {
    const gone = await sendPushes(unreachable.map((to) => quietPush(to, true))).catch(() => []);
    if (gone.length)
      await sql.query("delete from maxelle.devices where push->>'token' = any($1::text[])", [gone]);
  }
  if (messages.length) {
    const gone = await send(messages);
    if (gone.length)
      await sql.query('delete from maxelle.activities where token = any($1::text[])', [gone]);
  }
  return { sent: messages.length, ...wait };
}
