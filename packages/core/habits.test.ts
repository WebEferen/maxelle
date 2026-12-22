import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from './index.js';
import { parseWorkspace } from './decode.js';
import type { Message, Workspace } from './types.js';

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute);
const now = at(22, 9, 10);

function talk(entries: [text: string, sent: Date][], learning = true): Workspace {
  let state = core.createRoom(core.createWorkspace(), { id: 'r', agentIds: ['mira'] });
  if (learning) state = core.setRoutineSources(state, true, ['threads']);
  const messages: Message[] = entries.map(([text, sent], index) => ({
    id: 'm' + index,
    role: 'user',
    agentId: '',
    text,
    createdAt: sent.toISOString(),
  }));
  state = { ...state, rooms: state.rooms.map((room) => ({ ...room, messages })) };
  return core.patchAssistant(state, {
    activity: messages.map(({ id, createdAt }) => ({
      id,
      source: 'threads',
      title: 'r',
      at: createdAt,
    })),
  });
}
const mornings: [string, Date][] = [
  ['Summarize the news about AI', at(16, 9, 5)],
  ['summarize the news about AI please', at(17, 8, 50)],
  ['Summarize the news about AI', at(18, 9, 20)],
];

test('a request repeated on three days becomes a suggestion with its days and time', () => {
  const found = core.habits(talk(mornings), now);
  assert.deepEqual(
    found.map((habit) => habit.kind),
    ['repeat', 'return'],
  );
  const [repeat] = found;
  assert.ok(repeat?.kind === 'repeat');
  assert.deepEqual([repeat.time, repeat.days, repeat.agentId], ['09:00', 3, 'mira']);
  assert.deepEqual(repeat.weekdays, [3, 4, 5]);
});

test('nothing is worked out without permission, from two days or from scattered times', () => {
  assert.deepEqual(core.habits(talk(mornings, false), now), []);
  assert.deepEqual(core.habits(talk(mornings.slice(1)), now), []);
  const scattered = mornings.map(([text], index): [string, Date] => [
    text,
    at(16 + index, 6 + index * 6),
  ]);
  assert.deepEqual(core.habits(talk(scattered), now), []);
  const unseen = core.patchAssistant(talk(mornings), { activity: [] });
  assert.deepEqual(core.habits(unseen, now), []);
});

test('a conversation is suggested only around its time and not once it was used today', () => {
  const kinds = (state: Workspace, when: Date) =>
    core.habits(state, when).map((habit) => habit.kind);
  assert.deepEqual(kinds(talk(mornings), at(22, 15)), ['repeat']);
  assert.ok(!kinds(talk([...mornings, ['Hello there Mira', at(22, 9)]]), now).includes('return'));
});

test('a refusal lasts, also for the same request in other words and after a restart', () => {
  let state = talk(mornings);
  for (const { key } of core.habits(state, now)) state = core.quietHabit(state, key);
  assert.deepEqual(core.habits(state, now), []);
  const saved = parseWorkspace(JSON.parse(JSON.stringify(state)));
  assert.equal(core.assistantOf(saved).quietHabits?.length, 2);
});

test('an automation that already does it ends the suggestion', () => {
  const state = core.saveAutomation(talk(mornings), {
    id: 'a',
    title: 'News',
    agentId: 'mira',
    instruction: 'Summarize the news about AI',
    days: [1],
    time: '09:00',
  });
  assert.ok(!core.habits(state, now).some((habit) => habit.kind === 'repeat'));
});
