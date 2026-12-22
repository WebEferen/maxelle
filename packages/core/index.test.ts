import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from './index.js';

const now = '2026-12-22T09:00:00Z';
function conversation(): core.Workspace {
  const start = core.setProfile(core.createWorkspace(), {
    name: ' Michael ',
    about: 'I like travel.',
  });
  const room = core.createRoom(start, {
    id: 'room-1',
    title: 'Walk',
    agentIds: ['maxelle'],
    createdAt: now,
  });
  return core.addMessage(room, 'room-1', {
    id: 'message-1',
    role: 'user',
    text: 'Plan a walk in the old town',
    createdAt: now,
  });
}

test('profile and team conferencing preserve all messages', () => {
  const original = conversation();
  assert.equal(original.profile.name, 'Michael');
  let state = core.addAgent(original, {
    id: 'ada',
    name: 'Ada',
    role: 'Travel',
    instructions: 'Ask one question.',
  });
  state = core.inviteAgents(state, 'room-1', ['maxelle', 'mira', 'ada', 'mira']);
  state = core.addMessage(state, 'room-1', {
    id: 'm2',
    role: 'assistant',
    agentId: 'ada',
    text: 'When are you leaving?',
    createdAt: now,
  });
  assert.deepEqual(original.rooms[0].agentIds, ['maxelle']);
  assert.deepEqual(state.rooms[0].agentIds, ['maxelle', 'mira', 'ada']);
  assert.deepEqual(
    state.rooms[0].messages.map((message) => message.id),
    ['message-1', 'm2'],
  );
  assert.equal(state.rooms[0].messages[1].agentId, 'ada');
  assert.throws(() => core.inviteAgents(state, 'room-1', ['missing']));
  assert.throws(() =>
    core.addMessage(state, 'room-1', { role: 'assistant', agentId: 'niko', text: 'Hello.' }),
  );
});

test('a conversation task has one source and one agenda item on its due date', () => {
  const source = { roomId: 'room-1', messageId: 'message-1' };
  const title = 'Plan a walk';
  let state = core.addTask(conversation(), { id: 't1', title, source, agentId: 'mira' });
  assert.equal(core.addTask(state, { id: 't2', title, source }), state);
  assert.throws(() => core.addTask(state, { title, source: { ...source, messageId: 'missing' } }));
  assert.deepEqual(core.agendaForDay(state, '2026-12-22'), []);
  state = core.updateTask(state, 't1', { date: '2026-12-22', time: '10:00' });
  state = core.addEvent(state, {
    id: 'e1',
    title: 'Planning',
    date: '2026-12-22',
    start: '08:00',
    end: '09:00',
  });
  assert.deepEqual(
    core.agendaForDay(state, '2026-12-22').map((record) => record.id),
    ['e1', 't1'],
  );
  state = core.updateEvent(state, 'e1', { date: '2026-12-23' });
  state = core.updateTask(state, 't1', { done: true, date: '' });
  assert.equal(state.tasks[0].time, '');
  assert.equal(state.tasks[0].done, true);
  assert.deepEqual(state.tasks[0].source, source);
  assert.deepEqual(core.agendaForDay(state, '2026-12-22'), []);
  assert.equal(core.removeTask(state, 't1').tasks.length, 0);
  assert.equal(core.removeEvent(state, 'e1').events.length, 0);
});

test('moving an event moves the reminders tied to it and nothing else', () => {
  const at = (time: string) => new Date(`2026-12-22T${time}`).toISOString();
  let state = core.addEvent(core.createWorkspace(), {
    id: 'sync',
    title: 'Product sync',
    date: '2026-12-22',
    start: '10:00',
    end: '10:30',
    reminderAt: at('09:45'),
  });
  for (const [id, eventId, done] of [
    ['notes', 'sync', false],
    ['closed', 'sync', true],
    ['other', undefined, false],
  ] as const)
    state = core.addTask(state, { id, title: id, eventId, done, reminderAt: at('09:00') });

  const renamed = core.updateEvent(state, 'sync', { title: 'Weekly sync' });
  assert.equal(core.movedReminders(state, renamed), 0);

  const moved = core.updateEvent(state, 'sync', { start: '14:00', end: '14:30' });
  assert.equal(moved.events[0].reminderAt, at('13:45'));
  assert.deepEqual(
    moved.tasks.map((task) => task.reminderAt),
    [at('13:00'), at('09:00'), at('09:00')],
  );
  assert.equal(core.movedReminders(state, moved), 2);

  const chosen = core.updateEvent(state, 'sync', {
    start: '14:00',
    end: '14:30',
    reminderAt: at('12:00'),
  });
  assert.equal(chosen.events[0].reminderAt, at('12:00'));
});

