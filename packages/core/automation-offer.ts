import { removeAutomation, saveAutomation } from './automations.js';
import { newId } from './index.js';
import type { Automation, Workspace } from './types.js';

/** A schedule an agent sets up because the person asked for it in a conversation. */
export type AutomationOffer = Pick<Automation, 'title' | 'instruction' | 'days' | 'time'> & {
  web: boolean;
  browser?: boolean;
};
/** Kept on the agent's message, like the plan. */
export interface MessageAutomation {
  state: 'added' | 'proposed' | 'undone';
  offer: AutomationOffer;
  /** The automation this message made. Empty until then. */
  id: string;
}

const fence = /```maxelle-automation[^\n]*\n([\s\S]*?)(?:```|$)/g;

export const automationInstruction = [
  'You can set up automations in this app: an instruction you get on chosen days at a set time while Maxelle is open. The result waits in its own conversation. When the last user message asks for something to happen regularly, set it up here instead of suggesting scripts or other apps. Confirm it in one short sentence and end the reply with exactly one block like this:',
  '```maxelle-automation',
  '{"title":"Morning news","instruction":"Open news.ycombinator.com and list the ten top stories with links and one sentence about each.","days":[0,1,2,3,4,5,6],"time":"09:00","web":true}',
  '```',
  'In "days" 0 is Sunday. "time" is local, 24 hours. "instruction" is everything you will know at that moment, so name the sources, the amount and the form of the result, in the language of the user. Set "web" to true when it needs anything from the internet: it is then searched for, and a browser opens only if that fails. Add "browser":true only when the user asks for the browser or something has to be done on a website. Ask instead of guessing when the time is unclear, and leave the block out. A single reminder is a task, not an automation. Do not also add the repeated runs as tasks or events. You cannot change or delete existing automations: the user does that in Automations.',
].join('\n');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Model output and saved workspaces both pass through here. */
export function decodeAutomationOffer(value: unknown): AutomationOffer | undefined {
  if (!isRecord(value) || !Array.isArray(value.days)) return undefined;
  const text = (key: string, most: number) =>
    typeof value[key] === 'string' ? value[key].trim().slice(0, most) : '';
  const title = text('title', 80).replace(/\s+/g, ' ');
  const instruction = text('instruction', 4000);
  const time = text('time', 5);
  const given: unknown[] = value.days;
  const days = [...new Set(given.filter((day) => typeof day === 'number'))].sort();
  if (!title || !instruction || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) return undefined;
  if (!days.length || days.some((day) => !Number.isInteger(day) || day < 0 || day > 6))
    return undefined;
  return {
    title,
    instruction,
    days,
    time,
    web: value.web === true || value.browser === true,
    ...(value.browser === true ? { browser: true } : {}),
  };
}

/** Takes the block out of a reply. `invalid` means the agent tried, but nothing usable came out. */
export function extractAutomation(reply: string): {
  text: string;
  offer?: AutomationOffer;
  invalid: boolean;
} {
  const block = [...reply.matchAll(fence)].at(-1)?.[1];
  if (block === undefined) return { text: reply, invalid: false };
  const text = reply.replace(fence, '').trim();
  try {
    const offer = decodeAutomationOffer(JSON.parse(block));
    if (offer) return { text, offer, invalid: false };
  } catch {
    /* Reported as invalid below. */
  }
  return { text, invalid: true };
}

function setOffer(
  state: Workspace,
  roomId: string,
  messageId: string,
  automation: MessageAutomation,
): Workspace {
  return {
    ...state,
    rooms: state.rooms.map((room) =>
      room.id === roomId
        ? {
            ...room,
            messages: room.messages.map((message) =>
              message.id === messageId ? { ...message, automation } : message,
            ),
          }
        : room,
    ),
  };
}
function messageOf(state: Workspace, roomId: string, messageId: string) {
  const room = state.rooms.find((entry) => entry.id === roomId);
  const message = room?.messages.find((entry) => entry.id === messageId);
  if (!message?.automation) throw new Error('Nothing to change in this message.');
  return { agentId: message.agentId, automation: message.automation };
}

export const proposeAutomation = (
  state: Workspace,
  roomId: string,
  messageId: string,
  offer: AutomationOffer,
): Workspace => setOffer(state, roomId, messageId, { state: 'proposed', offer, id: '' });

/** The agent who offered it also runs it. */
export function acceptAutomation(
  state: Workspace,
  roomId: string,
  messageId: string,
  now = new Date(),
): Workspace {
  const { agentId, automation } = messageOf(state, roomId, messageId);
  if (automation.state === 'added') return state;
  const id = newId();
  const next = saveAutomation(state, { ...automation.offer, id, agentId }, now);
  return setOffer(next, roomId, messageId, { ...automation, state: 'added', id });
}

export function undoAutomation(state: Workspace, roomId: string, messageId: string): Workspace {
  const { automation } = messageOf(state, roomId, messageId);
  const next = automation.id ? removeAutomation(state, automation.id) : state;
  return setOffer(next, roomId, messageId, { ...automation, state: 'undone', id: '' });
}
