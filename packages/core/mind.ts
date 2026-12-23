import type { Routine } from '@maxelle/emotion';
import { assistantOf, type MemoryNote } from './assistant.js';
import { habits } from './habits.js';
import { proactiveOf } from './proactive.js';
import type { Device, Workspace } from './types.js';

export const mindGroups = ['habits', 'memory', 'people', 'times', 'help'] as const;
export type MindGroup = (typeof mindGroups)[number];
export const mindGroupNames: Record<MindGroup, string> = {
  habits: 'Habits',
  memory: 'Memory',
  people: 'People and projects',
  times: 'Times',
  help: 'Help',
};
/** An action the app already has, with its own confirmation where it needs one. */
export interface MindAction {
  label: string;
  action: string;
  id: string;
  /** Set on an action that a new wording can replace: the wording there is now. */
  text?: string;
}
/** One thing that is known. The view depends on this shape only, whoever lists it. */
export interface MindNode {
  id: string;
  group: MindGroup;
  title: string;
  detail: string;
  /** `since` is an ISO time, or empty when it is not recorded. */
  evidence: { source: string; count: number; since: string };
  /** 0 to 1, from the evidence alone. */
  strength: number;
  use: string;
  actions: MindAction[];
}
export interface MindLink {
  from: string;
  to: string;
}
export interface MindMap {
  /** Strongest first. */
  nodes: MindNode[];
  links: MindLink[];
}
export const mindLimit = 120;
export const mindLinkLimit = 240;

/** What is only needed to find links. */
interface Found extends MindNode {
  agentId?: string;
  groupId?: string;
  weekdays?: number[];
  minute?: number;
  span?: number;
}

const clip = (text: string, length: number) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > length ? line.slice(0, length - 1) + '…' : line;
};
const short = (text: string) => clip(text, 60);
const share = (count: number, half: number) => Math.round((count / (count + half)) * 100) / 100;
const clamp = (value: number) => Math.min(1, Math.max(0, value || 0));
const times = (count: number, word: string, many = word + 's') =>
  `${count} ${count === 1 ? word : many}`;
const first = (values: string[]) => values.reduce((a, b) => (b && (!a || b < a) ? b : a), '');
const weekdayNames = [
  'Sundays',
  'Mondays',
  'Tuesdays',
  'Wednesdays',
  'Thursdays',
  'Fridays',
  'Saturdays',
];
const hour = (value: number) => String(value % 24).padStart(2, '0') + ':00';
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const act = (label: string, action: string, id: string, text?: string): MindAction => ({
  label,
  action,
  id,
  ...(text === undefined ? {} : { text }),
});
const sources = act('Choose sources', 'assist-sources', '');

const noteActions = (note: MemoryNote): MindAction[] => [
  act('Correct', 'assist-note-edit', note.id, note.text),
  act('Forget', 'assist-note-delete', note.id),
];

