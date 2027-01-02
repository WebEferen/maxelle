import {
  choicesOf,
  createProactive,
  parseWorkspace,
  uniteChoices,
  wireMessage,
  withChoices,
  type Agent,
  type ProactiveChoices,
  type Workspace,
} from '../core/index.js';

export type Fields = Record<string, unknown>;
/** Records by a readable key such as task:abc. A missing key means there is no such record. */
export type Records = Map<string, Fields>;

const kinds = [
  'profile',
  'agent',
  'group',
  'room',
  'message',
  'task',
  'event',
  'automation',
  'mind',
  'mindask',
  'fileask',
  'proactive',
  'decision',
  'question',
  'live',
  'outside',
  'services',
  'goes',
  'place',
  'placelink',
  'project',
  'workflow',
  'projectshare',
  'projectask',
];
export const choicesKey = 'proactive:choices';
/** A newer Maxelle may sync things this one does not know, and it must leave them alone. */
export const understood = (key: string) => kinds.includes(key.split(':', 1)[0]!);
/** Goes up with every new kind, so that devices read again what they skipped before. */
export const format = 14;

/**
 * The default model, memory, learned routines and rules stay on the device they were made on. Other
 * devices get a copy to look at: `mind`. Of the offers, only the person's own answers travel.
 */
export function split(workspace: Workspace): Records {
  const records: Records = new Map();
  records.set('profile', { ...workspace.profile });
  for (const agent of workspace.agents) records.set('agent:' + agent.id, { ...agent });
  for (const group of workspace.roomGroups ?? []) records.set('group:' + group.id, { ...group });
  for (const { messages, ...room } of workspace.rooms) {
    records.set('room:' + room.id, room);
    for (const message of messages)
      records.set(`message:${room.id}:${message.id}`, { ...wireMessage(message), roomId: room.id });
  }
  for (const task of workspace.tasks) records.set('task:' + task.id, { ...task });
  for (const event of workspace.events) records.set('event:' + event.id, { ...event });
  for (const item of workspace.automations ?? []) records.set('automation:' + item.id, { ...item });
  for (const mind of workspace.minds ?? []) records.set('mind:' + mind.device.id, { ...mind });
  for (const ask of workspace.mindAsks ?? []) records.set('mindask:' + ask.id, { ...ask });
  for (const ask of workspace.fileAsks ?? []) records.set('fileask:' + ask.id, { ...ask });
  for (const entry of workspace.decisions ?? []) records.set('decision:' + entry.id, { ...entry });
  for (const entry of workspace.questions ?? []) records.set('question:' + entry.id, { ...entry });
  for (const entry of workspace.live ?? []) records.set('live:' + entry.id, { ...entry });
  for (const entry of workspace.outside ?? []) records.set('outside:' + entry.id, { ...entry });
  for (const entry of workspace.services ?? []) records.set('services:' + entry.id, { ...entry });
  for (const entry of workspace.goes ?? []) records.set('goes:' + entry.id, { ...entry });
  // After the tasks and events: a device that reads a link without its record drops the link.
  for (const place of workspace.places ?? []) records.set('place:' + place.id, { ...place });
  for (const link of workspace.placeLinks ?? [])
    records.set(`placelink:${link.kind}:${link.recordId}`, { ...link });
  for (const project of workspace.projects ?? [])
    records.set('project:' + project.id, { ...project });
  for (const workflow of workspace.workflows ?? [])
    records.set('workflow:' + workflow.id, { ...workflow });
  for (const share of workspace.projectShares ?? [])
    records.set('projectshare:' + share.id, { ...share });
  for (const ask of workspace.projectAsks ?? []) records.set('projectask:' + ask.id, { ...ask });
  const choices = workspace.proactive && choicesOf(workspace.proactive);
  if (choices && Object.values(choices).some((list) => list.length))
    records.set(choicesKey, { ...choices });
  return records;
}

