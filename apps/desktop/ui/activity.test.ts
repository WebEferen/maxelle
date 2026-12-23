import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addEvent,
  addMessage,
  addTask,
  assistantOf,
  createRoom,
  createWorkspace,
  patchAssistant,
  removeTask,
  setProfile,
  updateTask,
  type Brief,
  type Workspace,
} from '@maxelle/core';
import { Assistant } from './assistant.js';
import { activityAction, activityView, type ActivityContext } from './activity.js';
import { factStatus, homeItems } from './activity-model.js';
import { finishOnboardingState, startOnboarding } from './onboarding.js';
import { relativeTime } from './relative-time.js';
import { briefDialog } from './views/activity.js';
import { memoryPage, parseScope } from './views/memory.js';

const today = (hour: number, minute = 0) => {
  const date = new Date();
  date.setHours(hour, minute, 0, 0);
  return date;
};
const day = (offset: number) => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

function harness(initial: Workspace) {
  const box = { state: initial, notices: [] as string[] };
  const commit = async (change: (state: Workspace) => Workspace) => {
    box.state = change(box.state);
  };
  const assistant = new Assistant({ current: () => box.state, commit });
  const ctx: ActivityContext = {
    native: false,
    assistant,
    getState: () => box.state,
    commit,
    render() {},
    modal() {},
    close() {},
    notice: (message) => void box.notices.push(message),
    go() {},
    openRoom() {},
    editRecord() {},
    async askForDraft() {},
  };
  return { box, ctx, assistant };
}

/** Tomorrow, so the proposal does not depend on the time the test runs. */
function clashing(): Workspace {
  let state = createWorkspace();
  for (const [id, title, start, end] of [
    ['client', 'Client <call>', '10:00', '11:00'],
    ['sync', 'Product sync', '10:30', '11:00'],
  ])
    state = addEvent(state, { id, title, date: day(1), start, end });
  return addTask(state, {
    id: 'prep',
    title: 'Prep',
    eventId: 'sync',
    reminderAt: new Date(`${day(1)}T10:00`).toISOString(),
  });
}
const approveId = (html: string) =>
  /data-action="assist-clash-approve" data-id="([^"]+)"/
    .exec(html)?.[1]
    .replaceAll('&quot;', '"') ?? '';

test('a clash is shown with both times and moves only on approval', async () => {
  const { box, ctx, assistant } = harness(clashing());
  const html = activityView(box.state, assistant);
  assert.match(html, /Product sync overlaps with Client &lt;call&gt;/);
  assert.match(html, /10:30 to 11:00/);
  assert.match(html, /11:00 to 11:30/);
  assert.match(html, /Nothing changes until you approve\. Linked reminders move with it\./);
  assert.deepEqual(
    homeItems(box.state, assistant).map((item) => item.kind),
    ['clash'],
  );
  assert.equal(box.state.events[1].start, '10:30');

  await activityAction('assist-clash-approve', approveId(html), ctx);
  assert.equal(box.state.events[1].start, '11:00');
  const after = activityView(box.state, assistant);
  assert.match(after, /Product sync moved/);
  assert.match(after, /Now 11:00 to 11:30, tomorrow\. 1 linked reminder moved with it\./);
  assert.doesNotMatch(after, /assist-clash-approve/);
  assert.deepEqual(homeItems(box.state, assistant), []);
});

test('a stale proposal is refused with the reason and nothing moves', async () => {
  const { box, ctx, assistant } = harness(clashing());
  const shown = approveId(activityView(box.state, assistant));
  box.state = addEvent(box.state, {
    title: 'New call',
    date: day(1),
    start: '11:00',
    end: '11:30',
  });
  await activityAction('assist-clash-approve', shown, ctx);
  assert.equal(box.state.events[1].start, '10:30');
  assert.match(box.notices[0], /calendar changed/);
});

test('keeping both answers the clash', async () => {
  const { box, ctx, assistant } = harness(clashing());
  const key = JSON.parse(approveId(activityView(box.state, assistant))).key as string;
  await activityAction('assist-clash-keep', key, ctx);
  assert.equal(box.state.events[1].start, '10:30');
  assert.doesNotMatch(activityView(box.state, assistant), /overlaps with/);
});

test('due reminders offer one primary action, and dismissing keeps the task', async () => {
  const past = new Date(Date.now() - 3_600_000).toISOString();
  const { box, ctx, assistant } = harness(
    addTask(createWorkspace(), { id: 't', title: 'Send invoice', reminderAt: past }),
  );
  const html = activityView(box.state, assistant);
  assert.match(html, /Task reminder · due 1 h ago/);
  assert.match(html, /Learning is off/);
  await activityAction('assist-remind-dismiss', `task:t:${past}`, ctx);
  assert.equal(box.state.tasks[0].done, false);
  assert.doesNotMatch(activityView(box.state, assistant), /Send invoice/);
});

