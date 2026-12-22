import { addMessage, createRoom, inviteAgents } from './index.js';
import type { Automation, Device, Workspace } from './types.js';

export const automationLimit = 40;
export type AutomationInput = Pick<
  Automation,
  'id' | 'title' | 'agentId' | 'instruction' | 'days' | 'time' | 'web' | 'browser'
>;

const automationsOf = (state: Workspace) => state.automations ?? [];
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
  if (!days.length) throw new Error('Pick at least one day.');
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(input.time)) throw new Error('Pick a time.');
  if (!state.agents.some((agent) => agent.id === input.agentId)) throw new Error('Pick an agent.');
  const list = automationsOf(state);
  const previous = list.find((item) => item.id === input.id);
  if (!previous && list.length >= automationLimit)
    throw new Error('There are too many automations. Delete one first.');
  const next: Automation = {
    id: input.id,
    title,
    instruction,
    days,
    time: input.time,
    agentId: input.agentId,
    ...(input.web || input.browser ? { web: true } : {}),
    ...(input.browser ? { browser: true } : {}),
    enabled: previous?.enabled ?? true,
    roomId: previous?.roomId ?? '',
    lastRun: previous?.lastRun ?? '',
    since: now.toISOString(),
    ...(previous?.runsOn ? { runsOn: previous.runsOn } : {}),
  };
  return {
    ...state,
    automations: previous ? list.map((item) => (item === previous ? next : item)) : [...list, next],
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
  return {
    ...state,
    automations: automationsOf(state).map((item) =>
      item.id === id ? { ...item, enabled, since: now.toISOString() } : item,
    ),
  };
}

export const runsHere = (item: Automation, device: string | undefined) =>
  !item.runsOn || item.runsOn.id === device;

/** Takes the automations no computer does yet, such as one made on the phone. */
export function claimAutomations(state: Workspace, device: Device): Workspace {
  if (automationsOf(state).every((item) => item.runsOn)) return state;
  return {
    ...state,
    automations: automationsOf(state).map((item) =>
      item.runsOn ? item : { ...item, runsOn: device },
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
  let next = known
    ? known.agentIds.includes(item.agentId)
      ? state
      : inviteAgents(state, target, [item.agentId])
    : createRoom(state, { id: target, title: item.title, agentIds: [item.agentId] });
  next = addMessage(next, target, {
    role: 'user',
    text: item.instruction,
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