test('task and event reminders use UTC instants and persistent receipts', () => {
  let state = core.addTask(core.createWorkspace(), {
    id: 'task',
    title: 'Quote',
    reminderAt: '2026-12-22T10:00:00+01:00',
  });
  state = core.addEvent(state, {
    id: 'event',
    title: 'Meeting',
    date: '2026-12-22',
    start: '12:00',
    end: '13:00',
    reminderAt: now,
  });
  assert.equal(core.dueReminders(state, '2026-12-22T08:59:59Z').length, 0);
  const due = core.dueReminders(state, now);
  assert.deepEqual(
    due.map((entry) => entry.kind),
    ['task', 'event'],
  );
  state = core.markReminderDelivered(state, due[0].id);
  assert.equal(core.markReminderDelivered(state, due[0].id), state);
  const rawSnapshot: unknown = JSON.parse(JSON.stringify(state));
  const snapshot = core.parseWorkspace(rawSnapshot);
  assert.deepEqual(
    core.dueReminders(snapshot, now).map((entry) => entry.kind),
    ['event'],
  );
  state = core.updateTask(snapshot, 'task', { reminderAt: '2026-12-22T11:00:00Z' });
  const later = core.dueReminders(state, '2026-12-22T11:00:00Z');
  assert.deepEqual(
    later.map((entry) => entry.kind),
    ['event', 'task'],
  );
  assert.notEqual(due[0].id, later[1].id);
  state = core.updateTask(state, 'task', { done: true });
  assert.deepEqual(
    core.dueReminders(state, '2026-12-22T11:00:00Z').map((entry) => entry.kind),
    ['event'],
  );
});

test('validation rejects invalid dates, reversed intervals and excludes secrets from persisted settings', () => {
  const state = core.createWorkspace();
  assert.throws(() => core.addTask(state, { title: 'A', date: '2026-02-29' }));
  assert.throws(() => core.addTask(state, { title: 'A', time: '23:05' }));
  assert.throws(() => core.addTask(state, { title: 'A', date: '2026-02-01', time: '24:00' }));
  assert.throws(() => core.addTask(state, { title: 'A', reminderAt: '2026-12-22T08:00' }));
  assert.throws(() =>
    core.addEvent(state, { title: 'A', date: '2026-12-22', start: '12:00', end: '12:00' }),
  );
  assert.throws(() => core.setProfile(state, { name: ' ' }));
  assert.throws(() => core.setSettings(state, { provider: 'invalid:provider' }));
  const formValues = { provider: 'openai', model: 'gpt-test', apiKey: 'sensitive' };
  const next = core.setSettings(state, formValues);
  assert.deepEqual(next.settings, { provider: 'openai', model: 'gpt-test', notifications: false });
  for (const provider of ['claude-sdk', 'codex-sdk', 'custom-model'])
    assert.equal(core.setSettings(state, { provider }).settings.provider, provider);
  assert.equal(core.createWorkspace().profile.name, '');
  assert.equal(core.createWorkspace().agents[0].name, 'Maxelle');
});

test('workspace decoder retains valid relations, limits fields, and restores the legacy reminder default', () => {
  const state = conversation();
  const source = { roomId: 'room-1', messageId: 'message-1' };
  const saved = core.addTask(state, { id: 't1', title: 'Prepare a draft', source });
  const { deliveredReminders: receipts, ...legacy } = saved;
  assert.deepEqual(receipts, []);
  const raw = { ...legacy, settings: { ...legacy.settings, apiKey: 'discard' } };
  assert.deepEqual(core.parseWorkspace(raw), saved);
  const missingMessage = {
    ...raw,
    tasks: raw.tasks.map((task) => ({
      ...task,
      source: { ...source, messageId: 'missing' },
    })),
  };
  assert.throws(() => core.parseWorkspace(missingMessage), /task.source/);
  const missingAgent = {
    ...raw,
    rooms: raw.rooms.map((room) => ({ ...room, agentIds: ['missing'] })),
  };
  assert.throws(() => core.parseWorkspace(missingAgent), /room.agentIds/);
  assert.throws(() => core.parseWorkspace({ version: 2 }), /version/);
});