function habitNodes(state: Workspace, routines: readonly Routine[], now: Date): Found[] {
  const { memory, routines: saved, activity } = assistantOf(state);
  const found: Found[] = habits(state, now, true).map((habit) => {
    const repeat = habit.kind === 'repeat';
    return {
      id: 'habit:' + habit.key,
      group: 'habits',
      title: short(repeat ? habit.request : `Back to ${habit.title}`),
      detail: repeat
        ? `You ask for this around ${habit.time}: “${clip(habit.request, 300)}”`
        : `You usually return to “${short(habit.title)}” around ${habit.time}.`,
      evidence: { source: 'Your conversations', count: habit.days, since: habit.since },
      strength: share(habit.days, 4),
      use: repeat
        ? 'Maxelle offers to do it for you.'
        : 'Maxelle offers to open it at that time of day.',
      actions: [
        ...(repeat ? [act('Set it up', 'habit-automate', habit.key)] : []),
        act('Stop suggesting', 'assist-habit-no', habit.key),
      ],
      agentId: habit.agentId,
      minute: minutes(habit.time),
      ...(habit.kind === 'repeat' ? { weekdays: habit.weekdays } : {}),
    };
  });
  const notes = new Map(
    memory
      .filter(({ origin }) => origin.kind === 'routine' || origin.kind === 'answer')
      .map((note) => [note.origin.ref || note.id, note]),
  );
  for (const routine of routines) {
    const note = notes.get(routine.id);
    notes.delete(routine.id);
    const answer = saved.answers.find((entry) => entry.routineId === routine.id);
    const evidence = new Set(routine.evidence);
    found.push({
      id: 'routine:' + routine.id,
      group: 'habits',
      title: short(`Before ${routine.title}`),
      detail:
        note?.text ??
        `You usually prepare before “${short(routine.title)}”: seen before ${routine.seen} of the last ${routine.occurrences} meetings.`,
      evidence: {
        source: 'Your calendar and what you did before these meetings',
        count: routine.seen,
        since: first([
          note?.createdAt ?? '',
          ...activity.filter((record) => evidence.has(record.id)).map((record) => record.at),
        ]),
      },
      strength: clamp(routine.confidence),
      use:
        answer?.answer === 'decline'
          ? 'You said no, so Maxelle does not prepare for it.'
          : answer
            ? 'Maxelle prepares a private brief before the meeting.'
            : 'Maxelle may ask to prepare a brief before the meeting.',
      actions: note
        ? noteActions(note)
        : answer
          ? [act('Forget', 'assist-routine-forget', routine.id)]
          : [sources],
    });
  }
  for (const [ref, note] of notes)
    found.push({
      id: 'routine:' + ref,
      group: 'habits',
      title: short(note.text),
      detail: note.text,
      evidence: { source: note.origin.label, count: 1, since: note.createdAt },
      strength: note.status === 'confirmed' ? 0.45 : 0.25,
      use: 'Maxelle follows it when it decides what to prepare.',
      actions: noteActions(note),
    });
  return found;
}

function audience(state: Workspace, { scope }: MemoryNote): string {
  if (scope.kind === 'agent')
    return state.agents.find((agent) => agent.id === scope.id)?.name ?? 'a removed agent';
  if (scope.kind === 'group') {
    const group = state.roomGroups?.find((entry) => entry.id === scope.id);
    return group ? `the group ${group.name}` : 'a deleted group';
  }
  if (scope.kind === 'room') {
    const room = state.rooms.find((entry) => entry.id === scope.id);
    return room ? `the conversation ${room.title}` : 'a deleted conversation';
  }
  return 'every agent';
}

function memoryNodes(state: Workspace): Found[] {
  return assistantOf(state)
    .memory.filter(({ origin }) => origin.kind !== 'routine' && origin.kind !== 'answer')
    .map((note): Found => {
      const { scope } = note;
      const confirmed = note.status === 'confirmed';
      return {
        id: 'note:' + note.id,
        group: 'memory',
        title: short(note.text),
        detail: note.text,
        evidence: {
          source: `${note.origin.label}, saved for ${audience(state, note)}`,
          count: 1,
          since: note.createdAt,
        },
        strength: confirmed ? (note.updatedAt > note.createdAt ? 0.6 : 0.5) : 0.2,
        use: confirmed
          ? 'Agents can use it in their replies.'
          : 'A guess. No agent sees it until you confirm it.',
        actions: noteActions(note),
        ...(scope.kind === 'agent' ? { agentId: scope.id } : {}),
        ...(scope.kind === 'group' ? { groupId: scope.id } : {}),
      };
    });
}

