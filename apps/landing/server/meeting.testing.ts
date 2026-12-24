/** A meeting provider that behaves like Recall.ai as far as the service uses it. */
import { createHmac, randomUUID } from 'node:crypto';
import { recall, recallBase } from './recall.ts';

export const hookSecret = 'whsec_' + Buffer.from('a secret only for tests').toString('base64');

export interface FakeBot {
  id: string;
  order: Record<string, unknown>;
  changes: { code: string; created_at: string }[];
  left: boolean;
  forgotten: boolean;
}

export function fakeProvider(now: () => number) {
  const bots = new Map<string, FakeBot>();
  const state = { status: 200 };
  const change = (bot: FakeBot, code: string) =>
    bot.changes.push({ code, created_at: new Date(now()).toISOString() });

  const request = (async (url: string, init: RequestInit) => {
    if (state.status !== 200) return Response.json({}, { status: state.status });
    const [id = '', action] = url.slice(recallBase.length).split('/');
    if (!id) {
      const bot: FakeBot = {
        id: randomUUID(),
        order: JSON.parse(String(init.body)) as Record<string, unknown>,
        changes: [],
        left: false,
        forgotten: false,
      };
      bots.set(bot.id, bot);
      change(bot, 'joining_call');
      return Response.json({ id: bot.id });
    }
    const bot = bots.get(id);
    if (!bot) return Response.json({}, { status: 404 });
    if (action === 'leave_call' && !bot.left) {
      bot.left = true;
      change(bot, 'call_ended');
      change(bot, 'done');
    }
    if (action === 'delete_media') bot.forgotten = true;
    return Response.json({ id: bot.id, status_changes: bot.changes });
  }) as typeof fetch;

  /** The signed request the provider would make. */
  function signed(body: string, at = now(), id: string = randomUUID()): Headers {
    const time = String(Math.floor(at / 1000));
    const mac = createHmac('sha256', Buffer.from(hookSecret.slice(6), 'base64'))
      .update(`${id}.${time}.${body}`)
      .digest('base64');
    return new Headers({
      'webhook-id': id,
      'webhook-timestamp': time,
      'webhook-signature': `v1,${mac}`,
    });
  }

  const event = (bot: FakeBot, name: string, data: object) =>
    JSON.stringify({ event: name, data: { data, bot: { id: bot.id, metadata: {} } } });

  return {
    bots,
    state,
    recall: recall('a-key', request),
    signed,
    /** The bot of the newest order. */
    last: (): FakeBot => [...bots.values()].at(-1)!,
    enter(bot: FakeBot, code: string) {
      change(bot, code);
    },
    said: (bot: FakeBot, speaker: string, text: string, at = 1) =>
      event(bot, 'transcript.data', {
        words: text.split(' ').map((word, index) => ({
          text: word,
          start_timestamp: { relative: at + index * 0.3 },
          end_timestamp: { relative: at + index * 0.3 + 0.2 },
        })),
        participant: { id: speaker.length, name: speaker },
      }),
    came: (bot: FakeBot, id: number, name: string, how: 'join' | 'leave' = 'join') =>
      event(bot, 'participant_events.' + how, { participant: { id, name } }),
  };
}
