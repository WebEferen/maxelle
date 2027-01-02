import { unlinkGoes } from './goes.js';
import { parseFiles, parseOutside, parseSteps, parseWork } from './decode.js';
import { decodeMentions, decodeRead } from './chat-mentions.js';
import { decodeNearby } from './nearby-offer.js';
import { decodeSources } from './knowledge.js';
import type {
  Workspace,
  Agent,
  AgentInput,
  ModelChoice,
  RoomInput,
  MessageInput,
  Profile,
  Room,
  Settings,
  Task,
  TaskInput,
  TaskPatch,
  CalendarEvent,
  EventInput,
  EventPatch,
  Source,
  AgendaItem,
  Reminder,
} from './types.js';
export type * from './types.js';
export { efforts } from './types.js';
export { parseSteps, parseWorkspace } from './decode.js';
export * from './assistant.js';
export * from './proactive.js';
export * from './overlaps.js';
export * from './outside.js';
export * from './services.js';
export * from './goes.js';
export * from './habits.js';
export * from './plan.js';
export * from './automation-offer.js';
export * from './connect-offer.js';
export * from './nearby-offer.js';
export * from './permit-offer.js';
export * from './provider-offer.js';
export * from './act-offer.js';
export * from './social.js';
export * from './decisions.js';
export * from './questions.js';
export * from './live.js';
export * from './agent-shape.js';
export * from './agent-templates.js';
export * from './files.js';
export * from './diff.js';
export * from './work.js';
export * from './audit.js';
export * from './mentions.js';
export * from './one-line.js';
export * from './chat-mentions.js';
export * from './chat-reading.js';
export * from './message-links.js';
export { indexOf, searchMessages } from './message-search.js';
export * from './recall.js';
export * from './visit-ask.js';
export * from './control.js';
export * from './checklist.js';
export * from './team.js';
export * from './team-work.js';
export * from './folder-offer.js';
export * from './threads.js';
export * from './automations.js';
export * from './flow.js';
export * from './flow-run.js';
export * from './workflows.js';
export * from './project-share.js';
export * from './asks.js';
export * from './usage.js';
export * from './learning.js';
export * from './mind.js';
export * from './mind-share.js';
export * from './file-asks.js';
export * from './documents.js';
export * from './projects.js';
export * from './knowledge.js';
export * from './personal-data.js';
export * from './meetings.js';
import { meetingLink } from './meetings.js';
export * from './document-edits.js';
export * from './scene.js';
export * from './scene-runs.js';
export * from './scene-groups.js';
export * from './scene-image.js';
export * from './scene-data.js';
export * from './scene-text.js';
export * from './scene-layouts.js';
export * from './scene-svg.js';
export * from './scene-edits.js';
export * from './written-scene.js';

// Calendar days and clock times are civil values. Reminders and message times
// are UTC instants; travelling never changes when an existing reminder fires.
const initialAgents: Agent[] = [
  {
    id: 'maxelle',
    name: 'Maxelle',
    role: 'Coordinator',
    instructions: 'Clarify ideas, ask about intent, and involve the right teammates.',
  },
  {
    id: 'mira',
    name: 'Mira',
    role: 'Work',
    instructions: 'Help with projects and agree on practical next steps.',
  },
  {
    id: 'niko',
    name: 'Niko',
    role: 'Home',
    instructions: 'Help plan everyday tasks, free time, and travel.',
  },
];