/** Only what is stored under a name: agents and groups. Nobody is guessed from text. */
function peopleNodes(state: Workspace): Found[] {
  const { memory } = assistantOf(state);
  const replies = new Map<string, string[]>();
  for (const room of state.rooms)
    for (const message of room.messages)
      if (message.role === 'assistant') {
        const list = replies.get(message.agentId) ?? [];
        list.push(message.createdAt);
        replies.set(message.agentId, list);
      }
  const found: Found[] = [];
  for (const agent of state.agents) {
    const answered = replies.get(agent.id) ?? [];
    const notes = memory.filter(({ scope }) => scope.kind === 'agent' && scope.id === agent.id);
    if (!answered.length && !notes.length) continue;
    found.push({
      id: 'agent:' + agent.id,
      group: 'people',
      title: short(agent.name),
      detail: `${agent.name}${agent.role ? `, ${clip(agent.role, 80)},` : ''} is on your team, with ${times(answered.length, 'reply', 'replies')} to you and ${times(notes.length, 'note')} of its own.`,
      evidence: {
        source: 'Your team and conversations',
        count: answered.length + notes.length,
        since: first([...answered, ...notes.map((note) => note.createdAt)]),
      },
      strength: share(answered.length + notes.length, 20),
      use: 'Maxelle brings this agent in for its part of the work.',
      actions: [act('Edit agent', 'edit-agent', agent.id)],
      agentId: agent.id,
    });
  }
  for (const group of state.roomGroups ?? []) {
    const rooms = state.rooms.filter((room) => room.groupId === group.id);
    const notes = memory.filter(({ scope }) => scope.kind === 'group' && scope.id === group.id);
    if (!rooms.length && !notes.length) continue;
    found.push({
      id: 'group:' + group.id,
      group: 'people',
      title: short(group.name),
      detail: `A group you made, with ${times(rooms.length, 'conversation')} and ${times(notes.length, 'note')}.`,
      evidence: {
        source: 'Your conversation groups',
        count: rooms.length + notes.length,
        since: group.createdAt,
      },
      strength: share(rooms.length + notes.length, 4),
      use: 'Notes saved for the group reach only its conversations.',
      actions: [
        act('Correct', 'thread-rename-group', group.id, group.name),
        act('Delete group', 'thread-delete-group', group.id),
      ],
      groupId: group.id,
    });
  }
  return found;
}

const enoughRecords = 12;
const enoughDays = 5;

function timeNodes(state: Workspace): Found[] {
  const { activity, routines, attention } = assistantOf(state);
  const found: Found[] = [];
  if (attention.quietStart && attention.quietEnd)
    found.push({
      id: 'time:quiet',
      group: 'times',
      title: `Quiet from ${attention.quietStart} to ${attention.quietEnd}`,
      detail: `You set quiet hours from ${attention.quietStart} to ${attention.quietEnd}.`,
      evidence: { source: 'Your settings', count: 1, since: '' },
      strength: 0.5,
      use: 'No questions or suggestions in these hours.',
      actions: [act('Change in settings', 'assist-sources', '')],
    });
  // A connector event says when the connector ran, not when the person works.
  const records = routines.enabled
    ? activity.filter((record) => record.source !== 'connectors')
    : [];
  const at = records.map((record) => new Date(record.at));
  if (records.length < enoughRecords) return found;
  if (new Set(at.map((date) => date.toDateString())).size < enoughDays) return found;
  const since = first(records.map((record) => record.at));
  const node = (id: string, title: string, detail: string, count: number): Found => ({
    id,
    group: 'times',
    title,
    detail,
    evidence: { source: 'Times of what you let Maxelle learn from', count, since },
    strength: share(count, records.length - count + 4),
    use: 'It shows when you are usually here.',
    actions: [sources],
  });
  const inWindow = (start: number) =>
    at.filter((date) => (date.getHours() - start + 24) % 24 < 3).length;
  const start = Array.from({ length: 24 }, (_, i) => i).reduce((best, i) =>
    inWindow(i) > inWindow(best) ? i : best,
  );
  const count = inWindow(start);
  if (count * 2 >= records.length)
    found.push({
      ...node(
        'time:hours',
        `Active from ${hour(start)} to ${hour(start + 3)}`,
        `${count} of ${records.length} recorded moments fall between ${hour(start)} and ${hour(start + 3)}.`,
        count,
      ),
      minute: start * 60 + 90,
      span: 90,
    });
  for (let day = 0; day < 7; day++) {
    const onDay = at.filter((date) => date.getDay() === day);
    const dates = new Set(onDay.map((date) => date.toDateString())).size;
    if (dates < 3 || onDay.length * 10 < records.length * 3) continue;
    found.push({
      ...node(
        'time:day:' + day,
        `Busy on ${weekdayNames[day]}`,
        `${onDay.length} of ${records.length} recorded moments are on ${weekdayNames[day]}.`,
        onDay.length,
      ),
      weekdays: [day],
    });
  }
  return found;
}

export const helpNames = {
  brief: 'Meeting preparation',
  review: 'Task reviews',
  reply: 'Replies',
  loop: 'Promises and half-done work',
  move: 'Moving tasks',
  lighten: 'Lighter days',
  focus: 'Focus time',
  digest: 'Small things',
} as const;