export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = Object.entries(a).filter(([, value]) => value !== undefined);
  const right = b as Fields;
  return (
    left.length === Object.values(b).filter((value) => value !== undefined).length &&
    left.every(([key, value]) => same(value, right[key]))
  );
}

/** Taken together, because a start from one device and an end from another may not fit. */
const timing = ['date', 'time', 'start', 'end', 'reminderAt'];
const names = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

/** What two computers noted in one project. Nothing of either is lost. */
const bothLogs = (theirs: Fields[], ours: Fields[]): Fields[] =>
  [...theirs, ...ours.filter((entry) => !theirs.some((other) => same(entry, other)))].sort((a, b) =>
    String(a.at).localeCompare(String(b.at)),
  );

/**
 * What a record becomes after two devices changed it. A change beats no change, an edit beats a
 * deletion, and different fields are combined. For the same field the copy that arrived first stays.
 */
export function mergeRecord(
  base: Fields | undefined,
  local: Fields | undefined,
  remote: Fields | undefined,
): Fields | undefined {
  if (same(local, base) || same(local, remote)) return remote;
  if (same(remote, base)) return local;
  if (!local || !remote) return local ?? remote;
  if (!base) return remote;
  const merged: Fields = {};
  const moved = timing.some((key) => !same(remote[key], base[key]));
  for (const key of new Set([...Object.keys(remote), ...Object.keys(local)])) {
    const theirs = remote[key];
    const ours = local[key];
    const changed = timing.includes(key) ? moved : !same(theirs, base[key]);
    const value = !changed
      ? ours
      : names(theirs) && names(ours)
        ? [...new Set([...theirs, ...ours])]
        : key === 'log' && Array.isArray(theirs) && Array.isArray(ours)
          ? bothLogs(theirs as Fields[], ours as Fields[])
          : theirs;
    if (value !== undefined) merged[key] = value;
  }
  return merged;
}

/** Answers from both devices are kept, also when one of them never synced before. */
export function mergeChoices(
  base: Fields | undefined,
  local: Fields | undefined,
  remote: Fields | undefined,
): Fields | undefined {
  if (same(local, base) || same(local, remote) || !local || !remote)
    return mergeRecord(base, local, remote);
  if (same(remote, base)) return local;
  return {
    ...uniteChoices(local as unknown as ProactiveChoices, remote as unknown as ProactiveChoices),
  };
}

const byTime = (a: Fields, b: Fields) =>
  String(a.createdAt).localeCompare(String(b.createdAt)) ||
  String(a.id).localeCompare(String(b.id));

/** Keeps the order this device shows and puts new records at the end. */
function ordered(records: Records, kind: string, current: readonly { id: string }[]): Fields[] {
  const place = new Map(current.map((item, index) => [item.id, index]));
  return [...records]
    .filter(([key]) => key.startsWith(kind + ':'))
    .map(([, value]) => value)
    .sort(
      (a, b) =>
        (place.get(String(a.id)) ?? Infinity) - (place.get(String(b.id)) ?? Infinity) ||
        byTime(a, b) ||
        0,
    );
}