let sequence = 0;
export function newId(): string {
  // These are record identifiers, independent of authentication and device identity.
  return (
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${(++sequence).toString(36)}-${Math.random().toString(36).slice(2)}`
  );
}

export function createWorkspace(): Workspace {
  return {
    version: 1,
    profile: { name: '', about: '' },
    settings: { provider: 'ollama', model: 'llama3.2', notifications: false },
    agents: initialAgents.map((agent) => ({ ...agent })),
    rooms: [],
    tasks: [],
    events: [],
    deliveredReminders: [],
  };
}

function text(value: unknown, label: string, max: number, required = false): string {
  if (typeof value !== 'string') throw new Error(`Invalid field: ${label}.`);
  const result = value.trim();
  if (required && !result) throw new Error(`Enter a value for ${label}.`);
  if (result.length > max) throw new Error(`${label} can contain up to ${max} characters.`);
  return result;
}

function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('Expected a boolean setting.');
  return value;
}

function recordId(input?: string): string {
  if (input === undefined) return newId();
  if (typeof input !== 'string' || !/^[a-zA-Z0-9._-]{1,128}$/.test(input))
    throw new Error('Invalid identifier.');
  return input;
}

function requireRecord<T extends { id: string }>(list: readonly T[], id: string): T {
  const result = list.find((record) => record.id === id);
  if (!result) throw new Error('Item not found.');
  return result;
}

function append<T extends { id: string }>(list: T[], record: T): T[] {
  if (list.some((item) => item.id === record.id))
    throw new Error('This identifier is already in use.');
  return [...list, record];
}
function edit<T extends { id: string }>(list: T[], id: string, modify: (record: T) => T): T[] {
  const next = modify(requireRecord(list, id));
  return list.map((item) => (item.id === id ? next : item));
}

export function setProfile(state: Workspace, patch: Partial<Profile>): Workspace {
  return {
    ...state,
    profile: {
      name: text(patch.name ?? state.profile.name, 'Name', 100, true),
      about: text(patch.about ?? state.profile.about, 'About me', 4000),
    },
  };
}

function dictationLanguage(value: string): string {
  if (!/^[a-z]{2,3}-[A-Z]{2}$/.test(value)) throw new Error('Choose a dictation language.');
  return value;
}

function modelChoice({ provider, model, effort }: ModelChoice): ModelChoice {
  if (typeof provider !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(provider))
    throw new Error('Invalid model provider ID.');
  return { provider, model: text(model, 'Model', 160, true), ...(effort ? { effort } : {}) };
}

export function setSettings(state: Workspace, patch: Partial<Settings>): Workspace {
  const { effort, ...values } = { ...state.settings, ...patch };
  const sameModel =
    values.provider === state.settings.provider && values.model === state.settings.model;
  return {
    ...state,
    settings: {
      // Another model may not know the level that was chosen for this one.
      ...modelChoice({ ...values, ...(sameModel || 'effort' in patch ? { effort } : {}) }),
      notifications: boolean(values.notifications),
      ...(values.dictation ? { dictation: dictationLanguage(values.dictation) } : {}),
    },
  };
}

/** The agent's own model, or the default from the settings. */
export function modelFor(state: Workspace, agentId: string): ModelChoice {
  const own = state.agents.find((agent) => agent.id === agentId)?.model;
  if (own) return own;
  const { provider, model, effort } = state.settings;
  return { provider, model, ...(effort ? { effort } : {}) };
}
export const modelStaysHere = (state: Workspace, agentId: string): boolean =>
  modelFor(state, agentId).provider === 'ollama';

/** Without a choice the agent goes back to the default. */
export function setAgentModel(state: Workspace, id: string, choice?: ModelChoice): Workspace {
  return {
    ...state,
    agents: edit(state.agents, id, ({ model: _, ...agent }) => ({
      ...agent,
      ...(choice ? { model: modelChoice(choice) } : {}),
    })),
  };
}

export function addAgent(
  state: Workspace,
  { id, name, role = '', instructions = '', model }: AgentInput,
): Workspace {
  return {
    ...state,
    agents: append(state.agents, {
      id: recordId(id),
      name: text(name, 'Agent name', 80, true),
      role: text(role, 'Role', 160),
      instructions: text(instructions, 'Instructions', 4000),
      ...(model ? { model: modelChoice(model) } : {}),
    }),
  };
}

export function updateAgent(
  state: Workspace,
  id: string,
  { name, role = '', instructions = '' }: Omit<AgentInput, 'id'>,
): Workspace {
  return {
    ...state,
    agents: edit(state.agents, id, (agent) => ({
      ...agent,
      name: text(name, 'Agent name', 80, true),
      role: text(role, 'Role', 160),
      instructions: text(instructions, 'Instructions', 4000),
    })),
  };
}

/** What an agent has on: open tasks by date, routines and conversations, newest first. */
export function agentWork(state: Workspace, agentId: string) {
  const last = (room: Room) => room.messages.at(-1)?.createdAt ?? room.createdAt;
  return {
    tasks: state.tasks
      .filter((task) => !task.done && task.agentId === agentId)
      .sort((a, b) => ((a.date || '9999') + a.time).localeCompare((b.date || '9999') + b.time)),
    automations: (state.automations ?? []).filter((item) => item.agentId === agentId),
    rooms: state.rooms
      .filter((room) => room.agentIds.includes(agentId))
      .sort((a, b) => last(b).localeCompare(last(a))),
  };
}

function agentIds(state: Workspace, ids: string[]): string[] {
  if (!Array.isArray(ids) || !ids.length) throw new Error('Select at least one agent.');
  return [...new Set(ids.map((id) => requireRecord(state.agents, id).id))];
}

function instant(value: Date | string = new Date()): string {
  if (
    !(value instanceof Date) &&
    (typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/i.test(value))
  ) {
    throw new Error('The timestamp must include a time zone.');
  }
  if (typeof value === 'string') {
    dateValue(value.slice(0, 10), true);
    clock(value.slice(11, 16), true);
  }
  const parsed = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(parsed.getTime())) throw new Error('Invalid date or time.');
  return parsed.toISOString();
}

export function createRoom(
  state: Workspace,
  { id, title = '', agentIds: ids, createdAt }: RoomInput,
): Workspace {
  const members = agentIds(state, ids);
  const names = members.map((member) => requireRecord(state.agents, member).name);
  return {
    ...state,
    rooms: append(state.rooms, {
      id: recordId(id),
      title: text(title, 'Conversation name', 180) || names.join(', '),
      agentIds: members,
      messages: [],
      createdAt: instant(createdAt),
    }),
  };
}

export function inviteAgents(state: Workspace, roomId: string, ids: string[]): Workspace {
  const members = agentIds(state, ids);
  return {
    ...state,
    rooms: edit(state.rooms, roomId, (room) => ({
      ...room,
      agentIds: [...new Set([...room.agentIds, ...members])],
    })),
  };
}

export function addMessage(
  state: Workspace,
  roomId: string,
  {
    id,
    role,
    agentId = '',
    text: content,
    createdAt,
    steps,
    automated,
    files,
    work,
    outside,
    sources,
    mentions,
    read,
    from,
    nearby,
  }: MessageInput,
): Workspace {
  return {
    ...state,
    rooms: edit(state.rooms, roomId, (room) => {
      if (!['user', 'assistant'].includes(role)) throw new Error('Invalid message author.');
      if (role === 'assistant' && !room.agentIds.includes(agentId))
        throw new Error('This agent is not in this conversation.');
      const message = {
        id: recordId(id),
        role,
        agentId: role === 'assistant' ? agentId : '',
        text: text(content, 'Message', 32000, !files?.length),
        createdAt: instant(createdAt),
        ...(steps?.length && role === 'assistant' ? { steps: parseSteps(steps) } : {}),
        ...(automated && role === 'user' ? { automated } : {}),
        ...(files?.length ? { files: parseFiles(files) } : {}),
        ...(work && role === 'assistant' ? { work: parseWork(work) } : {}),
        ...(outside && role === 'assistant' ? { outside: parseOutside(outside) } : {}),
        ...(sources?.length && role === 'assistant' ? { sources: decodeSources(sources) } : {}),
        ...(mentions?.length && role === 'user' ? { mentions: decodeMentions(mentions) } : {}),
        ...(read?.chats.length && role === 'assistant' ? { read: decodeRead(read)! } : {}),
        ...(from && role === 'assistant' ? { from } : {}),
        ...(nearby && role === 'assistant' ? { nearby: decodeNearby(nearby)! } : {}),
      };
      if (room.messages.some((entry) => entry.id === message.id))
        throw new Error('Message already exists.');
      // A room saved before unread tracking has no baseline: start one just before this reply.
      const baseline =
        role === 'assistant' && !room.readAt
          ? { readAt: new Date(Date.parse(message.createdAt) - 1).toISOString() }
          : {};
      return { ...room, ...baseline, messages: [...room.messages, message] };
    }),
  };
}

function dateValue(value: unknown, required = false): string {
  if (value === '' && !required) return '';
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new Error('Enter a date as YYYY-MM-DD.');
  const date = new Date(`${value}T12:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value)
    throw new Error('This date does not exist.');
  return value;
}