const loopSays = {
  promise: 'You said you would do this.',
  reply: 'Someone is waiting for your answer.',
  waiting: 'You are waiting for this.',
  unfinished: 'You started this and did not finish.',
};
/** Unfinished business read from conversations. Other devices see it only in the encrypted copy of this map. */
function loopNodes(state: Workspace): Found[] {
  return proactiveOf(state)
    .loops.filter((loop) => loop.status === 'open' || loop.status === 'nudged')
    .map((loop): Found => {
      const room = state.rooms.find((entry) =>
        entry.messages.some((message) => message.id === loop.ref),
      );
      return {
        id: loop.id,
        group: 'help',
        title: short(loop.title),
        detail: loopSays[loop.kind] + (loop.due ? ` You named ${loop.due}.` : ''),
        evidence: {
          source: room ? `The conversation ${short(room.title)}` : 'A conversation',
          count: 1,
          since: loop.createdAt,
        },
        strength: loop.due ? 0.5 : 0.3,
        use: 'Maxelle may bring it up.',
        actions: [act('Forget', 'assist-loop-forget', loop.id)],
      };
    });
}

function helpNodes(state: Workspace): Found[] {
  const { attention, actions } = assistantOf(state);
  const found: Found[] = (state.automations ?? []).map((item) => ({
    id: 'automation:' + item.id,
    group: 'help',
    title: short(item.title),
    detail: `“${clip(item.instruction, 300)}” runs at ${item.time}, ${item.days.length === 7 ? 'every day' : 'on ' + item.days.map((day) => weekdayNames[day]).join(', ')}.${item.enabled ? '' : ' It is off now.'}`,
    evidence: { source: 'An automation you set up', count: 1, since: item.since },
    strength: item.enabled ? share(item.days.length, 3) : 0.15,
    use: 'The agent does it at that time.',
    actions: [
      act('Correct', 'automation-edit', item.id, item.instruction),
      act('Forget', 'automation-delete', item.id),
    ],
    agentId: item.agentId,
    weekdays: item.days,
    minute: minutes(item.time),
  }));
  const { outcomes, forgotten } = proactiveOf(state);
  // Answers given before offers came from the engine still count.
  const earlier = { brief: 'meeting-prep', review: 'task-review' } as Record<string, string>;
  for (const [kind, title] of Object.entries(helpNames)) {
    const list = [
      ...outcomes.filter((entry) => entry.kind === kind && entry.response === 'accepted'),
      ...attention.history.filter(
        (entry) =>
          entry.kind === earlier[kind] &&
          entry.response === 'accept' &&
          !forgotten.some((gone) => gone.scope === 'kind' && gone.key === kind),
      ),
    ];
    if (!list.length) continue;
    found.push({
      id: 'accepted:' + kind,
      group: 'help',
      title,
      detail: `You accepted ${times(list.length, 'suggestion')} of this kind.`,
      evidence: {
        source: 'Your answers to suggestions',
        count: list.length,
        since: first(list.map((entry) => ('at' in entry ? entry.at : entry.shownAt))),
      },
      strength: share(list.length, 4),
      use: 'Maxelle counts it when it decides what to suggest.',
      actions: [act('Forget', 'assist-help-forget', kind)],
    });
  }
  const briefs = actions.filter((entry) => entry.kind === 'prepared');
  if (briefs.length)
    found.push({
      id: 'briefs',
      group: 'help',
      title: 'Private briefs prepared',
      detail: `Maxelle prepared ${times(briefs.length, 'brief')} before your meetings.`,
      evidence: {
        source: 'What Maxelle did',
        count: briefs.length,
        since: first(briefs.map((entry) => entry.at)),
      },
      strength: share(briefs.length, 4),
      use: 'You find open points and decisions in one place.',
      actions: [act('See the log', 'assist-log', '')],
    });
  const done = new Map<string, string[]>();
  for (const entry of state.audit ?? []) {
    if (entry.failed || (entry.kind !== 'action' && entry.kind !== 'file')) continue;
    const list = done.get(entry.agentId) ?? [];
    list.push(entry.at);
    done.set(entry.agentId, list);
  }
  for (const [agentId, list] of done) {
    const agent = state.agents.find((entry) => entry.id === agentId);
    if (!agent) continue;
    found.push({
      id: 'done:' + agentId,
      group: 'help',
      title: short(`Work by ${agent.name}`),
      detail: `${agent.name} finished ${times(list.length, 'action')} for you, such as files and tool runs.`,
      evidence: { source: 'The log on this computer', count: list.length, since: first(list) },
      strength: share(list.length, 10),
      use: 'You can check every one of them in the log.',
      actions: [act('See the log', 'assist-log', '')],
      agentId,
    });
  }
  return found;
}