test('an empty page says why and offers to choose sources', () => {
  const { box, assistant } = harness(createWorkspace());
  assert.match(activityView(box.state, assistant), /Learning is off[\s\S]*Choose sources/);
});

test('brief facts are marked when their source changed, finished or went away', () => {
  let state = addTask(createWorkspace(), { id: 't', title: 'Send <draft>' });
  state = createRoom(state, { id: 'r', title: 'Launch', agentIds: ['mira'] });
  state = addMessage(state, 'r', { id: 'm', role: 'user', text: 'We agreed on January.' });
  const task = {
    section: 'open',
    text: 'Send <draft>',
    source: { kind: 'task', id: 't' },
  } as const;
  const message = {
    section: 'agreed',
    text: 'We agreed on January.',
    source: { kind: 'message', roomId: 'r', messageId: 'm' },
  } as const;
  assert.equal(factStatus(state, task), 'current');
  assert.equal(factStatus(state, message), 'current');
  assert.equal(factStatus(updateTask(state, 't', { title: 'Other' }), task), 'changed');
  assert.equal(factStatus(updateTask(state, 't', { done: true }), task), 'done');
  const brief: Brief = {
    id: 'b',
    routineId: 'routine',
    eventId: 'e',
    title: 'Sync',
    startsAt: new Date(Date.now() + 3_600_000).toISOString(),
    createdAt: new Date().toISOString(),
    reason: 'r',
    method: 'local-model',
    facts: [task, message],
  };
  const html = briefDialog(removeTask(state, 't'), brief);
  assert.match(html, /Send &lt;draft&gt;/);
  assert.match(html, /Source deleted/);
  assert.match(html, /Chosen by local model/);
  assert.match(html, /Next decision[\s\S]*Nothing recorded/);
});

test('memory groups guesses apart and explains agent notes', () => {
  const at = new Date().toISOString();
  const note = (id: string, status: 'confirmed' | 'inferred') => ({
    id,
    status,
    scope: { kind: 'agent', id: 'mira' } as const,
    text: id,
    origin: { kind: 'you', label: 'Added by you', ref: '' } as const,
    createdAt: at,
    updatedAt: at,
  });
  const state = patchAssistant(createWorkspace(), {
    memory: [note('known', 'confirmed'), note('maybe', 'inferred')],
  });
  const html = memoryPage(state);
  assert.match(html, /Confirmed[\s\S]*known[\s\S]*Guesses[\s\S]*maybe/);
  assert.match(html, /Not used in conversations with several agents/);
  assert.equal(memoryPage(state, 'group').includes('known'), false);
  assert.deepEqual(parseScope('agent:mira'), { kind: 'agent', id: 'mira' });
  assert.throws(() => parseScope('agent:'), /Choose/);
});

test('setup saves answers as confirmed notes and a replay erases nothing', () => {
  const first = startOnboarding(createWorkspace(), false);
  Object.assign(first, {
    name: 'Sam',
    working: 'a beta',
    sources: ['tasks'],
    sourcesAnswered: true,
  });
  const done = finishOnboardingState(createWorkspace(), first);
  assert.equal(done.profile.name, 'Sam');
  assert.deepEqual(assistantOf(done).routines.sources, ['tasks']);
  assert.equal(assistantOf(done).memory[0].status, 'confirmed');
  assert.equal(assistantOf(done).memory[0].origin.kind, 'onboarding');
  assert.ok(assistantOf(done).onboardedAt);

  const kept = setProfile(done, { about: 'Designer' });
  const again = startOnboarding(kept, true);
  assert.equal(again.working, 'a beta');
  again.working = '';
  const replayed = finishOnboardingState(kept, again);
  assert.equal(replayed.profile.about, 'Designer');
  assert.deepEqual(assistantOf(replayed).memory, assistantOf(kept).memory);
  assert.deepEqual(assistantOf(replayed).routines, assistantOf(kept).routines);
});

test('times read as a person would say them', () => {
  const now = today(12);
  const at = (hour: number, minute = 0) => relativeTime(today(hour, minute).toISOString(), now);
  assert.equal(at(12, 40), 'in 40 min');
  assert.equal(at(13, 30), 'in 1 h 30 min');
  assert.equal(at(11, 40), '20 min ago');
  assert.equal(at(17), 'in 5 h');
  assert.equal(at(33), 'tomorrow at 09:00');
});
