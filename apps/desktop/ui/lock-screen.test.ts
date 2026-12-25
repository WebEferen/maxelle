import test from 'node:test';
import assert from 'node:assert/strict';
import { addEvent, createWorkspace, removeEvent, type Workspace } from '@maxelle/core';
import { LockScreen, type LockUpdate } from './lock-screen.js';

const team = (state: 'working' | 'paused' | 'done', done: number): Workspace['rooms'][number] => ({
  id: 'r1',
  title: 'Trip',
  agentIds: ['maxelle', 'mira'],
  createdAt: '2026-12-29T10:00:00.000Z',
  messages: [],
  team: {
    id: 't1',
    lead: 'maxelle',
    goal: 'secret words',
    state,
    replies: 1,
    limit: 200,
    heard: '',
    parts: [0, 1].map((index) => ({
      id: index + 1,
      agentId: 'mira',
      text: 'Find trains',
      state: index < done ? ('done' as const) : ('doing' as const),
    })),
  },
});

function computer(answer: () => unknown = () => ({ sent: 1 })) {
  let workspace = createWorkspace();
  let time = Date.parse('2026-12-29T10:00:00Z');
  const working = new Set<string>();
  const sent: LockUpdate[] = [];
  const screen = new LockScreen({
    state: () => workspace,
    working: (id) => working.has(id),
    send: async (update) => {
      sent.push(update);
      return answer();
    },
    now: () => time,
  });
  return {
    sent,
    working,
    set: (next: (state: Workspace) => Workspace) => (workspace = next(workspace)),
    async after(ms: number) {
      time += ms;
      await screen.look();
    },
  };
}

test('tells of a team when something changes, beats now and then, and says when it is done', async () => {
  const { sent, working, set, after } = computer();
  set((state) => ({ ...state, rooms: [team('working', 0)] }));
  working.add('r1');
  await after(0);
  await after(5000);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.state!.phase, 'working');
  assert.equal(sent[0]!.begin, undefined);
  await after(30_000);
  assert.equal(sent.at(-1)!.begin, true);
  set((state) => ({ ...state, rooms: [team('working', 1)] }));
  await after(5000);
  assert.equal(sent.at(-1)!.state!.done, 1);
  await after(5 * 60_000);
  assert.equal(sent.length, 4);
  set((state) => ({ ...state, rooms: [team('done', 2)] }));
  working.clear();
  await after(5000);
  assert.deepEqual(sent.at(-1), {
    ref: 'work:r1',
    event: 'end',
    state: {
      done: 2,
      total: 2,
      since: sent[0]!.state!.since,
      shape: 'maxelle',
      phase: 'done',
    },
  });
  assert.doesNotMatch(JSON.stringify(sent), /secret|Find trains|Trip|mira is/);
});

test('a pause takes it off at once, and a short reply is never told', async () => {
  const { sent, working, set, after } = computer();
  set((state) => ({ ...state, rooms: [team('working', 0)] }));
  working.add('r1');
  await after(0);
  set((state) => ({ ...state, rooms: [team('paused', 0)] }));
  working.clear();
  await after(5000);
  assert.deepEqual(sent.at(-1), { ref: 'work:r1', event: 'end' });
  set((state) => ({ ...state, rooms: [{ ...team('done', 0), id: 'r2', team: undefined }] }));
  working.add('r2');
  await after(5000);
  working.clear();
  await after(5000);
  assert.equal(sent.length, 2);
});

test('answers for a phone even when it is quick', async () => {
  const { sent, working, set, after } = computer();
  const room = { ...team('done', 0), team: undefined };
  room.messages = [
    {
      id: 'm',
      role: 'user',
      text: 'secret',
      createdAt: room.createdAt,
      ask: { state: 'working', agentIds: ['mira'], at: room.createdAt },
    },
  ] as typeof room.messages;
  set((state) => ({ ...state, rooms: [room] }));
  working.add('r1');
  await after(0);
  set((state) => ({
    ...state,
    rooms: [{ ...room, messages: room.messages.map(({ ask: _done, ...message }) => message) }],
  }));
  working.clear();
  await after(5000);
  assert.deepEqual(
    sent.map(({ event, begin }) => [event, begin]),
    [
      ['update', undefined],
      ['end', undefined],
    ],
  );
  assert.doesNotMatch(JSON.stringify(sent), /secret/);
});

test('is quiet for an hour where the service does not push', async () => {
  const { sent, working, set, after } = computer(() => {
    throw new Error('Live updates are not set up. (503)');
  });
  set((state) => ({ ...state, rooms: [team('working', 0)] }));
  working.add('r1');
  await after(0);
  await after(5000);
  await after(59 * 60_000);
  assert.equal(sent.length, 1);
});

test('ends the countdown of an entry that was moved or removed', async () => {
  const { sent, set, after } = computer();
  set((state) =>
    addEvent(state, { title: 'Dentist', date: '2026-12-29', start: '13:00', end: '14:00' }),
  );
  await after(0);
  assert.equal(sent.length, 0);
  let id = '';
  set((state) => removeEvent(state, (id = state.events[0]!.id)));
  await after(5000);
  assert.deepEqual(sent, [{ ref: 'next:event:' + id, event: 'end' }]);
});
