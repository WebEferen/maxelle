/**
 * Recall.ai in Frankfurt, which runs the bot. Zero data retention: it keeps no audio, video or
 * transcript, and hands each sentence to our webhook as it is said.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { botSays, meetingBot, platformOf } from '../../../packages/sync/meeting.ts';
import { ServiceError } from '../../../packages/sync/service.ts';

export const recallBase = 'https://eu-central-1.recall.ai/api/v1/bot/';

export interface BotOrder {
  link: string;
  name: string;
  message: string;
  language: string;
  /** Seconds it may write before the provider takes it out, whatever happens to us. */
  seconds: number;
  hook: string;
}
export interface BotChange {
  code: string;
  at: number;
}
export interface Recall {
  create(order: BotOrder): Promise<string>;
  read(id: string): Promise<BotChange[]>;
  leave(id: string): Promise<void>;
  forget(id: string): Promise<void>;
}

export function botRequest({ link, name, message, language, seconds, hook }: BotOrder) {
  const captions = platformOf(link) === 'meet' ? { language_code: language.slice(0, 2) } : {};
  return {
    meeting_url: link,
    bot_name: name.slice(0, 100),
    chat: { on_bot_join: { send_to: 'everyone', message } },
    recording_config: {
      // Null is zero data retention. Leaving it out would keep everything for good.
      retention: null,
      video_mixed_layout: 'audio_only',
      transcript: { provider: { meeting_captions: captions } },
      realtime_endpoints: [
        {
          type: 'webhook',
          url: hook,
          events: ['transcript.data', 'participant_events.join', 'participant_events.leave'],
        },
      ],
    },
    automatic_leave: {
      waiting_room_timeout: meetingBot.lobby,
      noone_joined_timeout: meetingBot.lobby,
      everyone_left_timeout: { timeout: meetingBot.alone },
      silence_detection: { timeout: 900, activate_after: 300 },
      in_call_recording_timeout: seconds,
      in_call_not_recording_timeout: meetingBot.lobby,
    },
  };
}

export function recall(key: string, request: typeof fetch = fetch): Recall {
  const call = async (method: string, path: string, body?: object): Promise<unknown> => {
    const answer = await request(recallBase + path, {
      method,
      headers: { Authorization: 'Token ' + key, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined);
    if (!answer?.ok) {
      console.error('The meeting provider refused.', answer?.status ?? 'No answer.');
      // 507 is their word for no bot being free.
      throw answer?.status === 507
        ? new ServiceError(503, botSays.full)
        : new ServiceError(502, botSays.unreachable);
    }
    return answer.json().catch(() => ({}));
  };
  const at = (id: string) => encodeURIComponent(id) + '/';
  return {
    async create(order) {
      const made = (await call('POST', '', botRequest(order))) as { id?: unknown };
      if (typeof made.id !== 'string') throw new ServiceError(502, botSays.unreachable);
      return made.id;
    },
    async read(id) {
      const bot = (await call('GET', at(id))) as {
        status_changes?: { code?: unknown; created_at?: unknown }[];
      };
      return (bot.status_changes ?? []).flatMap(({ code, created_at }) => {
        const when = Date.parse(String(created_at));
        return typeof code === 'string' && !Number.isNaN(when) ? [{ code, at: when }] : [];
      });
    },
    async leave(id) {
      await call('POST', at(id) + 'leave_call/', {});
    },
    async forget(id) {
      await call('POST', at(id) + 'delete_media/', {});
    },
  };
}

/** How old or early an event may be. */
const skewSeconds = 300;

/** The id of an event that is really from our workspace at Recall, or nothing. */
export function signedEvent(
  secret: string,
  headers: Headers,
  body: string,
  now: number,
): string | undefined {
  const header = (name: string) =>
    headers.get('webhook-' + name) ?? headers.get('svix-' + name) ?? '';
  const [id, time, signature] = [header('id'), header('timestamp'), header('signature')];
  if (!secret.startsWith('whsec_') || !id || id.length > 200 || !/^\d{1,12}$/.test(time)) return;
  if (Math.abs(now / 1000 - Number(time)) > skewSeconds) return;
  const expected = createHmac('sha256', Buffer.from(secret.slice(6), 'base64'))
    .update(`${id}.${time}.${body}`)
    .digest();
  const matches = signature.split(' ').some((entry) => {
    const [version, value = ''] = entry.split(',');
    const given = Buffer.from(value, 'base64');
    return version === 'v1' && given.length === expected.length && timingSafeEqual(given, expected);
  });
  return matches ? id : undefined;
}
