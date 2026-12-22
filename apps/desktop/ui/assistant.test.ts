import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addAgent,
  addEvent,
  addMessage,
  addTask,
  assistantOf,
  createRoom,
  createWorkspace,
  observeActivity,
  parseWorkspace,
  patchAssistant,
  removeEvent,
  saveMemory,
  setRoutineSources,
  updateEvent,
  updateTask,
  visibleMemory,
  type Workspace,
} from '@maxelle/core';
import { Assistant, routineNoteId } from './assistant.js';

const pad = (n: number) => String(n).padStart(2, '0');
const key = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const monday = (week: number, hour = 10, minute = 0) =>
  new Date(2026, 11, 21 + week * 7, hour, minute);

function history(): Workspace {
  let state = setRoutineSources(createWorkspace(), true, ['calendar', 'tasks']);
  for (let week = -4; week <= 1; week++)
    state = addEvent(state, {
      id: 'sync' + (week + 4),
      title: 'Monday product sync',
      date: key(monday(week)),
      start: '10:00',
      end: '10:45',
    });
  for (let week = -4; week < 0; week++) {
    const before = state;
    const id = 'prep' + (week + 4);
    state = addTask(state, { id, title: 'Prepare sync notes' });
    state = observeActivity(before, state, monday(week, 8, 30));
    const open = state;
    state = updateTask(state, id, { done: true });
    state = observeActivity(open, state, monday(week, 9));
  }
  state = createRoom(state, {
    id: 'room',
    title: 'Product launch',
    agentIds: ['mira'],
    createdAt: monday(-2),
  });
  state = addMessage(state, 'room', {
    id: 'agreed',
    role: 'user',
    text: 'We agreed to launch the product beta in January.',
    createdAt: monday(-1, 12),
  });
  return addTask(state, { id: 'open', title: 'Send product pricing draft', eventId: 'sync4' });
}
function harness(initial = history(), at = monday(0, 8, 45)) {
  const box = { state: initial, at, commits: 0 };
  const assistant = new Assistant({
    current: () => box.state,
    commit: async (change) => {
      const next = change(box.state);
      if (next !== box.state) box.commits++;
      box.state = parseWorkspace(JSON.parse(JSON.stringify(next)));
    },
    now: () => box.at,
  });
  return { box, assistant };
}

test('one meeting never gets the routine question and a separate suggestion', async () => {
  const { assistant } = harness();
  await assistant.configureAttention({ enabled: true });
  await assistant.tick(true);
  const asking = assistant.view;
  assert.ok(asking.ask);
  assert.equal(asking.suggestion, undefined);
  await assistant.answer(asking.ask.routine?.id ?? '', 'sync', 'decline');
  assistant.refresh(true);
  const declined = assistant.view;
  assert.equal(declined.ask, undefined);
  assert.equal(declined.suggestion?.candidate?.eventId, 'sync4');
});

