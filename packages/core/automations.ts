import { allBlocks, decodeFlow, flowProblems, flowSummary, type Block } from './flow.js';
import { addMessage, createRoom, inviteAgents } from './index.js';
import { mentionsIn } from './chat-mentions.js';
import type { Automation, Device, Workspace } from './types.js';

export const automationLimit = 40;
export type AutomationInput = Pick<
  Automation,
  | 'id'
  | 'title'
  | 'agentId'
  | 'instruction'
  | 'days'
  | 'time'
  | 'web'
  | 'browser'
  | 'flow'
  | 'mentions'
>;

const automationsOf = (state: Workspace) => state.automations ?? [];
const agentIdsOf = (state: Workspace) => new Set(state.agents.map((agent) => agent.id));
/** Blocks that miss something whatever the connected services are. */
const unfinished = (state: Workspace, flow: readonly Block[]) =>
  flowProblems(flow, { agents: agentIdsOf(state) }).size > 0;
const dayKey = (date: Date) =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');
const at = (date: Date, time: string, plusDays = 0) => {
  const [hours, minutes] = time.split(':').map(Number);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + plusDays, hours, minutes);
};

export function saveAutomation(
  state: Workspace,
  input: AutomationInput,
  now = new Date(),
): Workspace {
  const title = input.title.trim().slice(0, 80);
  const instruction = input.instruction.trim().slice(0, 4000);
  const days = [...new Set(input.days)].filter((day) => day >= 0 && day <= 6).sort();
  if (!title || !instruction) throw new Error('Give it a name and say what to do.');
  const list = automationsOf(state);
  const previous = list.find((item) => item.id === input.id);
  const flow = input.flow ?? previous?.flow;
  const mentions =
    input.mentions ?? (previous?.instruction === instruction ? previous.mentions : undefined);
  if (!days.length && !flow) throw new Error('Pick at least one day.');
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(input.time)) throw new Error('Pick a time.');
  if (!state.agents.some((agent) => agent.id === input.agentId)) throw new Error('Pick an agent.');
  if (!previous && list.length >= automationLimit)
    throw new Error('There are too many automations. Delete one first.');
  const next: Automation = {
    id: input.id,
    title,
    instruction,
    ...(mentions?.length ? { mentions } : {}),
    days,
    time: input.time,
    agentId: input.agentId,
    ...(input.web || input.browser ? { web: true } : {}),
    ...(input.browser ? { browser: true } : {}),
    enabled: (previous?.enabled ?? true) && !(flow && unfinished(state, flow)),
    roomId: previous?.roomId ?? '',
    lastRun: previous?.lastRun ?? '',
    since: now.toISOString(),
    ...(previous?.runsOn ? { runsOn: previous.runsOn } : {}),
    ...(flow ? { flow } : {}),
  };
  return {
    ...state,
    automations: previous ? list.map((item) => (item === previous ? next : item)) : [...list, next],
  };
}

export interface FlowPatch {
  title?: string;
  days?: number[];
  time?: string;
  flow?: Block[];
}

/** An automation with no blocks yet. It stays off until it is finished. */
export function newFlowAutomation(state: Workspace, id: string, now = new Date()): Workspace {
  const list = automationsOf(state);
  if (list.length >= automationLimit)
    throw new Error('There are too many automations. Delete one first.');
  const next: Automation = {
    id,
    title: 'New automation',
    agentId: state.agents[0].id,
    instruction: 'New automation',
    days: [1, 2, 3, 4, 5],
    time: '08:00',
    enabled: false,
    roomId: '',
    lastRun: '',
    since: now.toISOString(),
    flow: [],
  };
  return { ...state, automations: [...list, next] };
}

/**
 * Saves a change made in the block editor, also one that turns a plain automation into blocks.
 * One that is left unfinished is switched off.
 */
export function saveFlow(
  state: Workspace,
  id: string,
  patch: FlowPatch,
  now = new Date(),
): Workspace {
  const previous = automationsOf(state).find((item) => item.id === id);
  if (!previous) throw new Error('This automation no longer exists.');
  const given =
    patch.flow ??
    previous.flow ??
    ([
      {
        id: 'first',
        type: 'agent',
        agentId: previous.agentId,
        instruction: previous.instruction,
        web: previous.browser ? 'browser' : previous.web ? 'search' : '',
      },
    ] satisfies Block[]);
  const flow = decodeFlow(given);
  if (!flow) throw new Error('That is too much for one automation. Shorten it or remove a block.');
  const days = [...new Set(patch.days ?? previous.days)]
    .filter((day) => day >= 0 && day <= 6)
    .sort();
  const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(patch.time ?? '') ? patch.time! : previous.time;
  const title = patch.title?.trim().slice(0, 80) || previous.title;
  const agents = agentIdsOf(state);
  const first = allBlocks(flow).find(
    (block) => block.type === 'agent' && agents.has(block.agentId),
  );
  const kept = { ...previous };
  delete kept.web;
  delete kept.browser;
  const rescheduled = time !== previous.time || days.join() !== previous.days.join();
  const next: Automation = {
    ...kept,
    title,
    days,
    time,
    flow,
    agentId: first?.type === 'agent' ? first.agentId : previous.agentId,
    instruction: flowSummary(flow, { agents: state.agents }) || title,
    enabled: previous.enabled && !unfinished(state, flow),
    since: rescheduled ? now.toISOString() : previous.since,
  };
  return {
    ...state,
    automations: automationsOf(state).map((item) => (item === previous ? next : item)),
  };
}