function clock(value: unknown, required = false): string {
  if (value === '' && !required) return '';
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value))
    throw new Error('Enter a time as HH:MM.');
  return value;
}

function sourceRef(state: Workspace, source: Source | null | undefined): Source | null {
  if (source == null) return null;
  const room = requireRecord(state.rooms, source.roomId);
  const message = requireRecord(room.messages, source.messageId);
  return { roomId: room.id, messageId: message.id };
}

function reminder(value?: string): string {
  return value ? instant(value) : '';
}

function taskValues(state: Workspace, input: TaskInput): Omit<Task, 'id'> {
  const date = dateValue(input.date ?? '');
  const time = clock(input.time ?? '');
  if (time && !date) throw new Error('Choose a date before setting a task time.');
  return {
    title: text(input.title, 'Task', 500, true),
    agentId: input.agentId ? requireRecord(state.agents, input.agentId).id : '',
    date,
    time,
    reminderAt: reminder(input.reminderAt),
    done: boolean(input.done ?? false),
    source: sourceRef(state, input.source),
    ...(input.eventId ? { eventId: requireRecord(state.events, input.eventId).id } : {}),
  };
}

export function addTask(state: Workspace, input: TaskInput): Workspace {
  const values = taskValues(state, input);
  const { source } = values;
  if (
    source &&
    state.tasks.some(
      (task) =>
        task.title === values.title &&
        task.date === values.date &&
        task.time === values.time &&
        task.source?.roomId === source.roomId &&
        task.source?.messageId === source.messageId,
    )
  )
    return state;
  return { ...state, tasks: append(state.tasks, { ...values, id: recordId(input.id) }) };
}