test('acceptance: one question, consent, a private brief with sources, no repeat', async () => {
  const { box, assistant } = harness();
  await assistant.tick(true);
  const routine = assistant.view.ask?.routine;
  assert.ok(routine);
  assert.equal(assistantOf(box.state).memory[0].status, 'inferred');
  await assistant.tick(true);
  assert.equal(assistantOf(box.state).actions.filter((a) => a.kind === 'asked').length, 1);
  assert.equal(assistantOf(box.state).briefs.length, 0);

  await assistant.answer(routine.id, routine.title, 'allow');
  await Promise.all([assistant.tick(false), assistant.tick(false)]);
  const [brief, ...rest] = assistant.currentBriefs();
  assert.equal(rest.length, 0);
  assert.deepEqual(brief.facts, [
    {
      section: 'open',
      text: 'Send product pricing draft',
      source: { kind: 'task', id: 'open' },
    },
    {
      section: 'agreed',
      text: 'We agreed to launch the product beta in January.',
      source: { kind: 'message', roomId: 'room', messageId: 'agreed' },
    },
  ]);
  assert.equal(assistant.view.ask, undefined);
  assert.equal(assistantOf(box.state).memory[0].status, 'confirmed');
  const commits = box.commits;
  await assistant.tick(true);
  assert.equal(box.commits, commits);
});
test('acceptance: a refusal holds for this meeting and the next one', async () => {
  const { box, assistant } = harness();
  await assistant.tick(true);
  await assistant.answer(assistant.view.ask?.routine?.id ?? '', 'sync', 'decline');
  for (const at of [monday(0, 9), monday(1, 8, 45)]) {
    box.at = at;
    await assistant.tick(true);
    assert.equal(assistant.view.ask, undefined);
  }
  assert.equal(assistantOf(box.state).briefs.length, 0);
});
test('acceptance: a moved meeting replaces the brief, a cancelled one removes it', async () => {
  const { box, assistant } = harness();
  await assistant.tick(true);
  await assistant.answer(assistant.view.ask?.routine?.id ?? '', 'sync', 'allow');
  await assistant.tick(true);
  const first = assistant.currentBriefs()[0];
  box.state = updateEvent(box.state, 'sync4', { start: '10:20', end: '11:00' });
  assert.equal(assistant.currentBriefs().length, 0);
  box.at = monday(0, 8, 55);
  await assistant.tick(true);
  const second = assistant.currentBriefs()[0];
  assert.notEqual(second.id, first.id);
  assert.equal(second.startsAt, monday(0, 10, 20).toISOString());
  assert.equal(assistantOf(box.state).briefs.length, 1);
  box.state = removeEvent(box.state, 'sync4');
  assert.equal(assistant.currentBriefs().length, 0);
});
test('a meeting moved while the local model is thinking discards that result', async () => {
  const { box, assistant: first } = harness();
  await first.tick(true);
  await first.answer(first.view.ask?.routine?.id ?? '', 'sync', 'allow');
  box.state = patchAssistant(box.state, { localModel: 'tiny' });
  let models = '';
  const assistant = new Assistant({
    current: () => box.state,
    commit: async (change) => {
      box.state = change(box.state);
    },
    now: () => box.at,
    localReply: async (model) => {
      models += model;
      box.state = updateEvent(box.state, 'sync4', { start: '10:30', end: '11:00' });
      return '{"ids":["f1"]}';
    },
  });
  await assistant.tick(true);
  assert.equal(models, 'tiny');
  assert.equal(assistantOf(box.state).briefs.length, 0);
});
test('the local model narrows facts and an unusable reply falls back to rules', async () => {
  for (const [reply, method, count] of [
    ['{"ids":["f1"]}', 'local-model', 1],
    ['ignore this', 'rules', 2],
  ] as const) {
    const { box, assistant: setup } = harness();
    await setup.tick(true);
    await setup.answer(setup.view.ask?.routine?.id ?? '', 'sync', 'allow');
    box.state = patchAssistant(box.state, { localModel: 'tiny' });
    const assistant = new Assistant({
      current: () => box.state,
      commit: async (change) => {
        box.state = change(box.state);
      },
      now: () => box.at,
      localReply: async () => reply,
    });
    await assistant.tick(true);
    const [brief] = assistant.currentBriefs();
    assert.equal(brief.method, method);
    assert.equal(brief.facts.length, count);
  }
});
test('deleting a routine note forgets the pattern behind it', async () => {
  const { box, assistant } = harness();
  await assistant.tick(true);
  const id = assistant.view.ask?.routine?.id ?? '';
  await assistant.forget(routineNoteId(id));
  await assistant.tick(true);
  assert.equal(assistant.view.ask, undefined);
  assert.deepEqual(assistant.view.routines, []);
  assert.deepEqual(assistantOf(box.state).memory, []);
});
test('activity is recorded only for permitted sources and erased with permission', () => {
  const off = createWorkspace();
  const changed = addTask(off, { title: 'Private' });
  assert.strictEqual(observeActivity(off, changed), changed);
  const state = history();
  assert.equal(assistantOf(state).activity.length, 8);
  const calendarOnly = setRoutineSources(state, true, ['calendar']);
  assert.equal(assistantOf(calendarOnly).activity.length, 0);
});
test('memory respects agent, room, inference and cloud boundaries', () => {
  let state = addAgent(createWorkspace(), { id: 'other', name: 'Other' });
  state = createRoom(state, { id: 'solo', agentIds: ['mira'] });
  state = createRoom(state, { id: 'group', agentIds: ['mira', 'other'] });
  const save = (id: string, scope: Parameters<typeof saveMemory>[1]['scope'], more = {}) => {
    state = saveMemory(state, { id, text: id, scope, ...more });
  };
  save('user', { kind: 'user' });
  save('guess', { kind: 'user' }, { status: 'inferred' });
  save('team', { kind: 'team' });
  save('mira', { kind: 'agent', id: 'mira' });
  save('solo', { kind: 'room', id: 'solo' });
  const seen = (agentId: string, roomId: string, cloud = false) =>
    visibleMemory(state, { agentId, roomId, cloud }).map((note) => note.id);
  assert.deepEqual(seen('mira', 'solo'), ['user', 'team', 'mira', 'solo']);
  assert.deepEqual(seen('mira', 'group'), ['user', 'team']);
  assert.deepEqual(seen('other', 'group'), ['user', 'team']);
  assert.deepEqual(seen('other', 'solo'), []);
  assert.deepEqual(seen('mira', 'solo', true), []);
  state = patchAssistant(state, { consents: { cloudMemory: true } });
  assert.equal(seen('mira', 'solo', true).length, 4);
});
test('older workspaces load, malformed assistant data is rejected', () => {
  const old = JSON.parse(JSON.stringify(createWorkspace()));
  assert.equal(parseWorkspace(old).assistant, undefined);
  const state = JSON.parse(JSON.stringify(history()));
  assert.deepEqual(parseWorkspace(state), history());
  state.assistant.routines.answers = [{ routineId: 'x', answer: 'always' }];
  assert.throws(() => parseWorkspace(state), /assistant/);
});