function linksOf(nodes: readonly Found[]): MindLink[] {
  const links: MindLink[] = [];
  const owners = new Set(nodes.filter((node) => node.group === 'people').map((node) => node.id));
  for (const node of nodes) {
    if (node.group === 'people') continue;
    for (const owner of [`agent:${node.agentId}`, `group:${node.groupId}`])
      if (owners.has(owner)) links.push({ from: owner, to: node.id });
  }
  const timed = nodes.filter((node) => node.minute !== undefined);
  for (let i = 0; i < timed.length; i++)
    for (let j = i + 1; j < timed.length; j++) {
      const [a, b] = [timed[i]!, timed[j]!];
      const near = Math.max(30, a.span ?? 0, b.span ?? 0);
      const sameDay =
        !a.weekdays || !b.weekdays || a.weekdays.some((day) => b.weekdays!.includes(day));
      if (sameDay && Math.abs(a.minute! - b.minute!) <= near) links.push({ from: a.id, to: b.id });
    }
  return links.slice(0, mindLinkLimit);
}

/** Everything that is known, worked out from stored records only. */
export function mindOf(
  state: Workspace,
  { routines = [] }: { routines?: readonly Routine[] } = {},
  now = new Date(),
): MindMap {
  const found = [
    ...habitNodes(state, routines, now),
    ...memoryNodes(state),
    ...peopleNodes(state),
    ...timeNodes(state),
    ...helpNodes(state),
    ...loopNodes(state),
  ].sort((a, b) => b.strength - a.strength || a.id.localeCompare(b.id));
  return {
    nodes: found.map(({ id, group, title, detail, evidence, strength, use, actions }) => ({
      id,
      group,
      title,
      detail,
      evidence,
      strength,
      use,
      actions,
    })),
    links: linksOf(found.slice(0, mindLimit)),
  };
}

/* The phone cannot work the nodes out itself, so it gets a copy of what the view shows. */

export const forgetActions = [
  'assist-note-delete',
  'assist-routine-forget',
  'assist-habit-no',
  'assist-help-forget',
  'assist-loop-forget',
  'automation-delete',
  'thread-delete-group',
];

export interface MindSnapshotNode {
  id: string;
  group: MindGroup;
  title: string;
  detail: string;
  evidence: MindNode['evidence'];
  strength: number;
  use: string;
  /** The wording a correction replaces. Missing when it cannot be corrected. */
  correct?: string;
  /** The label of the button that forgets it. */
  forget?: string;
}
export interface MindSnapshot {
  version: 1;
  device: Device;
  at: string;
  nodes: MindSnapshotNode[];
  links: MindLink[];
}
export const mindSnapshotLimits = {
  id: 800,
  title: 80,
  detail: 600,
  source: 200,
  use: 200,
  correct: 4000,
  forget: 40,
  /** Bytes of the encoded text. Sealed, it has to fit into one synced record. */
  total: 200_000,
} as const;

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length + 1;

export function mindSnapshot(map: MindMap, device: Device, now = new Date()): MindSnapshot {
  const limit = mindSnapshotLimits;
  const nodes: MindSnapshotNode[] = [];
  let size = 1000;
  for (const node of map.nodes) {
    if (nodes.length === mindLimit) break;
    if (node.id.length > limit.id) continue;
    const correct = node.actions.find((entry) => entry.text !== undefined)?.text;
    const forget = node.actions.find((entry) => forgetActions.includes(entry.action))?.label;
    const next: MindSnapshotNode = {
      id: node.id,
      group: node.group,
      title: clip(node.title, limit.title),
      detail: node.detail.slice(0, limit.detail),
      evidence: {
        source: clip(node.evidence.source, limit.source),
        count: node.evidence.count,
        since: node.evidence.since,
      },
      strength: node.strength,
      use: clip(node.use, limit.use),
      ...(correct !== undefined && correct.length <= limit.correct ? { correct } : {}),
      ...(forget ? { forget } : {}),
    };
    size += bytes(next);
    if (size > limit.total) break;
    nodes.push(next);
  }
  const known = new Set(nodes.map((node) => node.id));
  const links: MindLink[] = [];
  for (const { from, to } of map.links) {
    const length = bytes({ from, to });
    if (!known.has(from) || !known.has(to) || size + length > limit.total) continue;
    size += length;
    links.push({ from, to });
  }
  return {
    version: 1,
    device: { id: device.id.slice(0, 128), name: device.name.slice(0, 80) },
    at: now.toISOString(),
    nodes,
    links,
  };
}