/** Builds a workspace from merged records and mends links that two devices broke together. */
export function assemble(current: Workspace, records: Records, known: Records): Workspace {
  const agents = ordered(records, 'agent', current.agents);
  const present = new Set(agents.map((agent) => String(agent.id)));
  /** One device removed an agent the other still uses, so the agent comes back. */
  const need = (id: string) => {
    if (present.has(id)) return;
    present.add(id);
    const lost: Agent = { id, name: 'Agent', role: '', instructions: '' };
    agents.push(
      known.get('agent:' + id) ?? { ...(current.agents.find((agent) => agent.id === id) ?? lost) },
    );
  };
  const groups = ordered(records, 'group', current.roomGroups ?? []);
  const groupIds = new Set(groups.map((group) => group.id));
  const messages = new Map<string, Fields[]>();
  for (const [key, value] of records) {
    if (!key.startsWith('message:')) continue;
    const { roomId, ...message } = value;
    const list = messages.get(String(roomId)) ?? [];
    list.push(message);
    messages.set(String(roomId), list);
  }
  const said = new Set<string>();
  const rooms = ordered(records, 'room', current.rooms).map((room) => {
    const list = (messages.get(String(room.id)) ?? []).sort(byTime);
    const members = new Set((room.agentIds as string[] | undefined) ?? []);
    for (const message of list) {
      said.add(`${String(room.id)}:${String(message.id)}`);
      if (message.role === 'assistant') members.add(String(message.agentId));
    }
    for (const id of members) need(id);
    const { groupId, ...rest } = room;
    return {
      ...rest,
      ...(groupIds.has(groupId) ? { groupId } : {}),
      agentIds: [...members],
      messages: list,
    };
  });
  const minds = [...records].flatMap(([key, value]) => (key.startsWith('mind:') ? [value] : []));
  const fileAsks = ordered(records, 'fileask', current.fileAsks ?? []);
  const mindAsks = ordered(records, 'mindask', current.mindAsks ?? []);
  const decisions = ordered(records, 'decision', current.decisions ?? []);
  const questions = ordered(records, 'question', current.questions ?? []);
  const live = ordered(records, 'live', current.live ?? []);
  const automations = ordered(records, 'automation', current.automations ?? []);
  const outside = ordered(records, 'outside', current.outside ?? []);
  const services = ordered(records, 'services', current.services ?? []);
  const goes = ordered(records, 'goes', current.goes ?? []);
  const projects = ordered(records, 'project', current.projects ?? []);
  const workflows = ordered(records, 'workflow', current.workflows ?? []);
  const projectShares = ordered(records, 'projectshare', current.projectShares ?? []);
  const projectAsks = ordered(records, 'projectask', current.projectAsks ?? []);
  const places = ordered(records, 'place', current.places ?? []);
  const placeLinks = [...records].flatMap(([key, value]) =>
    key.startsWith('placelink:') ? [value] : [],
  );
  for (const { agentId } of automations) need(String(agentId));
  if (current.issueAutomation) need(current.issueAutomation.rule.agentId);
  // Each device removed a different one of the last agents.
  if (!agents.length && current.agents[0]) need(current.agents[0].id);
  const tasks = ordered(records, 'task', current.tasks).map((task) => {
    const source = task.source as { roomId: string; messageId: string } | null;
    return {
      ...task,
      agentId: present.has(String(task.agentId)) ? task.agentId : '',
      source: source && said.has(`${source.roomId}:${source.messageId}`) ? source : null,
    };
  });
  const choices = records.get(choicesKey) as ProactiveChoices | undefined;
  return parseWorkspace({
    ...current,
    ...(choices ? { proactive: withChoices(current.proactive ?? createProactive(), choices) } : {}),
    profile: records.get('profile') ?? current.profile,
    agents,
    rooms,
    tasks,
    events: ordered(records, 'event', current.events),
    ...(groups.length || current.roomGroups ? { roomGroups: groups } : {}),
    ...(automations.length || current.automations ? { automations } : {}),
    ...(minds.length || current.minds ? { minds } : {}),
    ...(fileAsks.length || current.fileAsks ? { fileAsks } : {}),
    ...(mindAsks.length || current.mindAsks ? { mindAsks } : {}),
    ...(decisions.length || current.decisions ? { decisions } : {}),
    ...(questions.length || current.questions ? { questions } : {}),
    ...(live.length || current.live ? { live } : {}),
    ...(outside.length || current.outside ? { outside } : {}),
    ...(services.length || current.services ? { services } : {}),
    ...(goes.length || current.goes ? { goes } : {}),
    ...(projects.length || current.projects ? { projects } : {}),
    ...(workflows.length || current.workflows ? { workflows } : {}),
    ...(projectShares.length || current.projectShares ? { projectShares } : {}),
    ...(projectAsks.length || current.projectAsks ? { projectAsks } : {}),
    ...(places.length || current.places ? { places } : {}),
    ...(placeLinks.length || current.placeLinks ? { placeLinks } : {}),
  });
}