export function updateTask(state: Workspace, id: string, patch: TaskPatch): Workspace {
  return {
    ...state,
    tasks: edit(state.tasks, id, (current) => {
      const values = { ...current, ...patch };
      if (patch.date === '' && patch.time === undefined) values.time = '';
      return { ...taskValues(state, values), id };
    }),
  };
}

function unlinked({ eventId: _eventId, ...task }: Task): Task {
  return task;
}

function removeRecord(state: Workspace, key: 'tasks' | 'events', id: string): Workspace {
  requireRecord<{ id: string }>(state[key], id);
  const kind = key === 'tasks' ? 'task' : 'event';
  return {
    ...state,
    ...(key === 'events' && state.tasks.some((task) => task.eventId === id)
      ? { tasks: state.tasks.map((task) => (task.eventId === id ? unlinked(task) : task)) }
      : {}),
    ...(key === 'events' && state.goes ? { goes: unlinkGoes(state.goes, id) } : {}),
    ...(state.placeLinks?.some((link) => link.kind === kind && link.recordId === id)
      ? {
          placeLinks: state.placeLinks.filter((link) => link.kind !== kind || link.recordId !== id),
        }
      : {}),
    [key]: state[key].filter((record) => record.id !== id),
    deliveredReminders: (state.deliveredReminders ?? []).filter(
      (receipt) => !receipt.startsWith(`${kind}:${id}:`),
    ),
  };
}

export function removeTask(state: Workspace, id: string): Workspace {
  return removeRecord(state, 'tasks', id);
}

function eventValues(input: EventInput): Omit<CalendarEvent, 'id'> {
  const start = clock(input.start, true);
  const end = clock(input.end, true);
  if (end <= start) throw new Error('The event must end after it starts on the same day.');
  const link = input.link?.trim() ? meetingLink(input.link) : '';
  if (input.link?.trim() && !link)
    throw new Error('The meeting link has to be a Google Meet, Zoom or Teams address.');
  return {
    title: text(input.title, 'Event', 500, true),
    date: dateValue(input.date, true),
    start,
    end,
    reminderAt: reminder(input.reminderAt),
    ...(link ? { link } : {}),
  };
}

