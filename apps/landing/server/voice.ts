import {
  blockMinutes,
  liveModel,
  lockedFields,
  lockedSetup,
} from '../../../packages/sync/voice.ts';
import { callsOpen, includedMinutes, type Plan } from '../../../packages/sync/plan.ts';
import { ServiceError, type Sql } from '../../../packages/sync/service.ts';
import {
  balance,
  growCall,
  openCall,
  release,
  reserveMinutes,
  settle,
  type Limits,
  type Refusal,
} from './ledger.ts';

export interface VoiceParts {
  /** The key of our account at Google. It leaves this service only as short-lived tokens. */
  key: string | undefined;
  database: <T>(work: (sql: Sql) => Promise<T>) => Promise<T>;
  plan: (user: string) => Promise<Plan | undefined>;
  limits: Limits;
  calls?: boolean;
  request?: typeof fetch;
  now?: () => number;
}

/** Per person: one call at a time. The day's figures are minutes a token could be used for. */
export const voiceLimits = (env: Record<string, string | undefined> = process.env): Limits => ({
  atOnce: 1,
  perMinute: 6,
  dayEach: Number(env.VOICE_DAILY_MINUTES) || 300,
  dayAll: Number(env.VOICE_DAILY_MINUTES_ALL) || 3000,
});

const graceMs = 60_000;
const refusals: Record<Refusal, [number, string]> = {
  balance: [402, 'Your minutes of Maxelle voice are used up.'],
  'at-once': [409, 'A call with Maxelle voice is already going on.'],
  rate: [429, 'Too many calls in a short time. Try again in a minute.'],
  'day-each': [429, 'That was a lot of calls for one day. Maxelle voice is back tomorrow.'],
  'day-all': [503, 'Maxelle voice is busy today. Try again later.'],
};
const refused = (reason: Refusal) => new ServiceError(...refusals[reason]);

export async function liveToken(
  parts: Pick<VoiceParts, 'key' | 'request'>,
  ends: number,
  now: number,
): Promise<string> {
  const answer = await (parts.request ?? fetch)(
    'https://generativelanguage.googleapis.com/v1beta/auth_tokens',
    {
      method: 'POST',
      headers: { 'x-goog-api-key': parts.key!, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        uses: 1,
        // Google stops the session here, whatever the app does.
        expireTime: new Date(ends).toISOString(),
        newSessionExpireTime: new Date(Math.min(ends, now + 60_000)).toISOString(),
        bidiGenerateContentSetup: lockedSetup(),
        fieldMask: lockedFields,
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    },
  ).catch(() => undefined);
  const body = answer?.ok ? ((await answer.json()) as { name?: unknown }) : undefined;
  if (typeof body?.name !== 'string') {
    console.error('Google gave no voice token.', answer?.status ?? 'No answer.');
    throw new ServiceError(502, 'Maxelle voice could not be reached.');
  }
  return body.name;
}

/** `start` a call, ask for one more `token` of it, or `end` it. */
export async function voice(parts: VoiceParts, user: string, input: unknown) {
  const { do: step, id } = (typeof input === 'object' && input !== null ? input : {}) as {
    do?: unknown;
    id?: unknown;
  };
  const named = typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id) ? id : '';
  if (step !== 'start' && !((step === 'token' || step === 'end') && named))
    throw new ServiceError(400, 'This request is not valid.');
  const now = (parts.now ?? Date.now)();
  const left = (held: number) =>
    parts.database(async (sql) => Math.max(0, (await balance(sql, 'minutes', user, now)) - held));

  if (step === 'end') {
    const charged = await parts.database(async (sql) => {
      const call = await openCall(sql, user, named, now);
      if (!call) return 0;
      // The service knows when it started and that it ends now. A token that was handed out stays
      // good at Google, so a fifth of what the tokens allow is the least that is charged.
      const took = Math.max(
        1,
        Math.ceil((now - call.started) / 60_000),
        Math.ceil(call.exposed / blockMinutes),
      );
      return settle(sql, named, { amount: took, cost: call.exposed }, now);
    });
    return { charged, left: await left(0) };
  }

  if (!(parts.calls ?? callsOpen) || !parts.key)
    throw new ServiceError(403, 'Maxelle voice is not open yet.');
  const plan = await parts.plan(user);
  if (!plan) throw new ServiceError(503, 'Your plan could not be checked. Try again soon.');
  if (!includedMinutes[plan])
    throw new ServiceError(402, 'Maxelle voice comes with Premium and Ultimate.');

  let call = named;
  if (step === 'start') {
    const held = await parts.database((sql) =>
      reserveMinutes(sql, {
        user,
        plan,
        minutes: blockMinutes,
        now,
        ms: blockMinutes * 60_000 + graceMs,
        limits: parts.limits,
      }),
    );
    if ('refused' in held) throw refused(held.refused);
    call = held.id;
  }
  const grown = await parts.database(async (sql) => {
    const open = await openCall(sql, user, call, now);
    if (!open) return { refused: 'balance' as const };
    const soon = open.started + open.held * 60_000 - now < 90_000;
    return growCall(sql, {
      user,
      id: call,
      more: step === 'token' && soon ? blockMinutes : 0,
      now,
      graceMs,
      limits: parts.limits,
    });
  });
  try {
    if ('refused' in grown) throw refused(grown.refused);
    const token = await liveToken(parts, grown.ends, now);
    return {
      id: call,
      token,
      model: liveModel,
      ms: grown.ends - now,
      left: await left(grown.held),
    };
  } catch (error) {
    if (step === 'start') await parts.database((sql) => release(sql, call, now));
    throw error;
  }
}
