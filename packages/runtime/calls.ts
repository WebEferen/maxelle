import type { JsonObject } from '../integrations/contracts.js';
import { ApiError } from '../integrations/server.js';
import {
  geminiLive,
  renewSeconds,
  voiceSays,
  type VoiceEvent,
  type VoiceSession,
} from '../sync/voice.js';

/** Ask for the next token this long before the running one ends, when the service gives more time. */
const renewMs = (renewSeconds - 1) * 1000;
/** With no quiet moment the next connection takes over this long before the running one ends. */
const forceMs = 2000;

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
  /** The next connection of a call, opened while the running one still serves. */
  interface Next {
    voice?: VoiceSession;
    events: VoiceEvent[];
    ends: number;
    left: number;
    say?: string;
    /** Asked for more time, not only for another voice. */
    late: boolean;
    /** Sound heard while no connection could take it. */
    buffer: string[];
    failed?: string;
  }
  let call:
    | {
        id: string;
        voice: VoiceSession;
        events: VoiceEvent[];
        ends: number;
        left: number;
        /** No further time is to be had. */
        last: boolean;
        seen: number;
        watch: ReturnType<typeof setInterval>;
        next?: Next | undefined;
      }
    | undefined;

  async function close(): Promise<{ left?: number }> {
    const mine = call;
    if (!mine) return {};
    call = undefined;
    clearInterval(mine.watch);
    mine.voice.end();
    mine.next?.voice?.end();
    // Without an answer the service charges what it held.
    const answer = await service({ do: 'end', id: mine.id }).catch(() => undefined);
    return answer ? { left: (answer as { left: number }).left } : {};
  }

  async function connect(
    granted: Granted,
    body: JsonObject,
    events: VoiceEvent[],
  ): Promise<VoiceSession> {
    const voice = session((event) => void events.push(event));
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

  function take(mine: NonNullable<typeof call>, next: Next & { voice: VoiceSession }): void {
    mine.voice.end();
    mine.voice = next.voice;
    mine.events = next.events;
    mine.last = next.late && next.ends <= mine.ends + 1000;
    mine.ends = next.ends;
    mine.left = next.left;
    mine.next = undefined;
    next.buffer.forEach((chunk) => mine.voice.audio(chunk));
    if (next.say) mine.voice.say(next.say);
  }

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
        throw new ApiError(502, voiceSays.offline);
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
      const audio = typeof body.audio === 'string' && body.audio ? word(body.audio, 100_000) : '';
      if (audio && mine.next && mine.ends <= now()) {
        if (mine.next.buffer.length < 100) mine.next.buffer.push(audio);
      } else if (audio) mine.voice.audio(audio);
      if (body.pause === true) mine.voice.pause();
      if (body.say !== undefined) mine.voice.say(word(body.say, 4000));
      const answer = body.answer as JsonObject | undefined;
      if (answer)
        mine.voice.answer(word(answer.id, 200), word(answer.name, 64), word(answer.result, 8000));
      const events = mine.events.splice(0);
      const lost = events.some((event) => event.type === 'lost');
      let swapped = false;
      let failed: string | undefined;
      const next = mine.next;
      if (next?.failed) {
        failed = next.failed;
        if (next.late) mine.last = true;
        mine.next = undefined;
      } else if (next?.voice && (body.swap === true || lost || mine.ends - now() < forceMs)) {
        take(mine, { ...next, voice: next.voice });
        swapped = true;
      }
      const at = { ...state(mine), ...(swapped ? { swapped } : {}), ...(failed ? { failed } : {}) };
      const over = !mine.next && mine.ends <= now();
      // A connection that Google closed is no news while the next one is on its way.
      if (!over && (!lost || swapped || mine.next))
        return { events, ...at, renew: !mine.last && !mine.next && at.ms < renewMs };
      const closed = await close();
      return { events, ...at, ...closed, ended: over ? 'minutes' : 'lost' };
    },
    /** Opens the next connection: more time, or another agent and its voice. */
    async prepare(body) {
      const mine = own(body);
      word(body.instruction, 60_000);
      word(body.voice, 40);
      // A newer wish replaces the one on its way, as when another agent is addressed.
      mine.next?.voice?.end();
      const next: Next = {
        events: [],
        buffer: [],
        ends: 0,
        left: 0,
        late: mine.ends - now() < renewMs,
        ...(body.say === undefined ? {} : { say: word(body.say, 4000) }),
      };
      mine.next = next;
      void (async () => {
        const granted = (await service({ do: 'token', id: mine.id })) as Granted;
        const ends = now() + granted.ms;
        const voice = await connect(granted, body, next.events).catch(() => {
          throw new ApiError(502, voiceSays.offline);
        });
        if (call !== mine || mine.next !== next) return voice.end();
        next.ends = ends;
        next.left = granted.left;
        next.voice = voice;
      })().catch((error: unknown) => {
        next.failed = error instanceof ApiError ? error.message : voiceSays.offline;
      });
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
