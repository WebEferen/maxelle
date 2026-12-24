import {
  liveModel,
  lockedFields,
  lockedSetup,
  renewSeconds,
  tokenSeconds,
  voiceSays,
  voiceSlack,
} from '../../../packages/sync/voice.ts';
import { callsOpen, includedMinutes, type Plan } from '../../../packages/sync/plan.ts';
import { ServiceError, type Sql } from '../../../packages/sync/service.ts';
import {
  allowToken,
  balance,
  openCall,
  release,
  reserveMinutes,
  settle,
  slackLeft,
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

/** Per person: one call at a time. The day's figures are minutes that tokens could be used for. */
export const voiceLimits = (env: Record<string, string | undefined> = process.env): Limits => ({
  atOnce: 1,
  perMinute: 6,
  dayEach: Number(env.VOICE_DAILY_MINUTES) || 300,
  dayAll: Number(env.VOICE_DAILY_MINUTES_ALL) || 3000,
});

const refusals: Record<Refusal, [number, string]> = {
  balance: [402, voiceSays.used],
  'at-once': [409, voiceSays.other],
  rate: [429, voiceSays.rate],
  'day-each': [429, voiceSays.dayEach],
  'day-all': [503, voiceSays.busy],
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
    throw new ServiceError(502, voiceSays.offline);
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
      // The service knows when the call started and until when its tokens work. What they allowed
      // beyond that time is charged too, except for the slack.
      const free = await slackLeft(sql, user, voiceSlack, now);
      const took = Math.max(
        1,
        Math.ceil((Math.min(now, call.ends) - call.started) / 60_000),
        Math.ceil((call.allowed - free) / 60),
      );
      return settle(sql, named, { amount: took, cost: call.allowed }, now);
    });
    return { charged, left: await left(0) };
  }

  if (!(parts.calls ?? callsOpen) || !parts.key) throw new ServiceError(403, voiceSays.closed);
  const plan = await parts.plan(user);
  if (!plan) throw new ServiceError(503, voiceSays.unknownPlan);
  if (!includedMinutes[plan]) throw new ServiceError(402, voiceSays.plan);

  let call = named;
  if (step === 'start') {
    const held = await parts.database((sql) =>
      reserveMinutes(sql, {
        user,
        plan,
        minutes: Math.ceil(tokenSeconds / 60),
        now,
        ms: (tokenSeconds + 60) * 1000,
        // The day's ceilings are in what tokens allow, and are checked with the token.
        limits: { ...parts.limits, dayEach: 1e9, dayAll: 1e9 },
      }),
    );
    if ('refused' in held) throw refused(held.refused);
    call = held.id;
  }
  try {
    const grant = await parts.database((sql) =>
      allowToken(sql, {
        user,
        id: call,
        now,
        seconds: tokenSeconds,
        renewSeconds,
        slack: voiceSlack,
        limits: parts.limits,
      }),
    );
    if ('refused' in grant) throw refused(grant.refused);
    const token = await liveToken(parts, grant.until, now);
    return {
      id: call,
      token,
      model: liveModel,
      ms: grant.until - now,
      left: await left(grant.held),
    };
  } catch (error) {
    if (step === 'start') await parts.database((sql) => release(sql, call, now));
    throw error;
  }
}