export function addEvent(state: Workspace, input: EventInput): Workspace {
  return {
    ...state,
    events: append(state.events, { ...eventValues(input), id: recordId(input.id) }),
  };
}
/** Weekly repeats are stored as ordinary events, so routines and reminders see a normal series. */
export function addWeeklyEvents(state: Workspace, input: EventInput, weeks: number): Workspace {
  if (!Number.isInteger(weeks) || weeks < 2 || weeks > 12)
    throw new Error('A weekly event can repeat for 2 to 12 weeks.');
  const first = eventValues(input);
  return Array.from({ length: weeks }, (_, week) => week).reduce((next, week) => {
    const date = new Date(`${first.date}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + week * 7);
    let reminderAt = first.reminderAt;
    if (reminderAt) {
      // Local calendar arithmetic keeps the wall-clock time across daylight saving changes.
      const at = new Date(reminderAt);
      at.setDate(at.getDate() + week * 7);
      reminderAt = at.toISOString();
    }
    return addEvent(next, {
      ...first,
      date: date.toISOString().slice(0, 10),
      reminderAt,
      ...(week === 0 && input.id !== undefined ? { id: input.id } : {}),
    });
  }, state);
}

const startOf = (event: Pick<CalendarEvent, 'date' | 'start'>) =>
  new Date(`${event.date}T${event.start}`).getTime();
const shifted = (reminderAt: string, by: number) =>
  new Date(Date.parse(reminderAt) + by).toISOString();

/** Moving an event keeps its lead time: untouched reminders on it and on its open tasks move too. */
export function updateEvent(state: Workspace, id: string, patch: EventPatch): Workspace {
  const current = requireRecord(state.events, id);
  const next: CalendarEvent = { ...eventValues({ ...current, ...patch }), id };
  const by = startOf(next) - startOf(current);
  if (by && next.reminderAt && next.reminderAt === current.reminderAt)
    next.reminderAt = shifted(next.reminderAt, by);
  const follows = (task: Task) => by && task.eventId === id && !task.done && task.reminderAt;
  return {
    ...state,
    events: edit(state.events, id, () => next),
    ...(state.tasks.some(follows)
      ? {
          tasks: state.tasks.map((task) =>
            follows(task) ? { ...task, reminderAt: shifted(task.reminderAt, by) } : task,
          ),
        }
      : {}),
  };
}

/** Reminders that differ between two states of the same records. */
export function movedReminders(before: Workspace, after: Workspace): number {
  const was = new Map([...before.tasks, ...before.events].map((r) => [r.id, r.reminderAt]));
  return [...after.tasks, ...after.events].filter(
    (r) => r.reminderAt && was.get(r.id) && was.get(r.id) !== r.reminderAt,
  ).length;
}
export function removeEvent(state: Workspace, id: string): Workspace {
  return removeRecord(state, 'events', id);
}

export function agendaForDay(state: Workspace, date: string): AgendaItem[] {
  dateValue(date, true);
  const tasks = state.tasks
    .filter((task) => task.date === date)
    .map(
      (record): AgendaItem => ({
        kind: 'task',
        id: record.id,
        title: record.title,
        time: record.time,
        record,
      }),
    );
  const events = state.events
    .filter((event) => event.date === date)
    .map(
      (record): AgendaItem => ({
        kind: 'event',
        id: record.id,
        title: record.title,
        time: record.start,
        record,
      }),
    );
  return [...tasks, ...events].sort(
    (a, b) => a.time.localeCompare(b.time) || a.title.localeCompare(b.title, 'en'),
  );
}

export function reminders(state: Workspace): Reminder[] {
  const tasks = state.tasks.filter((task) => !task.done && task.reminderAt);
  const events = state.events.filter((event) => event.reminderAt);
  const occurrence = (kind: Reminder['kind'], record: Task | CalendarEvent): Reminder => ({
    id: `${kind}:${record.id}:${record.reminderAt}`,
    kind,
    recordId: record.id,
    title: record.title,
    at: record.reminderAt,
  });
  return [
    ...tasks.map((record) => occurrence('task', record)),
    ...events.map((record) => occurrence('event', record)),
  ];
}

export function dueReminders(state: Workspace, now: Date | string = new Date()): Reminder[] {
  const cutoff = instant(now);
  const delivered = new Set(state.deliveredReminders ?? []);
  return reminders(state)
    .filter((item) => item.at <= cutoff && !delivered.has(item.id))
    .sort((a, b) => a.at.localeCompare(b.at));
}

export function markReminderDelivered(state: Workspace, id: string): Workspace {
  if (!reminders(state).some((item) => item.id === id) || state.deliveredReminders?.includes(id))
    return state;
  return { ...state, deliveredReminders: [...(state.deliveredReminders ?? []), id] };
}
export * from './places.js';
export * from './sheet-refs.js';
export * from './sheet-edits.js';
export * from './scene.js';