export const encodeMindSnapshot = (snapshot: MindSnapshot): string => JSON.stringify(snapshot);

function invalid(): never {
  throw new Error('This is not a readable copy of what Maxelle knows.');
}
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid();
  if (Object.keys(value).some((key) => !keys.includes(key))) invalid();
  return value as Record<string, unknown>;
}
const text = (value: unknown, limit: number): string =>
  typeof value === 'string' && value.length <= limit ? value : invalid();
const name = (value: unknown, limit: number): string => text(value, limit) || invalid();
const list = (value: unknown, limit: number): unknown[] =>
  Array.isArray(value) && value.length <= limit ? value : invalid();
const number = (value: unknown, max: number): number =>
  typeof value === 'number' && value >= 0 && value <= max ? value : invalid();
const moment = (value: unknown): string => {
  const at = text(value, 40);
  return at && Number.isNaN(Date.parse(at)) ? invalid() : at;
};

export function decodeMindSnapshot(source: string): MindSnapshot {
  if (source.length > mindSnapshotLimits.total) invalid();
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    invalid();
  }
  return readMindSnapshot(parsed);
}

export function readMindSnapshot(value: unknown): MindSnapshot {
  const limit = mindSnapshotLimits;
  const raw = record(value, ['version', 'device', 'at', 'nodes', 'links']);
  if (raw.version !== 1) invalid();
  const device = record(raw.device, ['id', 'name']);
  const nodes = list(raw.nodes, mindLimit).map((value): MindSnapshotNode => {
    const node = record(value, [
      'id',
      'group',
      'title',
      'detail',
      'evidence',
      'strength',
      'use',
      'correct',
      'forget',
    ]);
    const evidence = record(node.evidence, ['source', 'count', 'since']);
    return {
      id: name(node.id, limit.id),
      group: mindGroups.find((group) => group === node.group) ?? invalid(),
      title: text(node.title, limit.title),
      detail: text(node.detail, limit.detail),
      evidence: {
        source: text(evidence.source, limit.source),
        count: number(evidence.count, Number.MAX_SAFE_INTEGER),
        since: moment(evidence.since),
      },
      strength: number(node.strength, 1),
      use: text(node.use, limit.use),
      ...(node.correct === undefined ? {} : { correct: text(node.correct, limit.correct) }),
      ...(node.forget === undefined ? {} : { forget: name(node.forget, limit.forget) }),
    };
  });
  const known = new Set(nodes.map((node) => node.id));
  if (known.size !== nodes.length) invalid();
  const links = list(raw.links, mindLinkLimit).map((value): MindLink => {
    const link = record(value, ['from', 'to']);
    const from = name(link.from, limit.id);
    const to = name(link.to, limit.id);
    return known.has(from) && known.has(to) ? { from, to } : invalid();
  });
  return {
    version: 1,
    device: { id: name(device.id, 128), name: text(device.name, 80) },
    at: moment(raw.at) || invalid(),
    nodes,
    links,
  };
}

/** A correction or a request to forget, made on another device. */
export type MindRequest =
  | { kind: 'forget'; node: string }
  | { kind: 'correct'; node: string; text: string };

export function decodeMindRequest(value: unknown): MindRequest | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { kind, node, text: wording } = value as Record<string, unknown>;
  if (typeof node !== 'string' || !node || node.length > mindSnapshotLimits.id) return undefined;
  if (kind === 'forget') return { kind, node };
  if (kind !== 'correct' || typeof wording !== 'string') return undefined;
  return wording.trim() && wording.length <= mindSnapshotLimits.correct
    ? { kind, node, text: wording }
    : undefined;
}
