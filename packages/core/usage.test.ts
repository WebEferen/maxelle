import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from './index.js';

// 2026-12-23 is a Wednesday.
const now = new Date(2026, 11, 23, 15);
const day = (ago: number, hour = 10) => new Date(2026, 11, 23 - ago, hour);

function talked(counts: Record<number, number>) {
  const start = core.createWorkspace();
  const agentId = start.agents[0]!.id;
  let state = core.createRoom(start, { id: 'r', title: 'Talk', agentIds: [agentId] });
  for (const [ago, count] of Object.entries(counts))
    for (let index = 0; index < count; index++)
      state = core.addMessage(state, 'r', {
        role: 'user',
        text: 'Hi',
        createdAt: day(Number(ago)),
      });
  return { state, agentId };
}

test('days line up in weeks and the last one is today', () => {
  const { weeks, activeDays, busiest } = core.usage(core.createWorkspace(), now, 3);
  assert.deepEqual(
    weeks.map((week) => week.length),
    [7, 7, 3],
  );
  assert.equal(weeks[0]![0]!.date, '2026-12-07');
  assert.equal(weeks[2]!.at(-1)!.date, '2026-12-23');
  assert.equal(activeDays, 0);
  assert.equal(busiest, undefined);
});

test('each kind counts on its own day and what is older is left out', () => {
  const { state: start, agentId } = talked({ 0: 2, 60: 5 });
  let state = core.addMessage(start, 'r', {
    role: 'user',
    text: 'News',
    automated: true,
    createdAt: day(1, 0),
  });
  state = core.addMessage(state, 'r', {
    role: 'assistant',
    agentId,
    text: 'Here.',
    createdAt: day(1, 23),
  });
  const { weeks, messages, answers, automations, busiest } = core.usage(state, now, 2);
  assert.deepEqual([messages, answers, automations], [2, 1, 1]);
  assert.equal(weeks[1]![1]!.total, 2);
  assert.equal(busiest?.date, '2026-12-23');
});

test('one very busy day does not make the others look empty', () => {
  const counts = Object.fromEntries(Array.from({ length: 12 }, (_, ago) => [ago, 4]));
  const { weeks } = core.usage(talked({ ...counts, 12: 200 }).state, now, 4);
  const levels = weeks.flat().filter((entry) => entry.total === 4);
  assert.ok(levels.length === 12 && levels.every((entry) => entry.level === 4));
});
