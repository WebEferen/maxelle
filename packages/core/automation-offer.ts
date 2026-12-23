import { removeAutomation, saveAutomation } from './automations.js';
import {
  decodeFlow,
  draftFlow,
  flowProblems,
  flowSummary,
  serviceList,
  type Block,
  type FlowService,
} from './flow.js';
import { newId } from './index.js';
import type { Automation, Workspace } from './types.js';

/** A schedule an agent sets up because the person asked for it in a conversation. */
export type AutomationOffer = Pick<Automation, 'title' | 'instruction' | 'days' | 'time'> & {
  web: boolean;
  browser?: boolean;
  /** Blocks instead of one instruction. */
  flow?: Block[];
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

const blockLines = [
  'When the request has several steps, a condition or uses a connected service, replace "instruction" and "web" with "steps", run from top to bottom. Otherwise keep the simple form. "days":[] means it runs only when the user runs it. Steps:',
  '{"type":"read","service":"id","tool":"name","args":{},"id":"a"} reads from a connected service.',
  '{"type":"agent","instruction":"...","web":false,"id":"b"} is one request to you. It gets the results of the steps before it.',
  '{"type":"if","test":"contains","value":"text","then":[steps],"else":[steps]} checks the result before it. "test" is contains, lacks, empty, filled or question (a yes or no question in "value"). It is the last step of its list.',
  '{"type":"change","service":"id","tool":"name","args":{}} waits for the approval of the user. It is the last step of its list.',
  '{"type":"task","title":"..."} and {"type":"notify","text":"..."}.',
  'Put {{a}} in a later text or argument to use the result of step "a".',
];

/** The instruction for agents, with the services their blocks may name. */
export function automationInstructionFor(services: readonly FlowService[] = []): string {
  const list = serviceList(services);
  return [
    automationInstruction,
    ...blockLines,
    list
      ? 'Name only these services and tools, never another one:\n' + list
      : 'No service tools are listed, so do not use "read" or "change" steps.',
  ].join('\n');
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Model output and saved workspaces both pass through here. */
export function decodeAutomationOffer(value: unknown): AutomationOffer | undefined {
  if (!isRecord(value) || !Array.isArray(value.days)) return undefined;
  const text = (key: string, most: number) =>
    typeof value[key] === 'string' ? value[key].trim().slice(0, most) : '';
  const title = text('title', 80).replace(/\s+/g, ' ');
  const flow = value.flow === undefined ? undefined : decodeFlow(value.flow);
  if (value.flow !== undefined && !flow) return undefined;
  const instruction = text('instruction', 4000);
  const time = text('time', 5);
  const given: unknown[] = value.days;
  const days = [...new Set(given.filter((day) => typeof day === 'number'))].sort();
  if (!title || !instruction || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) return undefined;
  if ((!days.length && !flow) || days.some((day) => !Number.isInteger(day) || day < 0 || day > 6))
    return undefined;
  return {
    title,
    instruction,
    days,
    time,
    web: value.web === true || value.browser === true,
    ...(value.browser === true ? { browser: true } : {}),
    ...(flow ? { flow } : {}),
  };
}

export interface DraftContext {
  agentId: string;
  agents: readonly { id: string; name: string }[];
  services?: readonly FlowService[] | undefined;
}

/** A description with steps becomes the same offer with blocks. */
function withBlocks(value: unknown, context: DraftContext | undefined): unknown {
  if (!isRecord(value) || value.steps === undefined) return value;
  const flow = draftFlow(value.steps, {
    agentId: context?.agentId ?? '',
    services: context?.services,
    newId: () =>
      newId()
        .replace(/[^a-z0-9]/g, '')
        .slice(-12),
  });
  if (!flow) return undefined;
  const summary = flowSummary(flow, {
    agents: context?.agents ?? [],
    services: context?.services,
  });
  const rest = { ...value };
  for (const key of ['web', 'browser', 'steps']) delete rest[key];
  const time = typeof value.time === 'string' && value.time ? value.time : '09:00';
  return { ...rest, time, instruction: summary, flow };
}

/** Takes the block out of a reply. `invalid` means the agent tried, but nothing usable came out. */
export function extractAutomation(
  reply: string,
  context?: DraftContext,
): {
  text: string;
  offer?: AutomationOffer;
  invalid: boolean;
} {
  const block = [...reply.matchAll(fence)].at(-1)?.[1];
  if (block === undefined) return { text: reply, invalid: false };
  const text = reply.replace(fence, '').trim();
  try {
    const parsed: unknown = JSON.parse(block);
    // Blocks are only made here, from steps. Ready ones from a model are not taken over.
    const own = isRecord(parsed) ? { ...parsed, flow: undefined } : parsed;
    const offer = decodeAutomationOffer(withBlocks(own, context));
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

/** A proposed offer changed in the block editor, before it is added. */
export function editOffer(
  state: Workspace,
  roomId: string,
  messageId: string,
  patch: Partial<Pick<AutomationOffer, 'title' | 'days' | 'time' | 'flow'>>,
): Workspace {
  const { automation } = messageOf(state, roomId, messageId);
  if (automation.state !== 'proposed') return state;
  const offer = { ...automation.offer, ...patch };
  const flow = offer.flow;
  const next = decodeAutomationOffer({
    ...offer,
    ...(flow ? { instruction: flowSummary(flow, { agents: state.agents }) || offer.title } : {}),
  });
  if (!next) throw new Error('Keep a name and at least one block.');
  return setOffer(state, roomId, messageId, { ...automation, offer: next });
}

/** An offer with something missing is not added by itself. */
export const offerReady = (state: Workspace, { flow }: AutomationOffer) =>
  !flow || !flowProblems(flow, { agents: new Set(state.agents.map((agent) => agent.id)) }).size;
