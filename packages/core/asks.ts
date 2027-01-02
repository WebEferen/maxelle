import { cloudService } from './services.js';
import type { Device, Message, MessageAsk, Workspace } from './types.js';

/** After this long the question is stale, and an answer out of nowhere would only surprise. */
const fresh = 12 * 60 * 60_000;

const asked = (message: Message) => message.role === 'user' && !!message.ask;

function edit(
  state: Workspace,
  change: (message: Message, roomId: string) => Message | undefined,
): Workspace {
  let touched = false;
  const rooms = state.rooms.map((room) => {
    if (!room.messages.some(asked)) return room;
    let here = false;
    const messages = room.messages.map((message) => {
      const next = asked(message) ? change(message, room.id) : undefined;
      if (!next) return message;
      here = touched = true;
      return next;
    });
    return here ? { ...room, messages } : room;
  });
  return touched ? { ...state, rooms } : state;
}

const without = ({ ask: _, ...message }: Message): Message => message;

/** Leaves the last thing the person said for a computer to answer. */
export function askComputer(
  state: Workspace,
  roomId: string,
  agentIds: readonly string[],
  now = new Date(),
  document = '',
  only: Pick<MessageAsk, 'computer' | 'service' | 'go'> = {},
): Workspace {
  return {
    ...state,
    rooms: state.rooms.map((room) => {
      const last = room.messages.at(-1);
      if (room.id !== roomId || last?.role !== 'user') return room;
      const ask: MessageAsk = {
        state: 'waiting',
        agentIds: agentIds.filter((id) => room.agentIds.includes(id)),
        at: now.toISOString(),
        ...(document ? { document } : {}),
        ...only,
      };
      if (!ask.agentIds.length) return room;
      return { ...room, messages: [...room.messages.slice(0, -1), { ...last, ask }] };
    }),
  };
}

/** Whether this computer can answer it, for example because it holds the document. */
type Holds = (ask: MessageAsk, roomId: string) => boolean;
const takes = (ask: MessageAsk, roomId: string, holds: Holds, now: Date) =>
  ask.state === 'waiting' && now.getTime() - Date.parse(ask.at) <= fresh && holds(ask, roomId);

/** Takes what waits. Another computer may do the same, so it counts only after a sync. */
export function claimAsks(
  state: Workspace,
  device: Device,
  now = new Date(),
  holds: Holds = () => true,
): Workspace {
  return edit(state, (message, roomId) => {
    const ask = message.ask!;
    if (!takes(ask, roomId, holds, now)) return undefined;
    return { ...message, ask: { ...ask, state: 'working', by: device, at: now.toISOString() } };
  });
}

/** A computer of the person that is awake goes first. */
const cloudWaits = 20_000;
const cloudModels = ['maxelle', 'openai', 'gemini'];
/**
 * What Maxelle in the cloud may answer. A model on a computer was chosen so that nothing leaves
 * it, and sign-ins of other apps stay where they were made.
 */
/** Agents without a model of their own use the one the cloud works with. */
export const cloudCan = (state: Workspace, agentIds: readonly string[]): boolean =>
  agentIds.every((id) => {
    const own = state.agents.find((agent) => agent.id === id)?.model;
    return !own || cloudModels.includes(own.provider);
  });
export const cloudAnswers =
  (state: Workspace, now = new Date(), waits = cloudWaits): Holds =>
  ({ agentIds, document, at, computer, service }) =>
    !computer &&
    (!service || cloudService(state, service)) &&
    now.getTime() - Date.parse(at) >= waits &&
    cloudCan(state, agentIds) &&
    (!document || !!state.documents?.some((entry) => entry.id === document));

export interface Asked {
  roomId: string;
  messageId: string;
  agentIds: string[];
  document?: string;
}
export function claimedAsks(state: Workspace, device: string): Asked[] {
  return state.rooms.flatMap((room) =>
    room.messages.flatMap(({ id, ask }) =>
      ask?.state === 'working' && ask.by?.id === device
        ? [
            {
              roomId: room.id,
              messageId: id,
              agentIds: ask.agentIds,
              ...(ask.document ? { document: ask.document } : {}),
            },
          ]
        : [],
    ),
  );
}
export const asksWait = (state: Workspace, now = new Date(), holds: Holds = () => true): boolean =>
  state.rooms.some((room) =>
    room.messages.some(({ ask }) => ask && takes(ask, room.id, holds, now)),
  );

/** The answer is there, or `error` says why it is not. */
export function endAsk(state: Workspace, messageId: string, error = ''): Workspace {
  return edit(state, (message) => {
    if (message.id !== messageId) return undefined;
    if (!error) return without(message);
    return { ...message, ask: { ...message.ask!, state: 'failed', error: error.slice(0, 300) } };
  });
}

/** Work that was running when Maxelle closed. It may be half done, so it is never repeated. */
export function interruptAsks(state: Workspace, device: string): Workspace {
  return edit(state, (message) =>
    message.ask!.state === 'working' && message.ask!.by?.id === device
      ? {
          ...message,
          ask: { ...message.ask!, state: 'failed', error: 'Maxelle was closed on the computer.' },
        }
      : undefined,
  );
}
