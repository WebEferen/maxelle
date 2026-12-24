import type { JsonObject } from '../integrations/contracts.js';
import { ApiError } from '../integrations/server.js';
import { geminiLive, type VoiceEvent, type VoiceSession } from '../sync/voice.js';

/** Ask for the next block this long before the token runs out. */
const renewMs = 45_000;

interface Granted {
  id: string;
  token: string;
  ms: number;
  left: number;
}

export interface LiveCallParts {
  /** The service of our account, which holds the minutes and gives the tokens. */
  service(body: object): Promise<unknown>;
  session?: (emit: (event: VoiceEvent) => void) => VoiceSession;
  now?: () => number;
  /** A call the window stopped asking about is ended after this long. */
  idleMs?: number;
}

const word = (value: unknown, most: number): string => {
  if (typeof value !== 'string' || !value || value.length > most)
    throw new ApiError(400, 'This request is not valid.');
  return value;
};

/** The cloud voice of a call, held here so that the window never sees a token. */
export function createLiveCalls({
  service,
  session = geminiLive,
  now = Date.now,
  idleMs = 15_000,
}: LiveCallParts) {
  let call:
    | {
        id: string;
        voice: VoiceSession;
        events: VoiceEvent[];
        ends: number;
        left: number;
        /** No further block is to be had. */
        last: boolean;
        seen: number;
        watch: ReturnType<typeof setInterval>;
      }
    | undefined;

  async function close(): Promise<{ left?: number }> {
    const mine = call;
    if (!mine) return {};
    call = undefined;
    clearInterval(mine.watch);
    mine.voice.end();
    // Without an answer the service charges what it held.
    const answer = await service({ do: 'end', id: mine.id }).catch(() => undefined);
    return answer ? { left: (answer as { left: number }).left } : {};
  }

  async function connect(
    granted: Granted,
    body: JsonObject,
    events: VoiceEvent[],
  ): Promise<VoiceSession> {
    const voice: VoiceSession = session((event) => {
      // What an earlier session still says is dropped.
      if (call && call.voice !== voice) return;
      events.push(event);
    });
    await voice.start(granted.token, {
      instruction: word(body.instruction, 60_000),
      voice: word(body.voice, 40),
    });
    return voice;
  }

  const own = (body: JsonObject) => {
    if (!call || body.id !== call.id) throw new ApiError(409, 'This call has ended.');
    call.seen = now();
    return call;
  };
  const state = (mine: NonNullable<typeof call>) => ({
    ms: Math.max(0, mine.ends - now()),
    left: mine.left,
  });

  const steps: Record<string, (body: JsonObject) => Promise<unknown>> = {
    async open(body) {
      word(body.instruction, 60_000);
      word(body.voice, 40);
      await close();
      const granted = (await service({ do: 'start' })) as Granted;
      const events: VoiceEvent[] = [];
      let voice: VoiceSession;
      try {
        voice = await connect(granted, body, events);
      } catch {
        await service({ do: 'end', id: granted.id }).catch(() => {});
        throw new ApiError(502, 'Maxelle voice could not be reached.');
      }
      const watch = setInterval(() => {
        if (call && now() - call.seen > idleMs) void close();
      }, 2000);
      watch.unref();
      call = {
        id: granted.id,
        voice,
        events,
        ends: now() + granted.ms,
        left: granted.left,
        last: false,
        seen: now(),
        watch,
      };
      return { id: granted.id, ...state(call) };
    },
    async step(body) {
      const mine = own(body);
      if (typeof body.audio === 'string' && body.audio) mine.voice.audio(word(body.audio, 100_000));
      if (body.say !== undefined) mine.voice.say(word(body.say, 4000));
      const answer = body.answer as JsonObject | undefined;
      if (answer)
        mine.voice.answer(word(answer.id, 200), word(answer.name, 64), word(answer.result, 8000));
      const events = mine.events.splice(0);
      const lost = events.some((event) => event.type === 'lost');
      const over = mine.ends <= now();
      const at = state(mine);
      if (!lost && !over) return { events, ...at, renew: !mine.last && at.ms < renewMs };
      const closed = await close();
      return { events, ...at, ...closed, ended: over ? 'minutes' : 'lost' };
    },
    /** A new connection: the next block of minutes, or another agent and its voice. */
    async switch(body) {
      const mine = own(body);
      word(body.instruction, 60_000);
      const granted = (await service({ do: 'token', id: mine.id })) as Granted;
      const events: VoiceEvent[] = [];
      const next = await connect(granted, body, events).catch(() => {
        throw new ApiError(502, 'Maxelle voice could not be reached.');
      });
      if (call !== mine) {
        next.end();
        throw new ApiError(409, 'This call has ended.');
      }
      mine.voice.end();
      mine.voice = next;
      // The new session writes into its own list from here on.
      mine.events = events;
      mine.ends = now() + granted.ms;
      mine.left = granted.left;
      mine.last = granted.ms < renewMs * 2;
      if (body.say !== undefined) next.say(word(body.say, 4000));
      return state(mine);
    },
    async close(body) {
      return body.id === call?.id ? close() : {};
    },
  };

  return {
    act(body: JsonObject): Promise<unknown> {
      const step = String(body.do);
      if (!Object.hasOwn(steps, step)) throw new ApiError(404, 'Unknown local endpoint.');
      return steps[step]!(body);
    },
    close,
  };
}
