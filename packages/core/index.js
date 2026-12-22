// Calendar days and clock times are civil values. Reminders and message times
// are UTC instants; travelling never changes when an existing reminder fires.
const initialAgents = [
  {
    id: 'jinx',
    name: 'Jinx',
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
export function newId() {
  // These are record identifiers, independent of authentication and device identity.
  return (
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${(++sequence).toString(36)}-${Math.random().toString(36).slice(2)}`
  );
}

export function createWorkspace() {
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

function text(value, label, max, required = false) {
  if (typeof value !== 'string') throw new Error(`Invalid field: ${label}.`);
  const result = value.trim();
  if (required && !result) throw new Error(`Enter a value for ${label}.`);
  if (result.length > max) throw new Error(`${label} can contain up to ${max} characters.`);
  return result;
}

function boolean(value) {
  if (typeof value !== 'boolean') throw new Error('Expected a boolean setting.');
  return value;
}

function recordId(input) {
  if (input === undefined) return newId();
  if (typeof input !== 'string' || !/^[a-zA-Z0-9._-]{1,128}$/.test(input))
    throw new Error('Invalid identifier.');
  return input;
}

function requireRecord(list, id) {
  const result = list.find((record) => record.id === id);
  if (!result) throw new Error('Item not found.');
  return result;
}

function append(state, key, record) {
  if (state[key].some((item) => item.id === record.id)) throw new Error('This identifier is already in use.');
  return { ...state, [key]: [...state[key], record] };
}

function edit(state, key, id, modify) {
  const current = requireRecord(state[key], id);
  const result = modify(current);
  return { ...state, [key]: state[key].map((item) => (item.id === id ? result : item)) };
}

export function setProfile(state, patch) {
  return {
    ...state,
    profile: {
      name: text(patch.name ?? state.profile.name, 'Name', 100, true),
      about: text(patch.about ?? state.profile.about, 'About me', 4000),
    },
  };
}

export function setSettings(state, patch) {
  const values = { ...state.settings, ...patch };
  if (typeof values.provider !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(values.provider))
    throw new Error('Invalid model provider ID.');
  return {
    ...state,
    settings: {
      provider: values.provider,
      model: text(values.model, 'Model', 160, true),
      notifications: boolean(values.notifications),
    },
  };
}

export function addAgent(state, { id, name, role = '', instructions = '' }) {
  return append(state, 'agents', {
    id: recordId(id),
    name: text(name, 'Agent name', 80, true),
    role: text(role, 'Role', 160),
    instructions: text(instructions, 'Instructions', 4000),
  });
}

function agentIds(state, ids) {
  if (!Array.isArray(ids) || !ids.length) throw new Error('Select at least one agent.');
  return [...new Set(ids.map((id) => requireRecord(state.agents, id).id))];
}

function instant(value = new Date()) {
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
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) throw new Error('Invalid date or time.');
  return parsed.toISOString();
}

export function createRoom(state, { id, title = '', agentIds: ids, createdAt }) {
  const members = agentIds(state, ids);
  const names = members.map((member) => requireRecord(state.agents, member).name);
  return append(state, 'rooms', {
    id: recordId(id),
    title: text(title, 'Conversation name', 180) || names.join(', '),
    agentIds: members,
    messages: [],
    createdAt: instant(createdAt),
  });
}

export function inviteAgents(state, roomId, ids) {
  const members = agentIds(state, ids);
  return edit(state, 'rooms', roomId, (room) => ({
    ...room,
    agentIds: [...new Set([...room.agentIds, ...members])],
  }));
}

export function addMessage(state, roomId, { id, role, agentId = '', text: content, createdAt }) {
  return edit(state, 'rooms', roomId, (room) => {
    if (!['user', 'assistant'].includes(role)) throw new Error('Invalid message author.');
    if (role === 'assistant' && !room.agentIds.includes(agentId))
      throw new Error('This agent is not in this conversation.');
    const message = {
      id: recordId(id),
      role,
      agentId: role === 'assistant' ? agentId : '',
      text: text(content, 'Message', 32000, true),
      createdAt: instant(createdAt),
    };
    if (room.messages.some((entry) => entry.id === message.id)) throw new Error('Message already exists.');
    return { ...room, messages: [...room.messages, message] };
  });
}

function dateValue(value, required = false) {
  if (value === '' && !required) return '';
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new Error('Enter a date as YYYY-MM-DD.');
  const date = new Date(`${value}T12:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value)
    throw new Error('This date does not exist.');
  return value;
}

function clock(value, required = false) {
  if (value === '' && !required) return '';
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value))
    throw new Error('Enter a time as HH:MM.');
  return value;
}