export function removeAutomation(state: Workspace, id: string): Workspace {
  return { ...state, automations: automationsOf(state).filter((item) => item.id !== id) };
}

export function enableAutomation(
  state: Workspace,
  id: string,
  enabled: boolean,
  now = new Date(),
): Workspace {
  const flow = automationsOf(state).find((item) => item.id === id)?.flow;
  if (enabled && flow && unfinished(state, flow))
    throw new Error('Finish the marked blocks first.');
  return {
    ...state,
    automations: automationsOf(state).map((item) =>
      item.id === id ? { ...item, enabled, since: now.toISOString() } : item,
    ),
  };
}

export const runsHere = (item: Pick<Automation, 'runsOn'>, device: string | undefined) =>
  !item.runsOn || item.runsOn.id === device;

/** Maxelle in the cloud is one more device, and the service names it. */
export const cloudDevice = (device: Device | undefined): boolean =>
  !!device?.id.startsWith('cloud-');

/** When this device has to be there next. */
export const nextRunOn = (state: Workspace, device: string, now = new Date()): string | undefined =>
  automationsOf(state)
    .filter(({ runsOn }) => runsOn?.id === device)
    .flatMap((item) => nextRun(item, now) ?? [])
    .sort((a, b) => a.getTime() - b.getTime())[0]
    ?.toISOString();

/**
 * Takes the automations no computer does yet, such as one made on the phone, and those of the
 * cloud when it may not work any more.
 */
export function claimAutomations(state: Workspace, device: Device, cloudGone = false): Workspace {
  const free = ({ runsOn }: Automation) => !runsOn || (cloudGone && cloudDevice(runsOn));
  if (!automationsOf(state).some(free)) return state;
  return {
    ...state,
    automations: automationsOf(state).map((item) =>
      free(item) ? { ...item, runsOn: device } : item,
    ),
  };
}

/** From now on it runs on this computer instead. */
export function moveAutomation(
  state: Workspace,
  id: string,
  device: Device,
  now = new Date(),
): Workspace {
  return {
    ...state,
    automations: automationsOf(state).map((item) =>
      item.id === id ? { ...item, runsOn: device, since: now.toISOString() } : item,
    ),
  };
}

/** Today's runs whose time has come. One missed while the app was closed still counts that day. */
export function dueAutomations(state: Workspace, now = new Date(), device?: string): Automation[] {
  return automationsOf(state).filter((item) => {
    const planned = at(now, item.time);
    return (
      item.enabled &&
      runsHere(item, device) &&
      item.days.includes(now.getDay()) &&
      item.lastRun !== dayKey(now) &&
      planned <= now &&
      planned.toISOString() >= item.since
    );
  });
}

export function nextRun(item: Automation, now = new Date()): Date | undefined {
  if (!item.enabled) return undefined;
  for (let days = 0; days <= 7; days++) {
    const planned = at(now, item.time, days);
    if (planned > now && item.days.includes(planned.getDay())) return planned;
  }
  return undefined;
}

/**
 * Records the run and puts the instruction in the automation's own conversation, in one change,
 * so an interrupted run is not repeated. A run by hand leaves the schedule alone.
 */
export function startAutomation(
  state: Workspace,
  id: string,
  { roomId, scheduled, now = new Date() }: { roomId: string; scheduled: boolean; now?: Date },
): Workspace {
  const item = automationsOf(state).find((entry) => entry.id === id);
  if (!item) throw new Error('This automation no longer exists.');
  const known = state.rooms.find((room) => room.id === item.roomId);
  const target = known?.id ?? roomId;
  const agents = agentIdsOf(state);
  const wanted = [
    ...new Set([
      item.agentId,
      ...allBlocks(item.flow ?? []).flatMap((block) =>
        block.type === 'agent' && agents.has(block.agentId) ? [block.agentId] : [],
      ),
    ]),
  ];
  let next = known
    ? wanted.every((agentId) => known.agentIds.includes(agentId))
      ? state
      : inviteAgents(state, target, wanted)
    : createRoom(state, { id: target, title: item.title, agentIds: wanted });
  next = addMessage(next, target, {
    role: 'user',
    text: item.instruction,
    mentions: mentionsIn(item.instruction, item.mentions ?? []),
    automated: true,
    createdAt: now,
  });
  return {
    ...next,
    automations: automationsOf(next).map((entry) =>
      entry.id === id
        ? { ...entry, roomId: target, ...(scheduled ? { lastRun: dayKey(now) } : {}) }
        : entry,
    ),
  };
}
