import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addEvent,
  addTask,
  approveOverlap,
  createWorkspace,
  parseWorkspace,
  keepOverlap,
  nextOverlap,
  updateEvent,
} from './index.js';

const now = new Date('2026-12-22T08:00');
function calendar(...events: [id: string, start: string, end: string][]) {
  let state = createWorkspace();
  for (const [id, start, end] of events)
    state = addEvent(state, { id, title: id, date: '2026-12-22', start, end });
  return state;
}

test('a clash gets the first free slot and changes nothing until it is approved', () => {
  let state = calendar(
    ['client', '10:00', '11:00'],
    ['sync', '10:30', '11:00'],
    ['lunch', '11:00', '12:00'],
  );
  state = addTask(state, {
    id: 'prep',
    title: 'Prep',
    eventId: 'sync',
    reminderAt: new Date('2026-12-22T10:00').toISOString(),
  });
  const before = structuredClone(state);
  const found = nextOverlap(state, now);
  assert.ok(found);
  assert.equal(found.event.id, 'sync');
  assert.deepEqual(found.slot, { date: '2026-12-22', start: '12:00', end: '12:30' });
  assert.deepEqual(state, before);

  const after = approveOverlap(state, found, now);
  assert.equal(after.events[1].start, '12:00');
  assert.equal(after.tasks[0].reminderAt, new Date('2026-12-22T11:30').toISOString());
  assert.equal(after.assistant?.actions.at(-1)?.kind, 'moved');
  assert.equal(nextOverlap(after, now), undefined);
  assert.deepEqual(parseWorkspace(structuredClone(after)).assistant, after.assistant);
});

test('a stale approval is refused', () => {
  const state = calendar(['client', '10:00', '11:00'], ['sync', '10:30', '11:00']);
  const found = nextOverlap(state, now);
  assert.ok(found);
  const busy = addEvent(state, {
    title: 'New call',
    date: '2026-12-22',
    start: found.slot.start,
    end: found.slot.end,
  });
  assert.throws(() => approveOverlap(busy, found, now), /calendar changed/);
});

test('a kept clash stays quiet until one of the events moves', () => {
  let state = calendar(['client', '10:00', '11:00'], ['sync', '10:30', '11:00']);
  const found = nextOverlap(state, now);
  assert.ok(found);
  state = keepOverlap(state, found.key);
  assert.equal(nextOverlap(state, now), undefined);
  assert.deepEqual(parseWorkspace(structuredClone(state)).assistant, state.assistant);
  state = updateEvent(state, 'sync', { start: '10:15' });
  assert.ok(nextOverlap(state, now));
});

test('back to back meetings are fine and a full day moves to the next workday', () => {
  assert.equal(
    nextOverlap(calendar(['a', '10:00', '11:00'], ['b', '11:00', '12:00']), now),
    undefined,
  );
  const full = calendar(['a', '09:00', '18:00'], ['b', '16:00', '17:00']);
  assert.equal(nextOverlap(full, now)?.slot.date, '2026-12-23');
});