function sourceRef(state, source) {
  if (source == null) return null;
  const room = requireRecord(state.rooms, source.roomId);
  const message = requireRecord(room.messages, source.messageId);
  return { roomId: room.id, messageId: message.id };
}

function reminder(value) {
  return value ? instant(value) : '';
}

function taskValues(state, input) {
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
  };
}

export function addTask(state, input) {
  const values = taskValues(state, input);
  if (
    values.source &&
    state.tasks.some(
      (task) =>
        task.title === values.title &&
        task.source?.roomId === values.source.roomId &&
        task.source?.messageId === values.source.messageId,
    )
  )
    return state;
  return append(state, 'tasks', { ...values, id: recordId(input.id) });
}

export function updateTask(state, id, patch) {
  return edit(state, 'tasks', id, (current) => {
    const values = { ...current, ...patch };
    if (patch.date === '' && patch.time === undefined) values.time = '';
    return { ...taskValues(state, values), id };
  });
}

function removeRecord(state, key, id) {
  requireRecord(state[key], id);
  const kind = key === 'tasks' ? 'task' : 'event';
  return {
    ...state,
    [key]: state[key].filter((record) => record.id !== id),
    deliveredReminders: (state.deliveredReminders ?? []).filter(
      (receipt) => !receipt.startsWith(`${kind}:${id}:`),
    ),
  };
}

export function removeTask(state, id) {
  return removeRecord(state, 'tasks', id);
}

function eventValues(input) {
  const start = clock(input.start, true);
  const end = clock(input.end, true);
  if (end <= start) throw new Error('The event must end after it starts on the same day.');
  return {
    title: text(input.title, 'Event', 500, true),
    date: dateValue(input.date, true),
    start,
    end,
    reminderAt: reminder(input.reminderAt),
  };
}

export function addEvent(state, input) {
  return append(state, 'events', { ...eventValues(input), id: recordId(input.id) });
}
export function updateEvent(state, id, patch) {
  return edit(state, 'events', id, (current) => ({ ...eventValues({ ...current, ...patch }), id }));
}
export function removeEvent(state, id) {
  return removeRecord(state, 'events', id);
}

export function agendaForDay(state, date) {
  dateValue(date, true);
  const tasks = state.tasks
    .filter((task) => task.date === date)
    .map((record) => ({ kind: 'task', id: record.id, title: record.title, time: record.time, record }));
  const events = state.events
    .filter((event) => event.date === date)
    .map((record) => ({ kind: 'event', id: record.id, title: record.title, time: record.start, record }));
  return [...tasks, ...events].sort(
    (a, b) => a.time.localeCompare(b.time) || a.title.localeCompare(b.title, 'en'),
  );
}

function reminders(state) {
  const tasks = state.tasks.filter((task) => !task.done && task.reminderAt);
  const events = state.events.filter((event) => event.reminderAt);
  const occurrence = (kind, record) => ({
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

export function dueReminders(state, now = new Date()) {
  const cutoff = instant(now);
  const delivered = new Set(state.deliveredReminders ?? []);
  return reminders(state)
    .filter((item) => item.at <= cutoff && !delivered.has(item.id))
    .sort((a, b) => a.at.localeCompare(b.at));
}

export function markReminderDelivered(state, id) {
  if (!reminders(state).some((item) => item.id === id) || state.deliveredReminders?.includes(id))
    return state;
  return { ...state, deliveredReminders: [...(state.deliveredReminders ?? []), id] };
}
